import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  ADMIN_PAGE_SIZE,
  adminListQuerySchema,
  adminServersQuerySchema,
  adminUsersQuerySchema,
  createRegistrationCodeSchema,
  feedbackSchema,
  instanceSettingsSchema,
  setAdminSchema,
  suspendUserSchema,
  type AdminOverview,
  type AdminServersResponse,
  type AdminUsersResponse,
  type FeedbackListResponse,
  type InstanceSettings,
  type RegistrationCode,
  type RegistrationCodeResponse,
  type RegistrationCodesResponse,
} from '@sisoda/shared';
import { publicUserSelect, requireAdmin, requireUser, toPublicUser, userRateLimitKey } from '../auth.ts';
import { generateCode } from '../codes.ts';
import { prisma } from '../db.ts';
import { ApiError, parse } from '../errors.ts';
import { fileUrl } from '../files.ts';
import type { Prisma, User } from '../generated/prisma/client.ts';
import { connectedUserIds, presenceOf } from '../presence.ts';
import { io, userRoom } from '../realtime.ts';
import { twoFactorOff } from '../twoFactor.ts';
import { disconnectUser } from '../voice.ts';
import { deleteAccount, endSessions } from './account.ts';
import { registrationOpen } from './auth.ts';
import { deleteServer } from './servers.ts';

const withCreator = { createdBy: { select: publicUserSelect } } satisfies Prisma.RegistrationCodeInclude;

type CodeRow = Prisma.RegistrationCodeGetPayload<{ include: typeof withCreator }>;

const toRegistrationCode = (row: CodeRow): RegistrationCode => ({
  id: row.id,
  code: row.code,
  maxUses: row.maxUses,
  uses: row.uses,
  expiresAt: row.expiresAt?.toISOString() ?? null,
  revokedAt: row.revokedAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
  createdBy: toPublicUser(row.createdBy),
});

const idParamsSchema = z.object({ id: z.uuid({ error: 'Geçersiz kimlik.' }) });

// Serializes the admin changes that could leave the instance without a working admin.
const ADMIN_LOCK_KEY = 7_105_312;
const DAY_MS = 24 * 60 * 60 * 1000;

const adminUserInclude = {
  botOwner: { select: publicUserSelect },
  tagServer: { select: { id: true, tag: true } },
  sessions: { select: { lastUsedAt: true }, orderBy: { lastUsedAt: 'desc' }, take: 1 },
  _count: { select: { ownedServers: true } },
} satisfies Prisma.UserInclude;

const userFilters: Record<string, Prisma.UserWhereInput> = {
  all: {},
  admins: { isAdmin: true },
  bots: { isBot: true },
  suspended: { suspendedAt: { not: null } },
  twoFactor: { twoFactorEnabledAt: { not: null } },
};

const userSorts: Record<string, Prisma.UserOrderByWithRelationInput> = {
  newest: { createdAt: 'desc' },
  oldest: { createdAt: 'asc' },
  name: { username: 'asc' },
};

const serverFilters: Record<string, Prisma.ServerWhereInput> = {
  all: {},
  listed: { discovery: { is: { enabled: true, delistedAt: null } } },
  delisted: { discovery: { is: { delistedAt: { not: null } } } },
};

const serverSorts: Record<string, Prisma.ServerOrderByWithRelationInput> = {
  newest: { createdAt: 'desc' },
  oldest: { createdAt: 'asc' },
  name: { name: 'asc' },
  members: { members: { _count: 'desc' } },
};

const searchWhere = (q: string, fields: string[]) =>
  q ? { OR: fields.map((field) => ({ [field]: { contains: q, mode: 'insensitive' as const } })) } : {};

// Instance-level actions have no server to file an audit entry under; the API log is their record.
function logAdminAction(request: FastifyRequest, admin: User, action: string, targetId: string, details: object = {}) {
  request.log.info({ adminAction: action, adminId: admin.id, targetId, ...details }, 'admin action');
}

async function loadUser(id: string) {
  const user = await prisma.user.findUnique({ where: { id } });
  if (!user) throw new ApiError(404, 'NOT_FOUND', 'Kullanıcı bulunamadı.');
  return user;
}

function refuseSelf(admin: User, target: User) {
  if (admin.id === target.id) throw new ApiError(400, 'VALIDATION', 'Bunu kendine uygulayamazsın.');
}

