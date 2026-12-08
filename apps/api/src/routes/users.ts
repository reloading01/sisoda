import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AVATAR_MAX_BYTES,
  BANNER_MAX_BYTES,
  EARLY_MEMBER_BEFORE,
  FAVORITES_MAX,
  Permission,
  playingActivitySchema,
  desktopListeningSchema,
  readAppearance,
  type Activity,
  type DesktopListening,
  type Badge,
  inDndWindow,
  isMinor,
  setBirthYearSchema,
  updatePreferencesSchema,
  BUILTIN_EXPRESSIONS_ID,
  type ExpressionsResponse,
  type FavoriteChannel,
  type FavoritesResponse,
  normalizeServerRail,
  notificationSettingSchema,
  serverRailSchema,
  TRUSTED_DOMAINS_MAX,
  trustDomainSchema,
  updateProfileSchema,
  userNoteSchema,
  userTagSchema,
  type MeResponse,
  type NotificationSetting,
  type ServerRailEntry,
  type ServerProfilesResponse,
  type ServerRailResponse,
  type UserProfile,
} from '@sisoda/shared';
import { birthdayOf, dndScheduleOf, loadPublicUser, perUserLimit, profileFields, publicUserSelect, requireUser, toMe, toPreferences, toPublicUser, userRateLimitKey } from '../auth.ts';
import { toEmoji } from './emojis.ts';
import { toSticker } from './stickers.ts';
import { loadChannelAccess } from '../channels.ts';
import { env, isLeader } from '../env.ts';
import { overLimit, prisma, redis } from '../db.ts';
import { ApiError, parse, violatedUniqueIndex } from '../errors.ts';
import { can, participationBlock, permissionsIn, requireMember } from '../permissions.ts';
import { toConnection } from '../connections.ts';
import { deleteFiles, fileUrl, putFile } from '../files.ts';
import type { Prisma, User } from '../generated/prisma/client.ts';
import {
  activityKey,
  clearListening,
  presenceInfo,
  publishPresence,
  resetPresence,
  setActivity,
  setListening,
  setSocketPresence,
} from '../presence.ts';
import { io, userAudience, userRoom } from '../realtime.ts';
import { friendOf, isBlockedEitherWay } from '../social.ts';
import { cropOf, readUpload, toBannerWebp, toSquareWebp } from '../uploads.ts';

const idlePayload = z.object({ idle: z.boolean() });
const attentionPayload = z.object({ active: z.boolean() });
const id = z.uuid({ error: 'Geçersiz kimlik.' });
const profileParams = z.object({ userId: id });
const profileQuery = z.object({ serverId: z.uuid().optional() });
const scopeParams = z.object({ scopeId: id });
const channelParams = z.object({ channelId: id });

// Users the viewer may look up: themselves and anyone sharing a server, a DM or a friendship
// (pending included) with them.
const visibleTo = (viewerId: string) =>
  ({
    OR: [
      { id: viewerId },
      { memberships: { some: { server: { members: { some: { userId: viewerId } } } } } },
      { dmRecipients: { some: { channel: { recipients: { some: { userId: viewerId } } } } } },
      { friendshipsA: { some: { userBId: viewerId } } },
      { friendshipsB: { some: { userAId: viewerId } } },
    ],
  }) satisfies Prisma.UserWhereInput;

export const toSetting = (row: {
  scopeId: string;
  level: NotificationSetting['level'];
  muted: boolean;
  mutedUntil: Date | null;
  suppressEveryone: boolean;
  suppressRoles: boolean;
}): NotificationSetting => {
  const until = row.mutedUntil && row.mutedUntil > new Date() ? row.mutedUntil : null;
  return {
    scopeId: row.scopeId,
    level: row.level,
    muted: row.muted || until !== null,
    mutedUntil: until?.toISOString() ?? null,
    suppressEveryone: row.suppressEveryone,
    suppressRoles: row.suppressRoles,
  };
};

async function memberServerIds(userId: string) {
  const rows = await prisma.serverMember.findMany({ where: { userId }, select: { serverId: true }, orderBy: { joinedAt: 'asc' } });
  return rows.map((r) => r.serverId);
}

async function loadServerRail(userId: string) {
  const [{ serverLayout }, serverIds] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { serverLayout: true } }),
    memberServerIds(userId),
  ]);
  return normalizeServerRail(serverLayout as unknown as ServerRailEntry[], serverIds);
}

