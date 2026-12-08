import argon2 from 'argon2';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  auditActions,
  banAppealSchema,
  banSchema,
  pruneSchema,
  reportCategories,
  resolveAppealSchema,
  serverSafetySchema,
  type BanAppeal,
  type BanAppealsResponse,
  type MyBansResponse,
  type PruneResponse,
  createReportSchema,
  kickSchema,
  Permission,
  timeoutSchema,
  transferOwnershipSchema,
  updateReportSchema,
  type AuditAction,
  type AuditLogResponse,
  type BansResponse,
  type Report,
  type ReportsResponse,
} from '@sisoda/shared';
import { perUserLimit, publicUserSelect, requireAdmin, requireUser, toPublicUser, userRateLimitKey } from '../auth.ts';
import { audit, auditReason } from '../audit.ts';
import { channelRooms, loadChannelAccess } from '../channels.ts';
import { prisma } from '../db.ts';
import { ApiError, parse } from '../errors.ts';
import { embedImageKeys } from '../embeds.ts';
import { deleteFiles } from '../files.ts';
import { mailEnabled, sendReportMail } from '../mail.ts';
import type { Prisma } from '../generated/prisma/client.ts';
import {
  assertCanActOn,
  can,
  getAuthz,
  highestPosition,
  invalidateAuthz,
  isAdministrator,
  permissionsIn,
  requireMember,
  requirePermission,
  type ServerAuthz,
} from '../permissions.ts';
import { pushRemoved } from '../push.ts';
import { emitToBots, io, serverRoom, userRoom } from '../realtime.ts';
import { refreshVoicePermissions } from '../voice.ts';
import { messageInclude, toMessages } from './messages.ts';
import { emitMemberUpdated, removeMember, toServerSummary } from './servers.ts';
import { postJoinMessage } from './invites.ts';

const AUDIT_PAGE_SIZE = 50;

const id = z.uuid({ error: 'Geçersiz kimlik.' });
const serverParams = z.object({ serverId: id });
const memberParams = z.object({ serverId: id, userId: id });
const auditQuery = z.object({ before: z.uuid().optional(), actorId: z.uuid().optional(), action: z.enum(auditActions).optional() });
const reportsQuery = z.object({ status: z.enum(['OPEN', 'RESOLVED', 'DISMISSED']).optional() });
const adminReportsQuery = reportsQuery.extend({ category: z.enum(reportCategories).optional() });
const appealsQuery = z.object({ status: z.enum(['OPEN', 'ACCEPTED', 'REJECTED']).optional() });
const appealParams = z.object({ serverId: id, appealId: id });
const pruneQuery = z.object({ days: z.coerce.number().pipe(pruneSchema.shape.days) });
const ACCEPTED_LISTED_MS = 30 * 24 * 60 * 60 * 1000;
const PRUNE_BATCH = 1000;

const appealInclude = {
  user: { select: publicUserSelect },
  resolvedBy: { select: publicUserSelect },
} satisfies Prisma.BanAppealInclude;

function toAppeal(row: Prisma.BanAppealGetPayload<{ include: typeof appealInclude }>, banReason: string | null): BanAppeal {
  return {
    id: row.id,
    serverId: row.serverId,
    user: toPublicUser(row.user),
    text: row.text,
    status: row.status,
    response: row.response,
    resolvedBy: row.resolvedBy && toPublicUser(row.resolvedBy),
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    banReason,
  };
}

// Members a prune would remove: no role, joined at least `days` ago and silent in the server since.
// The owner and bots are never pruned.
async function pruneCandidates(serverId: string, ownerId: string, days: number) {
  const cutoff = new Date(Date.now() - days * 86_400_000);
  const rows = await prisma.$queryRaw<{ user_id: string }[]>`
    SELECT sm.user_id FROM server_members sm
    JOIN users u ON u.id = sm.user_id
    WHERE sm.server_id = ${serverId}::uuid
      AND sm.user_id <> ${ownerId}::uuid
      AND sm.joined_at < (${cutoff.toISOString()}::timestamptz AT TIME ZONE 'UTC')
      AND NOT u.is_bot
      AND NOT EXISTS (SELECT 1 FROM member_roles mr WHERE mr.server_id = sm.server_id AND mr.user_id = sm.user_id)
      AND NOT EXISTS (
        SELECT 1 FROM messages m JOIN channels c ON c.id = m.channel_id
        WHERE c.server_id = sm.server_id AND m.author_id = sm.user_id AND m.created_at >= (${cutoff.toISOString()}::timestamptz AT TIME ZONE 'UTC')
      )
    LIMIT ${PRUNE_BATCH}`;
  return rows.map((r) => r.user_id);
}

