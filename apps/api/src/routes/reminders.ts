import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  editScheduledMessageSchema,
  effectiveNotification,
  englishMessage,
  Permission,
  REMINDERS_MAX,
  reminderSchema,
  SCHEDULE_MAX_DAYS,
  SCHEDULED_MESSAGES_MAX,
  scheduleMessageSchema,
  updateReminderSchema,
  type Message,
  type MessageReminder,
  type RemindersResponse,
  type ScheduledMessage,
  type ScheduledMessagesResponse,
} from '@sisoda/shared';
import { perUserLimit, requireUser } from '../auth.ts';
import { assertCanContact, assertCanWrite, loadChannelAccess } from '../channels.ts';
import { prisma, redis } from '../db.ts';
import { isLeader } from '../env.ts';
import { ApiError, parse } from '../errors.ts';
import type { Language } from '../i18n.ts';
import { can, getAuthz, permissionsIn } from '../permissions.ts';
import { excerpt, mentionNames, sendPush } from '../push.ts';
import { io, userRoom } from '../realtime.ts';
import { loadLocations, visibleChannelIds } from './inbox.ts';
import { BLOCKED_DM, createMessage, messageInclude, NO_SEND, toMessages } from './messages.ts';
import { toSetting } from './users.ts';

const id = z.uuid({ error: 'Geçersiz kimlik.' });
const messageParams = z.object({ channelId: id, messageId: id });
const channelParams = z.object({ channelId: id });
const itemParams = z.object({ id });

const MIN_LEAD_MS = 30_000;
const REMINDER_MAX_MS = 365 * 24 * 60 * 60 * 1000;
const PUSH_TTL_SECONDS = 24 * 60 * 60;
// Popular: this many people reacted, or this many replies; looked for in the last day.
const HIGHLIGHT_REACTORS = 3;
const HIGHLIGHT_REPLIES = 3;
const HIGHLIGHT_WINDOW_MS = 24 * 60 * 60 * 1000;
// "Channels you read": read there within this window.
const HIGHLIGHT_READ_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
const HIGHLIGHTS_PER_DAY = 20;
const DIGEST_EVERY_MS = 24 * 60 * 60 * 1000;

const texts = {
  tr: {
    reminder: 'Hatırlatıcı',
    failed: 'Zamanlanmış mesaj gönderilemedi',
    highlights: 'Öne çıkanlar',
    digest: (count: number) => `Takip ettiğin sunucularda ${count} öne çıkan mesaj var.`,
    unknown: 'bilinmeyen',
  },
  en: {
    reminder: 'Reminder',
    failed: "Scheduled message wasn't sent",
    highlights: 'Highlights',
    digest: (count: number) => `${count} highlighted ${count === 1 ? 'message' : 'messages'} in servers you follow.`,
    unknown: 'unknown',
  },
};

const reminderNotFound = () => new ApiError(404, 'NOT_FOUND', 'Hatırlatıcı bulunamadı.');
const scheduledNotFound = () => new ApiError(404, 'NOT_FOUND', 'Zamanlanmış mesaj bulunamadı.');
const invalidTime = (field: string, message: string) => new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { [field]: message });