async function saveServerRail(userId: string, entries: ServerRailEntry[]) {
  await prisma.user.update({ where: { id: userId }, data: { serverLayout: entries as unknown as Prisma.InputJsonValue } });
  io.to(userRoom(userId)).emit('serverRail:updated', { entries });
}

// After a membership ends, so rejoining later doesn't put the server back into an old folder.
export async function pruneServerRail(userId: string) {
  await saveServerRail(userId, await loadServerRail(userId));
}

export const emitUserUpdated = async (userId: string) =>
  io.to(await userAudience(userId)).emit('user:updated', { user: await loadPublicUser(userId) });

// Starts or ends a scheduled DND window for the user; see DndScheduleState.
async function applyDndSchedule(user: Pick<User, 'id' | 'status' | 'dndStart' | 'dndEnd' | 'dndTimeZone' | 'dndScheduleState'>, log: FastifyBaseLogger) {
  const schedule = dndScheduleOf(user);
  const inside = schedule !== null && inDndWindow(schedule);
  let data: Prisma.UserUpdateInput | null = null;
  if (inside && user.dndScheduleState === null) {
    const takeOver = user.status === 'ONLINE' || user.status === 'IDLE';
    data = takeOver ? { status: 'DND', dndScheduleState: 'ACTIVE' } : { dndScheduleState: 'SKIPPED' };
  } else if (!inside && user.dndScheduleState !== null) {
    data = { dndScheduleState: null, ...(user.dndScheduleState === 'ACTIVE' && user.status === 'DND' && { status: 'ONLINE' }) };
  }
  if (!data) return;
  await prisma.user.update({ where: { id: user.id }, data });
  if (data.status) await publishPresence(user.id, log);
}