async function assertAnotherAdmin(tx: Prisma.TransactionClient, targetId: string) {
  const others = await tx.user.count({ where: { isAdmin: true, suspendedAt: null, id: { not: targetId } } });
  if (others === 0) throw new ApiError(409, 'CONFLICT', 'Son yönetici bu yetkiyi kaybedemez.');
}

// Drops every way the account and its bots are connected: sessions, sockets and voice.
async function disconnectEverywhere(userId: string, log: FastifyBaseLogger) {
  const bots = await prisma.user.findMany({ where: { botOwnerId: userId }, select: { id: true } });
  await endSessions(userId, null);
  const ids = [userId, ...bots.map((b) => b.id)];
  io.in(ids.map(userRoom)).disconnectSockets(true);
  for (const id of ids) await disconnectUser(id, log);
}

export async function adminRoutes(app: FastifyInstance) {
  app.get('/api/admin/registration-codes', async (request): Promise<RegistrationCodesResponse> => {
    await requireAdmin(request);
    const rows = await prisma.registrationCode.findMany({ include: withCreator, orderBy: { createdAt: 'desc' } });
    return { codes: rows.map(toRegistrationCode) };
  });

  app.post('/api/admin/registration-codes', async (request, reply): Promise<RegistrationCodeResponse> => {
    const admin = await requireAdmin(request);
    const input = parse(createRegistrationCodeSchema, request.body);
    const row = await prisma.registrationCode.create({
      data: {
        code: generateCode(12),
        createdById: admin.id,
        maxUses: input.maxUses,
        expiresAt: input.expiresInHours === null ? null : new Date(Date.now() + input.expiresInHours * 3_600_000),
      },
      include: withCreator,
    });
    reply.status(201);
    return { code: toRegistrationCode(row) };
  });

  app.delete('/api/admin/registration-codes/:id', async (request, reply) => {
    await requireAdmin(request);
    const { id } = parse(idParamsSchema, request.params);
    const row = await prisma.registrationCode.findUnique({ where: { id } });
    if (!row) throw new ApiError(404, 'NOT_FOUND', 'Davet kodu bulunamadı.');
    if (!row.revokedAt) await prisma.registrationCode.update({ where: { id }, data: { revokedAt: new Date() } });
    return reply.status(204).send();
  });

  app.post(
    '/api/feedback',
    { config: { rateLimit: { max: 5, timeWindow: '1 hour', keyGenerator: userRateLimitKey } } },
    async (request, reply) => {
      const user = await requireUser(request);
      const { message, page } = parse(feedbackSchema, request.body);
      await prisma.feedback.create({ data: { userId: user.id, message, page } });
      return reply.status(204).send();
    },
  );

  app.get('/api/admin/feedback', async (request): Promise<FeedbackListResponse> => {
    await requireAdmin(request);
    const { q, page } = parse(adminListQuerySchema, request.query);
    const where: Prisma.FeedbackWhereInput = q
      ? { OR: [{ message: { contains: q, mode: 'insensitive' } }, { user: { username: { contains: q, mode: 'insensitive' } } }] }
      : {};
    const [total, rows] = await prisma.$transaction([
      prisma.feedback.count({ where }),
      prisma.feedback.findMany({
        where,
        include: { user: { select: publicUserSelect } },
        orderBy: { id: 'desc' },
        skip: (page - 1) * ADMIN_PAGE_SIZE,
        take: ADMIN_PAGE_SIZE,
      }),
    ]);
    return {
      total,
      feedback: rows.map((row) => ({
        id: row.id,
        user: toPublicUser(row.user),
        message: row.message,
        page: row.page,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  });

  app.delete('/api/admin/feedback/:id', async (request, reply) => {
    await requireAdmin(request);
    const { id } = parse(idParamsSchema, request.params);
    const { count } = await prisma.feedback.deleteMany({ where: { id } });
    if (count === 0) throw new ApiError(404, 'NOT_FOUND', 'Geri bildirim bulunamadı.');
    return reply.status(204).send();
  });

  app.get('/api/admin/settings', async (request): Promise<InstanceSettings> => {
    await requireAdmin(request);
    return { registrationOpen: await registrationOpen() };
  });

  app.put('/api/admin/settings', async (request): Promise<InstanceSettings> => {
    const admin = await requireAdmin(request);
    const input = parse(instanceSettingsSchema, request.body);
    await prisma.instanceSettings.upsert({ where: { id: 1 }, create: input, update: input });
    logAdminAction(request, admin, 'settings', 'instance', input);
    return input;
  });

  app.get('/api/admin/overview', async (request): Promise<AdminOverview> => {
    await requireAdmin(request);
    const now = Date.now();
    const connected = await connectedUserIds();
    const [total, bots, suspended, activeLast7Days, connectedNow, servers, messages, last24Hours, attachments, openReports, feedback] =
      await prisma.$transaction([
        prisma.user.count({ where: { isBot: false } }),
        prisma.user.count({ where: { isBot: true } }),
        prisma.user.count({ where: { suspendedAt: { not: null } } }),
        prisma.user.count({ where: { isBot: false, sessions: { some: { lastUsedAt: { gte: new Date(now - 7 * DAY_MS) } } } } }),
        prisma.user.count({ where: { isBot: false, id: { in: connected } } }),
        prisma.server.count(),
        prisma.message.count(),
        prisma.message.count({ where: { createdAt: { gte: new Date(now - DAY_MS) } } }),
        prisma.attachment.aggregate({ _count: true, _sum: { size: true } }),
        prisma.report.count({ where: { serverId: null, status: 'OPEN' } }),
        prisma.feedback.count(),
      ]);
    const codes = await prisma.registrationCode.findMany({
      where: { revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date(now) } }] },
      select: { maxUses: true, uses: true },
    });
    return {
      users: { total, bots, suspended, activeLast7Days, connectedNow },
      servers,
      messages: { total: messages, last24Hours },
      attachments: { count: attachments._count, bytes: attachments._sum.size ?? 0 },
      openReports,
      activeRegistrationCodes: codes.filter((c) => c.maxUses === null || c.uses < c.maxUses).length,
      feedback,
    };
  });

  app.get('/api/admin/users', async (request): Promise<AdminUsersResponse> => {
    await requireAdmin(request);
    const { q, page, filter, sort } = parse(adminUsersQuerySchema, request.query);
    const where: Prisma.UserWhereInput = { AND: [searchWhere(q, ['username', 'email']), userFilters[filter]!] };
    const [total, rows] = await prisma.$transaction([
      prisma.user.count({ where }),
      prisma.user.findMany({
        where,
        include: adminUserInclude,
        orderBy: [userSorts[sort]!, { id: 'asc' }],
        skip: (page - 1) * ADMIN_PAGE_SIZE,
        take: ADMIN_PAGE_SIZE,
      }),
    ]);
    const presence = await presenceOf(rows);
    return {
      total,
      users: rows.map((row) => ({
        ...toPublicUser(row),
        email: row.email,
        isAdmin: row.isAdmin,
        createdAt: row.createdAt.toISOString(),
        lastSeenAt: row.sessions[0]?.lastUsedAt.toISOString() ?? null,
        presence: presence.get(row.id) ?? 'OFFLINE',
        suspendedAt: row.suspendedAt?.toISOString() ?? null,
        suspensionReason: row.suspensionReason,
        suspendedUntil: row.suspendedUntil?.toISOString() ?? null,
        twoFactorEnabled: row.twoFactorEnabledAt !== null,
        botOwner: row.botOwner && toPublicUser(row.botOwner),
        ownedServers: row._count.ownedServers,
      })),
    };
  });

  app.put('/api/admin/users/:id/admin', async (request, reply) => {
    const admin = await requireAdmin(request);
    const { id } = parse(idParamsSchema, request.params);
    const { isAdmin } = parse(setAdminSchema, request.body);
    const target = await loadUser(id);
    if (target.isBot) throw new ApiError(400, 'VALIDATION', 'Botlar yönetici olamaz.');
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ADMIN_LOCK_KEY})`;
      if (!isAdmin) await assertAnotherAdmin(tx, id);
      await tx.user.update({ where: { id }, data: { isAdmin } });
    });
    logAdminAction(request, admin, isAdmin ? 'user.admin.grant' : 'user.admin.revoke', id);
    return reply.status(204).send();
  });

  app.put('/api/admin/users/:id/suspension', async (request, reply) => {
    const admin = await requireAdmin(request);
    const { id } = parse(idParamsSchema, request.params);
    const { reason, durationHours } = parse(suspendUserSchema, request.body);
    const suspendedUntil = durationHours === null ? null : new Date(Date.now() + durationHours * 3600_000);
    const target = await loadUser(id);
    refuseSelf(admin, target);
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ADMIN_LOCK_KEY})`;
      if (target.isAdmin) await assertAnotherAdmin(tx, id);
      await tx.user.update({ where: { id }, data: { suspendedAt: target.suspendedAt ?? new Date(), suspensionReason: reason, suspendedUntil } });
    });
    await disconnectEverywhere(id, request.log);
    logAdminAction(request, admin, 'user.suspend', id, { reason, until: suspendedUntil?.toISOString() ?? null });
    return reply.status(204).send();
  });

  app.delete('/api/admin/users/:id/suspension', async (request, reply) => {
    const admin = await requireAdmin(request);
    const { id } = parse(idParamsSchema, request.params);
    await loadUser(id);
    await prisma.user.update({ where: { id }, data: { suspendedAt: null, suspensionReason: null, suspendedUntil: null } });
    logAdminAction(request, admin, 'user.unsuspend', id);
    return reply.status(204).send();
  });

  app.delete('/api/admin/users/:id/sessions', async (request, reply) => {
    const admin = await requireAdmin(request);
    const { id } = parse(idParamsSchema, request.params);
    refuseSelf(admin, await loadUser(id));
    await endSessions(id, null);
    logAdminAction(request, admin, 'user.sessions.end', id);
    return reply.status(204).send();
  });

  // For people locked out of their authenticator and backup codes; they sign in with the password alone again.
  app.delete('/api/admin/users/:id/two-factor', async (request, reply) => {
    const admin = await requireAdmin(request);
    const { id } = parse(idParamsSchema, request.params);
    const target = await loadUser(id);
    // Their own goes through settings, which asks for a code.
    refuseSelf(admin, target);
    if (!target.twoFactorEnabledAt) throw new ApiError(409, 'CONFLICT', 'İki adımlı doğrulama kapalı.');
    await prisma.user.update({ where: { id }, data: twoFactorOff });
    logAdminAction(request, admin, 'user.twoFactor.reset', id);
    return reply.status(204).send();
  });

  app.delete('/api/admin/users/:id', async (request, reply) => {
    const admin = await requireAdmin(request);
    const { id } = parse(idParamsSchema, request.params);
    const target = await loadUser(id);
    refuseSelf(admin, target);
    const owned = await prisma.server.findMany({ where: { ownerId: id }, select: { name: true }, orderBy: { createdAt: 'asc' } });
    if (owned.length > 0) {
      throw new ApiError(409, 'CONFLICT', `Bu kişinin sahibi olduğu sunucular var: ${owned.map((s) => s.name).join(', ')}.`);
    }
    await deleteAccount(target, request.log);
    logAdminAction(request, admin, 'user.delete', id, { username: target.username });
    return reply.status(204).send();
  });

  app.get('/api/admin/servers', async (request): Promise<AdminServersResponse> => {
    await requireAdmin(request);
    const { q, page, filter, sort } = parse(adminServersQuerySchema, request.query);
    const where: Prisma.ServerWhereInput = { AND: [searchWhere(q, ['name']), serverFilters[filter]!] };
    const [total, rows] = await prisma.$transaction([
      prisma.server.count({ where }),
      prisma.server.findMany({
        where,
        include: { owner: { select: publicUserSelect }, discovery: true, _count: { select: { members: true } } },
        orderBy: [serverSorts[sort]!, { id: 'asc' }],
        skip: (page - 1) * ADMIN_PAGE_SIZE,
        take: ADMIN_PAGE_SIZE,
      }),
    ]);
    return {
      total,
      servers: rows.map((row) => ({
        id: row.id,
        name: row.name,
        iconUrl: row.iconKey ? fileUrl(row.iconKey) : null,
        owner: toPublicUser(row.owner),
        memberCount: row._count.members,
        createdAt: row.createdAt.toISOString(),
        discovery: row.discovery && { enabled: row.discovery.enabled, delisted: !!row.discovery.delistedAt },
      })),
    };
  });

  app.delete('/api/admin/servers/:id', async (request, reply) => {
    const admin = await requireAdmin(request);
    const { id } = parse(idParamsSchema, request.params);
    const server = await prisma.server.findUnique({ where: { id }, select: { name: true, ownerId: true } });
    if (!server) throw new ApiError(404, 'NOT_FOUND', 'Sunucu bulunamadı.');
    await deleteServer(id, request.log);
    logAdminAction(request, admin, 'server.delete', id, { name: server.name, ownerId: server.ownerId });
    return reply.status(204).send();
  });
}
