import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  delistServerSchema,
  DISCOVERY_MIN_MEMBERS,
  DISCOVERY_OWNER_MIN_DAYS,
  DISCOVERY_PAGE_SIZE,
  discoveryQuerySchema,
  discoverySettingsSchema,
  Permission,
  setVanitySchema,
  VANITY_COOLDOWN_HOURS,
  type DiscoveryLanguage,
  type DiscoveryRequirement,
  type DiscoveryResponse,
  type DiscoverySettingsResponse,
  type DiscoveryTag,
  type ServerResponse,
  type VanityResponse,
} from '@sisoda/shared';
import { perUserLimit, publicUserSelect, requireAdmin, requireUser, toPublicUser } from '../auth.ts';
import { audit } from '../audit.ts';
import { prisma } from '../db.ts';
import { ApiError, parse, violatedUniqueIndex } from '../errors.ts';
import { Prisma } from '../generated/prisma/client.ts';
import { requireMember, requirePermission } from '../permissions.ts';
import { presenceOf } from '../presence.ts';
import { announceJoin, assertInvitesOpen, MAX_JOINED_SERVERS } from './invites.ts';
import { lockServer, toServerSummary } from './servers.ts';

const id = z.uuid({ error: 'Geçersiz kimlik.' });
const serverParams = z.object({ serverId: id });

const DAY_MS = 24 * 60 * 60 * 1000;
const taken = () => new ApiError(409, 'CONFLICT', 'Bu adres alınmış.', { code: 'Bu adres alınmış.' });

async function requireManager(serverId: string, userId: string) {
  const { permissions } = await requireMember(serverId, userId);
  requirePermission(permissions, Permission.MANAGE_SERVER, 'Sunucuyu yönetme iznin yok.');
}

const currentVanity = (serverId: string) =>
  prisma.invite.findFirst({ where: { serverId, vanity: true, retiredAt: null }, select: { code: true, uses: true } });

async function unmetRequirements(serverId: string) {
  const [server, memberCount, keywordRules] = await Promise.all([
    prisma.server.findUniqueOrThrow({ where: { id: serverId }, select: { description: true, rulesText: true, owner: { select: { createdAt: true, isAdmin: true } } } }),
    prisma.serverMember.count({ where: { serverId, user: { isBot: false } } }),
    prisma.autoModRule.count({ where: { serverId, type: 'KEYWORD', enabled: true } }),
  ]);
  const checks: Record<DiscoveryRequirement, boolean> = {
    // The instance's own servers (owned by an admin) may be listed before they gather members.
    members: memberCount >= DISCOVERY_MIN_MEMBERS || server.owner.isAdmin,
    description: !!server.description,
    rules: !!server.rulesText,
    ownerAge: Date.now() - server.owner.createdAt.getTime() >= DISCOVERY_OWNER_MIN_DAYS * DAY_MS,
    automod: keywordRules > 0,
  };
  const unmet = (Object.keys(checks) as DiscoveryRequirement[]).filter((key) => !checks[key]);
  return { unmet, memberCount };
}

type ListedRow = {
  id: string;
  tags: string[];
  language: string;
  member_count: number;
  activity: number;
};

