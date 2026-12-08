import { randomInt } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  JOIN_MESSAGE_VARIANTS,
  Permission,
  RAID_JOIN_COUNT,
  RAID_WINDOW_MINUTES,
  sendInviteSchema,
  type InvitePreviewResponse,
  type ServerResponse,
} from '@sisoda/shared';
import { ACCESS_COOKIE, ipKey, perUserLimit, requireUser } from '../auth.ts';
import { channelRooms, loadChannelAccess } from '../channels.ts';
import { generateCode } from '../codes.ts';
import { prisma } from '../db.ts';
import type { Server } from '../generated/prisma/client.ts';
import { env } from '../env.ts';
import { ApiError, parse } from '../errors.ts';
import { can, getAuthz, invalidateAuthz, permissionsIn, requireMember, requirePermission } from '../permissions.ts';
import { presenceOf } from '../presence.ts';
import { io, serverRoom, userRoom } from '../realtime.ts';
import { emitDmUpserted, openDirectDm } from '../social.ts';
import { audit } from '../audit.ts';
import { countStat } from '../stats.ts';
import { createMessage, messageInclude, toMessages } from './messages.ts';
import { LAYOUT_TYPES, loadMemberInfos, requireChannelPermission, toInviteChannel, toServerSummary } from './servers.ts';

export const MAX_JOINED_SERVERS = 100;

// Codes are short, so lookups are rate limited per IP to slow down guessing.
const codeRateLimit = { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: ipKey } };
// Invite cards look codes up for every viewer of a message, so previews get their own, larger budget.
const previewRateLimit = { rateLimit: { max: 120, timeWindow: '1 minute', keyGenerator: ipKey } };

const codeParams = z.object({ code: z.string().trim().toLowerCase().min(1).max(64) });

const serverParams = z.object({ serverId: z.uuid({ error: 'Geçersiz kimlik.' }) });

const invalidInvite = () => new ApiError(404, 'NOT_FOUND', 'Davet linki geçersiz veya süresi dolmuş.');

const invitesPaused = (server: Pick<Server, 'invitesPausedUntil'>) => !!server.invitesPausedUntil && server.invitesPausedUntil > new Date();

// Invite links and the discovery "Katıl" button stop working while a moderator paused invites.
export function assertInvitesOpen(server: Pick<Server, 'invitesPausedUntil'>) {
  if (invitesPaused(server)) throw new ApiError(403, 'FORBIDDEN', 'Bu sunucu şu an yeni üye kabul etmiyor.');
}

// "X katıldı" in the system channel. It goes to that channel's viewers directly: the joiner may not
// be allowed to write there, and it pings nobody.
export async function postJoinMessage(serverId: string, userId: string) {
  const server = await prisma.server.findUnique({
    where: { id: serverId },
    select: { joinMessages: true, systemChannelId: true, systemChannel: { select: { archivedAt: true } } },
  });
  if (!server?.joinMessages || !server.systemChannelId || server.systemChannel?.archivedAt) return;
  const row = await prisma.message.create({
    data: { channelId: server.systemChannelId, authorId: userId, content: '', systemType: 'MEMBER_JOIN', systemVariant: randomInt(JOIN_MESSAGE_VARIANTS) },
    include: messageInclude,
  });
  const [message] = await toMessages([row], null);
  if (!message) return;
  io.to(await channelRooms({ id: server.systemChannelId, serverId, recipientIds: [] })).emit('message:created', { serverId, message });
}

