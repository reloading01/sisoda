import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AVATAR_MAX_BYTES,
  memberProfileSchema,
  createCategorySchema,
  createChannelSchema,
  createInviteSchema,
  createServerSchema,
  nicknameSchema,
  normalizeTextChannelName,
  hasVoiceRoom,
  canArchiveChannelType,
  Permission,
  BANNER_MAX_BYTES,
  SERVER_ICON_MAX_BYTES,
  updateCategorySchema,
  updateChannelSchema,
  updateLayoutSchema,
  updateServerSchema,
  type CategoryResponse,
  type ChannelResponse,
  type ChannelType,
  type Invite,
  type InviteChannel,
  type InviteResponse,
  type InvitesResponse,
  type MemberResponse,
  type MembersResponse,
  type Channel,
  type ServerDetail,
  type ServerDetailResponse,
  type ServerLayout,
  type ServerMemberInfo,
  type ServerResponse,
  type ServerSummary,
  type ServersResponse,
  starterTemplates,
  type TemplateSnapshot,
} from '@sisoda/shared';
import { perUserLimit, publicUserSelect, requireUser, toPublicUser } from '../auth.ts';
import { generateCode } from '../codes.ts';
import { fetchDiscordTemplate, snapshotFromDiscord } from '../discordImport.ts';
import { prisma } from '../db.ts';
import { ApiError, parse } from '../errors.ts';
import { embedImageKeysWhere } from '../embeds.ts';
import { deleteFiles, fileUrl, putFile } from '../files.ts';
import type { ChannelType as DbChannelType, Prisma, Server } from '../generated/prisma/client.ts';
import { presenceInfos, presenceUserSelect } from '../presence.ts';
import { audit } from '../audit.ts';
import { leaveIfUnused } from '../discordBot.ts';
import {
  assertCanActOn,
  can,
  getAuthz,
  invalidateAuthz,
  onboardingPending,
  participationBlock,
  hiddenFromEveryone,
  verificationGate,
  permissionsIn,
  requireMember,
  requirePermission,
  rulesPending,
  sortedRoles,
  type ServerAuthz,
} from '../permissions.ts';
import { emitToBots, io, serverRoom, userRoom } from '../realtime.ts';
import { cropOf, readUpload, toBannerWebp, toSquareWebp } from '../uploads.ts';
import { applyUserLimit, clearServerModeration, closeRooms, disconnectFromServer, refreshServerVoice, serverTarget } from '../voice.ts';
import { applySnapshot } from '../templates.ts';
import { emitUserUpdated, pruneServerRail } from './users.ts';
import { countStat } from '../stats.ts';

const MAX_OWNED_SERVERS = 50;
const MAX_CATEGORIES = 100;
const MAX_CHANNELS = 500;

const id = z.uuid({ error: 'Geçersiz kimlik.' });
const serverParams = z.object({ serverId: id });
const categoryParams = z.object({ serverId: id, categoryId: id });
const channelParams = z.object({ serverId: id, channelId: id });
const inviteParams = z.object({ serverId: id, inviteId: id });
const memberParams = z.object({ serverId: id, userId: id });
const nicknameBody = z.object({ nickname: nicknameSchema });

const notFound = (message: string) => new ApiError(404, 'NOT_FOUND', message);

// Threads belong to a server but live under their parent channel, outside the channel list.
export const LAYOUT_TYPES: DbChannelType[] = ['TEXT', 'VOICE', 'FORUM', 'MEDIA', 'ANNOUNCEMENT', 'STAGE', 'BOARD'];
const isLayoutType = (type: DbChannelType): type is ChannelType => LAYOUT_TYPES.includes(type);

async function requireServerPermission(serverId: string, userId: string, bit: bigint, message?: string) {
  const { authz, permissions } = await requireMember(serverId, userId);
  requirePermission(permissions, bit, message);
  return { authz, permissions };
}

// A channel the actor can't see doesn't exist for them; one they see but can't manage is a 403.
export async function requireChannelPermission(serverId: string, channelId: string, userId: string, bit: bigint) {
  const { authz } = await requireMember(serverId, userId);
  const permissions = permissionsIn(authz, userId, channelId);
  if (!can(permissions, Permission.VIEW_CHANNEL)) throw notFound('Kanal bulunamadı.');
  requirePermission(permissions, bit, 'Bu kanalı yönetme iznin yok.');
  return authz;
}

export const toServerSummary = (server: Server): ServerSummary => ({
  id: server.id,
  name: server.name,
  iconUrl: server.iconKey ? fileUrl(server.iconKey) : null,
  bannerUrl: server.bannerKey ? fileUrl(server.bannerKey) : null,
  ownerId: server.ownerId,
  description: server.description,
  defaultNotificationLevel: server.defaultNotificationLevel === 'ALL' ? 'ALL' : 'MENTIONS',
  tag: server.tag,
});

const withCreator = {
  createdBy: { select: publicUserSelect },
  channel: { select: { id: true, name: true, type: true } },
} satisfies Prisma.InviteInclude;

export const toInviteChannel = (channel: { id: string; name: string; type: DbChannelType } | null): InviteChannel | null =>
  channel && isLayoutType(channel.type) ? { id: channel.id, name: channel.name, type: channel.type } : null;

const toInvite = (row: Prisma.InviteGetPayload<{ include: typeof withCreator }>): Invite => ({
  id: row.id,
  code: row.code,
  maxUses: row.maxUses,
  uses: row.uses,
  expiresAt: row.expiresAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
  createdBy: toPublicUser(row.createdBy),
  channel: toInviteChannel(row.channel),
});

const categorySelect = { id: true, name: true, position: true } satisfies Prisma.CategorySelect;
const channelSelect = {
  id: true,
  name: true,
  type: true,
  topic: true,
  categoryId: true,
  position: true,
  userLimit: true,
  slowModeSeconds: true,
  nsfw: true,
  archivedAt: true,
} satisfies Prisma.ChannelSelect;
type ChannelRow = Prisma.ChannelGetPayload<{ select: typeof channelSelect }>;

// Server channel lists only ever hold layout types; DM types live outside servers.
const serverChannelType = (type: DbChannelType): ChannelType => {
  if (!isLayoutType(type)) throw new Error(`server channel with type ${type}`);
  return type;
}

function toChannel({ archivedAt, ...row }: ChannelRow, permissions: bigint, authz: ServerAuthz): Channel {
  return {
    ...row,
    type: serverChannelType(row.type),
    permissions: permissions.toString(),
    private: hiddenFromEveryone(authz, row.id),
    archived: archivedAt !== null,
  };
}

