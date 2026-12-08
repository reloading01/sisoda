import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  effectiveNotification,
  inboxReadSchema,
  markChannelsReadSchema,
  MENTION_PATTERN,
  Permission,
  UNREADS_GROUPS_PER_PAGE,
  UNREADS_MESSAGES_PER_CHANNEL,
  unreadsQuerySchema,
  type InboxItem,
  type InboxReason,
  type InboxResponse,
  type Message,
  type MessageLocation,
  type SavedIdsResponse,
  type SavedResponse,
  type UnreadChannel,
  type UnreadChannelType,
  type UnreadGroup,
  type UnreadsResponse,
} from '@sisoda/shared';
import { perUserLimit, requireUser } from '../auth.ts';
import { loadChannelAccess, type ChannelAccess } from '../channels.ts';
import { prisma } from '../db.ts';
import { ApiError, parse } from '../errors.ts';
import { fileUrl } from '../files.ts';
import { can, channelViewers, getAuthz, permissionsIn } from '../permissions.ts';
import { presenceOf } from '../presence.ts';
import { pushMessage, pushRead } from '../push.ts';
import { io, userRoom } from '../realtime.ts';
import { forViewer, loadUnreadStates, markRead, messageInclude, toMessages } from './messages.ts';
import { toSetting } from './users.ts';

const PAGE_SIZE = 30;
const MAX_SAVED = 1000;

const id = z.uuid({ error: 'Geçersiz kimlik.' });
const messageParams = z.object({ messageId: id });
const inboxQuery = z.object({ before: id.optional(), unread: z.stringbool().optional(), kind: z.enum(['mentions', 'highlights']).default('mentions') });
const savedQuery = z.object({ before: id.optional() });

const UNREAD_TYPES: ReadonlySet<string> = new Set<UnreadChannelType>(['TEXT', 'ANNOUNCEMENT', 'THREAD', 'DM', 'GROUP_DM']);
// Stands in for "nothing read yet": every UUIDv7 message id sorts after it.
const NIL_ID = '00000000-0000-0000-0000-000000000000';

const messageNotFound = () => new ApiError(404, 'NOT_FOUND', 'Mesaj bulunamadı.');

const locationRows = (channelIds: string[]) =>
  prisma.channel.findMany({
    where: { id: { in: [...new Set(channelIds)] } },
    select: {
      id: true,
      name: true,
      serverId: true,
      parentId: true,
      server: { select: { name: true } },
      recipients: { select: { user: { select: { id: true, username: true } } }, orderBy: { joinedAt: 'asc' } },
    },
  });

// Where a channel lives, as the viewer sees it (DM names leave the viewer out).
const toLocation = (row: Awaited<ReturnType<typeof locationRows>>[number], viewerId: string): MessageLocation => ({
  serverId: row.serverId,
  serverName: row.server?.name ?? null,
  channelId: row.id,
  channelName:
    row.serverId || row.name
      ? row.name
      : row.recipients
          .filter((r) => r.user.id !== viewerId)
          .map((r) => r.user.username)
          .join(', '),
  threadParentId: row.parentId,
});

export async function loadLocations(channelIds: string[], viewerId: string) {
  const rows = await locationRows(channelIds);
  return new Map(rows.map((row): [string, MessageLocation] => [row.id, toLocation(row, viewerId)]));
}

// Of the given channels, those the user can still read: DMs they are in, server channels with VIEW_CHANNEL.
export async function visibleChannelIds(userId: string, rows: { channel_id: string; server_id: string | null }[]) {
  const dmIds = rows.filter((r) => !r.server_id).map((r) => r.channel_id);
  const recipients = dmIds.length
    ? await prisma.channelRecipient.findMany({ where: { userId, channelId: { in: dmIds } }, select: { channelId: true } })
    : [];
  const serverIds = [...new Set(rows.flatMap((r) => (r.server_id ? [r.server_id] : [])))];
  const authzById = new Map(await Promise.all(serverIds.map(async (sid) => [sid, await getAuthz(sid)] as const)));
  const visible = rows.flatMap((r) => {
    if (!r.server_id) return [];
    const authz = authzById.get(r.server_id);
    return authz && can(permissionsIn(authz, userId, r.channel_id), Permission.VIEW_CHANNEL) ? [r.channel_id] : [];
  });
  return [...visible, ...recipients.map((r) => r.channelId)];
}

async function withLocations<T extends { message: Message }>(entries: T[], viewerId: string) {
  const locations = await loadLocations(
    entries.map((e) => e.message.channelId),
    viewerId,
  );
  return entries.flatMap((entry) => {
    const location = locations.get(entry.message.channelId);
    return location ? [{ ...location, ...entry }] : [];
  });
}