// Many joins in a short time raise one alert an hour to the members who can pause invites.
async function checkRaid(serverId: string) {
  const server = await prisma.server.findUniqueOrThrow({ where: { id: serverId }, select: { raidDetectedAt: true } });
  if (server.raidDetectedAt && server.raidDetectedAt.getTime() > Date.now() - 60 * 60_000) return;
  const joins = await prisma.serverMember.count({
    where: { serverId, joinedAt: { gte: new Date(Date.now() - RAID_WINDOW_MINUTES * 60_000) }, user: { isBot: false } },
  });
  if (joins < RAID_JOIN_COUNT) return;
  const detectedAt = new Date();
  // Claimed with the old value, so two joins at once raise it once.
  const { count } = await prisma.server.updateMany({ where: { id: serverId, raidDetectedAt: server.raidDetectedAt }, data: { raidDetectedAt: detectedAt } });
  const authz = count ? await getAuthz(serverId) : null;
  for (const memberId of authz?.members.keys() ?? []) {
    if (can(permissionsIn(authz!, memberId), Permission.MANAGE_SERVER)) {
      io.to(userRoom(memberId)).emit('server:raid', { serverId, joins, detectedAt: detectedAt.toISOString() });
    }
  }
}

// After a new membership row: the joiner's tabs enter the server room and everyone hears about it.
// With rules, the join message waits until the member accepts them.
export async function announceJoin(server: Server, userId: string) {
  invalidateAuthz(server.id);
  io.in(userRoom(userId)).socketsJoin(serverRoom(server.id));
  io.to(userRoom(userId)).emit('server:joined', { server: toServerSummary(server) });
  const [member] = await loadMemberInfos(server.id, { userIds: [userId], withJoinedVia: false });
  if (member) io.to(serverRoom(server.id)).emit('member:joined', { serverId: server.id, member });
  if (member?.user.bot) return;
  await countStat(server.id, 'joins');
  await checkRaid(server.id);
  if (!server.rulesText) await postJoinMessage(server.id, userId);
}