async function loadRawLayout(serverId: string) {
  const [categories, channels] = await Promise.all([
    prisma.category.findMany({ where: { serverId }, select: categorySelect, orderBy: [{ position: 'asc' }, { id: 'asc' }] }),
    prisma.channel.findMany({ where: { serverId, type: { in: LAYOUT_TYPES } }, select: channelSelect, orderBy: [{ position: 'asc' }, { id: 'asc' }] }),
  ]);
  return { categories, channels };
}
type RawLayout = Awaited<ReturnType<typeof loadRawLayout>>;

// Channels that onboarding answers show: left out of the list until the member picks such an
// answer. It only tidies the list; access still follows permissions, as on Discord.
function optInChannelsHidden(authz: ServerAuthz, userId: string) {
  const hidden = new Set<string>();
  const chosen = new Set(authz.members.get(userId)?.onboardingOptionIds);
  const options = authz.onboarding?.prompts.flatMap((p) => p.options) ?? [];
  for (const option of options) if (!chosen.has(option.id)) option.channelIds.forEach((id) => hidden.add(id));
  for (const option of options) if (chosen.has(option.id)) option.channelIds.forEach((id) => hidden.delete(id));
  return hidden;
}

// What one member sees: channels they can view (with their permissions there), and categories
// that hold a visible channel, or are empty and not hidden from them. MANAGE_CHANNELS sees every
// category and every opt-in channel.
function layoutFor(raw: RawLayout, authz: ServerAuthz, userId: string): ServerLayout {
  const seesAll = can(permissionsIn(authz, userId), Permission.MANAGE_CHANNELS);
  const optInHidden = seesAll ? new Set<string>() : optInChannelsHidden(authz, userId);
  const channels = raw.channels.flatMap((c) => {
    const permissions = permissionsIn(authz, userId, c.id);
    return can(permissions, Permission.VIEW_CHANNEL) && !optInHidden.has(c.id) ? [toChannel(c, permissions, authz)] : [];
  });
  const used = new Set(channels.map((c) => c.categoryId));
  const categories = raw.categories.filter(
    (cat) =>
      seesAll ||
      used.has(cat.id) ||
      (!raw.channels.some((c) => c.categoryId === cat.id) &&
        can(permissionsIn(authz, userId, { categoryId: cat.id }), Permission.VIEW_CHANNEL)),
  );
  return { categories, channels };
}

// After anything that can change what members may do in channels: overwrites, or a channel moving
// in or out of a category. Clients refetch, layouts are re-sent and voice access is re-checked.
export async function permissionsChanged(serverId: string, log: FastifyBaseLogger) {
  invalidateAuthz(serverId);
  io.to(serverRoom(serverId)).emit('server:permissions', { serverId });
  await publishLayout(serverId);
  await refreshServerVoice(serverId, log);
}

// server:layout differs per member, so it goes to each member's own room.
export async function publishLayout(serverId: string) {
  const [authz, raw] = await Promise.all([getAuthz(serverId), loadRawLayout(serverId)]);
  if (!authz) return;
  for (const userId of authz.members.keys()) {
    io.to(userRoom(userId)).emit('server:layout', { serverId, ...layoutFor(raw, authz, userId) });
  }
}

async function serverDetail(server: Server, userId: string): Promise<ServerDetail> {
  const [authz, raw] = await Promise.all([getAuthz(server.id), loadRawLayout(server.id)]);
  if (!authz) throw notFound('Sunucu bulunamadı.');
  return {
    ...toServerSummary(server),
    ...layoutFor(raw, authz, userId),
    roles: sortedRoles(authz),
    permissions: permissionsIn(authz, userId).toString(),
    rulesText: server.rulesText,
    rulesAccepted: !rulesPending(authz, userId),
    verificationLevel: server.verificationLevel as ServerDetail['verificationLevel'],
    verificationGate: verificationGate(authz, userId),
    systemChannelId: server.systemChannelId,
    joinMessages: server.joinMessages,
    mediaFilter: server.mediaFilter,
    banAppeals: server.banAppeals,
    invitesPausedUntil: activeUntil(server.invitesPausedUntil),
    dmsPausedUntil: activeUntil(server.dmsPausedUntil),
    raidDetectedAt: can(permissionsIn(authz, userId), Permission.MANAGE_SERVER) ? (server.raidDetectedAt?.toISOString() ?? null) : null,
    onboarding: { enabled: !!authz.onboarding, pending: onboardingPending(authz, userId) },
    publicArchive: server.publicArchive,
  };
}

const activeUntil = (until: Date | null) => (until && until > new Date() ? until.toISOString() : null);

const memberInclude = {
  user: { select: { ...publicUserSelect, ...presenceUserSelect } },
  roles: { select: { roleId: true } },
  invite: { select: { code: true, vanity: true, createdBy: { select: publicUserSelect } } },
} satisfies Prisma.ServerMemberInclude;

// joinedVia is only for viewers with MANAGE_SERVER; broadcasts pass false.
export async function loadMemberInfos(serverId: string, options: { userIds?: string[]; withJoinedVia: boolean }) {
  const members = await prisma.serverMember.findMany({
    where: { serverId, ...(options.userIds && { userId: { in: options.userIds } }) },
    include: memberInclude,
    orderBy: { joinedAt: 'asc' },
  });
  const presence = await presenceInfos(members.map((m) => m.user));
  const now = new Date();
  return members.map((m): ServerMemberInfo => {
    const info = presence.get(m.user.id);
    return {
      user: toPublicUser(m.user),
      joinedAt: m.joinedAt.toISOString(),
      presence: info?.presence ?? 'OFFLINE',
      customStatus: info?.customStatus ?? null,
      activities: info?.activities ?? [],
      avatarUrl: m.avatarKey ? fileUrl(m.avatarKey) : null,
      roleIds: m.roles.map((r) => r.roleId),
      timeoutUntil: m.timeoutUntil && m.timeoutUntil > now ? m.timeoutUntil.toISOString() : null,
      nickname: m.nickname,
      joinedVia: !options.withJoinedVia
        ? null
        : m.invite
          ? { code: m.invite.code, inviter: m.invite.vanity ? null : toPublicUser(m.invite.createdBy) }
          : m.viaDiscovery
            ? { code: null, inviter: null }
            : null,
    };
  });
}

export async function emitMemberUpdated(serverId: string, userId: string) {
  const [member] = await loadMemberInfos(serverId, { userIds: [userId], withJoinedVia: false });
  if (member) io.to(serverRoom(serverId)).emit('member:updated', { serverId, member });
}