// Inbox rows for a new message, or for people newly mentioned by an edit (edited: true), and the
// pushes for a new one. Mentions beat replies, replies beat roles, roles beat @everyone/@here.
export async function fanOutNotifications(
  channel: ChannelAccess,
  message: Message,
  { edited }: { edited: boolean },
  log: FastifyBaseLogger,
) {
  // Webhook messages notify nobody; author-less system messages (birthdays) do.
  const authorId = message.author?.id ?? null;
  if (!authorId && !message.system) return;
  const viewers = channel.serverId
    ? channel.authz
      ? channelViewers(channel.authz, channel.parentId ?? channel.id)
      : []
    : channel.recipientIds;
  const reasons = new Map<string, InboxReason>();
  if (message.everyoneMention && !edited) {
    let targets = viewers;
    if (message.everyoneMention === 'here') {
      const users = await prisma.user.findMany({ where: { id: { in: viewers } }, select: { id: true, status: true } });
      const presence = await presenceOf(users);
      targets = viewers.filter((uid) => (presence.get(uid) ?? 'OFFLINE') !== 'OFFLINE');
    }
    const [suppressed, suppressedEverywhere] = await Promise.all([
      prisma.notificationSetting.findMany({
        where: { scopeId: channel.serverId ?? '', suppressEveryone: true, userId: { in: targets } },
        select: { userId: true },
      }),
      prisma.user.findMany({ where: { id: { in: targets }, suppressEveryone: true }, select: { id: true } }),
    ]);
    const quiet = new Set([...suppressed.map((row) => row.userId), ...suppressedEverywhere.map((u) => u.id)]);
    for (const uid of targets) if (!quiet.has(uid)) reasons.set(uid, 'EVERYONE');
  }
  const { authz } = channel;
  if (authz && message.mentionRoleIds.length > 0) {
    const targets = viewers.filter((uid) => authz.members.get(uid)?.roleIds.some((roleId) => message.mentionRoleIds.includes(roleId)));
    const [suppressed, suppressedEverywhere] = await Promise.all([
      prisma.notificationSetting.findMany({
        where: { scopeId: authz.serverId, suppressRoles: true, userId: { in: targets } },
        select: { userId: true },
      }),
      prisma.user.findMany({ where: { id: { in: targets }, suppressRoles: true }, select: { id: true } }),
    ]);
    const quiet = new Set([...suppressed.map((row) => row.userId), ...suppressedEverywhere.map((u) => u.id)]);
    for (const uid of targets) if (!quiet.has(uid)) reasons.set(uid, 'ROLE');
  }
  // A pinged reply lists its original's author among the mentions; named in the text too, it's a mention.
  const replyAuthorId = message.replyTo?.author?.id;
  const named = new Set([...message.content.matchAll(MENTION_PATTERN)].map((match) => match[1]));
  for (const uid of message.mentionIds) reasons.set(uid, uid === replyAuthorId && !named.has(uid) ? 'REPLY' : 'MENTION');
  if (authorId) reasons.delete(authorId);
  const allowed = new Set(viewers);
  for (const uid of reasons.keys()) if (!allowed.has(uid)) reasons.delete(uid);
  if (!edited && !message.silent) {
    pushMessage(channel, message, viewers, new Set(reasons.keys()), log).catch((err: unknown) =>
      log.error({ err, messageId: message.id }, 'push fan-out failed'),
    );
  }
  if (!channel.serverId && authorId && reasons.size > 0) {
    const blocks = await prisma.block.findMany({
      where: {
        OR: [
          { blockerId: authorId, blockedId: { in: [...reasons.keys()] } },
          { blockedId: authorId, blockerId: { in: [...reasons.keys()] } },
        ],
      },
      select: { blockerId: true, blockedId: true },
    });
    for (const block of blocks) reasons.delete(block.blockerId === authorId ? block.blockedId : block.blockerId);
  }
  if (reasons.size === 0) return;

  const created = await prisma.inboxItem.createManyAndReturn({
    data: [...reasons].map(([userId, reason]) => ({ userId, messageId: message.id, channelId: message.channelId, reason })),
    skipDuplicates: true,
    select: { userId: true, reason: true, createdAt: true },
  });
  const [locationRow] = await locationRows([channel.id]);
  if (!locationRow) return;
  for (const row of created) {
    const item: InboxItem = {
      ...toLocation(locationRow, row.userId),
      message,
      reason: row.reason as InboxReason,
      createdAt: row.createdAt.toISOString(),
      readAt: null,
    };
    io.to(userRoom(row.userId)).emit('inbox:new', { item });
  }
}

