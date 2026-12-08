import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  BOARD_DEFAULT_COLUMNS,
  boardCommentSchema,
  boardQuerySchema,
  createBoardCardSchema,
  displayNameOf,
  moveBoardCardSchema,
  Permission,
  updateBoardCardSchema,
  updateBoardColumnsSchema,
  type BoardCard,
  type BoardCardResponse,
  type BoardColumn,
  type BoardCommentResponse,
  type BoardLabel,
  type BoardResponse,
} from '@sisoda/shared';
import { audit } from '../audit.ts';
import { enforceAutoMod } from '../automod.ts';
import { perUserLimit, requireUser } from '../auth.ts';
import { assertAgeConfirmed, assertCanWrite, assertNotArchived, channelRooms, emitThreadUpserted, loadChannelAccess, type ChannelAccess } from '../channels.ts';
import { prisma } from '../db.ts';
import { ApiError, parse } from '../errors.ts';
import { deleteFiles } from '../files.ts';
import type { Prisma } from '../generated/prisma/client.ts';
import type { Language } from '../i18n.ts';
import { can, invalidateAuthz, permissionsIn, requirePermission } from '../permissions.ts';
import { sendPush } from '../push.ts';
import { io } from '../realtime.ts';
import { fanOutNotifications } from './inbox.ts';
import { createMessage, emitMessage, messageInclude, NO_SEND, toMessages } from './messages.ts';
import { deleteThreadRows } from './threads.ts';

const ASSIGN_PUSH_TTL_SECONDS = 24 * 60 * 60;

const id = z.uuid({ error: 'Geçersiz kimlik.' });
const boardParams = z.object({ channelId: id });
const cardParams = z.object({ channelId: id, cardId: id });

const invalid = (field: string, message: string) => new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { [field]: message });
const cardNotFound = () => new ApiError(404, 'NOT_FOUND', 'Kart bulunamadı.');
const columnNotFound = () => invalid('columnId', 'Sütun bulunamadı.');
const NO_REMOVE = 'Bu kartı yalnızca açan kişi ya da mesajları yönetebilenler silebilir veya arşivleyebilir.';

const cardSelect = {
  id: true,
  channelId: true,
  columnId: true,
  position: true,
  title: true,
  description: true,
  dueAt: true,
  labels: true,
  creatorId: true,
  threadId: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
  assignees: { select: { userId: true } },
  thread: { select: { _count: { select: { messages: true } } } },
} satisfies Prisma.BoardCardSelect;
type CardRow = Prisma.BoardCardGetPayload<{ select: typeof cardSelect }>;