// A bot's own role goes with the bot; positions stay 1..n without gaps, like role deletes.
export async function removeBotRole(serverId: string, botId: string) {
  const removed = await prisma.$transaction(async (tx) => {
    await lockServer(tx, serverId);
    const role = await tx.role.findUnique({ where: { serverId_botId: { serverId, botId } } });
    if (!role) return false;
    await tx.role.delete({ where: { id: role.id } });
    await tx.role.updateMany({ where: { serverId, position: { gt: role.position } }, data: { position: { decrement: 1 } } });
    return true;
  });
  if (!removed) return;
  invalidateAuthz(serverId);
  const authz = await getAuthz(serverId);
  if (authz) io.to(serverRoom(serverId)).emit('server:roles', { serverId, roles: sortedRoles(authz) });
}

// Leave, kick and ban all end a membership the same way.
export async function removeMember(serverId: string, userId: string, log: FastifyBaseLogger) {
  const [channels, { isBot }, membership] = await Promise.all([
    prisma.channel.findMany({ where: { serverId }, select: { id: true } }),
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { isBot: true } }),
    prisma.serverMember.findUnique({ where: { serverId_userId: { serverId, userId } }, select: { avatarKey: true } }),
  ]);
  await prisma.$transaction([
    prisma.serverMember.deleteMany({ where: { serverId, userId } }),
    prisma.channelPermissionOverwrite.deleteMany({ where: { userId, channel: { serverId } } }),
    prisma.notificationSetting.deleteMany({ where: { userId, scopeId: { in: [serverId, ...channels.map((c) => c.id)] } } }),
  ]);
  invalidateAuthz(serverId);
  if (membership?.avatarKey) await deleteFiles([membership.avatarKey], log);
  if (isBot) await removeBotRole(serverId, userId);
  // The tag of a server they left no longer shows next to their name.
  const { count: untagged } = await prisma.user.updateMany({ where: { id: userId, tagServerId: serverId }, data: { tagServerId: null } });
  if (untagged) await emitUserUpdated(userId);
  if (!isBot) await countStat(serverId, 'leaves');
  io.in(userRoom(userId)).socketsLeave(serverRoom(serverId));
  await disconnectFromServer(serverId, userId, log);
  await clearServerModeration(serverId, userId);
  await pruneServerRail(userId);
  io.to(serverRoom(serverId)).emit('member:left', { serverId, userId });
  io.to(userRoom(userId)).emit('server:left', { serverId });
}

function checkUserLimit(type: ChannelType, userLimit: number | undefined) {
  if (!hasVoiceRoom(type) && userLimit !== undefined && userLimit !== 0) {
    throw new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', {
      userLimit: 'Kişi sınırı yalnızca ses kanallarında olabilir.',
    });
  }
}

function channelName(type: ChannelType, name: string) {
  if (hasVoiceRoom(type)) return name;
  const normalized = normalizeTextChannelName(name);
  if (!normalized) {
    throw new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', {
      name: 'Kanal adında en az bir harf veya rakam olmalı.',
    });
  }
  return normalized;
}

// Every structure write that reads positions or counts first takes this lock, so concurrent
// creates, category deletes and layout saves on one server run one at a time.
export const lockServer = (tx: Prisma.TransactionClient, serverId: string) =>
  tx.$executeRaw`SELECT 1 FROM servers WHERE id = ${serverId}::uuid FOR UPDATE`;

const loadServer = (serverId: string) => prisma.server.findUniqueOrThrow({ where: { id: serverId } });

export async function deleteServer(serverId: string, log: FastifyBaseLogger) {
  const server = await loadServer(serverId);
  const discordLink = await prisma.discordGuildLink.findUnique({ where: { serverId }, select: { guildId: true } });
  const { attachments, embedImages, voiceChannels, emojis, stickers, sounds, roleIcons, eventCovers, memberAvatars, exports, discordImports } = await prisma.$transaction(async (tx) => {
    await lockServer(tx, serverId);
    // Locking the channel rows makes a concurrent attachment insert (its FK check) wait for this
    // transaction, so every stored file is either listed here or rejected.
    await tx.$executeRaw`SELECT 1 FROM channels WHERE server_id = ${serverId}::uuid FOR UPDATE`;
    const collected = {
      attachments: await tx.attachment.findMany({ where: { channel: { serverId } }, select: { key: true } }),
      embedImages: await embedImageKeysWhere(tx, { channel: { serverId } }),
      voiceChannels: await tx.channel.findMany({ where: { serverId, type: { in: ['VOICE', 'STAGE'] } }, select: { id: true } }),
      emojis: await tx.serverEmoji.findMany({ where: { serverId }, select: { key: true } }),
      stickers: await tx.sticker.findMany({ where: { serverId }, select: { key: true } }),
      sounds: await tx.soundboardSound.findMany({ where: { serverId }, select: { key: true } }),
      roleIcons: await tx.role.findMany({ where: { serverId, iconKey: { not: null } }, select: { iconKey: true } }),
      eventCovers: await tx.serverEvent.findMany({ where: { serverId, coverKey: { not: null } }, select: { coverKey: true } }),
      memberAvatars: await tx.serverMember.findMany({ where: { serverId, avatarKey: { not: null } }, select: { avatarKey: true } }),
      exports: await tx.serverExport.findMany({ where: { serverId, key: { not: null } }, select: { key: true } }),
      discordImports: await tx.discordImport.findMany({ where: { serverId, fileKey: { not: null } }, select: { fileKey: true } }),
    };
    // Notification settings point at servers and channels without a foreign key.
    const channels = await tx.channel.findMany({ where: { serverId }, select: { id: true } });
    await tx.notificationSetting.deleteMany({ where: { scopeId: { in: [serverId, ...channels.map((c) => c.id)] } } });
    await tx.server.delete({ where: { id: serverId } });
    return collected;
  });
  invalidateAuthz(serverId);
  io.to(serverRoom(serverId)).emit('server:deleted', { serverId });
  io.in(serverRoom(serverId)).socketsLeave(serverRoom(serverId));
  await closeRooms(
    voiceChannels.map((c) => c.id),
    serverTarget(serverId),
    log,
  );
  await deleteFiles(
    [
      ...attachments.map((a) => a.key),
      ...embedImages,
      ...[...emojis, ...stickers, ...sounds].map((e) => e.key),
      ...[
        server.iconKey,
        server.bannerKey,
        ...roleIcons.map((r) => r.iconKey),
        ...eventCovers.map((e) => e.coverKey),
        ...memberAvatars.map((m) => m.avatarKey),
        ...exports.map((e) => e.key),
        ...discordImports.map((i) => i.fileKey),
      ].filter((key) => key !== null),
    ],
    log,
  );
  if (discordLink) await leaveIfUnused(discordLink.guildId).catch((err: unknown) => log.warn({ err }, 'discord bot leave failed'));
}