export async function inboxRoutes(app: FastifyInstance) {
  app.get('/api/inbox', async (request): Promise<InboxResponse> => {
    const user = await requireUser(request);
    const { before, unread, kind } = parse(inboxQuery, request.query);
    const channels = await prisma.$queryRaw<{ channel_id: string; server_id: string | null }[]>`
      SELECT c.id AS channel_id, c.server_id FROM channels c
      WHERE c.id IN (SELECT DISTINCT i.channel_id FROM inbox_items i WHERE i.user_id = ${user.id}::uuid)`;
    const where = {
      userId: user.id,
      reason: kind === 'highlights' ? 'HIGHLIGHT' : { not: 'HIGHLIGHT' },
      channelId: { in: await visibleChannelIds(user.id, channels) },
    };
    const [rows, unreadCount] = await Promise.all([
      prisma.inboxItem.findMany({
        where: { ...where, ...(unread && { readAt: null }), ...(before && { messageId: { lt: before } }) },
        include: { message: { include: messageInclude } },
        orderBy: { messageId: 'desc' },
        take: PAGE_SIZE + 1,
      }),
      prisma.inboxItem.count({ where: { ...where, readAt: null } }),
    ]);
    const page = rows.slice(0, PAGE_SIZE);
    const messages = await toMessages(
      page.map((r) => r.message),
      user.id,
    );
    const entries = page.map((row, i) => ({
      message: messages[i] as Message,
      reason: row.reason as InboxReason,
      createdAt: row.createdAt.toISOString(),
      readAt: row.readAt?.toISOString() ?? null,
    }));
    return { items: await withLocations(entries, user.id), unreadCount, hasMore: rows.length > PAGE_SIZE };
  });

  app.post('/api/inbox/read', async (request, reply) => {
    const user = await requireUser(request);
    const { messageIds } = parse(inboxReadSchema, request.body ?? {});
    const { count } = await prisma.inboxItem.updateMany({
      where: { userId: user.id, readAt: null, ...(messageIds && { messageId: { in: messageIds } }) },
      data: { readAt: new Date() },
    });
    if (count > 0) io.to(userRoom(user.id)).emit('inbox:read', { messageIds: messageIds ?? null });
    return reply.status(204).send();
  });

  app.get('/api/unreads', async (request): Promise<UnreadsResponse> => {
    const user = await requireUser(request);
    const { before } = parse(unreadsQuerySchema, request.query);
    const { rows, authzById } = await loadUnreadStates(user.id);
    const pending = rows.filter((r) => r.last_message_id && r.last_message_id > (r.last_read_message_id ?? ''));
    if (pending.length === 0) return { groups: [], all: [], hasMore: false };
    const [channels, settingRows, blocks] = await Promise.all([
      prisma.channel.findMany({
        where: { id: { in: pending.map((r) => r.channel_id) } },
        select: {
          id: true,
          type: true,
          parentId: true,
          archivedAt: true,
          nsfw: true,
          parent: { select: { nsfw: true, type: true } },
          server: { select: { name: true, iconKey: true, defaultNotificationLevel: true } },
          recipients: { select: { userId: true } },
          threadMembers: { where: { userId: user.id }, select: { userId: true } },
        },
      }),
      prisma.notificationSetting.findMany({ where: { userId: user.id } }),
      prisma.block.findMany({ where: { OR: [{ blockerId: user.id }, { blockedId: user.id }] } }),
    ]);
    const settings = settingRows.map(toSetting);
    const blocked = [...new Set(blocks.map((b) => (b.blockerId === user.id ? b.blockedId : b.blockerId)))];
    const ageConfirmed = user.isBot || user.ageConfirmedAt !== null;
    const byId = new Map(channels.map((c) => [c.id, c]));
    // The channel list's badge rules (web unread.ts useEffectiveUnread): open threads count once joined,
    // forum and media posts always, as they are what those channels show unread.
    const candidates = pending.flatMap((row) => {
      const channel = byId.get(row.channel_id);
      if (!channel || !UNREAD_TYPES.has(channel.type)) return [];
      const post = channel.parent?.type === 'FORUM' || channel.parent?.type === 'MEDIA';
      if (channel.type === 'THREAD' && (channel.archivedAt || (channel.threadMembers.length === 0 && !post))) return [];
      if (!ageConfirmed && (channel.parent?.nsfw ?? channel.nsfw)) return [];
      if (channel.type === 'DM' && channel.recipients.some((r) => blocked.includes(r.userId))) return [];
      const authz = row.server_id ? authzById.get(row.server_id) : undefined;
      const { level, muted } = effectiveNotification(
        settings,
        row.server_id,
        channel.id,
        channel.parentId,
        authz?.channelCategories.get(channel.parentId ?? channel.id) ?? null,
        channel.type === 'THREAD' || undefined,
        channel.server?.defaultNotificationLevel,
      );
      const mentionCount = level === 'NONE' || (muted && !row.server_id) ? 0 : row.mention_count;
      if (muted && mentionCount === 0) return [];
      return [{ row, channel, mentionCount, lastMessageId: row.last_message_id as string, lastRead: row.last_read_message_id ?? NIL_ID }];
    });
    if (candidates.length === 0) return { groups: [], all: [], hasMore: false };

    // Own messages and, in DMs, blocked people's don't count and aren't listed.
    const arrays = (list: typeof candidates) =>
      [list.map((c) => c.channel.id), list.map((c) => c.lastRead), list.map((c) => c.row.server_id === null)] as const;
    const [allIds, allReads, allDms] = arrays(candidates);
    const counts = await prisma.$queryRaw<{ channel_id: string; unread: number }[]>`
      SELECT r.channel_id, (SELECT count(*)::int FROM messages m
        WHERE m.channel_id = r.channel_id AND m.id > r.last_read AND m.author_id IS DISTINCT FROM ${user.id}::uuid AND m.imported_id IS NULL
          AND (NOT r.dm OR m.author_id IS NULL OR m.author_id <> ALL(${blocked}::uuid[]))) AS unread
      FROM unnest(${allIds}::uuid[], ${allReads}::uuid[], ${allDms}::boolean[]) AS r(channel_id, last_read, dm)`;
    const unreadCounts = new Map(counts.map((c) => [c.channel_id, c.unread]));
    const counted = candidates.flatMap((c) => {
      const unreadCount = unreadCounts.get(c.channel.id) ?? 0;
      return unreadCount > 0 ? [{ ...c, unreadCount }] : [];
    });

    const byGroup = new Map<string | null, typeof counted>();
    for (const c of counted) byGroup.set(c.row.server_id, [...(byGroup.get(c.row.server_id) ?? []), c]);
    const sorted = [...byGroup.values()]
      .map((list) => list.sort((a, b) => b.lastMessageId.localeCompare(a.lastMessageId)))
      .sort((a, b) => b[0]!.lastMessageId.localeCompare(a[0]!.lastMessageId));
    const after = sorted.filter((list) => !before || list[0]!.lastMessageId < before);
    const page = after.slice(0, UNREADS_GROUPS_PER_PAGE);

    const [pageIds, pageReads, pageDms] = arrays(page.flat());
    const messageIds = await prisma.$queryRaw<{ id: string }[]>`
      SELECT x.id FROM unnest(${pageIds}::uuid[], ${pageReads}::uuid[], ${pageDms}::boolean[]) AS r(channel_id, last_read, dm)
      CROSS JOIN LATERAL (SELECT m.id FROM messages m
        WHERE m.channel_id = r.channel_id AND m.id > r.last_read AND m.author_id IS DISTINCT FROM ${user.id}::uuid AND m.imported_id IS NULL
          AND (NOT r.dm OR m.author_id IS NULL OR m.author_id <> ALL(${blocked}::uuid[]))
        ORDER BY m.id LIMIT ${UNREADS_MESSAGES_PER_CHANNEL}) x`;
    const [messageRows, locations] = await Promise.all([
      prisma.message.findMany({ where: { id: { in: messageIds.map((m) => m.id) } }, include: messageInclude, orderBy: { id: 'asc' } }),
      loadLocations(pageIds, user.id),
    ]);
    const messages = forViewer(user, await toMessages(messageRows, user.id));

    const groups = page.map((list): UnreadGroup => {
      const server = list[0]!.channel.server;
      return {
        serverId: list[0]!.row.server_id,
        serverName: server?.name ?? null,
        serverIconUrl: server?.iconKey ? fileUrl(server.iconKey) : null,
        channels: list.flatMap((c): UnreadChannel[] => {
          const location = locations.get(c.channel.id);
          if (!location) return [];
          return [
            {
              ...location,
              channelType: c.channel.type as UnreadChannelType,
              lastReadMessageId: c.row.last_read_message_id,
              lastMessageId: c.lastMessageId,
              unreadCount: c.unreadCount,
              mentionCount: c.mentionCount,
              messages: messages.filter((m) => m.channelId === c.channel.id),
            },
          ];
        }),
      };
    });
    return {
      groups,
      all: sorted.flat().map((c) => ({ channelId: c.channel.id, lastMessageId: c.lastMessageId })),
      hasMore: after.length > page.length,
    };
  });

  app.post('/api/unreads/read', { config: perUserLimit(30, '1 minute') }, async (request, reply) => {
    const user = await requireUser(request);
    const { channels } = parse(markChannelsReadSchema, request.body);
    const messages = await prisma.message.findMany({
      where: { id: { in: channels.map((c) => c.messageId) } },
      select: { id: true, channelId: true },
    });
    const channelOf = new Map(messages.map((m) => [m.id, m.channelId]));
    await Promise.all(
      channels.map(async ({ channelId, messageId }) => {
        await loadChannelAccess(channelId, user.id);
        if (channelOf.get(messageId) !== channelId) throw messageNotFound();
      }),
    );
    for (const { channelId, messageId } of channels) {
      if (await markRead(prisma, user.id, channelId, messageId)) {
        io.to(userRoom(user.id)).emit('read:updated', { channelId, lastReadMessageId: messageId });
      }
      await pushRead(user.id, channelId, messageId, request.log);
    }
    return reply.status(204).send();
  });

  app.get('/api/saved', async (request): Promise<SavedResponse> => {
    const user = await requireUser(request);
    const { before } = parse(savedQuery, request.query);
    const cursor = before
      ? await prisma.savedMessage.findUnique({ where: { userId_messageId: { userId: user.id, messageId: before } } })
      : null;
    const channels = await prisma.$queryRaw<{ channel_id: string; server_id: string | null }[]>`
      SELECT DISTINCT m.channel_id, c.server_id FROM saved_messages s
      JOIN messages m ON m.id = s.message_id JOIN channels c ON c.id = m.channel_id
      WHERE s.user_id = ${user.id}::uuid`;
    const rows = await prisma.savedMessage.findMany({
      where: {
        userId: user.id,
        message: { channelId: { in: await visibleChannelIds(user.id, channels) } },
        ...(cursor && {
          OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, messageId: { lt: cursor.messageId } }],
        }),
      },
      include: { message: { include: messageInclude } },
      orderBy: [{ createdAt: 'desc' }, { messageId: 'desc' }],
      take: PAGE_SIZE + 1,
    });
    const page = rows.slice(0, PAGE_SIZE);
    const messages = await toMessages(
      page.map((r) => r.message),
      user.id,
    );
    const entries = page.map((row, i) => ({ message: messages[i] as Message, savedAt: row.createdAt.toISOString() }));
    return { items: await withLocations(entries, user.id), hasMore: rows.length > PAGE_SIZE };
  });

  app.get('/api/saved/ids', async (request): Promise<SavedIdsResponse> => {
    const user = await requireUser(request);
    const rows = await prisma.savedMessage.findMany({ where: { userId: user.id }, select: { messageId: true } });
    return { messageIds: rows.map((r) => r.messageId) };
  });

  app.put('/api/saved/:messageId', async (request, reply) => {
    const user = await requireUser(request);
    const { messageId } = parse(messageParams, request.params);
    const message = await prisma.message.findUnique({ where: { id: messageId }, select: { channelId: true } });
    if (!message) throw messageNotFound();
    // 404 for channels the user can't read, the same as an unknown message.
    await loadChannelAccess(message.channelId, user.id).catch((error: unknown) => {
      throw error instanceof ApiError && error.statusCode === 404 ? messageNotFound() : error;
    });
    if ((await prisma.savedMessage.count({ where: { userId: user.id } })) >= MAX_SAVED) {
      throw new ApiError(409, 'CONFLICT', `En fazla ${MAX_SAVED} mesaj kaydedebilirsin.`);
    }
    await prisma.savedMessage.createMany({ data: { userId: user.id, messageId }, skipDuplicates: true });
    io.to(userRoom(user.id)).emit('saved:updated', { messageId, saved: true });
    return reply.status(204).send();
  });

  app.delete('/api/saved/:messageId', async (request, reply) => {
    const user = await requireUser(request);
    const { messageId } = parse(messageParams, request.params);
    await prisma.savedMessage.deleteMany({ where: { userId: user.id, messageId } });
    io.to(userRoom(user.id)).emit('saved:updated', { messageId, saved: false });
    return reply.status(204).send();
  });
}
