import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { createThreadSchema, forumPostTagIdsSchema, isForumType, Permission, type JoinedThreadsResponse, type ThreadSummary } from '@sisoda/shared';
import { audit } from '../audit.ts';
import { enforceAutoMod } from '../automod.ts';
import { perUserLimit, requireUser } from '../auth.ts';
import {
  assertCanWrite,
  assertNotArchived,
  channelRooms,
  emitThreadJoined,
  emitThreadUpserted,
  joinedThreadSelect,
  loadChannelAccess,
  managesThreads,
  threadSummarySelect,
  toJoinedThread,
  toThreadSummary,
  type ChannelAccess,
} from '../channels.ts';
import { prisma } from '../db.ts';
import { isLeader } from '../env.ts';
import { ApiError, parse, violatedUniqueIndex } from '../errors.ts';
import { embedImageKeysWhere } from '../embeds.ts';
import { deleteFiles } from '../files.ts';
import type { Prisma } from '../generated/prisma/client.ts';
import { can, getAuthz, invalidateAuthz, permissionsIn } from '../permissions.ts';
import { checkPostTags, emitForumPost } from './forums.ts';
import { io, userRoom } from '../realtime.ts';
import { emitMessage, messageInclude, toMessages } from './messages.ts';

const AUTO_ARCHIVE_MS = 7 * 24 * 60 * 60 * 1000;
const ARCHIVED_LISTED = 50;

const id = z.uuid({ error: 'Geçersiz kimlik.' });
const updateThreadSchema = z
  .object({
    name: createThreadSchema.shape.name,
    archived: z.boolean(),
    locked: z.boolean(),
    // Forum posts only.
    pinned: z.boolean(),
    tagIds: forumPostTagIdsSchema,
  })
  .partial()
  .refine((value) => Object.values(value).some((v) => v !== undefined), { error: 'Değişiklik yok.' });

const notFound = () => new ApiError(404, 'NOT_FOUND', 'Konu bulunamadı.');

async function loadThread(threadId: string, userId: string) {
  const thread = await loadChannelAccess(threadId, userId).catch((err: unknown) => {
    throw err instanceof ApiError ? notFound() : err;
  });
  if (thread.type !== 'THREAD' || !thread.parentId || !thread.serverId) throw notFound();
  return { ...thread, parentId: thread.parentId, serverId: thread.serverId };
}

// The starter message shows its thread, so it goes out again when the thread appears or goes.
async function emitStarter(channel: ChannelAccess, messageId: string | null) {
  if (!messageId) return;
  const row = await prisma.message.findUnique({ where: { id: messageId }, include: messageInclude });
  if (!row) return;
  const [message] = await toMessages([row], null);
  if (message) await emitMessage('message:updated', channel, message);
}

// Deletes the thread and its notification settings; returns the stored files to remove once committed.
export async function deleteThreadRows(tx: Prisma.TransactionClient, threadId: string) {
  const attachments = await tx.attachment.findMany({ where: { channelId: threadId }, select: { key: true } });
  const embedImages = await embedImageKeysWhere(tx, { channelId: threadId });
  await tx.notificationSetting.deleteMany({ where: { scopeId: threadId } });
  await tx.channel.delete({ where: { id: threadId } });
  return [...attachments.map((a) => a.key), ...embedImages];
}

