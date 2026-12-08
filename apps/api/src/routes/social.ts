import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  createDmSchema,
  DM_GROUP_MAX_MEMBERS,
  friendNicknameSchema,
  friendRequestSchema,
  GROUP_DM_ICON_MAX_BYTES,
  hasVoiceRoom,
  Permission,
  updateGroupDmSchema,
  type DmChannelResponse,
  type DmChannelsResponse,
  type FriendActivity,
  type FriendActivityResponse,
  type RelationshipResponse,
  type RelationshipsResponse,
} from '@sisoda/shared';
import { perUserLimit, requireUser, userRateLimitKey } from '../auth.ts';
import { prisma } from '../db.ts';
import { ApiError, parse } from '../errors.ts';
import { embedImageKeysWhere } from '../embeds.ts';
import { deleteFiles, putFile } from '../files.ts';
import { cropOf, readUpload, toSquareWebp } from '../uploads.ts';
import { can, getAuthz, isAdministrator, permissionsIn, verificationGate } from '../permissions.ts';
import { io, userRoom } from '../realtime.ts';
import {
  acceptsFriendRequest,
  areFriends,
  canContact,
  dmInclude,
  emitDmUpserted,
  emitRelationships,
  isBlockedEitherWay,
  isDeactivated,
  listRelationships,
  lockPair,
  minorsOnlyAmongFriends,
  openDirectDm,
  orderedPair,
  relationshipFor,
  toDmChannel,
  toDmChannels,
} from '../social.ts';
import { endRinging } from '../calls.ts';
import { closeRooms, currentVoiceChannel, disconnectFromChannel } from '../voice.ts';

const id = z.uuid({ error: 'Geçersiz kimlik.' });
const userParams = z.object({ userId: id });
const dmParams = z.object({ channelId: id });
const recipientParams = z.object({ channelId: id, userId: id });

const noSuchUser = () => new ApiError(404, 'NOT_FOUND', 'Bu kullanıcı adıyla kimse yok.');
const notFriends = () => new ApiError(400, 'VALIDATION', 'Yalnızca arkadaşlarınla özel mesajlaşabilirsin.');
const noGroupDms = () => new ApiError(403, 'FORBIDDEN', 'Bu kişi grup sohbetlerine eklenmek istemiyor.');
const notFriendsOfGroup = () => new ApiError(400, 'VALIDATION', 'Gruptaki herkesin bu kişiyle arkadaş olması gerekiyor.');
const dmNotFound = () => new ApiError(404, 'NOT_FOUND', 'Konuşma bulunamadı.');
const accountFrozen = () => new ApiError(403, 'FORBIDDEN', 'Bu hesap dondurulmuş.');

// Discord's server DM rules, applied to friend requests since DMs here need a friendship: when the
// two share servers, one of them must allow it (DMs not paused, the sender meets its verification level).
async function assertServersAllowContact(senderId: string, targetId: string) {
  const shared = await prisma.server.findMany({
    where: { AND: [{ members: { some: { userId: senderId } } }, { members: { some: { userId: targetId } } }] },
    select: { id: true, dmsPausedUntil: true },
  });
  if (shared.length === 0) return;
  const now = new Date();
  for (const server of shared) {
    const authz = await getAuthz(server.id);
    if (!authz) continue;
    if (isAdministrator(authz, senderId)) return;
    if ((!server.dmsPausedUntil || server.dmsPausedUntil <= now) && !verificationGate(authz, senderId, now)) return;
  }
  throw new ApiError(403, 'FORBIDDEN', 'Ortak sunucunuzun güvenlik ayarları şu an bu isteğe izin vermiyor.');
}

async function loadDm(channelId: string, userId: string) {
  const row = await prisma.channel.findFirst({
    where: { id: channelId, type: { in: ['DM', 'GROUP_DM'] }, recipients: { some: { userId } } },
    include: dmInclude,
  });
  if (!row) throw dmNotFound();
  return row;
}

async function loadGroupDm(channelId: string, userId: string) {
  const row = await loadDm(channelId, userId);
  if (row.type !== 'GROUP_DM') throw new ApiError(400, 'VALIDATION', 'Bu işlem yalnızca grup konuşmalarında yapılabilir.');
  return row;
}