async function unbanMember(serverId: string, actorId: string, userId: string, details: Prisma.InputJsonObject | null) {
  const { count } = await prisma.ban.deleteMany({ where: { serverId, userId } });
  if (count === 0) return false;
  await audit(serverId, actorId, 'MEMBER_UNBAN', userId, details);
  const unbanned = await prisma.user.findUnique({ where: { id: userId }, select: publicUserSelect });
  if (unbanned) await emitToBots(serverId, Permission.BAN_MEMBERS, 'ban:removed', { serverId, user: toPublicUser(unbanned) });
  return true;
}

async function requireServerPermission(serverId: string, userId: string, bit: bigint, message: string) {
  const { authz, permissions } = await requireMember(serverId, userId);
  requirePermission(permissions, bit, message);
  return authz;
}

const canHandleReports = (authz: ServerAuthz, userId: string) => {
  const perms = permissionsIn(authz, userId);
  return can(perms, Permission.MANAGE_MESSAGES) || can(perms, Permission.KICK_MEMBERS);
};

const reportInclude = {
  reporter: { select: publicUserSelect },
  targetUser: { select: publicUserSelect },
  resolvedBy: { select: publicUserSelect },
} satisfies Prisma.ReportInclude;

// Server reports show the message (and its snapshot) only to viewers who can see its channel; once
// the message is gone that can't be checked, so only owner and administrators keep the snapshot.
// viewerId null: the instance admin queue, which holds DM and server-less reports.
async function toReports(rows: Prisma.ReportGetPayload<{ include: typeof reportInclude }>[], viewerId: string | null): Promise<Report[]> {
  const messageIds = rows.flatMap((r) => (r.messageId ? [r.messageId] : []));
  const messages = await prisma.message.findMany({ where: { id: { in: messageIds } }, include: messageInclude });
  const messageById = new Map(messages.map((m) => [m.id, m]));
  const viewById = new Map((await toMessages(messages, viewerId)).map((m) => [m.id, m]));
  const serverIds = [...new Set(rows.flatMap((r) => (r.serverId ? [r.serverId] : [])))];
  const authzById = new Map(await Promise.all(serverIds.map(async (sid) => [sid, await getAuthz(sid)] as const)));
  const canSeeContent = (r: (typeof rows)[number]) => {
    if (!r.serverId || viewerId === null) return true;
    const authz = authzById.get(r.serverId);
    if (!authz) return false;
    const message = r.messageId ? messageById.get(r.messageId) : undefined;
    if (message) return can(permissionsIn(authz, viewerId, message.channelId), Permission.VIEW_CHANNEL);
    return isAdministrator(authz, viewerId);
  };
  return rows.map((r) => {
    const visible = canSeeContent(r);
    const message = visible && r.messageId ? messageById.get(r.messageId) : undefined;
    return {
      id: r.id,
      reporter: r.reporter && toPublicUser(r.reporter),
      serverId: r.serverId,
      targetUser: r.targetUser && toPublicUser(r.targetUser),
      message: message ? (viewById.get(message.id) ?? null) : null,
      messageContent: visible ? r.messageContent : null,
      reason: r.reason,
      category: r.category,
      status: r.status,
      resolvedBy: r.resolvedBy && toPublicUser(r.resolvedBy),
      resolvedAt: r.resolvedAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
    };
  });
}

// null lifts the timeout. The caller checks who may be timed out and writes the audit entry.
export async function timeoutMember(serverId: string, userId: string, timeoutUntil: Date | null, log: FastifyBaseLogger) {
  await prisma.serverMember.update({ where: { serverId_userId: { serverId, userId } }, data: { timeoutUntil } });
  invalidateAuthz(serverId);
  await emitMemberUpdated(serverId, userId);
  await refreshVoicePermissions(serverId, userId, log);
}