const toCard = (row: CardRow): BoardCard => ({
  id: row.id,
  channelId: row.channelId,
  columnId: row.columnId,
  position: row.position,
  title: row.title,
  description: row.description,
  assigneeIds: row.assignees.map((a) => a.userId),
  dueAt: row.dueAt?.toISOString() ?? null,
  labels: row.labels as unknown as BoardLabel[],
  creatorId: row.creatorId,
  threadId: row.threadId,
  commentCount: row.thread?._count.messages ?? 0,
  archived: row.archivedAt !== null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

async function loadBoard(channelId: string, userId: string) {
  const board = await loadChannelAccess(channelId, userId);
  if (board.type !== 'BOARD' || !board.serverId || !board.authz) throw new ApiError(400, 'VALIDATION', 'Bu kanal bir pano değil.');
  return { ...board, serverId: board.serverId, authz: board.authz };
}
type Board = Awaited<ReturnType<typeof loadBoard>>;

// Every write that changes a board's order or columns takes this lock first, so they run one at a time.
const lockBoard = (tx: Prisma.TransactionClient, channelId: string) =>
  tx.$executeRaw`SELECT 1 FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;

const columnsOf = (db: Prisma.TransactionClient, channelId: string): Promise<BoardColumn[]> =>
  db.boardColumn.findMany({ where: { channelId }, orderBy: [{ position: 'asc' }, { id: 'asc' }], select: { id: true, name: true } });

// Boards made by templates, imports or duplication start without columns and get the defaults here.
async function ensureColumns(channelId: string) {
  const columns = await columnsOf(prisma, channelId);
  if (columns.length > 0) return columns;
  return prisma.$transaction(async (tx) => {
    await lockBoard(tx, channelId);
    if ((await tx.boardColumn.count({ where: { channelId } })) === 0) {
      await tx.boardColumn.createMany({ data: BOARD_DEFAULT_COLUMNS.map((name, position) => ({ channelId, name, position })) });
    }
    return columnsOf(tx, channelId);
  });
}

async function columnOrder(tx: Prisma.TransactionClient, columnId: string) {
  const rows = await tx.boardCard.findMany({
    where: { columnId, archivedAt: null },
    orderBy: [{ position: 'asc' }, { id: 'asc' }],
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

async function writeOrder(tx: Prisma.TransactionClient, cardIds: string[]) {
  if (cardIds.length === 0) return;
  await tx.$executeRaw`
    UPDATE board_cards b SET position = (o.ord - 1)::int
    FROM unnest(${cardIds}::uuid[]) WITH ORDINALITY AS o(id, ord)
    WHERE b.id = o.id`;
}

async function nextPosition(tx: Prisma.TransactionClient, columnId: string) {
  const { _max } = await tx.boardCard.aggregate({ where: { columnId, archivedAt: null }, _max: { position: true } });
  return (_max.position ?? -1) + 1;
}

async function loadCard(board: Board, cardId: string) {
  const row = await prisma.boardCard.findFirst({ where: { id: cardId, channelId: board.id }, select: cardSelect });
  if (!row) throw cardNotFound();
  return row;
}

const isModerator = (board: Board) => can(board.permissions, Permission.MANAGE_MESSAGES);

// Deleting and archiving: moderators, or the card's creator while they may write on the board.
function assertCanRemove(board: Board, card: { creatorId: string | null }, userId: string) {
  if (isModerator(board)) return assertNotArchived(board);
  if (card.creatorId !== userId) throw new ApiError(403, 'FORBIDDEN', NO_REMOVE);
  assertCanWrite(board, Permission.SEND_MESSAGES, NO_SEND);
}

// Only members who can see the board can be assigned; ones already on the card stay even after leaving.
function assertAssignable(board: Board, userIds: string[]) {
  for (const userId of userIds) {
    if (!board.authz.members.has(userId) || !can(permissionsIn(board.authz, userId, board.id), Permission.VIEW_CHANNEL)) {
      throw invalid('assigneeIds', 'Kart yalnızca bu panoyu görebilen üyelere atanabilir.');
    }
  }
}

async function emitCard(board: Board, cardId: string) {
  const row = await prisma.boardCard.findUniqueOrThrow({ where: { id: cardId }, select: cardSelect });
  const card = toCard(row);
  io.to(await channelRooms(board)).emit('boardCard:upserted', { serverId: board.serverId, card });
  return card;
}

// The card's thread, made on first use. It takes the board's slow mode, like forum posts.
async function ensureThread(board: Board, cardId: string) {
  const { threadId, created } = await prisma.$transaction(async (tx) => {
    const [card] = await tx.$queryRaw<{ thread_id: string | null; title: string; creator_id: string | null }[]>`
      SELECT thread_id, title, creator_id FROM board_cards WHERE id = ${cardId}::uuid AND channel_id = ${board.id}::uuid FOR UPDATE`;
    if (!card) throw cardNotFound();
    if (card.thread_id) return { threadId: card.thread_id, created: false };
    const thread = await tx.channel.create({
      data: {
        serverId: board.serverId,
        parentId: board.id,
        ownerId: card.creator_id,
        name: card.title,
        type: 'THREAD',
        slowModeSeconds: board.slowModeSeconds,
      },
      select: { id: true },
    });
    await tx.boardCard.update({ where: { id: cardId }, data: { threadId: thread.id } });
    return { threadId: thread.id, created: true };
  });
  // Permissions and notifications look the new thread's parent up in the cached map.
  if (created) invalidateAuthz(board.serverId);
  return threadId;
}

// A line the server posts in the card's thread, authored by whoever acted. Silent: the assignment
// push is sent separately, and the "done" line pings nobody.
async function postSystemLine(thread: ChannelAccess, actorId: string, type: 'BOARD_ASSIGN' | 'BOARD_DONE', mentionIds: string[] = []) {
  const row = await prisma.$transaction(async (tx) => {
    if (thread.archivedAt) await tx.channel.update({ where: { id: thread.id }, data: { archivedAt: null } });
    return tx.message.create({
      data: {
        channelId: thread.id,
        authorId: actorId,
        content: '',
        systemType: type,
        silent: true,
        mentions: { createMany: { data: mentionIds.map((userId) => ({ userId })) } },
      },
      include: messageInclude,
    });
  });
  const [message] = await toMessages([row], null);
  if (!message) throw new Error('system message serialization failed');
  await emitMessage('message:created', thread, message);
  await emitThreadUpserted(thread.id);
  return message;
}

const assignedTexts = {
  tr: (actor: string, title: string) => `${actor} seni bir karta atadı: ${title}`,
  en: (actor: string, title: string) => `${actor} assigned you to a card: ${title}`,
};

// New assignees hear about it through the inbox (a mention in the card's thread) and a push.
async function notifyAssigned(board: Board, cardId: string, userIds: string[], actorId: string, log: FastifyBaseLogger) {
  const targets = userIds.filter((userId) => userId !== actorId);
  if (targets.length === 0) return;
  const threadId = await ensureThread(board, cardId);
  const thread = await loadChannelAccess(threadId, actorId);
  const message = await postSystemLine(thread, actorId, 'BOARD_ASSIGN', targets);
  await fanOutNotifications(thread, message, { edited: false }, log);
  const [card, place, actor] = await Promise.all([
    prisma.boardCard.findUniqueOrThrow({ where: { id: cardId }, select: { title: true } }),
    prisma.channel.findUniqueOrThrow({ where: { id: board.id }, select: { name: true, server: { select: { name: true } } } }),
    prisma.serverMember.findUnique({
      where: { serverId_userId: { serverId: board.serverId, userId: actorId } },
      select: { nickname: true, user: { select: { username: true, displayName: true } } },
    }),
  ]);
  const actorName = actor ? (actor.nickname ?? displayNameOf(actor.user)) : '';
  await sendPush(
    targets,
    `card:${cardId}`,
    ASSIGN_PUSH_TTL_SECONDS,
    (language: Language) => ({
      type: 'message',
      title: `${place.server?.name ?? ''} / #${place.name}`,
      body: assignedTexts[language](actorName, card.title),
      url: `/app/servers/${board.serverId}/${board.id}/threads/${threadId}`,
    }),
    log,
  );
}