export async function discoveryRoutes(app: FastifyInstance) {
  app.get('/api/servers/:serverId/vanity', async (request): Promise<VanityResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireManager(serverId, user.id);
    return { vanity: await currentVanity(serverId) };
  });

  // The vanity address is an unlimited invite row, so previews, joins, bans and invite tracking
  // work as for any invite. A replaced code is retired: it stops working but stays held for this
  // server during the cool-down, so nobody can take over links that were already shared.
  app.put('/api/servers/:serverId/vanity', { config: perUserLimit(10, '1 hour') }, async (request): Promise<VanityResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireManager(serverId, user.id);
    const { code } = parse(setVanitySchema, request.body);
    const result = await prisma
      .$transaction(async (tx) => {
        await lockServer(tx, serverId);
        const current = await tx.invite.findFirst({ where: { serverId, vanity: true, retiredAt: null } });
        if (current?.code === code) return { before: code, changed: false };
        const holder = await tx.invite.findUnique({ where: { code } });
        if (holder) {
          const retired = holder.vanity && holder.retiredAt;
          const ownCode = retired && holder.serverId === serverId;
          const cooledDown = retired && holder.retiredAt!.getTime() + VANITY_COOLDOWN_HOURS * 60 * 60 * 1000 <= Date.now();
          if (!ownCode && !cooledDown) throw taken();
        }
        // Members who joined through the freed row keep their membership; only its tracking link goes.
        if (holder) await tx.invite.delete({ where: { id: holder.id } });
        if (current) await tx.invite.update({ where: { id: current.id }, data: { retiredAt: new Date() } });
        await tx.invite.create({ data: { code, serverId, createdById: user.id, vanity: true } });
        return { before: current?.code ?? null, changed: true };
      })
      .catch((err: unknown) => {
        throw violatedUniqueIndex(err) ? taken() : err;
      });
    if (result.changed) await audit(serverId, user.id, 'VANITY_UPDATE', null, { before: result.before, code });
    return { vanity: await currentVanity(serverId) };
  });

  app.delete('/api/servers/:serverId/vanity', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireManager(serverId, user.id);
    const current = await prisma.invite.findFirst({ where: { serverId, vanity: true, retiredAt: null }, select: { id: true, code: true } });
    if (!current) throw new ApiError(404, 'NOT_FOUND', 'Özel adres yok.');
    await prisma.invite.update({ where: { id: current.id }, data: { retiredAt: new Date() } });
    await audit(serverId, user.id, 'VANITY_UPDATE', null, { before: current.code, code: null });
    return reply.status(204).send();
  });

  app.get('/api/servers/:serverId/discovery', async (request): Promise<DiscoverySettingsResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireManager(serverId, user.id);
    const row = await prisma.serverDiscovery.findUnique({ where: { serverId } });
    return {
      settings: {
        enabled: row?.enabled ?? false,
        tags: (row?.tags ?? []) as DiscoveryTag[],
        language: (row?.language ?? 'tr') as DiscoveryLanguage,
        delisted: !!row?.delistedAt,
      },
      ...(await unmetRequirements(serverId)),
    };
  });

  app.put('/api/servers/:serverId/discovery', { config: perUserLimit(20, '1 hour') }, async (request): Promise<DiscoverySettingsResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireManager(serverId, user.id);
    const input = parse(discoverySettingsSchema, request.body);
    const existing = await prisma.serverDiscovery.findUnique({ where: { serverId }, select: { delistedAt: true } });
    if (input.enabled && existing?.delistedAt) {
      throw new ApiError(403, 'FORBIDDEN', 'Bu sunucu yöneticiler tarafından keşiften kaldırıldı.');
    }
    const requirements = await unmetRequirements(serverId);
    if (input.enabled && requirements.unmet.length > 0) {
      throw new ApiError(400, 'VALIDATION', 'Sunucu keşif koşullarını henüz karşılamıyor.');
    }
    const row = await prisma.serverDiscovery.upsert({
      where: { serverId },
      create: { serverId, ...input },
      update: input,
    });
    await audit(serverId, user.id, 'DISCOVERY_UPDATE', null, { enabled: input.enabled, tags: input.tags, language: input.language });
    return {
      settings: { enabled: row.enabled, tags: row.tags as DiscoveryTag[], language: row.language as DiscoveryLanguage, delisted: !!row.delistedAt },
      ...requirements,
    };
  });

  // Requirements are re-checked here (except owner age), so a server that drops below them disappears.
  app.get('/api/discovery', { config: perUserLimit(60, '1 minute') }, async (request): Promise<DiscoveryResponse> => {
    const user = await requireUser(request);
    const { q, tag, language, sort, page } = parse(discoveryQuerySchema, request.query);
    const order = sort === 'activity' ? Prisma.sql`a.count DESC, m.count DESC` : Prisma.sql`m.count DESC, a.count DESC`;
    const rows = await prisma.$queryRaw<ListedRow[]>`
      SELECT s.id, d.tags, d.language,
             m.count::int AS member_count, a.count::int AS activity
      FROM server_discovery d
      JOIN servers s ON s.id = d.server_id
      CROSS JOIN LATERAL (
        SELECT count(*) FROM server_members sm JOIN users u ON u.id = sm.user_id
        WHERE sm.server_id = s.id AND NOT u.is_bot
      ) m
      CROSS JOIN LATERAL (
        SELECT count(*) FROM messages msg JOIN channels c ON c.id = msg.channel_id
        WHERE c.server_id = s.id AND msg.created_at > (now() AT TIME ZONE 'UTC') - interval '7 days' AND msg.imported_id IS NULL
      ) a
      WHERE d.enabled AND d.delisted_at IS NULL
        AND s.description IS NOT NULL AND s.rules_text IS NOT NULL
        AND EXISTS (SELECT 1 FROM automod_rules r WHERE r.server_id = s.id AND r.type = 'KEYWORD' AND r.enabled)
        AND (m.count >= ${DISCOVERY_MIN_MEMBERS} OR EXISTS (SELECT 1 FROM users o WHERE o.id = s.owner_id AND o.is_admin))
        ${q ? Prisma.sql`AND (strpos(lower(s.name), lower(${q})) > 0 OR strpos(lower(s.description), lower(${q})) > 0)` : Prisma.empty}
        ${tag ? Prisma.sql`AND ${tag} = ANY(d.tags)` : Prisma.empty}
        ${language ? Prisma.sql`AND d.language = ${language}` : Prisma.empty}
      ORDER BY ${order}, s.id
      LIMIT ${DISCOVERY_PAGE_SIZE + 1} OFFSET ${(page - 1) * DISCOVERY_PAGE_SIZE}`;
    const pageRows = rows.slice(0, DISCOVERY_PAGE_SIZE);
    const ids = pageRows.map((row) => row.id);
    const [servers, members, joined] = await Promise.all([
      prisma.server.findMany({ where: { id: { in: ids } }, include: { owner: { select: publicUserSelect } } }),
      prisma.serverMember.findMany({ where: { serverId: { in: ids } }, select: { serverId: true, user: { select: { id: true, status: true } } } }),
      prisma.serverMember.findMany({ where: { serverId: { in: ids }, userId: user.id }, select: { serverId: true } }),
    ]);
    const presence = await presenceOf(members.map((m) => m.user));
    const online = new Map<string, number>();
    for (const m of members) {
      if (presence.get(m.user.id) !== 'OFFLINE') online.set(m.serverId, (online.get(m.serverId) ?? 0) + 1);
    }
    const joinedIds = new Set(joined.map((m) => m.serverId));
    const byId = new Map(servers.map((server) => [server.id, server]));
    return {
      hasMore: rows.length > DISCOVERY_PAGE_SIZE,
      servers: pageRows.map((row) => ({
        ...toServerSummary(byId.get(row.id)!),
        owner: toPublicUser(byId.get(row.id)!.owner),
        tags: row.tags as DiscoveryTag[],
        language: row.language as DiscoveryLanguage,
        memberCount: row.member_count,
        onlineCount: online.get(row.id) ?? 0,
        activity: row.activity,
        joined: joinedIds.has(row.id),
      })),
    };
  });

  app.post('/api/discovery/:serverId/join', { config: perUserLimit(20, '10 minutes') }, async (request): Promise<ServerResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const listing = await prisma.serverDiscovery.findUnique({ where: { serverId }, select: { enabled: true, delistedAt: true } });
    if (!listing?.enabled || listing.delistedAt) throw new ApiError(404, 'NOT_FOUND', 'Sunucu bulunamadı.');
    const joined = await prisma.$transaction(async (tx) => {
      const ban = await tx.ban.findUnique({ where: { serverId_userId: { serverId, userId: user.id } } });
      if (ban) throw new ApiError(403, 'FORBIDDEN', 'Bu sunucudan yasaklandın.');
      const member = await tx.serverMember.findUnique({ where: { serverId_userId: { serverId, userId: user.id } } });
      if (!member) assertInvitesOpen(await tx.server.findUniqueOrThrow({ where: { id: serverId }, select: { invitesPausedUntil: true } }));
      const { count } = await tx.serverMember.createMany({ data: { serverId, userId: user.id, viaDiscovery: true }, skipDuplicates: true });
      if (count > 0 && (await tx.serverMember.count({ where: { userId: user.id } })) > MAX_JOINED_SERVERS) {
        throw new ApiError(409, 'CONFLICT', `En fazla ${MAX_JOINED_SERVERS} sunucuya katılabilirsin.`);
      }
      return count > 0;
    });
    const server = await prisma.server.findUniqueOrThrow({ where: { id: serverId } });
    if (joined) await announceJoin(server, user.id);
    return { server: toServerSummary(server) };
  });

  app.put('/api/admin/servers/:serverId/delist', async (request, reply) => {
    const admin = await requireAdmin(request);
    const { serverId } = parse(serverParams, request.params);
    const { reason } = parse(delistServerSchema, request.body);
    if (!(await prisma.server.findUnique({ where: { id: serverId }, select: { id: true } }))) {
      throw new ApiError(404, 'NOT_FOUND', 'Sunucu bulunamadı.');
    }
    await prisma.serverDiscovery.upsert({
      where: { serverId },
      create: { serverId, delistedAt: new Date(), delistReason: reason },
      update: { delistedAt: new Date(), delistReason: reason },
    });
    await audit(serverId, admin.id, 'DISCOVERY_DELIST', null, { reason });
    request.log.info({ adminAction: 'server.delist', adminId: admin.id, targetId: serverId, reason }, 'admin action');
    return reply.status(204).send();
  });

  app.delete('/api/admin/servers/:serverId/delist', async (request, reply) => {
    const admin = await requireAdmin(request);
    const { serverId } = parse(serverParams, request.params);
    const { count } = await prisma.serverDiscovery.updateMany({ where: { serverId, delistedAt: { not: null } }, data: { delistedAt: null, delistReason: null } });
    if (count === 0) throw new ApiError(404, 'NOT_FOUND', 'Sunucu keşiften kaldırılmamış.');
    await audit(serverId, admin.id, 'DISCOVERY_DELIST', null, { delisted: false });
    request.log.info({ adminAction: 'server.relist', adminId: admin.id, targetId: serverId }, 'admin action');
    return reply.status(204).send();
  });
}
