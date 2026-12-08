import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  FOLLOWS_PER_CHANNEL,
  followChannelSchema,
  Permission,
  PUBLISHES_PER_HOUR,
  type ChannelFollowInfo,
  type ChannelFollowResponse,
  type ChannelFollowsResponse,
  type EmbedInput,
  type FollowerCountResponse,
  type MessageResponse,
} from '@sisoda/shared';
import { audit } from '../audit.ts';
import { embedTexts, enforceAutoMod } from '../automod.ts';
import { perUserLimit, publicUserSelect, requireUser, toPublicUser } from '../auth.ts';
import { assertCanWrite, channelRooms, emitThreadUpserted, loadChannelAccess, type ChannelAccess } from '../channels.ts';
import { overLimit, prisma, secondsLeft } from '../db.ts';
import { embedImageKeys, type StoredEmbed } from '../embeds.ts';
import { ApiError, parse, rateLimited } from '../errors.ts';
import { copyFile, deleteFiles, fileUrl } from '../files.ts';
import { Prisma } from '../generated/prisma/client.ts';
import { requirePermission } from '../permissions.ts';
import { io } from '../realtime.ts';
import { plainMentions, withCopiedFiles } from './forward.ts';
import { emitMessage, loadMessage, messageInclude, toMessages } from './messages.ts';
import { broadcastWebhookMessage } from './webhooks.ts';

const id = z.uuid({ error: 'Geçersiz kimlik.' });
const channelParams = z.object({ channelId: id });
const messageParams = z.object({ channelId: id, messageId: id });
const followParams = z.object({ followId: id });

const NO_PUBLISH = 'Bu mesajı yayınlama iznin yok.';
const NO_FOLLOW = 'Bu kanala takip eklemek için webhook yönetme iznin olmalı.';
const notAnnouncement = (message: string) => new ApiError(400, 'VALIDATION', message);

type MessageRow = Awaited<ReturnType<typeof loadMessage>>;

const targetSelect = {
  id: true,
  type: true,
  serverId: true,
  userLimit: true,
  slowModeSeconds: true,
  parentId: true,
  archivedAt: true,
  ownerId: true,
  nsfw: true,
  parent: { select: { nsfw: true } },
} satisfies Prisma.ChannelSelect;
type TargetChannel = Prisma.ChannelGetPayload<{ select: typeof targetSelect }>;

const followInclude = {
  sourceChannel: { select: { id: true, name: true, server: { select: { id: true, name: true, iconKey: true } } } },
  createdBy: { select: publicUserSelect },
} satisfies Prisma.ChannelFollowInclude;

function toFollowInfo(row: Prisma.ChannelFollowGetPayload<{ include: typeof followInclude }>): ChannelFollowInfo {
  const { sourceChannel } = row;
  if (!sourceChannel.server) throw new Error(`followed channel ${sourceChannel.id} outside a server`);
  return {
    id: row.id,
    channelId: row.targetChannelId,
    source: {
      serverId: sourceChannel.server.id,
      serverName: sourceChannel.server.name,
      serverIconUrl: sourceChannel.server.iconKey ? fileUrl(sourceChannel.server.iconKey) : null,
      channelId: sourceChannel.id,
      channelName: sourceChannel.name,
    },
    createdBy: row.createdBy && toPublicUser(row.createdBy),
    createdAt: row.createdAt.toISOString(),
  };
}

// Copies land in server text channels, managed by whoever may manage webhooks there.
async function followTarget(channelId: string, userId: string) {
  const access = await loadChannelAccess(channelId, userId);
  if (access.type !== 'TEXT' || !access.serverId) {
    throw new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { channelId: 'Duyurular yalnızca bir metin kanalına aktarılabilir.' });
  }
  assertCanWrite(access, Permission.VIEW_CHANNEL | Permission.MANAGE_WEBHOOKS, NO_FOLLOW);
  return access as ChannelAccess & { serverId: string };
}

const automodBlocked = (error: unknown) => error instanceof ApiError && error.code === 'AUTOMOD_BLOCKED';
// Stored embeds use the same field names as the input ones, null for missing.
const storedEmbedTexts = (embeds: StoredEmbed[]) => embedTexts(embeds as unknown as EmbedInput[]);
const embedsOf = (row: { richEmbeds: unknown }) => (row.richEmbeds ?? []) as StoredEmbed[];
const jsonOrNull = (embeds: StoredEmbed[]) => (embeds.length ? (embeds as unknown as Prisma.InputJsonValue) : Prisma.DbNull);