// Placed last. The caller checks MANAGE_CHANNELS.
export async function createCategory(serverId: string, actorId: string, name: string) {
  const category = await prisma.$transaction(async (tx) => {
    await lockServer(tx, serverId);
    const { _count, _max } = await tx.category.aggregate({ where: { serverId }, _count: true, _max: { position: true } });
    if (_count >= MAX_CATEGORIES) {
      throw new ApiError(409, 'CONFLICT', `Bir sunucuda en fazla ${MAX_CATEGORIES} kategori olabilir.`);
    }
    return tx.category.create({
      data: { serverId, name, position: (_max.position ?? -1) + 1 },
      select: categorySelect,
    });
  });
  await audit(serverId, actorId, 'CATEGORY_CREATE', category.id, { name: category.name });
  await publishLayout(serverId);
  return category;
}

// The caller checks MANAGE_CHANNELS.
export async function createChannel(serverId: string, actorId: string, input: z.output<typeof createChannelSchema>) {
  const name = channelName(input.type, input.name);
  checkUserLimit(input.type, input.userLimit);
  const channel = await prisma.$transaction(async (tx) => {
    await lockServer(tx, serverId);
    if (input.categoryId !== null) {
      const category = await tx.category.findFirst({ where: { id: input.categoryId, serverId }, select: { id: true } });
      if (!category) throw notFound('Kategori bulunamadı.');
    }
    if ((await tx.channel.count({ where: { serverId, type: { in: LAYOUT_TYPES } } })) >= MAX_CHANNELS) {
      throw new ApiError(409, 'CONFLICT', `Bir sunucuda en fazla ${MAX_CHANNELS} kanal olabilir.`);
    }
    const { _max } = await tx.channel.aggregate({
      where: { serverId, categoryId: input.categoryId },
      _max: { position: true },
    });
    const created = await tx.channel.create({
      data: {
        serverId,
        categoryId: input.categoryId,
        name,
        type: input.type,
        userLimit: input.userLimit ?? 0,
        position: (_max.position ?? -1) + 1,
      },
      select: channelSelect,
    });
    // Announcements are read-only for @everyone, as the templates' #duyurular; roles can be allowed later.
    if (input.type === 'ANNOUNCEMENT') {
      const everyone = await tx.role.findFirstOrThrow({ where: { serverId, isDefault: true }, select: { id: true } });
      await tx.channelPermissionOverwrite.create({
        data: { channelId: created.id, roleId: everyone.id, deny: Permission.SEND_MESSAGES | Permission.CREATE_THREADS },
      });
    }
    return created;
  });
  await audit(serverId, actorId, 'CHANNEL_CREATE', channel.id, { name: channel.name, type: channel.type });
  // The cached authz has no entry for the new channel or its category yet.
  invalidateAuthz(serverId);
  await publishLayout(serverId);
  return channel;
}