export async function userRoutes(app: FastifyInstance) {

  if (isLeader) {
    // Before the other workers start, so no live socket is wiped.
    app.addHook('onReady', resetPresence);

    // Clears expired custom statuses so other users see them disappear without a reload.
    const sweep = setInterval(() => {
      sweepCustomStatuses().catch((err: unknown) => app.log.error({ err }, 'custom status sweep failed'));
      sweepDndSchedules().catch((err: unknown) => app.log.error({ err }, 'DND schedule sweep failed'));
    }, 60_000);
    app.addHook('onClose', async () => clearInterval(sweep));
  }

  async function sweepCustomStatuses() {
    const expired = await prisma.user.findMany({
      where: { customStatusExpiresAt: { lte: new Date() } },
      select: { id: true },
    });
    for (const { id } of expired) {
      await prisma.user.update({ where: { id }, data: { customStatus: null, customStatusExpiresAt: null } });
      await publishPresence(id, app.log);
    }
  }

  async function sweepDndSchedules() {
    const users = await prisma.user.findMany({
      where: { OR: [{ dndStart: { not: null } }, { dndScheduleState: { not: null } }] },
      select: { id: true, status: true, dndStart: true, dndEnd: true, dndTimeZone: true, dndScheduleState: true },
    });
    for (const user of users) await applyDndSchedule(user, app.log);
  }

  const botProfileFields = new Set(['status', 'customStatus', 'about']);

  app.patch('/api/users/me', async (request): Promise<MeResponse> => {
    const current = await requireUser(request);
    const input = parse(updateProfileSchema, request.body);
    // A bot's name, look and role name belong to its owner (PATCH /api/bots/:botId).
    if (current.isBot && Object.entries(input).some(([key, v]) => v !== undefined && !botProfileFields.has(key))) {
      throw new ApiError(403, 'FORBIDDEN', 'Bot yalnızca durumunu, özel durumunu ve hakkında alanını değiştirebilir.');
    }
    let user: User;
    try {
      user = await prisma.user.update({
        where: { id: current.id },
        data: {
          username: input.username,
          displayName: input.displayName,
          pronouns: input.pronouns,
          status: input.status,
          about: input.about,
          bannerColor: input.bannerColor,
          ...(input.theme !== undefined && {
            themePrimary: input.theme?.primary ?? null,
            themeAccent: input.theme?.accent ?? null,
          }),
          profileLinks: input.links,
          friendRequestPrivacy: input.friendRequestPrivacy,
          profileVisibility: input.profileVisibility,
          allowClips: input.allowClips,
          ...(input.birthday !== undefined && { birthdayDay: input.birthday?.day ?? null, birthdayMonth: input.birthday?.month ?? null }),
          birthdayVisible: input.birthdayVisible,
          // A new schedule is applied below; dropping one hands back the DND it set.
          ...(input.dndSchedule !== undefined && {
            dndStart: input.dndSchedule?.start ?? null,
            dndEnd: input.dndSchedule?.end ?? null,
            dndTimeZone: input.dndSchedule?.timeZone ?? null,
            dndScheduleState: null,
            ...(input.dndSchedule === null && input.status === undefined && current.dndScheduleState === 'ACTIVE' && current.status === 'DND' && { status: 'ONLINE' }),
          }),
          // A status picked during a scheduled window wins until the window ends.
          ...(input.status !== undefined && current.dndScheduleState !== null && input.dndSchedule === undefined && { dndScheduleState: 'SKIPPED' }),
          ...(input.customStatus !== undefined && {
            customStatus: input.customStatus?.text ?? null,
            customStatusExpiresAt:
              input.customStatus?.expiresInMinutes != null
                ? new Date(Date.now() + input.customStatus.expiresInMinutes * 60_000)
                : null,
          }),
        },
      });
    } catch (error) {
      if (violatedUniqueIndex(error) === 'users_username_key') {
        throw new ApiError(409, 'USERNAME_TAKEN', 'Bu kullanıcı adı alınmış.');
      }
      throw error;
    }
    // Clients patch names from the event and refetch open profiles; status changes go out as presence.
    const shown = (u: User) => [
      u.username, u.displayName, u.pronouns, u.about, u.bannerColor, u.themePrimary, u.themeAccent, JSON.stringify(u.profileLinks),
      u.birthdayDay, u.birthdayMonth, u.birthdayVisible,
    ];
    if (shown(user).some((value, i) => value !== shown(current)[i])) await emitUserUpdated(user.id);
    if (input.dndSchedule) {
      await applyDndSchedule(user, request.log);
      user = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    }
    await publishPresence(user.id, request.log);
    return { user: await toMe(user) };
  });

  app.post('/api/users/me/trusted-domains', { config: perUserLimit(30, '1 minute') }, async (request): Promise<MeResponse> => {
    const current = await requireUser(request);
    const { domain } = parse(trustDomainSchema, request.body);
    if (current.trustedDomains.includes(domain)) return { user: await toMe(current) };
    if (current.trustedDomains.length >= TRUSTED_DOMAINS_MAX) {
      throw new ApiError(400, 'VALIDATION', `En fazla ${TRUSTED_DOMAINS_MAX} alan adına güvenebilirsin.`);
    }
    const user = await prisma.user.update({ where: { id: current.id }, data: { trustedDomains: { push: domain } } });
    return { user: await toMe(user) };
  });

  // Visible to people who share a server, a DM or a friendship (pending included) with the user.
  app.get('/api/users/:userId/profile', async (request): Promise<UserProfile> => {
    const viewer = await requireUser(request);
    const { userId } = parse(profileParams, request.params);
    const { serverId } = parse(profileQuery, request.query);
    const notFound = new ApiError(404, 'NOT_FOUND', 'Kullanıcı bulunamadı.');
    const [target, mutual, friendship, note] = await Promise.all([
      prisma.user.findFirst({
        where: { id: userId, ...visibleTo(viewer.id) },
        select: {
          ...publicUserSelect,
          about: true,
          createdAt: true,
          pronouns: true,
          bannerKey: true,
          bannerColor: true,
          themePrimary: true,
          themeAccent: true,
          profileLinks: true,
          profileVisibility: true,
          deactivatedAt: true,
          isAdmin: true,
          birthdayDay: true,
          birthdayMonth: true,
          birthdayVisible: true,
          _count: { select: { bots: true, ownedServers: true } },
        },
      }),
      prisma.serverMember.findMany({
        where: { userId, server: { members: { some: { userId: viewer.id } } } },
        select: {
          serverId: true,
          nickname: true,
          joinedAt: true,
          avatarKey: true,
          about: true,
          server: { select: { name: true, iconKey: true } },
        },
        orderBy: { server: { name: 'asc' } },
      }),
      prisma.friendship.findFirst({
        where: { OR: [{ userAId: userId, userBId: viewer.id }, { userAId: viewer.id, userBId: userId }] },
        select: { status: true, acceptedAt: true },
      }),
      prisma.userNote.findUnique({ where: { authorId_targetId: { authorId: viewer.id, targetId: userId } }, select: { note: true } }),
    ]);
    if (!target) throw notFound;
    const membership = serverId ? mutual.find((m) => m.serverId === serverId) : undefined;
    let member: UserProfile['member'] = null;
    const badges: Badge[] = [];
    if (!target.isBot) {
      if (target.isAdmin) badges.push('STAFF');
      if (target.createdAt < new Date(EARLY_MEMBER_BEFORE)) badges.push('EARLY_MEMBER');
      if (target._count.bots > 0) badges.push('BOT_DEVELOPER');
      if (target._count.ownedServers > 0) badges.push('SERVER_OWNER');
    }
    if (membership) {
      const { authz } = await requireMember(membership.serverId, viewer.id);
      member = {
        nickname: membership.nickname,
        roleIds: authz.members.get(userId)?.roleIds ?? [],
        joinedAt: membership.joinedAt.toISOString(),
        avatarUrl: membership.avatarKey ? fileUrl(membership.avatarKey) : null,
        about: membership.about,
      };
      const moderation = Permission.KICK_MEMBERS | Permission.BAN_MEMBERS | Permission.MODERATE_MEMBERS | Permission.MANAGE_MESSAGES;
      if (!target.isBot && authz.ownerId !== userId && (permissionsIn(authz, userId) & moderation) !== 0n) badges.push('MODERATOR');
    }
    const self = userId === viewer.id;
    const friends = friendship?.status === 'ACCEPTED';
    const restricted =
      !self &&
      ((target.profileVisibility === 'FRIENDS' && !friends) || (target.profileVisibility === 'SERVER_MEMBERS' && !friends && mutual.length === 0));
    // The server about follows the same privacy setting as the general one.
    if (member && restricted) member.about = null;
    // Friend lists stay private across a block in either direction.
    const blocked = !self && (await isBlockedEitherWay(prisma, viewer.id, userId));
    const mutualFriends =
      self || blocked || restricted
        ? []
        : await prisma.user.findMany({
            where: { AND: [friendOf(userId), friendOf(viewer.id)] },
            select: publicUserSelect,
            orderBy: { username: 'asc' },
          });
    const fields = profileFields(target);
    const hidden = restricted || blocked;
    const [connections, presence] = hidden
      ? [[], null]
      : await Promise.all([
          prisma.userConnection.findMany({ where: { userId, visible: true }, orderBy: { provider: 'asc' } }),
          presenceInfo(userId),
        ]);
    return {
      user: toPublicUser(target),
      about: restricted ? null : target.about,
      createdAt: target.createdAt.toISOString(),
      member,
      ...fields,
      links: restricted ? [] : fields.links,
      mutualFriends: mutualFriends.map(toPublicUser),
      mutualServers:
        self || restricted
          ? []
          : mutual.map((m) => ({ id: m.serverId, name: m.server.name, iconUrl: m.server.iconKey ? fileUrl(m.server.iconKey) : null })),
      restricted,
      deactivated: target.deactivatedAt !== null,
      friendSince: friendship?.status === 'ACCEPTED' && friendship.acceptedAt ? friendship.acceptedAt.toISOString() : null,
      note: note?.note || null,
      badges,
      connections: connections.map(toConnection),
      activities: presence?.activities ?? [],
      birthday: target.birthdayVisible && !hidden ? birthdayOf(target) : null,
    };
  });

  app.put('/api/users/:userId/note', async (request): Promise<{ note: string | null }> => {
    const viewer = await requireUser(request);
    const { userId } = parse(profileParams, request.params);
    const { note } = parse(userNoteSchema, request.body);
    if (userId === viewer.id) throw new ApiError(400, 'VALIDATION', 'Kendine not yazamazsın.');
    const where = { authorId: viewer.id, targetId: userId };
    if (!note) {
      await prisma.userNote.deleteMany({ where: { ...where, nickname: null } });
      await prisma.userNote.updateMany({ where, data: { note: '' } });
      return { note: null };
    }
    if (!(await prisma.user.findFirst({ where: { id: userId, ...visibleTo(viewer.id) }, select: { id: true } }))) {
      throw new ApiError(404, 'NOT_FOUND', 'Kullanıcı bulunamadı.');
    }
    await prisma.userNote.upsert({ where: { authorId_targetId: where }, create: { ...where, note }, update: { note } });
    return { note };
  });

  app.get('/api/users/me/server-profiles', async (request): Promise<ServerProfilesResponse> => {
    const user = await requireUser(request);
    const memberships = await prisma.serverMember.findMany({
      where: { userId: user.id },
      select: { serverId: true, nickname: true },
      orderBy: { server: { name: 'asc' } },
    });
    return {
      profiles: await Promise.all(
        memberships.map(async ({ serverId, nickname }) => {
          const { authz, permissions } = await requireMember(serverId, user.id);
          return { serverId, nickname, canChangeNickname: can(permissions, Permission.CHANGE_NICKNAME) && !participationBlock(authz, user.id) };
        }),
      ),
    };
  });

  app.put('/api/users/me/tag', { config: perUserLimit(20, '10 minutes') }, async (request): Promise<MeResponse> => {
    const user = await requireUser(request);
    if (user.isBot) throw new ApiError(403, 'FORBIDDEN', 'Botlar bu işlemi yapamaz.');
    const { serverId } = parse(userTagSchema, request.body);
    if (serverId) {
      await requireMember(serverId, user.id);
      const server = await prisma.server.findUniqueOrThrow({ where: { id: serverId }, select: { tag: true } });
      if (!server.tag) throw new ApiError(400, 'VALIDATION', 'Bu sunucunun etiketi kapalı.');
    }
    const updated = await prisma.user.update({ where: { id: user.id }, data: { tagServerId: serverId } });
    await emitUserUpdated(user.id);
    return { user: await toMe(updated) };
  });

  // Age-restricted channels ask once; the answer is kept for the account.
  app.post('/api/users/me/age-confirm', async (request): Promise<MeResponse> => {
    const user = await requireUser(request);
    if (isMinor(user.birthYear)) throw new ApiError(403, 'FORBIDDEN', 'Yaş sınırlı kanallar 18 yaşından küçükler için kapalı.');
    const updated = await prisma.user.update({ where: { id: user.id }, data: { ageConfirmedAt: user.ageConfirmedAt ?? new Date() } });
    return { user: await toMe(updated) };
  });

  // Set once; a minor's year also takes back an earlier 18+ confirmation.
  app.put('/api/users/me/birth-year', { config: perUserLimit(10, '1 hour') }, async (request): Promise<MeResponse> => {
    const user = await requireUser(request);
    if (user.isBot) throw new ApiError(403, 'FORBIDDEN', 'Botlar bu işlemi yapamaz.');
    const { birthYear } = parse(setBirthYearSchema, request.body);
    const { count } = await prisma.user.updateMany({
      where: { id: user.id, birthYear: null },
      data: { birthYear, ...(isMinor(birthYear) && { ageConfirmedAt: null }) },
    });
    if (count === 0) throw new ApiError(409, 'CONFLICT', 'Doğum yılın zaten kayıtlı ve değiştirilemez.');
    return { user: await toMe(await prisma.user.findUniqueOrThrow({ where: { id: user.id } })) };
  });

  app.get('/api/users/me/server-layout', async (request): Promise<ServerRailResponse> => {
    const user = await requireUser(request);
    return { entries: await loadServerRail(user.id) };
  });

  app.put('/api/users/me/server-layout', { config: perUserLimit(30, '1 minute') }, async (request): Promise<ServerRailResponse> => {
    const user = await requireUser(request);
    const { entries } = parse(serverRailSchema, request.body);
    const serverIds = await memberServerIds(user.id);
    const mine = new Set(serverIds);
    if (!entries.every((e) => (e.type === 'server' ? mine.has(e.id) : e.serverIds.every((sid) => mine.has(sid))))) {
      throw new ApiError(400, 'VALIDATION', 'Bu sunuculardan birine üye değilsin.');
    }
    const normalized = normalizeServerRail(entries, serverIds);
    await saveServerRail(user.id, normalized);
    return { entries: normalized };
  });

  app.get('/api/notification-settings', async (request): Promise<{ settings: NotificationSetting[] }> => {
    const user = await requireUser(request);
    const rows = await prisma.notificationSetting.findMany({ where: { userId: user.id } });
    return { settings: rows.map(toSetting) };
  });

  // The scope is a server the user is in, a category of one, or a channel (thread, DM) they can see.
  app.put('/api/notification-settings/:scopeId', async (request): Promise<{ setting: NotificationSetting }> => {
    const user = await requireUser(request);
    const { scopeId } = parse(scopeParams, request.params);
    const input = parse(notificationSettingSchema, request.body);
    const [server, category] = await Promise.all([
      prisma.server.findUnique({ where: { id: scopeId }, select: { id: true } }),
      prisma.category.findUnique({ where: { id: scopeId }, select: { serverId: true } }),
    ]);
    if (server) await requireMember(scopeId, user.id);
    else if (category) await requireMember(category.serverId, user.id);
    else await loadChannelAccess(scopeId, user.id);
    const data = {
      level: input.level,
      muted: input.muted && input.muteMinutes == null,
      mutedUntil: input.muted && input.muteMinutes != null ? new Date(Date.now() + input.muteMinutes * 60_000) : null,
      ...(server && input.suppressEveryone !== undefined && { suppressEveryone: input.suppressEveryone }),
      ...(server && input.suppressRoles !== undefined && { suppressRoles: input.suppressRoles }),
    };
    const row = await prisma.notificationSetting.upsert({
      where: { userId_scopeId: { userId: user.id, scopeId } },
      create: { userId: user.id, scopeId, ...data },
      update: data,
    });
    const setting = toSetting(row);
    io.to(userRoom(user.id)).emit('notifications:updated', { setting });
    return { setting };
  });

  app.patch('/api/users/me/preferences', { config: perUserLimit(30, '1 minute') }, async (request): Promise<MeResponse> => {
    const current = await requireUser(request);
    const { appearance, ...input } = parse(updatePreferencesSchema, request.body);
    const user = await prisma.user.update({
      where: { id: current.id },
      data: { ...input, ...(appearance && { appearance: { ...readAppearance(current.appearance), ...appearance } }) },
    });
    io.to(userRoom(user.id)).emit('preferences:updated', { preferences: toPreferences(user) });
    if (input.shareActivity !== undefined) await publishPresence(user.id, request.log);
    return { user: await toMe(user) };
  });

  async function loadFavorites(userId: string): Promise<FavoritesResponse> {
    const [favorites, pins] = await Promise.all([
      prisma.favorite.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: { channelId: true, channel: { select: { type: true, name: true, serverId: true, server: { select: { name: true } } } } },
      }),
      prisma.channelRecipient.findMany({ where: { userId, pinnedAt: { not: null } }, orderBy: { pinnedAt: 'asc' }, select: { channelId: true } }),
    ]);
    // Channels the user can no longer see stay stored (access may come back) but aren't listed.
    const visible = await Promise.all(
      favorites.map(({ channelId, channel }) =>
        loadChannelAccess(channelId, userId).then(
          (): FavoriteChannel => ({
            id: channelId,
            type: channel.type,
            serverId: channel.serverId,
            serverName: channel.server?.name ?? null,
            name: channel.name,
          }),
          (error: unknown) => {
            if (error instanceof ApiError && error.statusCode === 404) return null;
            throw error;
          },
        ),
      ),
    );
    return { channels: visible.filter((c) => c !== null), pinnedDmIds: pins.map((p) => p.channelId) };
  }
  const emitFavorites = async (userId: string) => io.to(userRoom(userId)).emit('favorites:updated', await loadFavorites(userId));

  app.get('/api/favorites', async (request): Promise<FavoritesResponse> => {
    const user = await requireUser(request);
    return loadFavorites(user.id);
  });

  app.put('/api/favorites/:channelId', { config: perUserLimit(60, '1 minute') }, async (request, reply) => {
    const user = await requireUser(request);
    const { channelId } = parse(channelParams, request.params);
    const channel = await loadChannelAccess(channelId, user.id);
    if (channel.type === 'THREAD') throw new ApiError(400, 'VALIDATION', 'Konular favorilere eklenemez.');
    if ((await prisma.favorite.count({ where: { userId: user.id } })) >= FAVORITES_MAX) {
      throw new ApiError(409, 'CONFLICT', `En fazla ${FAVORITES_MAX} favori ekleyebilirsin.`);
    }
    await prisma.favorite.createMany({ data: { userId: user.id, channelId }, skipDuplicates: true });
    await emitFavorites(user.id);
    return reply.status(204).send();
  });

  app.delete('/api/favorites/:channelId', async (request, reply) => {
    const user = await requireUser(request);
    const { channelId } = parse(channelParams, request.params);
    await prisma.favorite.deleteMany({ where: { userId: user.id, channelId } });
    await emitFavorites(user.id);
    return reply.status(204).send();
  });

  async function setDmPinned(userId: string, channelId: string, pinned: boolean) {
    const { count } = await prisma.channelRecipient.updateMany({
      where: { userId, channelId, channel: { type: { in: ['DM', 'GROUP_DM'] } } },
      data: { pinnedAt: pinned ? new Date() : null },
    });
    if (count === 0) throw new ApiError(404, 'NOT_FOUND', 'Kanal bulunamadı.');
    await emitFavorites(userId);
  }
  app.put('/api/dms/:channelId/pin', { config: perUserLimit(60, '1 minute') }, async (request, reply) => {
    const user = await requireUser(request);
    await setDmPinned(user.id, parse(channelParams, request.params).channelId, true);
    return reply.status(204).send();
  });
  app.delete('/api/dms/:channelId/pin', async (request, reply) => {
    const user = await requireUser(request);
    await setDmPinned(user.id, parse(channelParams, request.params).channelId, false);
    return reply.status(204).send();
  });

  app.get('/api/users/me/expressions', async (request): Promise<ExpressionsResponse> => {
    const user = await requireUser(request);
    const servers = await prisma.server.findMany({
      where: { members: { some: { userId: user.id } } },
      select: {
        id: true,
        name: true,
        iconKey: true,
        emojis: { orderBy: { name: 'asc' } },
        stickers: { orderBy: { name: 'asc' } },
      },
      orderBy: { name: 'asc' },
    });
    const builtIn = {
      id: BUILTIN_EXPRESSIONS_ID,
      name: 'Sisoda',
      iconUrl: `${env.PUBLIC_URL}/logo-mark.png`,
      emojis: (await prisma.serverEmoji.findMany({ where: { serverId: null }, orderBy: { name: 'asc' } })).map(toEmoji),
      stickers: (await prisma.sticker.findMany({ where: { serverId: null }, orderBy: { name: 'asc' } })).map(toSticker),
    };
    return {
      servers: [
        ...servers.map((s) => ({
          id: s.id,
          name: s.name,
          iconUrl: s.iconKey ? fileUrl(s.iconKey) : null,
          emojis: s.emojis.map(toEmoji),
          stickers: s.stickers.map(toSticker),
        })),
        builtIn,
      ].filter((s) => s.emojis.length > 0 || s.stickers.length > 0),
    };
  });

  app.put(
    '/api/users/me/avatar',
    { config: { rateLimit: { max: 20, timeWindow: '1 hour', keyGenerator: userRateLimitKey } } },
    async (request): Promise<MeResponse> => {
      const current = await requireUser(request);
      const upload = await readUpload(request, 'avatar', AVATAR_MAX_BYTES);
      const key = `avatars/${randomUUID()}.webp`;
      await putFile(key, await toSquareWebp(upload.buffer, cropOf(upload.fields)), 'image/webp');
      let user: User;
      try {
        user = await prisma.user.update({ where: { id: current.id }, data: { avatarKey: key } });
      } catch (error) {
        await deleteFiles([key], request.log);
        throw error;
      }
      if (current.avatarKey) await deleteFiles([current.avatarKey], request.log);
      await emitUserUpdated(user.id);
      return { user: await toMe(user) };
    },
  );

  app.delete('/api/users/me/avatar', async (request): Promise<MeResponse> => {
    const current = await requireUser(request);
    if (!current.avatarKey) return { user: await toMe(current) };
    const user = await prisma.user.update({ where: { id: current.id }, data: { avatarKey: null } });
    await deleteFiles([current.avatarKey], request.log);
    await emitUserUpdated(user.id);
    return { user: await toMe(user) };
  });

  app.put(
    '/api/users/me/banner',
    { config: { rateLimit: { max: 20, timeWindow: '1 hour', keyGenerator: userRateLimitKey } } },
    async (request): Promise<MeResponse> => {
      const current = await requireUser(request);
      const upload = await readUpload(request, 'banner', BANNER_MAX_BYTES);
      const key = `banners/${randomUUID()}.webp`;
      await putFile(key, await toBannerWebp(upload.buffer, cropOf(upload.fields)), 'image/webp');
      let user: User;
      try {
        user = await prisma.user.update({ where: { id: current.id }, data: { bannerKey: key } });
      } catch (error) {
        await deleteFiles([key], request.log);
        throw error;
      }
      if (current.bannerKey) await deleteFiles([current.bannerKey], request.log);
      await emitUserUpdated(user.id);
      return { user: await toMe(user) };
    },
  );

  app.delete('/api/users/me/banner', async (request): Promise<MeResponse> => {
    const current = await requireUser(request);
    if (!current.bannerKey) return { user: await toMe(current) };
    const user = await prisma.user.update({ where: { id: current.id }, data: { bannerKey: null } });
    await deleteFiles([current.bannerKey], request.log);
    await emitUserUpdated(user.id);
    return { user: await toMe(user) };
  });

  async function setPlaying(userId: string, name: string | null) {
    const countKey = `activity-set:${userId}`;
    const count = await redis.incr(countKey);
    if (count === 1) await redis.expire(countKey, 60);
    if (count > 10) return;
    const previous = await redis.get(activityKey('playing', userId));
    const before = previous ? (JSON.parse(previous) as Extract<Activity, { type: 'PLAYING' }>) : null;
    const activity: Activity | null = name
      ? { type: 'PLAYING', name, startedAt: before?.name === name ? before.startedAt : new Date().toISOString() }
      : null;
    await setActivity('playing', userId, activity, 150);
    if (before?.name !== activity?.name) await publishPresence(userId, app.log);
  }

  async function setDesktopListening(userId: string, playing: DesktopListening | null) {
    const countKey = `activity-listening:${userId}`;
    const count = await redis.incr(countKey);
    if (count === 1) await redis.expire(countKey, 60);
    if (count > 10) return;
    if (!playing) return clearListening('desktop', userId, app.log);
    const { positionMs, durationMs } = playing;
    const startedAt = Date.now() - (positionMs ?? 0);
    const activity: Extract<Activity, { type: 'LISTENING' }> = {
      type: 'LISTENING',
      source: 'SPOTIFY',
      track: playing.track,
      artists: playing.artists,
      album: playing.album || null,
      url: playing.spotifyTrackId ? `https://open.spotify.com/track/${playing.spotifyTrackId}` : null,
      startedAt: new Date(startedAt).toISOString(),
      endsAt: positionMs !== null && durationMs !== null ? new Date(startedAt + durationMs).toISOString() : null,
    };
    await setListening('desktop', userId, activity, 150, app.log);
  }

  io.on('connection', (socket) => {
    const { userId } = socket.data;
    const update = (state: 'idle' | 'active' | 'gone') =>
      setSocketPresence(userId, socket.id, state, app.log).catch((err: unknown) =>
        app.log.error({ err, userId }, 'presence update failed'),
      );
    update('active');
    socket.on('presence:attention', async (payload) => {
      const parsed = attentionPayload.safeParse(payload);
      if (parsed.success && !(await overLimit(`sisoda-rl-attention:${userId}`, 20, 10_000))) socket.data.attentive = parsed.data.active;
    });
    socket.on('presence:idle', async (payload) => {
      const parsed = idlePayload.safeParse(payload);
      // Each flip reaches every server and friend of the user.
      if (parsed.success && !(await overLimit(`sisoda-rl-idle:${userId}`, 10, 10_000))) update(parsed.data.idle ? 'idle' : 'active');
    });
    // The desktop app repeats the running game every minute; the key lapses a while after it stops.
    socket.on('activity:set', (payload) => {
      const parsed = playingActivitySchema.safeParse(payload);
      if (!parsed.success) return;
      setPlaying(userId, parsed.data?.name ?? null).catch((err: unknown) => app.log.error({ err, userId }, 'activity update failed'));
    });
    // Same rhythm for the track the Spotify app plays.
    socket.on('activity:listening', (payload) => {
      const parsed = desktopListeningSchema.safeParse(payload);
      if (!parsed.success) return;
      setDesktopListening(userId, parsed.data).catch((err: unknown) => app.log.error({ err, userId }, 'listening update failed'));
    });
    socket.on('disconnect', () => update('gone'));
  });
}