export async function inviteRoutes(app: FastifyInstance) {
  // Signed-out visitors may look too, so the invite link can show what it leads to before they sign in.
  app.get('/api/invites/:code', { config: previewRateLimit }, async (request): Promise<InvitePreviewResponse> => {
    const signedIn = request.cookies[ACCESS_COOKIE] !== undefined || request.headers.authorization !== undefined;
    const user = signedIn ? await requireUser(request) : null;
    const { code } = parse(codeParams, request.params);
    const invite = await prisma.invite.findUnique({
      where: { code },
      include: { server: true, channel: { select: { id: true, name: true, type: true } } },
    });
    const usable =
      invite &&
      invite.retiredAt === null &&
      (invite.expiresAt === null || invite.expiresAt > new Date()) &&
      (invite.maxUses === null || invite.uses < invite.maxUses);
    if (!usable) throw invalidInvite();

    const [members, membership] = await Promise.all([
      prisma.serverMember.findMany({ where: { serverId: invite.serverId }, select: { user: { select: { id: true, status: true } } } }),
      user && prisma.serverMember.findUnique({ where: { serverId_userId: { serverId: invite.serverId, userId: user.id } } }),
    ]);
    const presence = await presenceOf(members.map((m) => m.user));
    const onlineCount = [...presence.values()].filter((p) => p !== 'OFFLINE').length;
    return {
      invite: {
        code: invite.code,
        server: { ...toServerSummary(invite.server), memberCount: members.length, onlineCount },
        channel: toInviteChannel(invite.channel),
        expiresAt: invite.expiresAt?.toISOString() ?? null,
        alreadyMember: !!membership,
        invitesPaused: invitesPaused(invite.server),
      },
    };
  });

  app.post('/api/invites/:code/accept', { config: codeRateLimit }, async (request): Promise<ServerResponse> => {
    const user = await requireUser(request);
    const { code } = parse(codeParams, request.params);

    const { serverId, joined } = await prisma.$transaction(async (tx) => {
      const invite = await tx.invite.findUnique({
        where: { code },
        select: { id: true, serverId: true, retiredAt: true, server: { select: { invitesPausedUntil: true } } },
      });
      if (!invite || invite.retiredAt) throw invalidInvite();
      const member = await tx.serverMember.findUnique({ where: { serverId_userId: { serverId: invite.serverId, userId: user.id } } });
      if (!member) assertInvitesOpen(invite.server);
      const ban = await tx.ban.findUnique({ where: { serverId_userId: { serverId: invite.serverId, userId: user.id } } });
      if (ban) throw new ApiError(403, 'FORBIDDEN', 'Bu sunucudan yasaklandın.');
      // Inserting first makes a concurrent second accept by the same user wait on the primary key
      // and then see "already a member" instead of consuming another use.
      const { count } = await tx.serverMember.createMany({
        data: { serverId: invite.serverId, userId: user.id, inviteId: invite.id },
        skipDuplicates: true,
      });
      if (count === 0) return { serverId: invite.serverId, joined: false };

      if ((await tx.serverMember.count({ where: { userId: user.id } })) > MAX_JOINED_SERVERS) {
        throw new ApiError(409, 'CONFLICT', `En fazla ${MAX_JOINED_SERVERS} sunucuya katılabilirsin.`);
      }
      const consumed = await tx.$executeRaw`
        UPDATE invites SET uses = uses + 1
        WHERE code = ${code} AND retired_at IS NULL
          AND (expires_at IS NULL OR expires_at > now() AT TIME ZONE 'UTC')
          AND (max_uses IS NULL OR uses < max_uses)`;
      if (consumed === 0) throw invalidInvite();
      return { serverId: invite.serverId, joined: true };
    });

    const server = await prisma.server.findUniqueOrThrow({ where: { id: serverId } });
    if (joined) await announceJoin(server, user.id);
    return { server: toServerSummary(server) };
  });

  // Posts a link to the sender's own non-expiring, unlimited invite for that channel into their DM with a friend.
  app.post(
    '/api/servers/:serverId/invites/send',
    { config: perUserLimit(20, '10 minutes') },
    async (request, reply) => {
      const user = await requireUser(request);
      const { serverId } = parse(serverParams, request.params);
      const { userId: friendId, channelId: landingId = null } = parse(sendInviteSchema, request.body);
      const { authz, permissions } = await requireMember(serverId, user.id);
      requirePermission(permissions, Permission.CREATE_INVITE, 'Davet oluşturma iznin yok.');
      if (landingId) {
        const landing = await prisma.channel.findFirst({ where: { id: landingId, serverId, type: { in: LAYOUT_TYPES } }, select: { id: true } });
        if (!landing) throw new ApiError(404, 'NOT_FOUND', 'Kanal bulunamadı.');
        await requireChannelPermission(serverId, landing.id, user.id, Permission.CREATE_INVITE);
      }
      // A channel invite also calls in members, as Discord's does; a server invite has nothing to offer them.
      if (!landingId && authz.members.has(friendId)) throw new ApiError(409, 'CONFLICT', 'Bu kişi zaten sunucuda.');

      const dm = await openDirectDm(user.id, friendId);
      if (!dm) throw new ApiError(400, 'VALIDATION', 'Yalnızca arkadaşlarınla özel mesajlaşabilirsin.');
      if (!(await prisma.user.findUniqueOrThrow({ where: { id: friendId }, select: { allowServerInvites: true } })).allowServerInvites) {
        throw new ApiError(403, 'FORBIDDEN', 'Bu kişi sunucu davetlerini kapattı.');
      }
      const { channelId, created } = dm;
      if (created) await emitDmUpserted(channelId);

      let invite = await prisma.invite.findFirst({
        where: { serverId, channelId: landingId, createdById: user.id, expiresAt: null, maxUses: null, vanity: false },
        orderBy: { createdAt: 'asc' },
        select: { code: true },
      });
      if (!invite) {
        const row = await prisma.invite.create({ data: { code: generateCode(8), serverId, channelId: landingId, createdById: user.id } });
        await audit(serverId, user.id, 'INVITE_CREATE', row.id, { code: row.code, maxUses: null, expiresAt: null });
        invite = row;
      }
      const channel = await loadChannelAccess(channelId, user.id);
      await createMessage(channel, user.id, { content: `${env.PUBLIC_URL}/invite/${invite.code}`, attachmentIds: [] }, request.log);
      return reply.status(204).send();
    },
  );
}