// Each copy owns its embed images, so deleting one never removes another's.
async function copyEmbeds(embeds: StoredEmbed[]) {
  const keys = new Map<string, string>();
  await Promise.all(
    [...new Set(embedImageKeys(embeds))].map(async (key) => {
      const copy = `embeds/${randomUUID()}.webp`;
      await copyFile(key, copy);
      keys.set(key, copy);
    }),
  );
  const keyOf = (key: string | null) => (key && keys.get(key)) ?? null;
  return embeds.map((e) => ({
    ...e,
    author: e.author && { ...e.author, iconKey: keyOf(e.author.iconKey) },
    image: e.image && { ...e.image, key: keyOf(e.image.key) ?? e.image.key },
    thumbnail: e.thumbnail && { ...e.thumbnail, key: keyOf(e.thumbnail.key) ?? e.thumbnail.key },
    footer: e.footer && { ...e.footer, iconKey: keyOf(e.footer.iconKey) },
  }));
}

const asAccess = (channel: TargetChannel): ChannelAccess => ({
  ...channel,
  lockedAt: null,
  nsfw: false,
  archived: false,
  recipientIds: [],
  permissions: 0n,
  authz: null,
  block: null,
});

// The target server's AutoMod judges the copy; a blocked copy is skipped there (and logged there by AutoMod).
async function passesTargetAutoMod(target: TargetChannel, webhookName: string, texts: string[], log: FastifyBaseLogger) {
  try {
    await enforceAutoMod(target, { webhookName }, texts, 'text', log);
    return true;
  } catch (error) {
    if (!automodBlocked(error)) throw error;
    log.info({ channelId: target.id }, 'published copy blocked by the target server automod');
    return false;
  }
}

async function deliver(original: MessageRow, webhookName: string, content: string, target: TargetChannel, publisherId: string, log: FastifyBaseLogger) {
  // An archived follower takes no new posts; it keeps following for when it is unarchived.
  if (target.archivedAt) return;
  const embeds = embedsOf(original);
  if (!(await passesTargetAutoMod(target, webhookName, [content, webhookName, ...storedEmbedTexts(embeds)], log))) return;
  const richEmbeds = await copyEmbeds(embeds);
  const row = await withCopiedFiles(original.attachments, target.id, publisherId, log, (attachmentIds) =>
    prisma.message.create({
      data: {
        channelId: target.id,
        authorId: null,
        webhookName,
        content,
        crosspostOfId: original.id,
        richEmbeds: jsonOrNull(richEmbeds),
        attachments: { connect: attachmentIds.map((attachmentId) => ({ id: attachmentId })) },
      },
      include: messageInclude,
    }),
  ).catch(async (error: unknown) => {
    await deleteFiles(embedImageKeys(richEmbeds), log);
    throw error;
  });
  await broadcastWebhookMessage(target, row, log);
}

const copySelect = {
  id: true,
  channelId: true,
  webhookName: true,
  richEmbeds: true,
  attachments: { select: { key: true } },
  startedThread: { select: { id: true } },
  channel: { select: targetSelect },
} satisfies Prisma.MessageSelect;
type CopyRow = Prisma.MessageGetPayload<{ select: typeof copySelect }>;

async function removeCopies(copies: CopyRow[], log: FastifyBaseLogger) {
  if (copies.length === 0) return;
  await prisma.message.deleteMany({ where: { id: { in: copies.map((c) => c.id) } } });
  for (const copy of copies) {
    io.to(await channelRooms({ ...copy.channel, recipientIds: [] })).emit('message:deleted', {
      serverId: copy.channel.serverId,
      channelId: copy.channelId,
      messageId: copy.id,
    });
    if (copy.startedThread) await emitThreadUpserted(copy.startedThread.id);
  }
  await deleteFiles(
    copies.flatMap((c) => [...c.attachments.map((a) => a.key), ...embedImageKeys(c.richEmbeds)]),
    log,
  );
}

// Called before the originals are deleted; afterwards their copies could no longer be found.
export async function deleteCrossposts(originalIds: string[], log: FastifyBaseLogger) {
  if (originalIds.length === 0) return;
  await removeCopies(await prisma.message.findMany({ where: { crosspostOfId: { in: originalIds } }, select: copySelect }), log);
}