// UUIDv7 ids start with the creation time in milliseconds, so this id sorts before every later message.
const idAfter = (time: number) => {
  const hex = time.toString(16).padStart(12, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7000-8000-000000000000`;
};

const messagePath = (location: { serverId: string | null; channelId: string; threadParentId: string | null }, messageId: string) =>
  location.serverId
    ? location.threadParentId
      ? `/app/servers/${location.serverId}/${location.threadParentId}/threads/${location.channelId}?message=${messageId}`
      : `/app/servers/${location.serverId}/${location.channelId}?message=${messageId}`
    : `/app/dm/${location.channelId}?message=${messageId}`;

// 404 for a channel the user can't read, the same as an unknown message.
async function readableChannel(channelId: string, userId: string, notFound: () => ApiError) {
  return loadChannelAccess(channelId, userId).catch((error: unknown) => {
    throw error instanceof ApiError && error.statusCode === 404 ? notFound() : error;
  });
}

const reminderInclude = { message: { include: { ...messageInclude, channel: { select: { serverId: true } } } } } as const;
type ReminderRow = Awaited<ReturnType<typeof loadReminderRows>>[number];
const loadReminderRows = (where: { userId: string; id?: string }) =>
  prisma.messageReminder.findMany({ where, include: reminderInclude, orderBy: [{ remindAt: 'asc' }, { id: 'asc' }] });

async function toReminders(rows: ReminderRow[], userId: string): Promise<MessageReminder[]> {
  const visible = new Set(
    await visibleChannelIds(
      userId,
      rows.map((r) => ({ channel_id: r.message.channelId, server_id: r.message.channel.serverId })),
    ),
  );
  const shown = rows.filter((r) => visible.has(r.message.channelId));
  const [messages, locations] = await Promise.all([
    toMessages(
      shown.map((r) => r.message),
      userId,
    ),
    loadLocations(
      shown.map((r) => r.message.channelId),
      userId,
    ),
  ]);
  return shown.flatMap((row, i) => {
    const location = locations.get(row.message.channelId);
    return location
      ? [
          {
            ...location,
            id: row.id,
            message: messages[i] as Message,
            remindAt: row.remindAt.toISOString(),
            firedAt: row.firedAt?.toISOString() ?? null,
            doneAt: row.doneAt?.toISOString() ?? null,
          },
        ]
      : [];
  });
}

async function emitReminder(event: 'reminder:upserted' | 'reminder:due', reminderId: string, userId: string) {
  const [reminder] = await toReminders(await loadReminderRows({ userId, id: reminderId }), userId);
  if (reminder) io.to(userRoom(userId)).emit(event, { reminder });
  return reminder;
}

type ScheduledRow = Awaited<ReturnType<typeof prisma.scheduledMessage.findMany>>[number];

async function toScheduled(rows: ScheduledRow[], userId: string): Promise<ScheduledMessage[]> {
  const locations = await loadLocations(
    rows.map((r) => r.channelId),
    userId,
  );
  return rows.map((row) => {
    const location = locations.get(row.channelId);
    return {
      id: row.id,
      channelId: row.channelId,
      serverId: location?.serverId ?? null,
      serverName: location?.serverName ?? null,
      channelName: location?.channelName ?? '',
      threadParentId: location?.threadParentId ?? null,
      content: row.content,
      replyToId: row.replyToId,
      sendAt: row.sendAt.toISOString(),
      failedAt: row.failedAt?.toISOString() ?? null,
      failureReason: row.failureReason,
    };
  });
}

function checkSendAt(value: string) {
  const sendAt = new Date(value);
  if (sendAt.getTime() < Date.now() + MIN_LEAD_MS) throw invalidTime('sendAt', 'Gönderme zamanı gelecekte olmalı.');
  if (sendAt.getTime() > Date.now() + SCHEDULE_MAX_DAYS * 24 * 60 * 60 * 1000) {
    throw invalidTime('sendAt', `Mesaj en fazla ${SCHEDULE_MAX_DAYS} gün sonrasına zamanlanabilir.`);
  }
  return sendAt;
}

// The checks that can be told now; the rest (AutoMod, slow mode, timeouts) run again at send time.
async function assertCanSchedule(channelId: string, userId: string) {
  const channel = await loadChannelAccess(channelId, userId);
  if (channel.type === 'FORUM') throw new ApiError(400, 'VALIDATION', 'Foruma mesaj gönderilmez; yeni bir gönderi aç.');
  if (channel.type === 'BOARD') throw new ApiError(400, 'VALIDATION', 'Panoya mesaj gönderilmez; kartlara yorum yaz.');
  assertCanWrite(channel, Permission.SEND_MESSAGES, NO_SEND);
  await assertCanContact(channel, userId, BLOCKED_DM);
}

async function fireReminders(log: FastifyBaseLogger) {
  const due = await prisma.messageReminder.findMany({
    where: { firedAt: null, doneAt: null, remindAt: { lte: new Date() } },
    select: { id: true, userId: true },
    take: 500,
  });
  for (const { id: reminderId, userId } of due) {
    // Claiming first: a restart never fires the same reminder twice.
    const { count } = await prisma.messageReminder.updateMany({ where: { id: reminderId, firedAt: null }, data: { firedAt: new Date() } });
    if (count === 0) continue;
    const reminder = await emitReminder('reminder:due', reminderId, userId);
    if (!reminder) continue;
    const names = await mentionNames(reminder.message);
    await sendPush(
      [userId],
      `reminder:${reminderId}`,
      PUSH_TTL_SECONDS,
      (language) => ({
        type: 'message',
        title: `${texts[language].reminder}: ${reminder.serverName ? `${reminder.serverName} / ` : ''}${reminder.channelName}`,
        body: excerpt(reminder.message.content, names, language) || reminder.channelName,
        url: messagePath(reminder, reminder.message.id),
      }),
      log,
    );
  }
}

const failureText = (reason: string, language: Language) => (language === 'en' ? (englishMessage(reason) ?? reason) : reason);

async function sendScheduled(log: FastifyBaseLogger) {
  const dueWhere = () => ({ failedAt: null, sendAt: { lte: new Date() } });
  const due = await prisma.scheduledMessage.findMany({ where: dueWhere(), select: { id: true }, take: 200 });
  for (const { id: scheduledId } of due) {
    // Held while sending so an overlapping run (or a second instance) leaves it alone.
    if ((await redis.set(`scheduled:${scheduledId}`, '1', 'EX', 300, 'NX')) !== 'OK') continue;
    try {
      // Read again under the lock: it may have been edited or cancelled since.
      const row = await prisma.scheduledMessage.findFirst({ where: { id: scheduledId, ...dueWhere() } });
      if (row) await sendOne(row, log);
    } finally {
      await redis.del(`scheduled:${scheduledId}`);
    }
  }
}

async function sendOne(row: ScheduledRow, log: FastifyBaseLogger) {
  try {
    const channel = await loadChannelAccess(row.channelId, row.authorId);
    await createMessage(channel, row.authorId, { content: row.content, replyToId: row.replyToId, attachmentIds: [] }, log);
    await prisma.scheduledMessage.deleteMany({ where: { id: row.id } });
    io.to(userRoom(row.authorId)).emit('scheduled:deleted', { id: row.id });
  } catch (error) {
    if (!(error instanceof ApiError)) log.error({ err: error, scheduledId: row.id }, 'scheduled message send failed');
    const reason = error instanceof ApiError ? error.message : 'Mesaj gönderilemedi.';
    // Cancelled while it was being sent: nothing is left to mark.
    const { count } = await prisma.scheduledMessage.updateMany({ where: { id: row.id }, data: { failedAt: new Date(), failureReason: reason } });
    if (count === 0) return;
    const [scheduled] = await toScheduled([{ ...row, failedAt: new Date(), failureReason: reason }], row.authorId);
    if (scheduled) io.to(userRoom(row.authorId)).emit('scheduled:failed', { scheduled });
    await sendPush(
      [row.authorId],
      `scheduled:${row.id}`,
      PUSH_TTL_SECONDS,
      (language) => ({ type: 'message', title: texts[language].failed, body: failureText(reason, language), url: '/app?inbox=scheduled' }),
      log,
    );
  }
}

// The minute tick of the event reminder scheduler runs these too.
export async function runMessageSchedules(log: FastifyBaseLogger) {
  await Promise.all([
    fireReminders(log).catch((err: unknown) => log.error({ err }, 'message reminders failed')),
    sendScheduled(log).catch((err: unknown) => log.error({ err }, 'scheduled messages failed')),
  ]);
}

// Popular messages of the last day go to the inbox of members who read that channel lately but
// follow its server on "only mentions" (so they'd otherwise miss them) and haven't read that far.
async function collectHighlights() {
  const since = idAfter(Date.now() - HIGHLIGHT_WINDOW_MS);
  const candidates = await prisma.$queryRaw<{ id: string; channel_id: string; server_id: string; parent_id: string | null; author_id: string }[]>`
    SELECT m.id, m.channel_id, c.server_id, c.parent_id, m.author_id FROM messages m JOIN channels c ON c.id = m.channel_id
    WHERE m.id >= ${since}::uuid AND c.server_id IS NOT NULL AND m.author_id IS NOT NULL
      AND ((SELECT count(DISTINCT r.user_id) FROM reactions r WHERE r.message_id = m.id) >= ${HIGHLIGHT_REACTORS}
        OR (SELECT count(*) FROM messages x WHERE x.reply_to_id = m.id) >= ${HIGHLIGHT_REPLIES})
    LIMIT 500`;
  const readSince = new Date(Date.now() - HIGHLIGHT_READ_WINDOW_MS);
  let created = 0;
  for (const message of candidates) {
    const authz = await getAuthz(message.server_id);
    if (!authz) continue;
    const readers = await prisma.channelReadState.findMany({
      where: {
        channelId: message.channel_id,
        updatedAt: { gte: readSince },
        userId: { not: message.author_id },
        OR: [{ lastReadMessageId: null }, { lastReadMessageId: { lt: message.id } }],
        user: { blocks: { none: { blockedId: message.author_id } }, blockedBy: { none: { blockerId: message.author_id } } },
      },
      select: { userId: true },
    });
    if (readers.length === 0) continue;
    const ids = readers.map((r) => r.userId);
    const categoryId = authz.channelCategories.get(message.parent_id ?? message.channel_id) ?? null;
    const scopes = [message.channel_id, message.parent_id, categoryId, message.server_id].filter((scope) => scope !== null);
    const [settings, recent] = await Promise.all([
      prisma.notificationSetting.findMany({ where: { userId: { in: ids }, scopeId: { in: scopes } } }),
      prisma.inboxItem.groupBy({
        by: ['userId'],
        where: { userId: { in: ids }, reason: 'HIGHLIGHT', createdAt: { gte: new Date(Date.now() - HIGHLIGHT_WINDOW_MS) } },
        _count: true,
      }),
    ]);
    const counts = new Map(recent.map((r) => [r.userId, r._count]));
    const targets = ids.filter((userId) => {
      if ((counts.get(userId) ?? 0) >= HIGHLIGHTS_PER_DAY) return false;
      if (!can(permissionsIn(authz, userId, message.parent_id ?? message.channel_id), Permission.VIEW_CHANNEL)) return false;
      const own = settings.filter((s) => s.userId === userId).map(toSetting);
      const { level, muted } = effectiveNotification(own, message.server_id, message.channel_id, message.parent_id, categoryId);
      return level === 'MENTIONS' && !muted;
    });
    if (targets.length === 0) continue;
    const result = await prisma.inboxItem.createMany({
      data: targets.map((userId) => ({ userId, messageId: message.id, channelId: message.channel_id, reason: 'HIGHLIGHT' })),
      skipDuplicates: true,
    });
    created += result.count;
  }
  return created;
}

async function sendDigests(log: FastifyBaseLogger) {
  const cutoff = new Date(Date.now() - DIGEST_EVERY_MS);
  const users = await prisma.user.findMany({
    where: { highlightDigest: true, OR: [{ highlightDigestAt: null }, { highlightDigestAt: { lt: cutoff } }] },
    select: { id: true, highlightDigestAt: true },
  });
  for (const user of users) {
    const since = user.highlightDigestAt && user.highlightDigestAt > cutoff ? user.highlightDigestAt : cutoff;
    const count = await prisma.inboxItem.count({ where: { userId: user.id, reason: 'HIGHLIGHT', readAt: null, createdAt: { gt: since } } });
    if (count === 0) continue;
    await prisma.user.update({ where: { id: user.id }, data: { highlightDigestAt: new Date() } });
    await sendPush(
      [user.id],
      'highlights',
      PUSH_TTL_SECONDS,
      (language) => ({ type: 'message', title: texts[language].highlights, body: texts[language].digest(count), url: '/app?inbox=highlights' }),
      log,
    );
  }
}

export async function reminderRoutes(app: FastifyInstance) {
  const runHighlights = () =>
    collectHighlights()
      .then(async (count) => {
        if (count > 0) app.log.info({ count }, 'highlights added');
        await sendDigests(app.log);
      })
      .catch((err: unknown) => app.log.error({ err }, 'highlights failed'));
  if (isLeader) {
    app.addHook('onReady', async () => void runHighlights());
    const timer = setInterval(runHighlights, 60 * 60 * 1000);
    app.addHook('onClose', async () => clearInterval(timer));
  }

  app.get('/api/reminders', async (request): Promise<RemindersResponse> => {
    const user = await requireUser(request);
    return { reminders: await toReminders(await loadReminderRows({ userId: user.id }), user.id) };
  });

  app.post(
    '/api/channels/:channelId/messages/:messageId/reminders',
    { config: perUserLimit(30, '1 minute') },
    async (request, reply): Promise<{ reminder: MessageReminder }> => {
      const user = await requireUser(request);
      const { channelId, messageId } = parse(messageParams, request.params);
      await readableChannel(channelId, user.id, () => new ApiError(404, 'NOT_FOUND', 'Mesaj bulunamadı.'));
      const message = await prisma.message.findFirst({ where: { id: messageId, channelId }, select: { id: true } });
      if (!message) throw new ApiError(404, 'NOT_FOUND', 'Mesaj bulunamadı.');
      const remindAt = new Date(parse(reminderSchema, request.body).remindAt);
      if (remindAt.getTime() < Date.now() + MIN_LEAD_MS) throw invalidTime('remindAt', 'Hatırlatma zamanı gelecekte olmalı.');
      if (remindAt.getTime() > Date.now() + REMINDER_MAX_MS) throw invalidTime('remindAt', 'Hatırlatma en fazla bir yıl sonrasına kurulabilir.');
      if ((await prisma.messageReminder.count({ where: { userId: user.id, doneAt: null } })) >= REMINDERS_MAX) {
        throw new ApiError(409, 'CONFLICT', `En fazla ${REMINDERS_MAX} hatırlatıcı kurabilirsin.`);
      }
      const row = await prisma.messageReminder.create({ data: { userId: user.id, messageId, remindAt } });
      const reminder = await emitReminder('reminder:upserted', row.id, user.id);
      if (!reminder) throw reminderNotFound();
      reply.status(201);
      return { reminder };
    },
  );

  app.patch('/api/reminders/:id', async (request): Promise<{ reminder: MessageReminder }> => {
    const user = await requireUser(request);
    const { id: reminderId } = parse(itemParams, request.params);
    const { done } = parse(updateReminderSchema, request.body);
    const { count } = await prisma.messageReminder.updateMany({ where: { id: reminderId, userId: user.id }, data: { doneAt: done ? new Date() : null } });
    if (count === 0) throw reminderNotFound();
    const reminder = await emitReminder('reminder:upserted', reminderId, user.id);
    if (!reminder) throw reminderNotFound();
    return { reminder };
  });

  app.delete('/api/reminders/:id', async (request, reply) => {
    const user = await requireUser(request);
    const { id: reminderId } = parse(itemParams, request.params);
    const { count } = await prisma.messageReminder.deleteMany({ where: { id: reminderId, userId: user.id } });
    if (count === 0) throw reminderNotFound();
    io.to(userRoom(user.id)).emit('reminder:deleted', { id: reminderId });
    return reply.status(204).send();
  });

  app.get('/api/scheduled-messages', async (request): Promise<ScheduledMessagesResponse> => {
    const user = await requireUser(request);
    const rows = await prisma.scheduledMessage.findMany({ where: { authorId: user.id }, orderBy: [{ sendAt: 'asc' }, { id: 'asc' }] });
    return { messages: await toScheduled(rows, user.id) };
  });

  app.post(
    '/api/channels/:channelId/scheduled-messages',
    { config: perUserLimit(20, '1 minute') },
    async (request, reply): Promise<{ scheduled: ScheduledMessage }> => {
      const user = await requireUser(request);
      const { channelId } = parse(channelParams, request.params);
      await assertCanSchedule(channelId, user.id);
      const input = parse(scheduleMessageSchema, request.body);
      const sendAt = checkSendAt(input.sendAt);
      if (input.replyToId && !(await prisma.message.findFirst({ where: { id: input.replyToId, channelId }, select: { id: true } }))) {
        throw invalidTime('replyToId', 'Yanıtlanan mesaj bulunamadı.');
      }
      if ((await prisma.scheduledMessage.count({ where: { authorId: user.id } })) >= SCHEDULED_MESSAGES_MAX) {
        throw new ApiError(409, 'CONFLICT', `En fazla ${SCHEDULED_MESSAGES_MAX} zamanlanmış mesajın olabilir.`);
      }
      const row = await prisma.scheduledMessage.create({
        data: { authorId: user.id, channelId, content: input.content, replyToId: input.replyToId ?? null, sendAt },
      });
      const [scheduled] = await toScheduled([row], user.id);
      io.to(userRoom(user.id)).emit('scheduled:upserted', { scheduled: scheduled! });
      reply.status(201);
      return { scheduled: scheduled! };
    },
  );

  // Editing a failed one clears the failure, so it is tried again at its (new) time.
  app.patch('/api/scheduled-messages/:id', async (request): Promise<{ scheduled: ScheduledMessage }> => {
    const user = await requireUser(request);
    const { id: scheduledId } = parse(itemParams, request.params);
    const input = parse(editScheduledMessageSchema, request.body);
    const existing = await prisma.scheduledMessage.findFirst({ where: { id: scheduledId, authorId: user.id } });
    if (!existing) throw scheduledNotFound();
    await assertCanSchedule(existing.channelId, user.id);
    const sendAt = input.sendAt !== undefined ? checkSendAt(input.sendAt) : existing.sendAt;
    if (sendAt.getTime() < Date.now() + MIN_LEAD_MS) throw invalidTime('sendAt', 'Gönderme zamanı gelecekte olmalı.');
    const row = await prisma.scheduledMessage.update({
      where: { id: scheduledId },
      data: { content: input.content, sendAt, failedAt: null, failureReason: null },
    });
    const [scheduled] = await toScheduled([row], user.id);
    io.to(userRoom(user.id)).emit('scheduled:upserted', { scheduled: scheduled! });
    return { scheduled: scheduled! };
  });

  app.delete('/api/scheduled-messages/:id', async (request, reply) => {
    const user = await requireUser(request);
    const { id: scheduledId } = parse(itemParams, request.params);
    const { count } = await prisma.scheduledMessage.deleteMany({ where: { id: scheduledId, authorId: user.id } });
    if (count === 0) throw scheduledNotFound();
    io.to(userRoom(user.id)).emit('scheduled:deleted', { id: scheduledId });
    return reply.status(204).send();
  });
}