// After an unfriend or block, a running or ringing call in the pair's DM ends for both.
async function endDirectCall(a: string, b: string, log: FastifyBaseLogger) {
  const dm = await prisma.channel.findFirst({
    where: { type: 'DM', AND: [{ recipients: { some: { userId: a } } }, { recipients: { some: { userId: b } } }] },
    select: { id: true },
  });
  if (!dm) return;
  await endRinging(dm.id, 'cancelled', log);
  await disconnectFromChannel(dm.id, a, log);
  await disconnectFromChannel(dm.id, b, log);
}

async function assertAcceptsGroupDms(userIds: string[]) {
  if ((await prisma.user.count({ where: { id: { in: userIds }, allowGroupDms: false } })) > 0) throw noGroupDms();
}

export async function socialRoutes(app: FastifyInstance) {
  app.get('/api/relationships', async (request): Promise<RelationshipsResponse> => {
    const user = await requireUser(request);
    return { relationships: await listRelationships(user.id) };
  });

  // Same visibility as the voice lists the viewer already gets: channels they may view, DM calls they're in.
  app.get('/api/friends/activity', async (request): Promise<FriendActivityResponse> => {
    const user = await requireUser(request);
    const friendships = await prisma.friendship.findMany({
      where: { status: 'ACCEPTED', OR: [{ userAId: user.id }, { userBId: user.id }] },
      select: { userAId: true, userBId: true },
    });
    const friendIds = (
      await prisma.user.findMany({
        where: { id: { in: friendships.map((f) => (f.userAId === user.id ? f.userBId : f.userAId)) }, showVoiceStatus: true },
        select: { id: true },
      })
    ).map((u) => u.id);
    const inVoice = (await Promise.all(friendIds.map(async (userId) => ({ userId, channelId: await currentVoiceChannel(userId) })))).filter(
      (entry): entry is { userId: string; channelId: string } => entry.channelId !== null,
    );
    const channels = await prisma.channel.findMany({
      where: { id: { in: [...new Set(inVoice.map((e) => e.channelId))] } },
      select: { id: true, name: true, type: true, serverId: true, recipients: { where: { userId: user.id }, select: { userId: true } } },
    });
    const authzs = new Map(
      await Promise.all(
        [...new Set(channels.flatMap((c) => (c.serverId ? [c.serverId] : [])))].map(async (id) => [id, await getAuthz(id)] as const),
      ),
    );
    const visible = new Map(
      channels.flatMap((c): [string, Omit<FriendActivity, 'userId'>][] => {
        if (hasVoiceRoom(c.type) && c.serverId) {
          const authz = authzs.get(c.serverId);
          if (!authz || !can(permissionsIn(authz, user.id, c.id), Permission.VIEW_CHANNEL)) return [];
          return [[c.id, { channelId: c.id, serverId: c.serverId, channelName: c.name, stage: c.type === 'STAGE' }]];
        }
        if ((c.type === 'DM' || c.type === 'GROUP_DM') && c.recipients.length > 0) {
          return [[c.id, { channelId: c.id, serverId: null, channelName: null, stage: false }]];
        }
        return [];
      }),
    );
    return {
      activities: inVoice.flatMap(({ userId, channelId }) => {
        const activity = visible.get(channelId);
        return activity ? [{ userId, ...activity }] : [];
      }),
    };
  });

  app.post(
    '/api/relationships',
    { config: { rateLimit: { max: 20, timeWindow: '1 hour', keyGenerator: userRateLimitKey } } },
    async (request, reply): Promise<RelationshipResponse> => {
      const user = await requireUser(request);
      const { username, note } = parse(friendRequestSchema, request.body);
      const target = await prisma.user.findUnique({
        where: { username },
        select: { id: true, isBot: true, deactivatedAt: true, friendRequestPrivacy: true },
      });
      if (target?.id === user.id) throw new ApiError(400, 'VALIDATION', 'Kendini arkadaş olarak ekleyemezsin.');
      if (!target) throw noSuchUser();
      if (target.isBot) throw new ApiError(400, 'VALIDATION', 'Botlarla arkadaş olunamaz.');
      if (target.deactivatedAt) throw accountFrozen();
      await assertServersAllowContact(user.id, target.id);

      const created = await prisma.$transaction(async (tx) => {
        await lockPair(tx, user.id, target.id);
        // A block in either direction looks exactly like a missing user, so blocks stay private.
        if (await isBlockedEitherWay(tx, user.id, target.id)) throw noSuchUser();
        const pair = orderedPair(user.id, target.id);
        const existing = await tx.friendship.findUnique({ where: { userAId_userBId: pair } });
        if (existing?.status === 'ACCEPTED') throw new ApiError(409, 'CONFLICT', 'Zaten arkadaşsınız.');
        if (existing?.requesterId === user.id) return false;
        // Accepting their own pending request is always allowed.
        if (!existing && !(await acceptsFriendRequest(tx, target, user.id))) {
          throw new ApiError(403, 'FORBIDDEN', 'Bu kişi şu an arkadaşlık isteği almıyor.');
        }
        if (existing) {
          await tx.friendship.update({ where: { userAId_userBId: pair }, data: { status: 'ACCEPTED', acceptedAt: new Date(), note: null } });
        } else {
          await tx.friendship.create({ data: { ...pair, requesterId: user.id, status: 'PENDING', note: note ?? null } });
        }
        return true;
      });

      if (created) await emitRelationships([user.id, target.id], [target.id, user.id]);
      const relationship = await relationshipFor(user.id, target.id);
      if (!relationship) throw noSuchUser();
      reply.status(created ? 201 : 200);
      return { relationship };
    },
  );

  app.put('/api/relationships/:userId/accept', async (request): Promise<RelationshipResponse> => {
    const user = await requireUser(request);
    const { userId } = parse(userParams, request.params);
    const { count } = await prisma.friendship.updateMany({
      where: { ...orderedPair(user.id, userId), status: 'PENDING', requesterId: userId },
      data: { status: 'ACCEPTED', acceptedAt: new Date(), note: null },
    });
    if (count === 0) throw new ApiError(404, 'NOT_FOUND', 'Arkadaşlık isteği bulunamadı.');
    await emitRelationships([user.id, userId], [userId, user.id]);
    const relationship = await relationshipFor(user.id, userId);
    if (!relationship) throw new ApiError(404, 'NOT_FOUND', 'Arkadaşlık isteği bulunamadı.');
    return { relationship };
  });

  // Unfriend, cancel an outgoing request or decline an incoming one.
  app.delete('/api/relationships/:userId', async (request, reply) => {
    const user = await requireUser(request);
    const { userId } = parse(userParams, request.params);
    const { count } = await prisma.friendship.deleteMany({ where: orderedPair(user.id, userId) });
    if (count === 0) throw new ApiError(404, 'NOT_FOUND', 'Bu kişiyle bir arkadaşlık ya da istek yok.');
    await emitRelationships([user.id, userId], [userId, user.id]);
    await endDirectCall(user.id, userId, request.log);
    return reply.status(204).send();
  });

  app.put('/api/blocks/:userId', async (request): Promise<RelationshipResponse> => {
    const user = await requireUser(request);
    const { userId } = parse(userParams, request.params);
    if (userId === user.id) throw new ApiError(400, 'VALIDATION', 'Kendini engelleyemezsin.');
    const target = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!target) throw new ApiError(404, 'NOT_FOUND', 'Kullanıcı bulunamadı.');
    await prisma.$transaction(async (tx) => {
      await lockPair(tx, user.id, userId);
      await tx.friendship.deleteMany({ where: orderedPair(user.id, userId) });
      await tx.block.createMany({ data: { blockerId: user.id, blockedId: userId }, skipDuplicates: true });
    });
    // The blocked user only sees the friendship (or request) disappear.
    await emitRelationships([user.id, userId], [userId, user.id]);
    await endDirectCall(user.id, userId, request.log);
    const relationship = await relationshipFor(user.id, userId);
    if (!relationship) throw new ApiError(404, 'NOT_FOUND', 'Kullanıcı bulunamadı.');
    return { relationship };
  });

  // A private name for a friend, kept in the same row as the user's note about them.
  app.put('/api/relationships/:userId/nickname', { config: perUserLimit(30, '1 minute') }, async (request): Promise<RelationshipResponse> => {
    const user = await requireUser(request);
    const { userId } = parse(userParams, request.params);
    const { nickname } = parse(friendNicknameSchema, request.body);
    if (!(await areFriends(prisma, user.id, userId))) throw new ApiError(404, 'NOT_FOUND', 'Bu kişi arkadaşın değil.');
    const where = { authorId: user.id, targetId: userId };
    if (nickname) await prisma.userNote.upsert({ where: { authorId_targetId: where }, create: { ...where, nickname }, update: { nickname } });
    else {
      await prisma.userNote.deleteMany({ where: { ...where, note: '' } });
      await prisma.userNote.updateMany({ where, data: { nickname: null } });
    }
    await emitRelationships([user.id, userId]);
    const relationship = await relationshipFor(user.id, userId);
    if (!relationship) throw new ApiError(404, 'NOT_FOUND', 'Bu kişi arkadaşın değil.');
    return { relationship };
  });

  app.delete('/api/blocks/:userId', async (request, reply) => {
    const user = await requireUser(request);
    const { userId } = parse(userParams, request.params);
    const { count } = await prisma.block.deleteMany({ where: { blockerId: user.id, blockedId: userId } });
    if (count === 0) throw new ApiError(404, 'NOT_FOUND', 'Bu kişiyi engellememişsin.');
    await emitRelationships([user.id, userId]);
    return reply.status(204).send();
  });

  app.get('/api/dms', async (request): Promise<DmChannelsResponse> => {
    const user = await requireUser(request);
    const rows = await prisma.channel.findMany({
      where: { type: { in: ['DM', 'GROUP_DM'] }, recipients: { some: { userId: user.id } } },
      include: dmInclude,
      orderBy: [{ lastMessageId: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
    });
    return { channels: await toDmChannels(rows) };
  });

  app.post(
    '/api/dms',
    { config: { rateLimit: { max: 30, timeWindow: '1 hour', keyGenerator: userRateLimitKey } } },
    async (request, reply): Promise<DmChannelResponse> => {
      const user = await requireUser(request);
      const userIds = [...new Set(parse(createDmSchema, request.body).userIds)];
      if (userIds.includes(user.id)) throw new ApiError(400, 'VALIDATION', 'Kendini ekleyemezsin.');

      if (userIds.length === 1) {
        const otherId = userIds[0] as string;
        const dm = await openDirectDm(user.id, otherId);
        if (!dm) throw (await isDeactivated(prisma, otherId)) ? accountFrozen() : notFriends();
        const { channelId, created } = dm;
        const channel = created ? await emitDmUpserted(channelId) : await toDmChannel(await loadDm(channelId, user.id));
        reply.status(created ? 201 : 200);
        return { channel };
      }

      for (const otherId of userIds) {
        if (!(await canContact(prisma, user.id, otherId))) throw notFriends();
      }
      await assertAcceptsGroupDms(userIds);
      if (!(await minorsOnlyAmongFriends(prisma, [], [user.id, ...userIds]))) throw notFriendsOfGroup();
      const channel = await prisma.channel.create({
        data: {
          type: 'GROUP_DM',
          ownerId: user.id,
          recipients: { createMany: { data: [user.id, ...userIds].map((userId) => ({ userId })) } },
        },
      });
      reply.status(201);
      return { channel: await emitDmUpserted(channel.id) };
    },
  );

  app.patch('/api/dms/:channelId', async (request): Promise<DmChannelResponse> => {
    const user = await requireUser(request);
    const { channelId } = parse(dmParams, request.params);
    await loadGroupDm(channelId, user.id);
    const { name } = parse(updateGroupDmSchema, request.body);
    await prisma.channel.update({ where: { id: channelId }, data: { name: name ?? '' } });
    return { channel: await emitDmUpserted(channelId) };
  });

  // Like the name, anyone in the group may change the icon.
  app.put('/api/dms/:channelId/icon', { config: perUserLimit(20, '1 hour') }, async (request): Promise<DmChannelResponse> => {
    const user = await requireUser(request);
    const { channelId } = parse(dmParams, request.params);
    const group = await loadGroupDm(channelId, user.id);
    const upload = await readUpload(request, 'icon', GROUP_DM_ICON_MAX_BYTES);
    const key = `dm-icons/${randomUUID()}.webp`;
    await putFile(key, await toSquareWebp(upload.buffer, cropOf(upload.fields)), 'image/webp');
    try {
      await prisma.channel.update({ where: { id: channelId }, data: { iconKey: key } });
    } catch (error) {
      await deleteFiles([key], request.log);
      throw error;
    }
    if (group.iconKey) await deleteFiles([group.iconKey], request.log);
    return { channel: await emitDmUpserted(channelId) };
  });

  app.delete('/api/dms/:channelId/icon', async (request): Promise<DmChannelResponse> => {
    const user = await requireUser(request);
    const { channelId } = parse(dmParams, request.params);
    const group = await loadGroupDm(channelId, user.id);
    if (group.iconKey) {
      await prisma.channel.update({ where: { id: channelId }, data: { iconKey: null } });
      await deleteFiles([group.iconKey], request.log);
    }
    return { channel: await emitDmUpserted(channelId) };
  });

  app.put('/api/dms/:channelId/recipients/:userId', async (request): Promise<DmChannelResponse> => {
    const user = await requireUser(request);
    const { channelId, userId } = parse(recipientParams, request.params);
    const group = await loadGroupDm(channelId, user.id);
    if (group.ownerId !== user.id) throw new ApiError(403, 'FORBIDDEN', 'Kişi eklemeyi yalnızca grubu kuran yapabilir.');
    if (group.recipients.some((r) => r.userId === userId)) return { channel: await toDmChannel(group) };
    if (!(await canContact(prisma, user.id, userId))) throw notFriends();
    await assertAcceptsGroupDms([userId]);
    if (!(await minorsOnlyAmongFriends(prisma, group.recipients.map((r) => r.userId), [userId]))) throw notFriendsOfGroup();
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;
      if ((await tx.channelRecipient.count({ where: { channelId } })) >= DM_GROUP_MAX_MEMBERS) {
        throw new ApiError(409, 'CONFLICT', `Bir grupta en fazla ${DM_GROUP_MAX_MEMBERS} kişi olabilir.`);
      }
      await tx.channelRecipient.createMany({ data: { channelId, userId }, skipDuplicates: true });
    });
    return { channel: await emitDmUpserted(channelId) };
  });

  // A 1:1 conversation whose other side deleted their account can be deleted for good.
  app.delete('/api/dms/:channelId', async (request, reply) => {
    const user = await requireUser(request);
    const { channelId } = parse(dmParams, request.params);
    const dm = await loadDm(channelId, user.id);
    if (dm.type !== 'DM' || dm.recipients.some((r) => r.userId !== user.id)) {
      throw new ApiError(409, 'CONFLICT', 'Yalnızca hesabı silinmiş biriyle olan konuşmalar silinebilir.');
    }
    await removeRecipient(channelId, user.id, request.log);
    return reply.status(204).send();
  });

  // The owner removes someone, or anyone removes themselves (leaving the group).
  app.delete('/api/dms/:channelId/recipients/:userId', async (request, reply) => {
    const user = await requireUser(request);
    const { channelId, userId } = parse(recipientParams, request.params);
    const group = await loadGroupDm(channelId, user.id);
    if (userId !== user.id && group.ownerId !== user.id) {
      throw new ApiError(403, 'FORBIDDEN', 'Kişi çıkarmayı yalnızca grubu kuran yapabilir.');
    }
    if (!group.recipients.some((r) => r.userId === userId)) throw new ApiError(404, 'NOT_FOUND', 'Bu kişi grupta değil.');
    await removeRecipient(channelId, userId, request.log);
    return reply.status(204).send();
  });
}