export async function serverRoutes(app: FastifyInstance) {
  const emitServerUpdated = (server: Server) =>
    io.to(serverRoom(server.id)).emit('server:updated', { server: toServerSummary(server) });

  app.get('/api/servers', async (request): Promise<ServersResponse> => {
    const user = await requireUser(request);
    const memberships = await prisma.serverMember.findMany({
      where: { userId: user.id },
      include: { server: true },
      orderBy: { joinedAt: 'asc' },
    });
    return { servers: memberships.map((m) => toServerSummary(m.server)) };
  });

  app.post(
    '/api/servers',
    { config: { rateLimit: { max: 10, timeWindow: '1 hour' } } },
    async (request, reply): Promise<ServerDetailResponse> => {
      const user = await requireUser(request);
      const input = parse(createServerSchema, request.body);
      if ((await prisma.server.count({ where: { ownerId: user.id } })) >= MAX_OWNED_SERVERS) {
        throw new ApiError(409, 'CONFLICT', `En fazla ${MAX_OWNED_SERVERS} sunucu oluşturabilirsin.`);
      }

      const template = input.templateCode
        ? await prisma.serverTemplate.findUnique({ where: { code: input.templateCode }, select: { id: true, snapshot: true } })
        : null;
      if (input.templateCode && !template) throw notFound('Şablon bulunamadı.');
      const snapshot = template
        ? (template.snapshot as unknown as TemplateSnapshot)
        : input.discordTemplate
          ? snapshotFromDiscord(await fetchDiscordTemplate(input.discordTemplate))
          : starterTemplates[input.template];

      const server = await prisma.$transaction(async (tx) => {
        const created = await tx.server.create({
          data: {
            name: input.name,
            description: input.description ?? null,
            rulesText: input.rulesText === undefined ? snapshot.rulesText : input.rulesText,
            ownerId: user.id,
            // The creator wrote the rules, so they don't have to accept them.
            members: { create: { userId: user.id, rulesAcceptedAt: new Date() } },
          },
        });
        await applySnapshot(tx, created.id, snapshot);
        if (template) await tx.serverTemplate.update({ where: { id: template.id }, data: { usageCount: { increment: 1 } } });
        return created;
      });

      io.in(userRoom(user.id)).socketsJoin(serverRoom(server.id));
      io.to(userRoom(user.id)).emit('server:joined', { server: toServerSummary(server) });
      reply.status(201);
      return { server: await serverDetail(server, user.id) };
    },
  );

  app.get('/api/servers/:serverId', async (request): Promise<ServerDetailResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireMember(serverId, user.id);
    return { server: await serverDetail(await loadServer(serverId), user.id) };
  });

  app.patch('/api/servers/:serverId', async (request): Promise<ServerResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const { authz } = await requireServerPermission(serverId, user.id, Permission.MANAGE_SERVER, 'Sunucuyu yönetme iznin yok.');
    const input = parse(updateServerSchema, request.body);
    if (input.publicArchive !== undefined && authz.ownerId !== user.id) {
      throw new ApiError(403, 'FORBIDDEN', 'Herkese açık arşivi yalnızca sunucu sahibi açıp kapatabilir.');
    }
    if (input.systemChannelId) {
      const channel = await prisma.channel.findFirst({
        where: { id: input.systemChannelId, serverId, type: { in: ['TEXT', 'ANNOUNCEMENT'] } },
        select: { id: true },
      });
      if (!channel) throw new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { systemChannelId: 'Metin kanalı bulunamadı.' });
    }
    const before = await loadServer(serverId);
    const server = await prisma.server.update({ where: { id: serverId }, data: input });
    const changed = (Object.keys(input) as (keyof typeof input)[]).filter((key) => before[key] !== server[key]);
    await audit(serverId, user.id, 'SERVER_UPDATE', serverId, {
      before: Object.fromEntries(changed.map((key) => [key, before[key]])),
      after: Object.fromEntries(changed.map((key) => [key, server[key]])),
    });
    emitServerUpdated(server);
    if (changed.includes('tag')) {
      const tagged = await prisma.user.findMany({ where: { tagServerId: serverId }, select: { id: true } });
      for (const { id: taggedId } of tagged) await emitUserUpdated(taggedId);
    }
    // These change ServerDetail (and what members may do), which clients refetch on server:permissions.
    const detailKeys = ['rulesText', 'verificationLevel', 'systemChannelId', 'joinMessages', 'mediaFilter', 'banAppeals', 'publicArchive'] as const;
    if (changed.some((key) => (detailKeys as readonly string[]).includes(key))) {
      invalidateAuthz(serverId);
      io.to(serverRoom(serverId)).emit('server:permissions', { serverId });
    }
    return { server: toServerSummary(server) };
  });

  app.put(
    '/api/servers/:serverId/icon',
    { config: { rateLimit: { max: 20, timeWindow: '1 hour' } } },
    async (request): Promise<ServerResponse> => {
      const user = await requireUser(request);
      const { serverId } = parse(serverParams, request.params);
      await requireServerPermission(serverId, user.id, Permission.MANAGE_SERVER, 'Sunucuyu yönetme iznin yok.');
      const previous = await loadServer(serverId);

      const upload = await readUpload(request, 'icon', SERVER_ICON_MAX_BYTES);
      const key = `icons/${randomUUID()}.webp`;
      await putFile(key, await toSquareWebp(upload.buffer, cropOf(upload.fields)), 'image/webp');
      let server: Server;
      try {
        server = await prisma.server.update({ where: { id: serverId }, data: { iconKey: key } });
      } catch (error) {
        await deleteFiles([key], request.log);
        throw error;
      }
      if (previous.iconKey) await deleteFiles([previous.iconKey], request.log);
      await audit(serverId, user.id, 'SERVER_UPDATE', serverId, { icon: 'changed' });
      emitServerUpdated(server);
      return { server: toServerSummary(server) };
    },
  );

  app.delete('/api/servers/:serverId/icon', async (request): Promise<ServerResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireServerPermission(serverId, user.id, Permission.MANAGE_SERVER, 'Sunucuyu yönetme iznin yok.');
    const previous = await loadServer(serverId);
    if (!previous.iconKey) return { server: toServerSummary(previous) };
    const server = await prisma.server.update({ where: { id: serverId }, data: { iconKey: null } });
    await deleteFiles([previous.iconKey], request.log);
    await audit(serverId, user.id, 'SERVER_UPDATE', serverId, { icon: 'removed' });
    emitServerUpdated(server);
    return { server: toServerSummary(server) };
  });

  app.put(
    '/api/servers/:serverId/banner',
    { config: { rateLimit: { max: 20, timeWindow: '1 hour' } } },
    async (request): Promise<ServerResponse> => {
      const user = await requireUser(request);
      const { serverId } = parse(serverParams, request.params);
      await requireServerPermission(serverId, user.id, Permission.MANAGE_SERVER, 'Sunucuyu yönetme iznin yok.');
      const previous = await loadServer(serverId);

      const upload = await readUpload(request, 'banner', BANNER_MAX_BYTES);
      const key = `banners/${randomUUID()}.webp`;
      await putFile(key, await toBannerWebp(upload.buffer, cropOf(upload.fields)), 'image/webp');
      let server: Server;
      try {
        server = await prisma.server.update({ where: { id: serverId }, data: { bannerKey: key } });
      } catch (error) {
        await deleteFiles([key], request.log);
        throw error;
      }
      if (previous.bannerKey) await deleteFiles([previous.bannerKey], request.log);
      await audit(serverId, user.id, 'SERVER_UPDATE', serverId, { banner: 'changed' });
      emitServerUpdated(server);
      return { server: toServerSummary(server) };
    },
  );

  app.delete('/api/servers/:serverId/banner', async (request): Promise<ServerResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireServerPermission(serverId, user.id, Permission.MANAGE_SERVER, 'Sunucuyu yönetme iznin yok.');
    const previous = await loadServer(serverId);
    if (!previous.bannerKey) return { server: toServerSummary(previous) };
    const server = await prisma.server.update({ where: { id: serverId }, data: { bannerKey: null } });
    await deleteFiles([previous.bannerKey], request.log);
    await audit(serverId, user.id, 'SERVER_UPDATE', serverId, { banner: 'removed' });
    emitServerUpdated(server);
    return { server: toServerSummary(server) };
  });

  app.delete('/api/servers/:serverId', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const { authz } = await requireMember(serverId, user.id);
    if (authz.ownerId !== user.id) throw new ApiError(403, 'FORBIDDEN', 'Sunucuyu yalnızca sahibi silebilir.');
    await deleteServer(serverId, request.log);
    return reply.status(204).send();
  });

  app.post('/api/servers/:serverId/leave', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const { authz } = await requireMember(serverId, user.id);
    if (authz.ownerId === user.id) {
      throw new ApiError(400, 'VALIDATION', 'Sunucu sahibi sunucudan ayrılamaz. Sunucuyu devredebilir ya da silebilirsin.');
    }
    await removeMember(serverId, user.id, request.log);
    return reply.status(204).send();
  });

  app.get('/api/servers/:serverId/members', async (request): Promise<MembersResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const { permissions } = await requireMember(serverId, user.id);
    return { members: await loadMemberInfos(serverId, { withJoinedVia: can(permissions, Permission.MANAGE_SERVER) }) };
  });

  app.get('/api/servers/:serverId/members/:userId', async (request): Promise<MemberResponse> => {
    const user = await requireUser(request);
    const { serverId, userId } = parse(memberParams, request.params);
    const { permissions } = await requireMember(serverId, user.id);
    const [member] = await loadMemberInfos(serverId, { userIds: [userId], withJoinedVia: can(permissions, Permission.MANAGE_SERVER) });
    if (!member) throw notFound('Üye bulunamadı.');
    return { member };
  });

  async function setNickname(serverId: string, userId: string, input: unknown) {
    const { nickname } = parse(nicknameBody, input);
    const before = await prisma.serverMember.findUniqueOrThrow({ where: { serverId_userId: { serverId, userId } }, select: { nickname: true } });
    await prisma.serverMember.update({ where: { serverId_userId: { serverId, userId } }, data: { nickname } });
    await emitMemberUpdated(serverId, userId);
    return { before: before.nickname, after: nickname };
  }

  app.patch('/api/servers/:serverId/members/me/nickname', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const { authz, permissions } = await requireMember(serverId, user.id);
    const block = participationBlock(authz, user.id);
    if (block) throw block;
    requirePermission(permissions, Permission.CHANGE_NICKNAME, 'Takma adını değiştirme iznin yok.');
    await setNickname(serverId, user.id, request.body);
    return reply.status(204).send();
  });

  app.patch('/api/servers/:serverId/members/:userId/nickname', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId, userId } = parse(memberParams, request.params);
    const { authz } = await requireServerPermission(serverId, user.id, Permission.MANAGE_NICKNAMES, 'Takma ad yönetme iznin yok.');
    if (!authz.members.has(userId)) throw notFound('Üye bulunamadı.');
    assertCanActOn(authz, user.id, userId);
    const change = await setNickname(serverId, userId, request.body);
    if (userId !== user.id) await audit(serverId, user.id, 'MEMBER_NICKNAME_UPDATE', userId, { before: { nickname: change.before }, after: { nickname: change.after } });
    return reply.status(204).send();
  });

  app.patch('/api/servers/:serverId/members/me/profile', { config: perUserLimit(30, '10 minutes') }, async (request, reply) => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const { authz } = await requireMember(serverId, user.id);
    const block = participationBlock(authz, user.id);
    if (block) throw block;
    const { about } = parse(memberProfileSchema, request.body);
    await prisma.serverMember.update({ where: { serverId_userId: { serverId, userId: user.id } }, data: { about } });
    return reply.status(204).send();
  });

  app.put('/api/servers/:serverId/members/me/avatar', { config: perUserLimit(20, '1 hour') }, async (request, reply) => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const { authz } = await requireMember(serverId, user.id);
    const block = participationBlock(authz, user.id);
    if (block) throw block;
    const upload = await readUpload(request, 'avatar', AVATAR_MAX_BYTES);
    const key = `avatars/${randomUUID()}.webp`;
    await putFile(key, await toSquareWebp(upload.buffer, cropOf(upload.fields)), 'image/webp');
    const where = { serverId_userId: { serverId, userId: user.id } };
    let previous: string | null;
    try {
      ({ avatarKey: previous } = await prisma.serverMember.findUniqueOrThrow({ where, select: { avatarKey: true } }));
      await prisma.serverMember.update({ where, data: { avatarKey: key } });
    } catch (error) {
      await deleteFiles([key], request.log);
      throw error;
    }
    if (previous) await deleteFiles([previous], request.log);
    await emitMemberUpdated(serverId, user.id);
    return reply.status(204).send();
  });

  app.delete('/api/servers/:serverId/members/me/avatar', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireMember(serverId, user.id);
    const where = { serverId_userId: { serverId, userId: user.id } };
    const { avatarKey } = await prisma.serverMember.findUniqueOrThrow({ where, select: { avatarKey: true } });
    if (avatarKey) {
      await prisma.serverMember.update({ where, data: { avatarKey: null } });
      await deleteFiles([avatarKey], request.log);
      await emitMemberUpdated(serverId, user.id);
    }
    return reply.status(204).send();
  });

  app.post('/api/servers/:serverId/categories', async (request, reply): Promise<CategoryResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireServerPermission(serverId, user.id, Permission.MANAGE_CHANNELS, 'Kanalları yönetme iznin yok.');
    const category = await createCategory(serverId, user.id, parse(createCategorySchema, request.body).name);
    reply.status(201);
    return { category };
  });

  app.patch('/api/servers/:serverId/categories/:categoryId', async (request): Promise<CategoryResponse> => {
    const user = await requireUser(request);
    const { serverId, categoryId } = parse(categoryParams, request.params);
    await requireServerPermission(serverId, user.id, Permission.MANAGE_CHANNELS, 'Kanalları yönetme iznin yok.');
    const input = parse(updateCategorySchema, request.body);
    const before = await prisma.category.findFirst({ where: { id: categoryId, serverId }, select: { name: true } });
    if (!before) throw notFound('Kategori bulunamadı.');
    const category = await prisma.category.update({ where: { id: categoryId }, data: { name: input.name }, select: categorySelect });
    await audit(serverId, user.id, 'CATEGORY_UPDATE', categoryId, { before: { name: before.name }, after: { name: category.name } });
    await publishLayout(serverId);
    return { category };
  });

  app.delete('/api/servers/:serverId/categories/:categoryId', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId, categoryId } = parse(categoryParams, request.params);
    await requireServerPermission(serverId, user.id, Permission.MANAGE_CHANNELS, 'Kanalları yönetme iznin yok.');
    const deleted = await prisma.$transaction(async (tx) => {
      await lockServer(tx, serverId);
      const category = await tx.category.findFirst({ where: { id: categoryId, serverId }, select: { name: true } });
      if (!category) throw notFound('Kategori bulunamadı.');
      const orphans = await tx.channel.findMany({
        where: { categoryId },
        select: { id: true },
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
      });
      const { _max } = await tx.channel.aggregate({ where: { serverId, categoryId: null }, _max: { position: true } });
      const start = (_max.position ?? -1) + 1;
      for (const [index, channel] of orphans.entries()) {
        await tx.channel.update({ where: { id: channel.id }, data: { categoryId: null, position: start + index } });
      }
      await tx.category.delete({ where: { id: categoryId } });
      return category;
    });
    await audit(serverId, user.id, 'CATEGORY_DELETE', categoryId, { name: deleted.name });
    await permissionsChanged(serverId, request.log);
    return reply.status(204).send();
  });

  app.post('/api/servers/:serverId/channels', async (request, reply): Promise<ChannelResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireServerPermission(serverId, user.id, Permission.MANAGE_CHANNELS, 'Kanalları yönetme iznin yok.');
    const channel = await createChannel(serverId, user.id, parse(createChannelSchema, request.body));
    const fresh = await getAuthz(serverId);
    if (!fresh) throw notFound('Sunucu bulunamadı.');
    reply.status(201);
    return { channel: toChannel(channel, permissionsIn(fresh, user.id, channel.id), fresh) };
  });

  // "Duplicate channel": same type, settings and permission overwrites, placed right below the original.
  // The overwrites are copied as they are, so the copy grants nobody more than the original does.
  app.post('/api/servers/:serverId/channels/:channelId/clone', async (request, reply): Promise<ChannelResponse> => {
    const user = await requireUser(request);
    const { serverId, channelId } = parse(channelParams, request.params);
    await requireServerPermission(serverId, user.id, Permission.MANAGE_CHANNELS, 'Kanalları yönetme iznin yok.');
    await requireChannelPermission(serverId, channelId, user.id, Permission.MANAGE_CHANNELS);
    const channel = await prisma.$transaction(async (tx) => {
      await lockServer(tx, serverId);
      const source = await tx.channel.findFirst({
        where: { id: channelId, serverId, type: { in: LAYOUT_TYPES } },
        select: {
          ...channelSelect,
          overwrites: { select: { roleId: true, userId: true, allow: true, deny: true } },
          forumSettings: true,
          forumTags: { select: { name: true, emoji: true, moderated: true, position: true } },
        },
      });
      if (!source) throw notFound('Kanal bulunamadı.');
      if ((await tx.channel.count({ where: { serverId, type: { in: LAYOUT_TYPES } } })) >= MAX_CHANNELS) {
        throw new ApiError(409, 'CONFLICT', `Bir sunucuda en fazla ${MAX_CHANNELS} kanal olabilir.`);
      }
      await tx.channel.updateMany({
        where: { serverId, categoryId: source.categoryId, type: { in: LAYOUT_TYPES }, position: { gt: source.position } },
        data: { position: { increment: 1 } },
      });
      const { forumSettings } = source;
      return tx.channel.create({
        data: {
          serverId,
          categoryId: source.categoryId,
          name: source.name,
          type: source.type,
          topic: source.topic,
          userLimit: source.userLimit,
          slowModeSeconds: source.slowModeSeconds,
          position: source.position + 1,
          overwrites: { create: source.overwrites },
          forumTags: { create: source.forumTags },
          ...(forumSettings && {
            forumSettings: {
              create: {
                guidelines: forumSettings.guidelines,
                defaultSort: forumSettings.defaultSort,
                defaultLayout: forumSettings.defaultLayout,
                requireTag: forumSettings.requireTag,
              },
            },
          }),
        },
        select: channelSelect,
      });
    });
    await audit(serverId, user.id, 'CHANNEL_CREATE', channel.id, { name: channel.name, type: channel.type });
    invalidateAuthz(serverId);
    await publishLayout(serverId);
    const fresh = await getAuthz(serverId);
    if (!fresh) throw notFound('Sunucu bulunamadı.');
    reply.status(201);
    return { channel: toChannel(channel, permissionsIn(fresh, user.id, channel.id), fresh) };
  });

  app.patch('/api/servers/:serverId/channels/:channelId', async (request): Promise<ChannelResponse> => {
    const user = await requireUser(request);
    const { serverId, channelId } = parse(channelParams, request.params);
    const authz = await requireChannelPermission(serverId, channelId, user.id, Permission.MANAGE_CHANNELS);
    const input = parse(updateChannelSchema, request.body);
    const existing = await prisma.channel.findFirst({ where: { id: channelId, serverId, type: { in: LAYOUT_TYPES } }, select: channelSelect });
    if (!existing) throw notFound('Kanal bulunamadı.');
    const type = serverChannelType(existing.type);
    checkUserLimit(type, input.userLimit);
    if (input.archived !== undefined && !canArchiveChannelType(type)) {
      throw new ApiError(400, 'VALIDATION', 'Bu kanal türü arşivlenemez.');
    }
    const channel = await prisma.channel.update({
      where: { id: channelId },
      data: {
        name: input.name === undefined ? undefined : channelName(type, input.name),
        topic: input.topic,
        userLimit: input.userLimit,
        slowModeSeconds: input.slowModeSeconds,
        nsfw: input.nsfw,
        ...(input.archived !== undefined && { archivedAt: input.archived ? (existing.archivedAt ?? new Date()) : null }),
      },
      select: channelSelect,
    });
    if (channel.userLimit !== existing.userLimit) await applyUserLimit(channelId, request.log);
    const changed = (['name', 'topic', 'userLimit', 'slowModeSeconds', 'nsfw'] as const).filter((key) => existing[key] !== channel[key]);
    const archiveChanged = (existing.archivedAt === null) !== (channel.archivedAt === null);
    await audit(serverId, user.id, 'CHANNEL_UPDATE', channelId, {
      name: channel.name,
      before: { ...Object.fromEntries(changed.map((key) => [key, existing[key]])), ...(archiveChanged && { archived: existing.archivedAt !== null }) },
      after: { ...Object.fromEntries(changed.map((key) => [key, channel[key]])), ...(archiveChanged && { archived: channel.archivedAt !== null }) },
    });
    await publishLayout(serverId);
    return { channel: toChannel(channel, permissionsIn(authz, user.id, channelId), authz) };
  });

  app.delete('/api/servers/:serverId/channels/:channelId', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId, channelId } = parse(channelParams, request.params);
    await requireChannelPermission(serverId, channelId, user.id, Permission.MANAGE_CHANNELS);
    const { channel, fileKeys } = await prisma.$transaction(async (tx) => {
      // Same row lock as server delete: a concurrent upload either commits first or fails its FK.
      const [locked] = await tx.$queryRaw<{ type: ChannelType; name: string }[]>`
        SELECT type, name FROM channels
        WHERE id = ${channelId}::uuid AND server_id = ${serverId}::uuid AND type <> 'THREAD' FOR UPDATE`;
      if (!locked) throw notFound('Kanal bulunamadı.');
      // Its threads go with it (cascade), and so do their files.
      await tx.$executeRaw`SELECT 1 FROM channels WHERE parent_id = ${channelId}::uuid FOR UPDATE`;
      const inChannel = { channel: { OR: [{ id: channelId }, { parentId: channelId }] } };
      const attachments = await tx.attachment.findMany({ where: inChannel, select: { key: true } });
      const embedImages = await embedImageKeysWhere(tx, inChannel);
      const threads = await tx.channel.findMany({ where: { parentId: channelId }, select: { id: true } });
      await tx.notificationSetting.deleteMany({ where: { scopeId: { in: [channelId, ...threads.map((t) => t.id)] } } });
      await tx.channel.delete({ where: { id: channelId } });
      return { channel: locked, fileKeys: [...attachments.map((a) => a.key), ...embedImages] };
    });
    invalidateAuthz(serverId);
    await audit(serverId, user.id, 'CHANNEL_DELETE', channelId, { name: channel.name, type: channel.type });
    await publishLayout(serverId);
    if (hasVoiceRoom(channel.type)) await closeRooms([channelId], serverTarget(serverId), request.log);
    await deleteFiles(fileKeys, request.log);
    return reply.status(204).send();
  });

  app.put('/api/servers/:serverId/layout', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const { authz } = await requireServerPermission(serverId, user.id, Permission.MANAGE_CHANNELS, 'Kanalları yönetme iznin yok.');
    const input = parse(updateLayoutSchema, request.body);

    // The actor lists the channels they can see; channels hidden from them keep their category and
    // their place relative to the others there.
    await prisma.$transaction(async (tx) => {
      await lockServer(tx, serverId);
      const categories = await tx.category.findMany({ where: { serverId }, select: { id: true, position: true } });
      const channels = await tx.channel.findMany({
        where: { serverId, type: { in: LAYOUT_TYPES } },
        select: { id: true, categoryId: true, position: true },
      });

      const categoryIds = new Set(categories.map((c) => c.id));
      const visible = (channelId: string) => can(permissionsIn(authz, user.id, channelId), Permission.VIEW_CHANNEL);
      const channelIds = new Set(channels.filter((c) => visible(c.id)).map((c) => c.id));
      const sameIds = (ids: string[], current: Set<string>) =>
        ids.length === current.size && new Set(ids).size === ids.length && ids.every((value) => current.has(value));
      if (
        !sameIds(input.categoryIds, categoryIds) ||
        !sameIds(input.channels.map((c) => c.id), channelIds) ||
        input.channels.some((c) => c.categoryId !== null && !categoryIds.has(c.categoryId))
      ) {
        throw new ApiError(409, 'CONFLICT', 'Kanal listesi değişmiş, sayfayı yenileyip tekrar dene.');
      }

      const categoryById = new Map(categories.map((c) => [c.id, c]));
      for (const [position, categoryId] of input.categoryIds.entries()) {
        if (categoryById.get(categoryId)?.position !== position) {
          await tx.category.update({ where: { id: categoryId }, data: { position } });
        }
      }

      const groups = new Map<string | null, string[]>();
      for (const { id: channelId, categoryId } of input.channels) groups.set(categoryId, [...(groups.get(categoryId) ?? []), channelId]);
      const originalGroups = new Map<string | null, typeof channels>();
      for (const c of [...channels].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id))) {
        originalGroups.set(c.categoryId, [...(originalGroups.get(c.categoryId) ?? []), c]);
      }
      for (const [categoryId, original] of originalGroups) {
        for (const [index, c] of original.entries()) {
          if (visible(c.id)) continue;
          const group = groups.get(categoryId) ?? [];
          group.splice(Math.min(index, group.length), 0, c.id);
          groups.set(categoryId, group);
        }
      }

      const channelById = new Map(channels.map((c) => [c.id, c]));
      for (const [categoryId, ids] of groups) {
        for (const [position, channelId] of ids.entries()) {
          const current = channelById.get(channelId);
          if (current?.categoryId !== categoryId || current.position !== position) {
            await tx.channel.update({ where: { id: channelId }, data: { categoryId, position } });
          }
        }
      }
    });

    // A channel moved to another category takes that category's overwrites.
    await permissionsChanged(serverId, request.log);
    return reply.status(204).send();
  });

  app.get('/api/servers/:serverId/invites', async (request): Promise<InvitesResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    // MANAGE_SERVER sees every invite; CREATE_INVITE alone sees only the member's own.
    const { permissions } = await requireMember(serverId, user.id);
    const all = can(permissions, Permission.MANAGE_SERVER);
    if (!all) requirePermission(permissions, Permission.CREATE_INVITE, 'Davet oluşturma iznin yok.');
    const rows = await prisma.invite.findMany({
      where: { serverId, vanity: false, ...(!all && { createdById: user.id }) },
      include: withCreator,
      orderBy: { createdAt: 'desc' },
    });
    return { invites: rows.map(toInvite) };
  });

  app.post('/api/servers/:serverId/invites', async (request, reply): Promise<InviteResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireServerPermission(serverId, user.id, Permission.CREATE_INVITE, 'Davet oluşturma iznin yok.');
    const input = parse(createInviteSchema, request.body);
    if (input.channelId) {
      const channel = await prisma.channel.findFirst({
        where: { id: input.channelId, serverId, type: { in: LAYOUT_TYPES } },
        select: { id: true },
      });
      if (!channel) throw notFound('Kanal bulunamadı.');
      await requireChannelPermission(serverId, channel.id, user.id, Permission.CREATE_INVITE);
    }
    const row = await prisma.invite.create({
      data: {
        code: generateCode(8),
        serverId,
        channelId: input.channelId ?? null,
        createdById: user.id,
        maxUses: input.maxUses,
        expiresAt: input.expiresInMinutes === null ? null : new Date(Date.now() + input.expiresInMinutes * 60_000),
      },
      include: withCreator,
    });
    await audit(serverId, user.id, 'INVITE_CREATE', row.id, { code: row.code, maxUses: row.maxUses, expiresAt: row.expiresAt?.toISOString() ?? null });
    const invite = toInvite(row);
    await emitToBots(serverId, Permission.MANAGE_SERVER, 'invite:created', { serverId, invite });
    reply.status(201);
    return { invite };
  });

  app.delete('/api/servers/:serverId/invites/:inviteId', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId, inviteId } = parse(inviteParams, request.params);
    const { permissions } = await requireMember(serverId, user.id);
    const invite = await prisma.invite.findFirst({ where: { id: inviteId, serverId, vanity: false }, select: { code: true, createdById: true } });
    if (!invite) throw notFound('Davet bulunamadı.');
    if (invite.createdById === user.id) requirePermission(permissions, Permission.CREATE_INVITE, 'Davet oluşturma iznin yok.');
    else requirePermission(permissions, Permission.MANAGE_SERVER, 'Başkalarının davetlerini silme iznin yok.');
    await prisma.invite.delete({ where: { id: inviteId } });
    await audit(serverId, user.id, 'INVITE_DELETE', inviteId, { code: invite.code });
    await emitToBots(serverId, Permission.MANAGE_SERVER, 'invite:deleted', { serverId, inviteId, code: invite.code });
    return reply.status(204).send();
  });
}