// After the original was edited. A copy the target's AutoMod now blocks is removed there.
export async function syncCrossposts(original: MessageRow, embedsChanged: boolean, log: FastifyBaseLogger) {
  const copies = await prisma.message.findMany({ where: { crosspostOfId: original.id }, select: copySelect });
  if (copies.length === 0) return;
  const content = await plainMentions(original.content);
  const embeds = embedsOf(original);
  for (const copy of copies) {
    const sync = async () => {
      const webhookName = copy.webhookName ?? '';
      if (!(await passesTargetAutoMod(copy.channel, webhookName, [content, webhookName, ...storedEmbedTexts(embeds)], log))) {
        await removeCopies([copy], log);
        return;
      }
      const richEmbeds = embedsChanged ? await copyEmbeds(embeds) : null;
      const row = await prisma.message.update({
        where: { id: copy.id },
        data: { content, editedAt: original.editedAt, ...(richEmbeds && { richEmbeds: jsonOrNull(richEmbeds) }) },
        include: messageInclude,
      });
      if (richEmbeds) await deleteFiles(embedImageKeys(copy.richEmbeds), log);
      const [message] = await toMessages([row], null);
      if (message) await emitMessage('message:updated', asAccess(copy.channel), message);
    };
    // One target failing must not keep the others stale.
    await sync().catch((err: unknown) => log.error({ err, messageId: copy.id }, 'published copy update failed'));
  }
}

async function deliverAll(original: MessageRow, source: { name: string; serverName: string }, publisherId: string, log: FastifyBaseLogger) {
  const follows = await prisma.channelFollow.findMany({
    where: { sourceChannelId: original.channelId },
    select: { targetChannel: { select: targetSelect } },
    orderBy: { createdAt: 'asc' },
  });
  const webhookName = `${source.serverName} #${source.name}`;
  const content = await plainMentions(original.content);
  for (const { targetChannel } of follows) {
    await deliver(original, webhookName, content, targetChannel, publisherId, log).catch((err: unknown) =>
      log.error({ err, messageId: original.id, channelId: targetChannel.id }, 'publishing to a follower failed'),
    );
  }
}