const labelTexts = (labels: BoardLabel[] | undefined) => labels?.map((l) => l.name) ?? [];

export async function boardRoutes(app: FastifyInstance) {
  app.get('/api/channels/:channelId/board', async (request): Promise<BoardResponse> => {
    const user = await requireUser(request);
    const { channelId } = parse(boardParams, request.params);
    const board = await loadBoard(channelId, user.id);
    assertAgeConfirmed(board, user);
    const { archived } = parse(boardQuerySchema, request.query);
    const [columns, rows] = await Promise.all([
      ensureColumns(channelId),
      prisma.boardCard.findMany({
        where: { channelId, archivedAt: archived ? { not: null } : null },
        orderBy: archived ? [{ archivedAt: 'desc' }] : [{ position: 'asc' }, { id: 'asc' }],
        select: cardSelect,
      }),
    ]);
    return { columns, cards: rows.map(toCard) };
  });

  app.put('/api/channels/:channelId/board/columns', { config: perUserLimit(20, '1 minute') }, async (request): Promise<{ columns: BoardColumn[] }> => {
    const user = await requireUser(request);
    const { channelId } = parse(boardParams, request.params);
    const board = await loadBoard(channelId, user.id);
    assertNotArchived(board);
    requirePermission(board.permissions, Permission.MANAGE_CHANNELS, 'Bu kanalı yönetme iznin yok.');
    const input = parse(updateBoardColumnsSchema, request.body);
    const columns = await prisma.$transaction(async (tx) => {
      await lockBoard(tx, channelId);
      const existing = await columnsOf(tx, channelId);
      const existingIds = new Set(existing.map((c) => c.id));
      if (input.columns.some((c) => c.id !== undefined && !existingIds.has(c.id))) throw invalid('columns', 'Sütun bulunamadı.');
      const ids: string[] = [];
      for (const [position, column] of input.columns.entries()) {
        const row = column.id
          ? await tx.boardColumn.update({ where: { id: column.id }, data: { name: column.name, position }, select: { id: true } })
          : await tx.boardColumn.create({ data: { channelId, name: column.name, position }, select: { id: true } });
        ids.push(row.id);
      }
      const removed = existing.filter((c) => !ids.includes(c.id)).map((c) => c.id);
      const [firstId] = ids;
      if (removed.length > 0 && firstId) {
        // Cards keep living in the first column, after the ones already there, in their old order.
        const moving = await tx.boardCard.findMany({
          where: { columnId: { in: removed } },
          orderBy: [{ column: { position: 'asc' } }, { position: 'asc' }, { id: 'asc' }],
          select: { id: true },
        });
        if (moving.length > 0) {
          await tx.boardCard.updateMany({ where: { id: { in: moving.map((c) => c.id) } }, data: { columnId: firstId } });
          await writeOrder(tx, [...(await columnOrder(tx, firstId)).filter((cardId) => !moving.some((c) => c.id === cardId)), ...moving.map((c) => c.id)]);
        }
        await tx.boardColumn.deleteMany({ where: { id: { in: removed } } });
      }
      return columnsOf(tx, channelId);
    });
    const { name } = await prisma.channel.findUniqueOrThrow({ where: { id: channelId }, select: { name: true } });
    await audit(board.serverId, user.id, 'CHANNEL_UPDATE', channelId, { name, board: columns.map((c) => c.name) });
    io.to(await channelRooms(board)).emit('board:columns', { serverId: board.serverId, channelId, columns });
    return { columns };
  });

  app.post('/api/channels/:channelId/board/cards', { config: perUserLimit(30, '1 minute') }, async (request, reply): Promise<BoardCardResponse> => {
    const user = await requireUser(request);
    const { channelId } = parse(boardParams, request.params);
    const board = await loadBoard(channelId, user.id);
    assertCanWrite(board, Permission.SEND_MESSAGES, NO_SEND);
    const input = parse(createBoardCardSchema, request.body);
    assertAssignable(board, input.assigneeIds);
    await enforceAutoMod(board, { userId: user.id }, [input.title, input.description, ...labelTexts(input.labels)], 'text', request.log);
    const cardId = await prisma.$transaction(async (tx) => {
      await lockBoard(tx, channelId);
      const column = await tx.boardColumn.findFirst({ where: { id: input.columnId, channelId }, select: { id: true } });
      if (!column) throw columnNotFound();
      const card = await tx.boardCard.create({
        data: {
          channelId,
          columnId: column.id,
          position: await nextPosition(tx, column.id),
          title: input.title,
          description: input.description,
          dueAt: input.dueAt === null ? null : new Date(input.dueAt),
          labels: input.labels,
          creatorId: user.id,
          assignees: { createMany: { data: input.assigneeIds.map((userId) => ({ userId })) } },
        },
        select: { id: true },
      });
      return card.id;
    });
    // The card is saved by now; a failed notice is logged, not reported as a failed save.
    await notifyAssigned(board, cardId, input.assigneeIds, user.id, request.log).catch((err: unknown) =>
      request.log.error({ err, cardId }, 'board assignment notice failed'),
    );
    const card = await emitCard(board, cardId);
    reply.status(201);
    return { card };
  });

  app.patch('/api/channels/:channelId/board/cards/:cardId', { config: perUserLimit(120, '1 minute') }, async (request): Promise<BoardCardResponse> => {
    const user = await requireUser(request);
    const { channelId, cardId } = parse(cardParams, request.params);
    const board = await loadBoard(channelId, user.id);
    const existing = await loadCard(board, cardId);
    const input = parse(updateBoardCardSchema, request.body);
    const { archived, ...fields } = input;
    if (archived !== undefined) assertCanRemove(board, existing, user.id);
    if (Object.values(fields).some((v) => v !== undefined)) assertCanWrite(board, Permission.SEND_MESSAGES, NO_SEND);
    const previous = existing.assignees.map((a) => a.userId);
    const added = input.assigneeIds?.filter((userId) => !previous.includes(userId)) ?? [];
    assertAssignable(board, added);
    await enforceAutoMod(board, { userId: user.id }, [input.title ?? '', input.description ?? '', ...labelTexts(input.labels)], 'text', request.log);
    await prisma.$transaction(async (tx) => {
      await lockBoard(tx, channelId);
      const current = await tx.boardCard.findFirst({ where: { id: cardId, channelId }, select: { columnId: true, archivedAt: true, threadId: true } });
      if (!current) throw cardNotFound();
      let archivedAt: Date | null | undefined;
      let position: number | undefined;
      if (archived === true && !current.archivedAt) archivedAt = new Date();
      if (archived === false && current.archivedAt) {
        archivedAt = null;
        position = await nextPosition(tx, current.columnId);
      }
      await tx.boardCard.update({
        where: { id: cardId },
        data: {
          title: input.title,
          description: input.description,
          ...(input.dueAt !== undefined && { dueAt: input.dueAt === null ? null : new Date(input.dueAt) }),
          labels: input.labels,
          archivedAt,
          position,
        },
      });
      if (input.assigneeIds) {
        await tx.boardCardAssignee.deleteMany({ where: { cardId, userId: { notIn: input.assigneeIds } } });
        await tx.boardCardAssignee.createMany({ data: added.map((userId) => ({ cardId, userId })), skipDuplicates: true });
      }
      // The thread carries the card's title, for the inbox, search and the sidebar.
      if (input.title && current.threadId) await tx.channel.update({ where: { id: current.threadId }, data: { name: input.title } });
    });
    if (input.title && existing.threadId) await emitThreadUpserted(existing.threadId);
    await notifyAssigned(board, cardId, added, user.id, request.log).catch((err: unknown) =>
      request.log.error({ err, cardId }, 'board assignment notice failed'),
    );
    return { card: await emitCard(board, cardId) };
  });

  app.post('/api/channels/:channelId/board/cards/:cardId/move', { config: perUserLimit(120, '1 minute') }, async (request): Promise<BoardCardResponse> => {
    const user = await requireUser(request);
    const { channelId, cardId } = parse(cardParams, request.params);
    const board = await loadBoard(channelId, user.id);
    assertCanWrite(board, Permission.SEND_MESSAGES, NO_SEND);
    const input = parse(moveBoardCardSchema, request.body);
    const { columns, fromColumnId, threadId } = await prisma.$transaction(async (tx) => {
      await lockBoard(tx, channelId);
      const current = await tx.boardCard.findFirst({ where: { id: cardId, channelId }, select: { columnId: true, archivedAt: true, threadId: true } });
      if (!current) throw cardNotFound();
      if (current.archivedAt) throw new ApiError(400, 'VALIDATION', 'Arşivlenmiş kart taşınamaz.');
      const column = await tx.boardColumn.findFirst({ where: { id: input.columnId, channelId }, select: { id: true } });
      if (!column) throw columnNotFound();
      const target = (await columnOrder(tx, column.id)).filter((other) => other !== cardId);
      target.splice(Math.min(input.index, target.length), 0, cardId);
      const touched = [{ id: column.id, cardIds: target }];
      if (current.columnId !== column.id) {
        await tx.boardCard.update({ where: { id: cardId }, data: { columnId: column.id } });
        const source = (await columnOrder(tx, current.columnId)).filter((other) => other !== cardId);
        await writeOrder(tx, source);
        touched.push({ id: current.columnId, cardIds: source });
      }
      await writeOrder(tx, target);
      return { columns: touched, fromColumnId: current.columnId, threadId: current.threadId };
    });
    const row = await prisma.boardCard.findUniqueOrThrow({ where: { id: cardId }, select: cardSelect });
    const card = toCard(row);
    io.to(await channelRooms(board)).emit('boardCard:moved', { serverId: board.serverId, card, columns });
    const all = await columnsOf(prisma, channelId);
    if (threadId && fromColumnId !== input.columnId && all.at(-1)?.id === input.columnId) {
      await postSystemLine(await loadChannelAccess(threadId, user.id), user.id, 'BOARD_DONE').catch((err: unknown) =>
        request.log.error({ err, cardId }, 'board done line failed'),
      );
    }
    return { card };
  });

  app.delete('/api/channels/:channelId/board/cards/:cardId', { config: perUserLimit(60, '1 minute') }, async (request, reply) => {
    const user = await requireUser(request);
    const { channelId, cardId } = parse(cardParams, request.params);
    const board = await loadBoard(channelId, user.id);
    const existing = await loadCard(board, cardId);
    assertCanRemove(board, existing, user.id);
    const { threadId, keys } = await prisma.$transaction(async (tx) => {
      await lockBoard(tx, channelId);
      const current = await tx.boardCard.findFirst({ where: { id: cardId, channelId }, select: { threadId: true } });
      if (!current) throw cardNotFound();
      await tx.boardCard.delete({ where: { id: cardId } });
      return { threadId: current.threadId, keys: current.threadId ? await deleteThreadRows(tx, current.threadId) : [] };
    });
    const rooms = await channelRooms(board);
    if (threadId) {
      invalidateAuthz(board.serverId);
      io.to(rooms).emit('thread:deleted', { serverId: board.serverId, threadId, parentId: channelId });
    }
    io.to(rooms).emit('boardCard:deleted', { serverId: board.serverId, channelId, cardId });
    if (existing.creatorId !== user.id) {
      await audit(board.serverId, user.id, 'BOARD_CARD_DELETE', cardId, { name: existing.title, channelId, creatorId: existing.creatorId });
    }
    await deleteFiles(keys, request.log);
    return reply.status(204).send();
  });

  app.post('/api/channels/:channelId/board/cards/:cardId/comments', { config: perUserLimit(10, '10 seconds') }, async (request, reply): Promise<BoardCommentResponse> => {
    const user = await requireUser(request);
    const { channelId, cardId } = parse(cardParams, request.params);
    const board = await loadBoard(channelId, user.id);
    assertCanWrite(board, Permission.SEND_MESSAGES, NO_SEND);
    const { content } = parse(boardCommentSchema, request.body);
    if (!content) throw invalid('content', 'Mesaj boş olamaz.');
    const threadId = await ensureThread(board, cardId);
    const message = await createMessage(await loadChannelAccess(threadId, user.id), user.id, { content, attachmentIds: [] }, request.log);
    reply.status(201);
    return { card: await emitCard(board, cardId), message };
  });
}