export async function moderationRoutes(app: FastifyInstance) {
  app.delete('/api/servers/:serverId/members/:userId', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId, userId } = parse(memberParams, request.params);
    const authz = await requireServerPermission(serverId, user.id, Permission.KICK_MEMBERS, 'Üye atma iznin yok.');
    if (!authz.members.has(userId)) throw new ApiError(404, 'NOT_FOUND', 'Üye bulunamadı.');
    assertCanActOn(authz, user.id, userId);
    const { reason } = parse(kickSchema, request.body ?? {});
    const target = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { username: true } });
    await removeMember(serverId, userId, request.log);
    await audit(serverId, user.id, 'MEMBER_KICK', userId, { username: target.username, reason: reason ?? null });
    return reply.status(204).send();
  });

  app.get('/api/servers/:serverId/bans', async (request): Promise<BansResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireServerPermission(serverId, user.id, Permission.BAN_MEMBERS, 'Yasaklama iznin yok.');
    const bans = await prisma.ban.findMany({
      where: { serverId },
      include: { user: { select: publicUserSelect }, bannedBy: { select: publicUserSelect } },
      orderBy: { createdAt: 'desc' },
    });
    return {
      bans: bans.map((b) => ({
        user: toPublicUser(b.user),
        reason: b.reason,
        bannedBy: b.bannedBy && toPublicUser(b.bannedBy),
        createdAt: b.createdAt.toISOString(),
      })),
    };
  });

  app.put('/api/servers/:serverId/bans/:userId', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId, userId } = parse(memberParams, request.params);
    const authz = await requireServerPermission(serverId, user.id, Permission.BAN_MEMBERS, 'Yasaklama iznin yok.');
    // Non-members can be banned too (pre-emptively); members only below the actor.
    if (authz.members.has(userId) || userId === authz.ownerId || userId === user.id) assertCanActOn(authz, user.id, userId);
    const target = await prisma.user.findUnique({ where: { id: userId }, select: publicUserSelect });
    if (!target) throw new ApiError(404, 'NOT_FOUND', 'Kullanıcı bulunamadı.');
    const input = parse(banSchema, request.body ?? {});
    const { deleteMessagesHours } = input;
    const reason = input.reason ?? auditReason.getStore() ?? undefined;

    await prisma.ban.upsert({
      where: { serverId_userId: { serverId, userId } },
      create: { serverId, userId, bannedById: user.id, reason: reason ?? null },
      update: { bannedById: user.id, reason: reason ?? null },
    });
    // A new ban can be appealed again; an appeal still waiting stays.
    await prisma.banAppeal.deleteMany({ where: { serverId, userId, status: { not: 'OPEN' } } });
    if (authz.members.has(userId)) await removeMember(serverId, userId, request.log);
    // A webhook keeps posting without its creator, which would let a banned user around the ban.
    const { count: deletedWebhooks } = await prisma.webhook.deleteMany({ where: { serverId, createdById: userId } });

    let deletedMessages = 0;
    if (deleteMessagesHours > 0) {
      const since = new Date(Date.now() - deleteMessagesHours * 3_600_000);
      const messages = await prisma.message.findMany({
        where: { authorId: userId, createdAt: { gte: since }, channel: { serverId } },
        select: { id: true, channelId: true, richEmbeds: true, attachments: { select: { key: true } } },
      });
      await prisma.message.deleteMany({ where: { id: { in: messages.map((m) => m.id) } } });
      deletedMessages = messages.length;
      const roomsByChannel = new Map<string, string[]>();
      for (const m of messages) {
        if (!roomsByChannel.has(m.channelId)) {
          roomsByChannel.set(m.channelId, await channelRooms({ id: m.channelId, serverId, recipientIds: [] }));
        }
        io.to(roomsByChannel.get(m.channelId) ?? []).emit('message:deleted', { serverId, channelId: m.channelId, messageId: m.id });
      }
      for (const channelId of roomsByChannel.keys()) {
        const ids = messages.filter((m) => m.channelId === channelId).map((m) => m.id);
        await pushRemoved(channelId, ids, request.log);
      }
      await deleteFiles(
        messages.flatMap((m) => [...m.attachments.map((a) => a.key), ...embedImageKeys(m.richEmbeds)]),
        request.log,
      );
    }
    await audit(serverId, user.id, 'MEMBER_BAN', userId, {
      username: target.username,
      reason: reason ?? null,
      deleteMessagesHours,
      deletedMessages,
      deletedWebhooks,
    });
    await emitToBots(serverId, Permission.BAN_MEMBERS, 'ban:added', { serverId, user: toPublicUser(target), reason: reason ?? null });
    return reply.status(204).send();
  });

  app.delete('/api/servers/:serverId/bans/:userId', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId, userId } = parse(memberParams, request.params);
    await requireServerPermission(serverId, user.id, Permission.BAN_MEMBERS, 'Yasaklama iznin yok.');
    if (!(await unbanMember(serverId, user.id, userId, null))) throw new ApiError(404, 'NOT_FOUND', 'Bu kişi yasaklı değil.');
    return reply.status(204).send();
  });

  app.put('/api/servers/:serverId/members/:userId/timeout', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId, userId } = parse(memberParams, request.params);
    const authz = await requireServerPermission(serverId, user.id, Permission.MODERATE_MEMBERS, 'Zaman aşımı verme iznin yok.');
    if (!authz.members.has(userId)) throw new ApiError(404, 'NOT_FOUND', 'Üye bulunamadı.');
    assertCanActOn(authz, user.id, userId);
    const { minutes, reason } = parse(timeoutSchema, request.body);
    if (minutes !== null && isAdministrator(authz, userId)) {
      throw new ApiError(400, 'VALIDATION', 'Yöneticilere zaman aşımı verilemez.');
    }
    const timeoutUntil = minutes === null ? null : new Date(Date.now() + minutes * 60_000);
    await timeoutMember(serverId, userId, timeoutUntil, request.log);
    await audit(serverId, user.id, 'MEMBER_TIMEOUT', userId, {
      minutes,
      until: timeoutUntil?.toISOString() ?? null,
      reason: reason ?? null,
    });
    return reply.status(204).send();
  });

  app.put('/api/servers/:serverId/owner', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const { authz } = await requireMember(serverId, user.id);
    if (authz.ownerId !== user.id) throw new ApiError(403, 'FORBIDDEN', 'Sunucuyu yalnızca sahibi devredebilir.');
    const { userId, password } = parse(transferOwnershipSchema, request.body);
    if (!(await argon2.verify(user.passwordHash, password))) {
      throw new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { password: 'Şifre hatalı.' });
    }
    if (userId === user.id) throw new ApiError(400, 'VALIDATION', 'Sunucu zaten senin.');
    if (!authz.members.has(userId)) throw new ApiError(404, 'NOT_FOUND', 'Üye bulunamadı.');
    // Deleting a bot would take the servers it owns with it.
    const target = await prisma.user.findUnique({ where: { id: userId }, select: { isBot: true } });
    if (target?.isBot) throw new ApiError(400, 'VALIDATION', 'Sunucu bir bota devredilemez.');
    const server = await prisma.server.update({ where: { id: serverId }, data: { ownerId: userId } });
    invalidateAuthz(serverId);
    await audit(serverId, user.id, 'OWNERSHIP_TRANSFER', userId, { from: user.id, to: userId });
    io.to(serverRoom(serverId)).emit('server:updated', { server: toServerSummary(server) });
    io.to(serverRoom(serverId)).emit('server:permissions', { serverId });
    return reply.status(204).send();
  });

  app.post('/api/servers/:serverId/accept-rules', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const { authz } = await requireMember(serverId, user.id);
    const { count } = await prisma.serverMember.updateMany({ where: { serverId, userId: user.id, rulesAcceptedAt: null }, data: { rulesAcceptedAt: new Date() } });
    invalidateAuthz(serverId);
    if (count && authz.rulesText && !user.isBot) await postJoinMessage(serverId, user.id);
    return reply.status(204).send();
  });

  app.get('/api/servers/:serverId/audit-log', async (request): Promise<AuditLogResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireServerPermission(serverId, user.id, Permission.VIEW_AUDIT_LOG, 'Denetim kaydını görme iznin yok.');
    const { before, actorId, action } = parse(auditQuery, request.query);
    const rows = await prisma.auditLogEntry.findMany({
      where: { serverId, actorId, action, ...(before && { id: { lt: before } }) },
      include: { actor: { select: publicUserSelect } },
      orderBy: { id: 'desc' },
      take: AUDIT_PAGE_SIZE + 1,
    });
    return {
      entries: rows.slice(0, AUDIT_PAGE_SIZE).map((r) => ({
        id: r.id,
        action: r.action as AuditAction,
        actor: r.actor && toPublicUser(r.actor),
        targetId: r.targetId,
        details: r.details as Record<string, unknown> | null,
        createdAt: r.createdAt.toISOString(),
      })),
      hasMore: rows.length > AUDIT_PAGE_SIZE,
    };
  });

  // Server messages and member reports go to that server's moderators; DMs, reports without a
  // server and every child-safety report go to the instance admins.
  app.post(
    '/api/reports',
    { config: { rateLimit: { max: 10, timeWindow: '1 hour', keyGenerator: userRateLimitKey } } },
    async (request, reply) => {
      const user = await requireUser(request);
      const input = parse(createReportSchema, request.body);
      const childSafety = input.category === 'CHILD_SAFETY';
      let data: Prisma.ReportUncheckedCreateInput;
      if (input.messageId) {
        const message = await prisma.message.findUnique({
          where: { id: input.messageId },
          select: { channelId: true, authorId: true, content: true },
        });
        if (!message) throw new ApiError(404, 'NOT_FOUND', 'Mesaj bulunamadı.');
        // A message the reporter can't see doesn't exist for them.
        const channel = await loadChannelAccess(message.channelId, user.id).catch((err: unknown) => {
          throw err instanceof ApiError ? new ApiError(404, 'NOT_FOUND', 'Mesaj bulunamadı.') : err;
        });
        if (message.authorId === user.id) throw new ApiError(400, 'VALIDATION', 'Kendi mesajını şikayet edemezsin.');
        data = {
          reporterId: user.id,
          serverId: childSafety ? null : channel.serverId,
          messageId: input.messageId,
          targetUserId: message.authorId,
          messageContent: message.content,
          reason: input.reason,
        };
      } else {
        const targetId = input.userId as string;
        if (targetId === user.id) throw new ApiError(400, 'VALIDATION', 'Kendini şikayet edemezsin.');
        const target = await prisma.user.findUnique({ where: { id: targetId }, select: { id: true } });
        if (!target) throw new ApiError(404, 'NOT_FOUND', 'Kullanıcı bulunamadı.');
        if (input.serverId) await requireMember(input.serverId, user.id);
        data = { reporterId: user.id, serverId: childSafety ? null : (input.serverId ?? null), targetUserId: targetId, reason: input.reason };
      }
      const report = await prisma.report.create({ data: { ...data, category: input.category }, include: reportInclude });
      // Admins hear about every report, not only their own queue's, so none waits past 24 hours.
      if (mailEnabled) {
        const admins = await prisma.user.findMany({ where: { isAdmin: true, deactivatedAt: null }, select: { email: true, username: true } });
        for (const admin of admins) {
          sendReportMail(admin.email, admin.username, childSafety).catch((err: unknown) =>
            request.log.error({ err, reportId: report.id }, 'report mail failed'),
          );
        }
      }
      reply.status(201);
      return { report: (await toReports([report], user.id))[0] };
    },
  );

  app.get('/api/servers/:serverId/reports', async (request): Promise<ReportsResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const { authz } = await requireMember(serverId, user.id);
    if (!canHandleReports(authz, user.id)) throw new ApiError(403, 'FORBIDDEN', 'Şikayetleri görme iznin yok.');
    const { status } = parse(reportsQuery, request.query);
    const rows = await prisma.report.findMany({
      where: { serverId, ...(status && { status }) },
      include: reportInclude,
      orderBy: { id: 'desc' },
      take: 200,
    });
    return { reports: await toReports(rows, user.id) };
  });

  app.get('/api/admin/reports', async (request): Promise<ReportsResponse> => {
    await requireAdmin(request);
    const { status, category } = parse(adminReportsQuery, request.query);
    const rows = await prisma.report.findMany({
      where: { serverId: null, ...(status && { status }), ...(category && { category }) },
      include: reportInclude,
      // Enum order puts CHILD_SAFETY after GENERAL, so descending lists child-safety reports first.
      orderBy: [{ category: 'desc' }, { id: 'desc' }],
      take: 200,
    });
    return { reports: await toReports(rows, null) };
  });

  app.patch('/api/reports/:reportId', async (request) => {
    const user = await requireUser(request);
    const { reportId } = parse(z.object({ reportId: id }), request.params);
    const report = await prisma.report.findUnique({ where: { id: reportId } });
    if (!report) throw new ApiError(404, 'NOT_FOUND', 'Şikayet bulunamadı.');
    if (report.serverId) {
      const { authz } = await requireMember(report.serverId, user.id).catch((err: unknown) => {
        throw err instanceof ApiError ? new ApiError(404, 'NOT_FOUND', 'Şikayet bulunamadı.') : err;
      });
      if (!canHandleReports(authz, user.id)) throw new ApiError(404, 'NOT_FOUND', 'Şikayet bulunamadı.');
    } else if (!user.isAdmin) {
      throw new ApiError(404, 'NOT_FOUND', 'Şikayet bulunamadı.');
    }
    const { status } = parse(updateReportSchema, request.body);
    const updated = await prisma.report.update({
      where: { id: reportId },
      data: { status, resolvedById: user.id, resolvedAt: new Date() },
      include: reportInclude,
    });
    if (report.serverId) await audit(report.serverId, user.id, 'REPORT_RESOLVE', reportId, { status, reason: report.reason });
    return { report: (await toReports([updated], report.serverId ? user.id : null))[0] };
  });

  // Security actions: paused invites stop new joins, paused DMs stop friend requests between members.
  app.put('/api/servers/:serverId/safety', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireServerPermission(serverId, user.id, Permission.MANAGE_SERVER, 'Sunucuyu yönetme iznin yok.');
    const input = parse(serverSafetySchema, request.body);
    const until = (hours: number | undefined) => (hours === undefined ? undefined : hours === 0 ? null : new Date(Date.now() + hours * 3_600_000));
    await prisma.server.update({
      where: { id: serverId },
      // Pausing invites is the answer to a raid alert, so it also clears the alert.
      data: {
        invitesPausedUntil: until(input.invitesPausedHours),
        dmsPausedUntil: until(input.dmsPausedHours),
        ...(input.invitesPausedHours && { raidDetectedAt: null }),
      },
    });
    await audit(serverId, user.id, 'SAFETY_UPDATE', serverId, {
      invitesPausedHours: input.invitesPausedHours ?? null,
      dmsPausedHours: input.dmsPausedHours ?? null,
    });
    io.to(serverRoom(serverId)).emit('server:permissions', { serverId });
    return reply.status(204).send();
  });

  app.delete('/api/servers/:serverId/safety/raid', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireServerPermission(serverId, user.id, Permission.MANAGE_SERVER, 'Sunucuyu yönetme iznin yok.');
    await prisma.server.update({ where: { id: serverId }, data: { raidDetectedAt: null } });
    io.to(serverRoom(serverId)).emit('server:permissions', { serverId });
    return reply.status(204).send();
  });

  app.get('/api/servers/:serverId/prune', async (request): Promise<PruneResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const authz = await requireServerPermission(serverId, user.id, Permission.KICK_MEMBERS, 'Üye atma iznin yok.');
    const { days } = parse(pruneQuery, request.query);
    return { count: (await pruneCandidates(serverId, authz.ownerId, days)).length };
  });

  app.post('/api/servers/:serverId/prune', { config: perUserLimit(5, '1 hour') }, async (request): Promise<PruneResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const authz = await requireServerPermission(serverId, user.id, Permission.KICK_MEMBERS, 'Üye atma iznin yok.');
    // Pruned members have no role, so the actor needs one of their own (or to own the server) to rank above them.
    if (highestPosition(authz, user.id) === 0) throw new ApiError(403, 'FORBIDDEN', 'Bu kişinin rolü seninkinden aşağıda değil.');
    const { days } = parse(pruneSchema, request.body);
    const userIds = await pruneCandidates(serverId, authz.ownerId, days);
    for (const userId of userIds) await removeMember(serverId, userId, request.log);
    await audit(serverId, user.id, 'MEMBER_PRUNE', null, { days, count: userIds.length });
    return { count: userIds.length };
  });

  app.get('/api/users/me/bans', async (request): Promise<MyBansResponse> => {
    const user = await requireUser(request);
    const [bans, accepted] = await Promise.all([
      prisma.ban.findMany({ where: { userId: user.id }, include: { server: true }, orderBy: { createdAt: 'desc' } }),
      prisma.banAppeal.findMany({
        where: { userId: user.id, status: 'ACCEPTED', resolvedAt: { gte: new Date(Date.now() - ACCEPTED_LISTED_MS) } },
        include: { server: true },
        orderBy: { resolvedAt: 'desc' },
      }),
    ]);
    const appeals = await prisma.banAppeal.findMany({ where: { userId: user.id, serverId: { in: bans.map((b) => b.serverId) } } });
    return {
      bans: bans.map((ban) => {
        const appeal = appeals.find((a) => a.serverId === ban.serverId);
        return {
          server: toServerSummary(ban.server),
          reason: ban.reason,
          bannedAt: ban.createdAt.toISOString(),
          appealsEnabled: ban.server.banAppeals,
          appeal: appeal
            ? {
                id: appeal.id,
                text: appeal.text,
                status: appeal.status,
                response: appeal.response,
                createdAt: appeal.createdAt.toISOString(),
                resolvedAt: appeal.resolvedAt?.toISOString() ?? null,
              }
            : null,
        };
      }),
      accepted: accepted.map((a) => ({
        id: a.id,
        response: a.response,
        resolvedAt: a.resolvedAt?.toISOString() ?? null,
        server: toServerSummary(a.server),
      })),
    };
  });

  // The appellant isn't a member any more, so this checks the ban instead of the membership.
  app.post('/api/servers/:serverId/appeal', { config: perUserLimit(5, '1 hour') }, async (request, reply) => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const ban = await prisma.ban.findUnique({
      where: { serverId_userId: { serverId, userId: user.id } },
      include: { server: { select: { banAppeals: true } } },
    });
    if (!ban) throw new ApiError(404, 'NOT_FOUND', 'Bu sunucudan yasaklı değilsin.');
    if (!ban.server.banAppeals) throw new ApiError(403, 'FORBIDDEN', 'Bu sunucu yasak itirazı kabul etmiyor.');
    const { text } = parse(banAppealSchema, request.body);
    const { count } = await prisma.banAppeal.createMany({ data: { serverId, userId: user.id, text }, skipDuplicates: true });
    if (count === 0) throw new ApiError(409, 'CONFLICT', 'Bu yasak için zaten itiraz ettin.');
    return reply.status(204).send();
  });

  app.get('/api/servers/:serverId/appeals', async (request): Promise<BanAppealsResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireServerPermission(serverId, user.id, Permission.BAN_MEMBERS, 'Yasaklama iznin yok.');
    const { status } = parse(appealsQuery, request.query);
    const rows = await prisma.banAppeal.findMany({
      where: { serverId, ...(status && { status }) },
      include: appealInclude,
      orderBy: { id: 'desc' },
      take: 200,
    });
    const bans = await prisma.ban.findMany({
      where: { serverId, userId: { in: rows.map((r) => r.userId) } },
      select: { userId: true, reason: true },
    });
    return { appeals: rows.map((row) => toAppeal(row, bans.find((b) => b.userId === row.userId)?.reason ?? null)) };
  });

  app.patch('/api/servers/:serverId/appeals/:appealId', async (request): Promise<{ appeal: BanAppeal }> => {
    const user = await requireUser(request);
    const { serverId, appealId } = parse(appealParams, request.params);
    await requireServerPermission(serverId, user.id, Permission.BAN_MEMBERS, 'Yasaklama iznin yok.');
    const { status, response } = parse(resolveAppealSchema, request.body);
    // Claimed while still open, so two moderators can't answer the same appeal.
    const { count } = await prisma.banAppeal.updateMany({
      where: { id: appealId, serverId, status: 'OPEN' },
      data: { status, response: response ?? null, resolvedById: user.id, resolvedAt: new Date() },
    });
    if (count === 0) throw new ApiError(404, 'NOT_FOUND', 'İtiraz bulunamadı ya da zaten yanıtlandı.');
    const row = await prisma.banAppeal.findUniqueOrThrow({ where: { id: appealId }, include: appealInclude });
    const ban = await prisma.ban.findUnique({ where: { serverId_userId: { serverId, userId: row.userId } }, select: { reason: true } });
    if (status === 'ACCEPTED') await unbanMember(serverId, user.id, row.userId, { appealId });
    await audit(serverId, user.id, status === 'ACCEPTED' ? 'BAN_APPEAL_ACCEPT' : 'BAN_APPEAL_REJECT', row.userId, {
      username: row.user.username,
      response: response ?? null,
    });
    io.to(userRoom(row.userId)).emit('appeal:updated', { serverId, status });
    return { appeal: toAppeal(row, ban?.reason ?? null) };
  });
}