export async function announcementRoutes(app: FastifyInstance) {
  app.post(
    '/api/channels/:channelId/messages/:messageId/crosspost',
    { config: perUserLimit(10, '1 minute') },
    async (request): Promise<MessageResponse> => {
      const user = await requireUser(request);
      const { channelId, messageId } = parse(messageParams, request.params);
      const channel = await loadChannelAccess(channelId, user.id);
      if (channel.type !== 'ANNOUNCEMENT' || !channel.serverId) throw notAnnouncement('Yalnızca duyuru kanalındaki mesajlar yayınlanabilir.');
      const original = await loadMessage(channelId, messageId);
      // Moderators publish anyone's message; writers their own.
      assertCanWrite(channel, original.authorId === user.id ? Permission.SEND_MESSAGES : Permission.MANAGE_MESSAGES, NO_PUBLISH);
      if (original.poll || original.forward) throw new ApiError(400, 'VALIDATION', 'Anketler ve iletilen mesajlar yayınlanamaz.');
      if (original.publishedAt) throw new ApiError(409, 'CONFLICT', 'Bu mesaj zaten yayınlandı.');
      const key = `sisoda-rl-crosspost:${channelId}`;
      if (await overLimit(key, PUBLISHES_PER_HOUR, 60 * 60_000)) {
        throw rateLimited(await secondsLeft(key), 'Bu kanaldan çok sık yayın yapıldı. Biraz sonra tekrar dene.');
      }
      const { count } = await prisma.message.updateMany({ where: { id: messageId, publishedAt: null }, data: { publishedAt: new Date() } });
      if (count === 0) throw new ApiError(409, 'CONFLICT', 'Bu mesaj zaten yayınlandı.');
      const row = await loadMessage(channelId, messageId);
      const [message] = await toMessages([row], user.id);
      if (!message) throw new Error('message serialization failed');
      await emitMessage('message:updated', channel, message);
      const source = await prisma.channel.findUniqueOrThrow({ where: { id: channelId }, select: { name: true, server: { select: { name: true } } } });
      await audit(channel.serverId, user.id, 'MESSAGE_PUBLISH', messageId, { channelId, channelName: source.name });
      // Copies go out after the response; each follower gets its own message:created.
      deliverAll(row, { name: source.name, serverName: source.server?.name ?? '' }, user.id, request.log).catch((err: unknown) =>
        request.log.error({ err, messageId }, 'publishing failed'),
      );
      return { message };
    },
  );

  // Followers of an announcement channel, as a server count only: the source doesn't learn who follows.
  app.get('/api/channels/:channelId/followers', async (request): Promise<FollowerCountResponse> => {
    const user = await requireUser(request);
    const { channelId } = parse(channelParams, request.params);
    const channel = await loadChannelAccess(channelId, user.id);
    if (channel.type !== 'ANNOUNCEMENT') throw notAnnouncement('Bu bir duyuru kanalı değil.');
    requirePermission(channel.permissions, Permission.MANAGE_CHANNELS, 'Bu kanalı yönetme iznin yok.');
    const rows = await prisma.channelFollow.findMany({
      where: { sourceChannelId: channelId },
      select: { targetChannel: { select: { serverId: true } } },
    });
    return { servers: new Set(rows.map((r) => r.targetChannel.serverId)).size };
  });

  app.post(
    '/api/channels/:channelId/followers',
    { config: perUserLimit(10, '1 minute') },
    async (request, reply): Promise<ChannelFollowResponse> => {
      const user = await requireUser(request);
      const { channelId } = parse(channelParams, request.params);
      // A channel the user can't see is a 404 here, like everywhere else.
      const source = await loadChannelAccess(channelId, user.id);
      if (source.type !== 'ANNOUNCEMENT') throw notAnnouncement('Yalnızca duyuru kanalları takip edilebilir.');
      const { channelId: targetId } = parse(followChannelSchema, request.body);
      const target = await followTarget(targetId, user.id);
      const row = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM channels WHERE id = ${targetId}::uuid FOR UPDATE`;
        if (await tx.channelFollow.findUnique({ where: { sourceChannelId_targetChannelId: { sourceChannelId: channelId, targetChannelId: targetId } } })) {
          throw new ApiError(409, 'CONFLICT', 'Bu kanal bu duyuru kanalını zaten takip ediyor.');
        }
        if ((await tx.channelFollow.count({ where: { targetChannelId: targetId } })) >= FOLLOWS_PER_CHANNEL) {
          throw new ApiError(409, 'CONFLICT', `Bir kanal en fazla ${FOLLOWS_PER_CHANNEL} duyuru kanalını takip edebilir.`);
        }
        return tx.channelFollow.create({
          data: { sourceChannelId: channelId, targetChannelId: targetId, createdById: user.id },
          include: followInclude,
        });
      });
      const follow = toFollowInfo(row);
      await audit(target.serverId, user.id, 'CHANNEL_FOLLOW', row.id, {
        channelId: targetId,
        name: `${follow.source.serverName} #${follow.source.channelName}`,
      });
      reply.status(201);
      return { follow };
    },
  );

  app.get('/api/channels/:channelId/follows', async (request): Promise<ChannelFollowsResponse> => {
    const user = await requireUser(request);
    const { channelId } = parse(channelParams, request.params);
    await followTarget(channelId, user.id);
    const rows = await prisma.channelFollow.findMany({ where: { targetChannelId: channelId }, include: followInclude, orderBy: { createdAt: 'asc' } });
    return { follows: rows.map(toFollowInfo) };
  });

  app.delete('/api/channel-follows/:followId', async (request, reply) => {
    const user = await requireUser(request);
    const { followId } = parse(followParams, request.params);
    const row = await prisma.channelFollow.findUnique({ where: { id: followId }, include: followInclude });
    if (!row) throw new ApiError(404, 'NOT_FOUND', 'Takip bulunamadı.');
    const target = await followTarget(row.targetChannelId, user.id);
    await prisma.channelFollow.delete({ where: { id: followId } });
    const { source } = toFollowInfo(row);
    await audit(target.serverId, user.id, 'CHANNEL_UNFOLLOW', followId, {
      channelId: row.targetChannelId,
      name: `${source.serverName} #${source.channelName}`,
    });
    return reply.status(204).send();
  });
}