// Also used when an account is deleted. The last person out deletes the conversation.
export async function removeRecipient(channelId: string, userId: string, log: FastifyBaseLogger) {
  const { remaining, attachmentKeys } = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT 1 FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;
    await tx.channelRecipient.deleteMany({ where: { channelId, userId } });
    const rest = await tx.channelRecipient.findMany({ where: { channelId }, orderBy: { joinedAt: 'asc' }, select: { userId: true } });
    if (rest.length === 0) {
      const keys = await tx.attachment.findMany({ where: { channelId }, select: { key: true } });
      const embedImages = await embedImageKeysWhere(tx, { channelId });
      const { iconKey } = await tx.channel.delete({ where: { id: channelId }, select: { iconKey: true } });
      return { remaining: rest, attachmentKeys: [...keys.map((a) => a.key), ...embedImages, ...(iconKey ? [iconKey] : [])] };
    }
    // The earliest remaining member takes over a group whose owner left.
    const channel = await tx.channel.findUniqueOrThrow({ where: { id: channelId }, select: { ownerId: true } });
    if (channel.ownerId === userId || channel.ownerId === null) {
      await tx.channel.update({ where: { id: channelId }, data: { ownerId: rest[0]?.userId ?? null } });
    }
    return { remaining: rest, attachmentKeys: [] };
  });
  io.to(userRoom(userId)).emit('dm:removed', { channelId });
  await disconnectFromChannel(channelId, userId, log);
  if (remaining.length > 0) {
    await emitDmUpserted(channelId);
  } else {
    await closeRooms([channelId], { serverId: null, rooms: [] }, log);
    await deleteFiles(attachmentKeys, log);
  }
}