export async function threadRoutes(app: FastifyInstance) {
  async function archiveIdleThreads() {
    const cutoff = new Date(Date.now() - AUTO_ARCHIVE_MS);
    const rows = await prisma.$queryRaw<{ id: string }[]>`
      UPDATE channels c SET archived_at = now() AT TIME ZONE 'UTC'
      WHERE c.type = 'THREAD' AND c.archived_at IS NULL
        AND COALESCE((SELECT max(m.created_at) FROM messages m WHERE m.channel_id = c.id), c.created_at) < ${cutoff}
      RETURNING c.id`;
    for (const { id: threadId } of rows) await emitThreadUpserted(threadId);
    if (rows.length > 0) app.log.info({ count: rows.length }, 'idle threads archived');
  }
  const runArchive = () => archiveIdleThreads().catch((err: unknown) => app.log.error({ err }, 'thread auto-archive failed'));
  if (isLeader) {
    app.addHook('onReady', async () => void runArchive());
    const timer = setInterval(runArchive, 60 * 60 * 1000);
    app.addHook('onClose', async () => clearInterval(timer));
  }

  // Without a message id the thread starts empty.
  const createThread = async (request: FastifyRequest, reply: FastifyReply): Promise<{ thread: ThreadSummary }> => {
    const user = await requireUser(request);
    const { channelId, messageId = null } = parse(z.object({ channelId: id, messageId: id.optional() }), request.params);
    const parent = await loadChannelAccess(channelId, user.id);
    if ((parent.type !== 'TEXT' && parent.type !== 'ANNOUNCEMENT') || !parent.serverId) throw new ApiError(400, 'VALIDATION', 'Konu yalnızca metin kanallarında açılabilir.');
    assertCanWrite(parent, Permission.CREATE_THREADS, 'Bu kanalda konu açma iznin yok.');
    const { name } = parse(createThreadSchema, request.body);
    await enforceAutoMod(parent, { userId: user.id }, [name], 'text', request.log);
    if (messageId) {
      const starter = await prisma.message.findFirst({ where: { id: messageId, channelId }, select: { id: true } });
      if (!starter) throw new ApiError(404, 'NOT_FOUND', 'Mesaj bulunamadı.');
    }
    let thread;
    try {
      thread = await prisma.channel.create({
        data: {
          serverId: parent.serverId,
          parentId: channelId,
          starterMessageId: messageId,
          ownerId: user.id,
          name,
          type: 'THREAD',
          threadMembers: { create: { userId: user.id } },
        },
        select: threadSummarySelect,
      });
    } catch (error) {
      if (violatedUniqueIndex(error) === 'channels_starter_message_id_key') {
        throw new ApiError(409, 'CONFLICT', 'Bu mesajdan zaten bir konu açılmış.');
      }
      throw error;
    }
    invalidateAuthz(parent.serverId);
    await emitThreadUpserted(thread.id);
    await emitThreadJoined(thread.id, user.id);
    await emitStarter(parent, messageId);
    reply.status(201);
    return { thread: toThreadSummary(thread) };
  };
  app.post('/api/channels/:channelId/threads', { config: perUserLimit(10, '1 minute') }, createThread);
  app.post('/api/channels/:channelId/messages/:messageId/threads', { config: perUserLimit(10, '1 minute') }, createThread);

  app.get('/api/channels/:channelId/threads', async (request): Promise<{ threads: ThreadSummary[] }> => {
    const user = await requireUser(request);
    const { channelId } = parse(z.object({ channelId: id }), request.params);
    const parent = await loadChannelAccess(channelId, user.id);
    if (parent.type !== 'TEXT' && !isForumType(parent.type) && parent.type !== 'ANNOUNCEMENT' && parent.type !== 'BOARD') return { threads: [] };
    const [active, archived] = await Promise.all([
      prisma.channel.findMany({ where: { parentId: channelId, archivedAt: null }, select: threadSummarySelect }),
      prisma.channel.findMany({
        where: { parentId: channelId, archivedAt: { not: null } },
        select: threadSummarySelect,
        orderBy: { archivedAt: 'desc' },
        take: ARCHIVED_LISTED,
      }),
    ]);
    const byActivity = (a: ThreadSummary, b: ThreadSummary) => (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? '');
    return { threads: [...active.map(toThreadSummary).sort(byActivity), ...archived.map(toThreadSummary)] };
  });

  app.get('/api/threads/joined', async (request): Promise<JoinedThreadsResponse> => {
    const user = await requireUser(request);
    const rows = await prisma.channel.findMany({
      where: { type: 'THREAD', archivedAt: null, threadMembers: { some: { userId: user.id } }, server: { members: { some: { userId: user.id } } } },
      select: joinedThreadSelect,
      orderBy: { id: 'asc' },
    });
    const serverIds = [...new Set(rows.flatMap((r) => (r.serverId ? [r.serverId] : [])))];
    const authzById = new Map(await Promise.all(serverIds.map(async (sid) => [sid, await getAuthz(sid)] as const)));
    return {
      threads: rows.flatMap((row) => {
        const authz = row.serverId ? authzById.get(row.serverId) : null;
        if (!row.serverId || !row.parentId || !authz || !can(permissionsIn(authz, user.id, row.parentId), Permission.VIEW_CHANNEL)) return [];
        return [toJoinedThread(row, row.serverId)];
      }),
    };
  });

  app.put('/api/threads/:threadId/members/@me', { config: perUserLimit(60, '1 minute') }, async (request, reply) => {
    const user = await requireUser(request);
    const { threadId } = parse(z.object({ threadId: id }), request.params);
    await loadThread(threadId, user.id);
    await prisma.threadMember.createMany({ data: { threadId, userId: user.id }, skipDuplicates: true });
    await emitThreadJoined(threadId, user.id);
    return reply.status(204).send();
  });

  app.delete('/api/threads/:threadId/members/@me', async (request, reply) => {
    const user = await requireUser(request);
    const { threadId } = parse(z.object({ threadId: id }), request.params);
    await prisma.threadMember.deleteMany({ where: { threadId, userId: user.id } });
    io.to(userRoom(user.id)).emit('thread:left', { threadId });
    return reply.status(204).send();
  });

  app.patch('/api/threads/:threadId', async (request): Promise<{ thread: ThreadSummary }> => {
    const user = await requireUser(request);
    const { threadId } = parse(z.object({ threadId: id }), request.params);
    const thread = await loadThread(threadId, user.id);
    assertNotArchived(thread);
    const moderator = managesThreads(thread.permissions);
    if (!moderator) {
      if (thread.ownerId !== user.id) throw new ApiError(403, 'FORBIDDEN', 'Bu konuyu yalnızca açan kişi ya da moderatörler değiştirebilir.');
      if (thread.block) throw thread.block;
    }
    const input = parse(updateThreadSchema, request.body);
    // The owner may lock their own thread; once locked, only moderators open it again.
    if (input.locked === false && thread.lockedAt && !moderator) {
      throw new ApiError(403, 'FORBIDDEN', 'Kilitli konuyu yalnızca moderatörler açabilir.');
    }
    const forumPost = input.pinned !== undefined || input.tagIds !== undefined;
    if (forumPost) {
      const parent = await prisma.channel.findUniqueOrThrow({ where: { id: thread.parentId }, select: { type: true } });
      if (!isForumType(parent.type)) throw new ApiError(400, 'VALIDATION', 'Bu yalnızca forum gönderilerinde yapılabilir.');
    }
    if (input.pinned !== undefined && !moderator) throw new ApiError(403, 'FORBIDDEN', 'Gönderi sabitleme iznin yok.');
    if (input.tagIds) {
      const previous = await prisma.forumPostTag.findMany({ where: { threadId }, select: { tagId: true } });
      await checkPostTags(thread.parentId, thread.permissions, input.tagIds, previous.map((t) => t.tagId));
    }
    if (input.name) await enforceAutoMod(thread, { userId: user.id }, [input.name], 'text', request.log);
    const row = await prisma.$transaction(async (tx) => {
      if (input.tagIds) {
        await tx.forumPostTag.deleteMany({ where: { threadId } });
        await tx.forumPostTag.createMany({ data: input.tagIds.map((tagId) => ({ threadId, tagId })) });
      }
      return tx.channel.update({
        where: { id: threadId },
        data: {
          name: input.name,
          ...(input.archived !== undefined && { archivedAt: input.archived ? (thread.archivedAt ?? new Date()) : null }),
          ...(input.locked !== undefined && { lockedAt: input.locked ? (thread.lockedAt ?? new Date()) : null }),
          ...(input.pinned !== undefined && { pinnedAt: input.pinned ? new Date() : null }),
        },
        select: threadSummarySelect,
      });
    });
    await emitThreadUpserted(threadId);
    await emitForumPost(threadId);
    return { thread: toThreadSummary(row) };
  });

  app.delete('/api/threads/:threadId', async (request, reply) => {
    const user = await requireUser(request);
    const { threadId } = parse(z.object({ threadId: id }), request.params);
    const thread = await loadThread(threadId, user.id);
    if (!managesThreads(thread.permissions)) {
      throw new ApiError(403, 'FORBIDDEN', 'Konu silme iznin yok.');
    }
    const { name, starterMessageId, keys } = await prisma.$transaction(async (tx) => {
      // Same row lock as channel delete: a concurrent upload either commits first or fails its FK.
      const [locked] = await tx.$queryRaw<{ name: string; starter_message_id: string | null }[]>`
        SELECT name, starter_message_id FROM channels WHERE id = ${threadId}::uuid FOR UPDATE`;
      if (!locked) throw notFound();
      return { name: locked.name, starterMessageId: locked.starter_message_id, keys: await deleteThreadRows(tx, threadId) };
    });
    invalidateAuthz(thread.serverId);
    const parent = { id: thread.parentId, serverId: thread.serverId, recipientIds: [] };
    io.to(await channelRooms(parent)).emit('thread:deleted', { serverId: thread.serverId, threadId, parentId: thread.parentId });
    const parentAccess = await loadChannelAccess(thread.parentId, user.id);
    await emitStarter(parentAccess, starterMessageId);
    await audit(thread.serverId, user.id, 'CHANNEL_DELETE', threadId, { name, type: 'THREAD', parentId: thread.parentId });
    await deleteFiles(keys, request.log);
    return reply.status(204).send();
  });
}
