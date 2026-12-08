import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  BANNER_MAX_BYTES,
  EVENT_ATTENDEES_SHOWN,
  eventRsvpSchema,
  eventRsvpStatuses,
  eventSchema,
  Permission,
  pollEventSchema,
  type CalendarFeedSecret,
  type CalendarFeedStatus,
  type EventRecurrence,
  type EventRsvpStatus,
  type ServerEventView,
} from '@sisoda/shared';
import { audit } from '../audit.ts';
import { hashToken, ipKey, perUserLimit, publicUserSelect, requireUser, toPublicUser } from '../auth.ts';
import { channelRooms, loadChannelAccess } from '../channels.ts';
import { prisma } from '../db.ts';
import { env, isLeader } from '../env.ts';
import { ApiError, parse } from '../errors.ts';
import type { Prisma } from '../generated/prisma/client.ts';
import { mailEnabled, sendEventReminderMail } from '../mail.ts';
import { can, getAuthz, participationBlock, permissionsIn, requireMember, type ServerAuthz } from '../permissions.ts';
import { sendPush } from '../push.ts';
import { emitToBots, io, userRoom } from '../realtime.ts';
import { messageInclude, toPollView } from './messages.ts';
import { runMessageSchedules } from './reminders.ts';
import { deleteFiles, fileUrl, putFile } from '../files.ts';
import { cropOf, readUpload, toBannerWebp } from '../uploads.ts';

const REMINDER_LEAD_MS = 15 * 60 * 1000;
// After downtime, reminders for events that started longer ago than this are dropped, not sent late.
const REMINDER_GRACE_MS = 5 * 60 * 1000;
const PAST_LISTED_MS = 7 * 24 * 60 * 60 * 1000;
const FEED_PAST_MS = 30 * 24 * 60 * 60 * 1000;
const PROMOTED_PUSH_TTL_SECONDS = 24 * 60 * 60;
// A recurring event without an end time counts as over this long after it started.
const DEFAULT_LENGTH_MS = 60 * 60 * 1000;

const id = z.uuid({ error: 'Geçersiz kimlik.' });
const serverParams = z.object({ serverId: id });
const eventParams = z.object({ serverId: id, eventId: id });

const eventInclude = {
  createdBy: { select: publicUserSelect },
  rsvps: {
    select: { userId: true, status: true, waitlistedAt: true, slotId: true, user: { select: publicUserSelect } },
    orderBy: { createdAt: 'asc' },
  },
  slots: { orderBy: { position: 'asc' } },
} satisfies Prisma.ServerEventInclude;
type EventRow = Prisma.ServerEventGetPayload<{ include: typeof eventInclude }>;

const notFound = () => new ApiError(404, 'NOT_FOUND', 'Etkinlik bulunamadı.');

const holdsSpot = (rsvp: { status: EventRsvpStatus; waitlistedAt: Date | null }) => rsvp.status === 'GOING' && rsvp.waitlistedAt === null;

function toEventView(row: EventRow, viewerId: string): ServerEventView {
  const going = row.rsvps.filter(holdsSpot);
  const maybe = row.rsvps.filter((r) => r.status === 'MAYBE');
  const waitlist = row.rsvps
    .filter((r) => r.waitlistedAt !== null)
    .sort((a, b) => (a.waitlistedAt?.getTime() ?? 0) - (b.waitlistedAt?.getTime() ?? 0));
  const mine = row.rsvps.find((r) => r.userId === viewerId);
  const place = waitlist.findIndex((r) => r.userId === viewerId);
  return {
    id: row.id,
    serverId: row.serverId,
    title: row.title,
    description: row.description,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt?.toISOString() ?? null,
    channelId: row.channelId,
    location: row.location,
    createdBy: row.createdBy && toPublicUser(row.createdBy),
    rsvpCount: going.length,
    going: going.some((r) => r.userId === viewerId),
    rsvpCounts: { GOING: going.length, MAYBE: maybe.length, NOT_GOING: row.rsvps.filter((r) => r.status === 'NOT_GOING').length },
    waitlistCount: waitlist.length,
    myRsvp: mine?.status ?? null,
    waitlistPosition: place === -1 ? null : place + 1,
    mySlotId: mine?.slotId ?? null,
    capacity: row.capacity,
    goingUsers: going.slice(0, EVENT_ATTENDEES_SHOWN).map((r) => toPublicUser(r.user)),
    maybeUsers: maybe.slice(0, EVENT_ATTENDEES_SHOWN).map((r) => toPublicUser(r.user)),
    slots: row.slots.map((slot) => ({
      id: slot.id,
      name: slot.name,
      capacity: slot.capacity,
      users: going.filter((r) => r.slotId === slot.id).map((r) => toPublicUser(r.user)),
    })),
    cancelled: row.cancelledAt !== null,
    recurrence: row.recurrence,
    coverUrl: row.coverKey ? fileUrl(row.coverKey) : null,
  };
}

// Same time of day; monthly keeps the day of the month (a 31st moves on like Date does).
function nextOccurrence(date: Date, recurrence: Exclude<EventRecurrence, 'NONE'>) {
  const next = new Date(date);
  if (recurrence === 'DAILY') next.setUTCDate(next.getUTCDate() + 1);
  else if (recurrence === 'WEEKLY') next.setUTCDate(next.getUTCDate() + 7);
  else next.setUTCMonth(next.getUTCMonth() + 1);
  return next;
}

// An event in a voice channel exists only for members who can see that channel.
const canSee = (authz: ServerAuthz, userId: string, row: { channelId: string | null }) =>
  authz.members.has(userId) && (row.channelId === null || can(permissionsIn(authz, userId, row.channelId), Permission.VIEW_CHANNEL));

async function emitEvent(eventId: string) {
  const row = await prisma.serverEvent.findUnique({ where: { id: eventId }, include: eventInclude });
  if (!row) return;
  const authz = await getAuthz(row.serverId);
  if (!authz) return;
  for (const userId of authz.members.keys()) {
    if (canSee(authz, userId, row)) io.to(userRoom(userId)).emit('event:upserted', { event: toEventView(row, userId) });
  }
}

async function loadEvent(serverId: string, eventId: string, authz: ServerAuthz, userId: string) {
  const row = await prisma.serverEvent.findFirst({ where: { id: eventId, serverId }, include: eventInclude });
  if (!row || !canSee(authz, userId, row)) throw notFound();
  return row;
}

// previousStart: when editing, an unchanged start may already be in the past.
async function validatedInput(body: unknown, serverId: string, authz: ServerAuthz, userId: string, previousStart: Date | null) {
  const input = parse(eventSchema, body);
  const startsAt = new Date(input.startsAt);
  if (startsAt.getTime() !== previousStart?.getTime() && startsAt <= new Date()) {
    throw new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { startsAt: 'Başlangıç zamanı gelecekte olmalı.' });
  }
  if (input.channelId) {
    const channel = await prisma.channel.findFirst({ where: { id: input.channelId, serverId, type: { in: ['VOICE', 'STAGE'] } }, select: { id: true } });
    if (!channel || !can(permissionsIn(authz, userId, channel.id), Permission.VIEW_CHANNEL)) {
      throw new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { channelId: 'Ses kanalı bulunamadı.' });
    }
  }
  return {
    title: input.title,
    description: input.description,
    startsAt,
    endsAt: input.endsAt ? new Date(input.endsAt) : null,
    channelId: input.channelId,
    location: input.channelId ? null : input.location,
    recurrence: input.recurrence,
    ...(input.capacity !== undefined && { capacity: input.capacity }),
    slots: input.slots,
  };
}

type Tx = Prisma.TransactionClient;

// Every answer and edit of one event runs under this lock, so two people never take the last spot.
const lockEvent = (tx: Tx, eventId: string) => tx.$queryRaw`SELECT id FROM server_events WHERE id = ${eventId}::uuid FOR UPDATE`;

// Gives free spots to the waitlist in join order; returns who got one. Nobody is promoted into an
// event that was cancelled or is over.
async function fillSpots(tx: Tx, eventId: string) {
  const { capacity, cancelledAt, startsAt, endsAt } = await tx.serverEvent.findUniqueOrThrow({
    where: { id: eventId },
    select: { capacity: true, cancelledAt: true, startsAt: true, endsAt: true },
  });
  if (cancelledAt || (endsAt ?? startsAt) <= new Date()) return [];
  const held = await tx.eventRsvp.count({ where: { eventId, status: 'GOING', waitlistedAt: null } });
  const free = capacity === null ? undefined : capacity - held;
  if (free !== undefined && free <= 0) return [];
  const waiting = await tx.eventRsvp.findMany({
    where: { eventId, waitlistedAt: { not: null } },
    orderBy: { waitlistedAt: 'asc' },
    take: free,
    select: { userId: true },
  });
  const userIds = waiting.map((r) => r.userId);
  if (userIds.length) await tx.eventRsvp.updateMany({ where: { eventId, userId: { in: userIds } }, data: { waitlistedAt: null } });
  return userIds;
}

// Kept slots keep their id and the people in them; a smaller count never pushes anyone out.
async function saveSlots(tx: Tx, eventId: string, slots: { id?: string; name: string; capacity: number }[]) {
  const existing = new Set((await tx.eventSlot.findMany({ where: { eventId }, select: { id: true } })).map((s) => s.id));
  const kept = slots.flatMap((s) => (s.id && existing.has(s.id) ? [s.id] : []));
  await tx.eventSlot.deleteMany({ where: { eventId, id: { notIn: kept } } });
  for (const [position, slot] of slots.entries()) {
    const data = { name: slot.name, capacity: slot.capacity, position };
    if (slot.id && existing.has(slot.id)) await tx.eventSlot.update({ where: { id: slot.id }, data });
    else await tx.eventSlot.create({ data: { ...data, eventId } });
  }
}

const promotedTexts = {
  tr: (title: string) => `Yedek listeden çıktın, yerin ayrıldı: ${title}`,
  en: (title: string) => `You're off the waitlist and have a spot: ${title}`,
};

async function notifyPromoted(eventId: string, userIds: string[], log: FastifyBaseLogger) {
  if (userIds.length === 0) return;
  const row = await prisma.serverEvent.findUniqueOrThrow({ where: { id: eventId }, include: { ...eventInclude, server: { select: { name: true } } } });
  for (const userId of userIds) {
    io.to(userRoom(userId)).emit('event:promoted', { event: toEventView(row, userId) });
    await emitToBots(row.serverId, null, 'event:rsvp', { serverId: row.serverId, eventId, userId, going: true, status: 'GOING', waitlisted: false });
  }
  await sendPush(
    userIds,
    `event:${eventId}`,
    PROMOTED_PUSH_TTL_SECONDS,
    (language) => ({ type: 'message', title: row.server.name, body: promotedTexts[language](row.title), url: `/app/servers/${row.serverId}/events` }),
    log,
  );
}

// Moves recurring events whose occurrence is over on to the next one; RSVPs carry over.
async function advanceRecurring() {
  const now = Date.now();
  const rows = await prisma.serverEvent.findMany({
    where: {
      recurrence: { not: 'NONE' },
      cancelledAt: null,
      OR: [{ endsAt: { lte: new Date(now) } }, { endsAt: null, startsAt: { lte: new Date(now - DEFAULT_LENGTH_MS) } }],
    },
    select: { id: true, startsAt: true, endsAt: true, recurrence: true },
  });
  for (const row of rows) {
    if (row.recurrence === 'NONE') continue;
    let { startsAt, endsAt } = row;
    while ((endsAt?.getTime() ?? startsAt.getTime() + DEFAULT_LENGTH_MS) <= now) {
      startsAt = nextOccurrence(startsAt, row.recurrence);
      endsAt = endsAt && nextOccurrence(endsAt, row.recurrence);
    }
    const { count } = await prisma.serverEvent.updateMany({
      where: { id: row.id, startsAt: row.startsAt },
      data: { startsAt, endsAt, reminderSentAt: null },
    });
    if (count) await emitEvent(row.id);
  }
}

// iCalendar (RFC 5545) text: escaped values, UTC times, lines folded at 75 octets, CRLF endings.
const icsText = (value: string) => value.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const icsTime = (date: Date) => date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

function foldLine(line: string) {
  const parts: string[] = [];
  let part = '';
  let octets = 0;
  for (const char of line) {
    const size = Buffer.byteLength(char);
    // Continuation lines start with a space, which counts toward their 75.
    if (octets + size > (parts.length === 0 ? 75 : 74)) {
      parts.push(part);
      part = '';
      octets = 0;
    }
    part += char;
    octets += size;
  }
  parts.push(part);
  return parts.join('\r\n ');
}

function toCalendar(
  serverName: string,
  rows: { id: string; serverId: string; title: string; description: string | null; startsAt: Date; endsAt: Date | null; location: string | null; recurrence: EventRecurrence; cancelledAt: Date | null; channelName: string | null }[],
) {
  const stamp = icsTime(new Date());
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Sisoda//Etkinlikler//TR', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${icsText(serverName)}`];
  for (const row of rows) {
    const location = row.channelName ?? row.location;
    lines.push(
      'BEGIN:VEVENT',
      `UID:${row.id}@sisoda`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${icsTime(row.startsAt)}`,
      `DTEND:${icsTime(row.endsAt ?? new Date(row.startsAt.getTime() + DEFAULT_LENGTH_MS))}`,
      `SUMMARY:${icsText(row.title)}`,
      ...(row.description ? [`DESCRIPTION:${icsText(row.description)}`] : []),
      ...(location ? [`LOCATION:${icsText(location)}`] : []),
      `URL:${env.PUBLIC_URL}/app/servers/${row.serverId}/events`,
      ...(row.recurrence !== 'NONE' ? [`RRULE:FREQ=${row.recurrence}`] : []),
      `STATUS:${row.cancelledAt ? 'CANCELLED' : 'CONFIRMED'}`,
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(foldLine).join('\r\n')}\r\n`;
}

const feedUrl = (token: string) => `${env.PUBLIC_URL}/api/calendar/${token}.ics`;
// Calendar apps keep polling a replaced URL, so failures are not counted against the IP's logins.
const feedLimit = { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: ipKey } };

function assertCanManage(authz: ServerAuthz, userId: string, row: { createdById: string | null } | null) {
  const block = participationBlock(authz, userId);
  if (block) throw block;
  if (can(permissionsIn(authz, userId), Permission.MANAGE_EVENTS) || (row && row.createdById === userId)) return;
  throw new ApiError(403, 'FORBIDDEN', 'Etkinlikleri yönetme iznin yok.');
}

async function sendReminders(log: FastifyBaseLogger) {
  const now = Date.now();
  const due = await prisma.serverEvent.findMany({
    where: { reminderSentAt: null, cancelledAt: null, startsAt: { lte: new Date(now + REMINDER_LEAD_MS) } },
    select: { id: true, startsAt: true },
  });
  for (const { id: eventId, startsAt } of due) {
    // Claiming the row first means a restart or a second instance never sends the same reminder twice.
    const { count } = await prisma.serverEvent.updateMany({ where: { id: eventId, reminderSentAt: null }, data: { reminderSentAt: new Date() } });
    if (count === 0 || startsAt.getTime() < now - REMINDER_GRACE_MS) continue;
    const row = await prisma.serverEvent.findUniqueOrThrow({
      where: { id: eventId },
      include: { ...eventInclude, server: { select: { name: true } } },
    });
    const authz = await getAuthz(row.serverId);
    if (!authz) continue;
    const going = row.rsvps
      .filter((r) => holdsSpot(r) || r.status === 'MAYBE')
      .map((r) => r.userId)
      .filter((userId) => canSee(authz, userId, row));
    for (const userId of going) io.to(userRoom(userId)).emit('event:reminder', { event: toEventView(row, userId) });
    if (!mailEnabled) continue;
    // Members who muted the server get the in-app reminder only.
    const users = await prisma.user.findMany({
      where: {
        id: { in: going },
        emailVerifiedAt: { not: null },
        emailEventReminders: true,
        notificationSettings: { none: { scopeId: row.serverId, OR: [{ muted: true }, { mutedUntil: { gt: new Date(now) } }] } },
      },
      select: { email: true, username: true },
    });
    for (const user of users) {
      await sendEventReminderMail(user.email, user.username, row, row.server.name).catch((err: unknown) =>
        log.error({ err, eventId }, 'event reminder mail failed'),
      );
    }
  }
}

export async function eventRoutes(app: FastifyInstance) {
  const runReminders = () =>
    Promise.all([
      advanceRecurring()
        .then(() => sendReminders(app.log))
        .catch((err: unknown) => app.log.error({ err }, 'event reminders failed')),
      runMessageSchedules(app.log),
    ]);
  if (isLeader) {
    app.addHook('onReady', async () => void runReminders());
    const timer = setInterval(runReminders, 60_000);
    app.addHook('onClose', async () => clearInterval(timer));
  }

  app.get('/api/servers/:serverId/events', async (request): Promise<{ events: ServerEventView[] }> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const { authz } = await requireMember(serverId, user.id);
    const rows = await prisma.serverEvent.findMany({
      where: { serverId, startsAt: { gte: new Date(Date.now() - PAST_LISTED_MS) } },
      include: eventInclude,
      orderBy: { startsAt: 'asc' },
    });
    return { events: rows.filter((r) => canSee(authz, user.id, r)).map((r) => toEventView(r, user.id)) };
  });

  // The chosen time of a scheduling poll becomes an event, and the poll links to it.
  app.post('/api/polls/:pollId/event', { config: perUserLimit(10, '1 minute') }, async (request, reply): Promise<{ event: ServerEventView }> => {
    const user = await requireUser(request);
    const { pollId } = parse(z.object({ pollId: z.uuid({ error: 'Geçersiz kimlik.' }) }), request.params);
    const { optionId } = parse(pollEventSchema, request.body);
    const pollNotFound = () => new ApiError(404, 'NOT_FOUND', 'Anket bulunamadı.');
    const poll = await prisma.poll.findUnique({
      where: { id: pollId },
      select: { question: true, messageId: true, options: { select: { id: true, startsAt: true } }, message: { select: { channelId: true } } },
    });
    if (!poll) throw pollNotFound();
    const channel = await loadChannelAccess(poll.message.channelId, user.id).catch((err: unknown) => {
      throw err instanceof ApiError ? pollNotFound() : err;
    });
    const serverId = channel.serverId;
    if (!serverId) throw new ApiError(400, 'VALIDATION', 'Etkinlik yalnızca sunucu anketlerinden oluşturulabilir.');
    const { authz } = await requireMember(serverId, user.id);
    assertCanManage(authz, user.id, null);
    const startsAt = poll.options.find((o) => o.id === optionId)?.startsAt;
    if (!startsAt) throw new ApiError(400, 'VALIDATION', 'Bu seçenek bir zaman değil.');
    if (startsAt.getTime() <= Date.now()) throw new ApiError(409, 'CONFLICT', 'Bu zaman geçti.');

    const row = await prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ event_id: string | null }[]>`SELECT event_id FROM polls WHERE id = ${pollId}::uuid FOR UPDATE`;
      if (locked?.event_id) throw new ApiError(409, 'CONFLICT', 'Bu anketten zaten etkinlik oluşturuldu.');
      const created = await tx.serverEvent.create({
        data: { serverId, title: poll.question.slice(0, 100), startsAt, createdById: user.id },
        include: eventInclude,
      });
      await tx.poll.update({ where: { id: pollId }, data: { eventId: created.id } });
      return created;
    });
    await audit(serverId, user.id, 'SERVER_UPDATE', serverId, { event: 'create', eventId: row.id, title: row.title, startsAt: row.startsAt.toISOString() });
    await emitEvent(row.id);
    const updated = await prisma.poll.findUniqueOrThrow({ where: { id: pollId }, include: messageInclude.poll.include });
    io.to(await channelRooms(channel)).emit('poll:updated', { serverId, channelId: channel.id, messageId: poll.messageId, poll: toPollView(updated, null) });
    reply.status(201);
    return { event: toEventView(row, user.id) };
  });

  app.post('/api/servers/:serverId/events', async (request, reply): Promise<{ event: ServerEventView }> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const { authz } = await requireMember(serverId, user.id);
    assertCanManage(authz, user.id, null);
    const { slots, ...data } = await validatedInput(request.body, serverId, authz, user.id, null);
    const row = await prisma.serverEvent.create({
      data: {
        ...data,
        serverId,
        createdById: user.id,
        slots: { create: (slots ?? []).map((slot, position) => ({ name: slot.name, capacity: slot.capacity, position })) },
      },
      include: eventInclude,
    });
    await audit(serverId, user.id, 'SERVER_UPDATE', serverId, { event: 'create', eventId: row.id, title: row.title, startsAt: row.startsAt.toISOString() });
    await emitEvent(row.id);
    reply.status(201);
    return { event: toEventView(row, user.id) };
  });

  app.patch('/api/servers/:serverId/events/:eventId', async (request): Promise<{ event: ServerEventView }> => {
    const user = await requireUser(request);
    const { serverId, eventId } = parse(eventParams, request.params);
    const { authz } = await requireMember(serverId, user.id);
    const existing = await loadEvent(serverId, eventId, authz, user.id);
    assertCanManage(authz, user.id, existing);
    if (existing.cancelledAt) throw new ApiError(409, 'CONFLICT', 'İptal edilmiş etkinlik düzenlenemez.');
    const { slots, ...data } = await validatedInput(request.body, serverId, authz, user.id, existing.startsAt);
    const moved = data.startsAt.getTime() !== existing.startsAt.getTime();
    const promoted = await prisma.$transaction(async (tx) => {
      await lockEvent(tx, eventId);
      await tx.serverEvent.update({ where: { id: eventId }, data: { ...data, ...(moved && { reminderSentAt: null }) } });
      if (slots) await saveSlots(tx, eventId, slots);
      return fillSpots(tx, eventId);
    });
    await emitEvent(eventId);
    await notifyPromoted(eventId, promoted, request.log);
    const row = await prisma.serverEvent.findUniqueOrThrow({ where: { id: eventId }, include: eventInclude });
    return { event: toEventView(row, user.id) };
  });

  // Cancelling keeps the event listed (cancelled: true) so members see what happened to it.
  app.delete('/api/servers/:serverId/events/:eventId', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId, eventId } = parse(eventParams, request.params);
    const { authz } = await requireMember(serverId, user.id);
    const existing = await loadEvent(serverId, eventId, authz, user.id);
    assertCanManage(authz, user.id, existing);
    if (existing.cancelledAt) return reply.status(204).send();
    await prisma.serverEvent.update({ where: { id: eventId }, data: { cancelledAt: new Date() } });
    await audit(serverId, user.id, 'SERVER_UPDATE', serverId, { event: 'cancel', eventId, title: existing.title });
    await emitEvent(eventId);
    return reply.status(204).send();
  });

  async function setRsvp(request: FastifyRequest, answer: boolean) {
    const user = await requireUser(request);
    const { serverId, eventId } = parse(eventParams, request.params);
    const { authz } = await requireMember(serverId, user.id);
    const existing = await loadEvent(serverId, eventId, authz, user.id);
    const block = participationBlock(authz, user.id);
    if (block) throw block;
    const input = answer ? parse(eventRsvpSchema, request.body ?? {}) : null;
    if (input) {
      if (existing.cancelledAt) throw new ApiError(409, 'CONFLICT', 'Bu etkinlik iptal edildi.');
      if ((existing.endsAt ?? existing.startsAt) <= new Date()) throw new ApiError(409, 'CONFLICT', 'Bu etkinlik sona erdi.');
    }
    const promoted = await prisma.$transaction(async (tx) => {
      await lockEvent(tx, eventId);
      const event = await tx.serverEvent.findUniqueOrThrow({
        where: { id: eventId },
        select: {
          capacity: true,
          slots: { select: { id: true, capacity: true } },
          rsvps: { select: { userId: true, status: true, waitlistedAt: true, slotId: true } },
        },
      });
      const current = event.rsvps.find((r) => r.userId === user.id);
      const where = { eventId_userId: { eventId, userId: user.id } };
      if (!input) {
        if (current) await tx.eventRsvp.delete({ where });
        return fillSpots(tx, eventId);
      }
      let waitlistedAt: Date | null = null;
      let slotId: string | null = null;
      if (input.status === 'GOING') {
        // Answering GOING again keeps the spot, or the place on the waitlist.
        if (current?.status === 'GOING') waitlistedAt = current.waitlistedAt;
        else if (event.capacity !== null && event.rsvps.filter(holdsSpot).length >= event.capacity) waitlistedAt = new Date();
        slotId = input.slotId === undefined ? (current?.status === 'GOING' ? current.slotId : null) : input.slotId;
        if (slotId && waitlistedAt) throw new ApiError(409, 'CONFLICT', 'Yedek listedeyken rol seçemezsin.');
        if (slotId && slotId !== current?.slotId) {
          const slot = event.slots.find((s) => s.id === slotId);
          if (!slot) throw new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { slotId: 'Rol bulunamadı.' });
          if (event.rsvps.filter((r) => r.slotId === slotId && r.userId !== user.id).length >= slot.capacity) {
            throw new ApiError(409, 'CONFLICT', 'Bu rol dolu.');
          }
        }
      } else if (input.slotId) {
        throw new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { slotId: 'Rol yalnızca katılanlar içindir.' });
      }
      const data = { status: input.status, waitlistedAt, slotId };
      // A changed answer counts from now, so the going list stays in the order people said yes.
      await tx.eventRsvp.upsert({
        where,
        create: { eventId, userId: user.id, ...data },
        update: { ...data, ...(current?.status !== input.status && { createdAt: new Date() }) },
      });
      return fillSpots(tx, eventId);
    });
    const row = await prisma.serverEvent.findUniqueOrThrow({ where: { id: eventId }, include: eventInclude });
    const view = toEventView(row, user.id);
    await emitEvent(eventId);
    await emitToBots(serverId, null, 'event:rsvp', {
      serverId,
      eventId,
      userId: user.id,
      going: view.going,
      status: view.myRsvp,
      waitlisted: view.waitlistPosition !== null,
    });
    await notifyPromoted(eventId, promoted, request.log);
    return { event: view };
  }

  // Who answered, for bots and managers: { users: PublicUser[] }. ?status=GOING (default, spot holders),
  // MAYBE, NOT_GOING or WAITLIST; the waitlist in its order, the others in the order they answered.
  app.get('/api/servers/:serverId/events/:eventId/users', async (request) => {
    const user = await requireUser(request);
    const { serverId, eventId } = parse(eventParams, request.params);
    const { status } = parse(z.object({ status: z.enum([...eventRsvpStatuses, 'WAITLIST']).default('GOING') }), request.query);
    const { authz } = await requireMember(serverId, user.id);
    await loadEvent(serverId, eventId, authz, user.id);
    const rows = await prisma.eventRsvp.findMany({
      where:
        status === 'WAITLIST'
          ? { eventId, waitlistedAt: { not: null } }
          : { eventId, status, ...(status === 'GOING' && { waitlistedAt: null }) },
      include: { user: { select: publicUserSelect } },
      orderBy: status === 'WAITLIST' ? { waitlistedAt: 'asc' } : { createdAt: 'asc' },
      take: 1000,
    });
    return { users: rows.map((row) => toPublicUser(row.user)) };
  });

  app.put(
    '/api/servers/:serverId/events/:eventId/cover',
    { config: { rateLimit: { max: 20, timeWindow: '1 hour' } } },
    async (request): Promise<{ event: ServerEventView }> => {
      const user = await requireUser(request);
      const { serverId, eventId } = parse(eventParams, request.params);
      const { authz } = await requireMember(serverId, user.id);
      const existing = await loadEvent(serverId, eventId, authz, user.id);
      assertCanManage(authz, user.id, existing);
      const upload = await readUpload(request, 'cover', BANNER_MAX_BYTES);
      const key = `event-covers/${randomUUID()}.webp`;
      await putFile(key, await toBannerWebp(upload.buffer, cropOf(upload.fields)), 'image/webp');
      const row = await prisma.serverEvent.update({ where: { id: eventId }, data: { coverKey: key }, include: eventInclude }).catch(async (error: unknown) => {
        await deleteFiles([key], request.log);
        throw error;
      });
      if (existing.coverKey) await deleteFiles([existing.coverKey], request.log);
      await emitEvent(eventId);
      return { event: toEventView(row, user.id) };
    },
  );

  app.delete('/api/servers/:serverId/events/:eventId/cover', async (request): Promise<{ event: ServerEventView }> => {
    const user = await requireUser(request);
    const { serverId, eventId } = parse(eventParams, request.params);
    const { authz } = await requireMember(serverId, user.id);
    const existing = await loadEvent(serverId, eventId, authz, user.id);
    assertCanManage(authz, user.id, existing);
    const row = await prisma.serverEvent.update({ where: { id: eventId }, data: { coverKey: null }, include: eventInclude });
    if (existing.coverKey) await deleteFiles([existing.coverKey], request.log);
    await emitEvent(eventId);
    return { event: toEventView(row, user.id) };
  });

  app.put('/api/servers/:serverId/events/:eventId/rsvp', (request) => setRsvp(request, true));
  app.delete('/api/servers/:serverId/events/:eventId/rsvp', (request) => setRsvp(request, false));

  app.get('/api/servers/:serverId/calendar-feed', async (request): Promise<CalendarFeedStatus> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireMember(serverId, user.id);
    const feed = await prisma.calendarFeed.findUnique({ where: { userId_serverId: { userId: user.id, serverId } }, select: { createdAt: true } });
    return { feed: feed && { createdAt: feed.createdAt.toISOString() } };
  });

  // Makes the feed URL, or a new one in place of the old, which stops working.
  app.post('/api/servers/:serverId/calendar-feed', { config: perUserLimit(10, '1 hour') }, async (request): Promise<CalendarFeedSecret> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireMember(serverId, user.id);
    const token = randomBytes(32).toString('base64url');
    const tokenHash = hashToken(token);
    await prisma.calendarFeed.upsert({
      where: { userId_serverId: { userId: user.id, serverId } },
      create: { userId: user.id, serverId, tokenHash },
      update: { tokenHash, createdAt: new Date() },
    });
    return { url: feedUrl(token) };
  });

  app.delete('/api/servers/:serverId/calendar-feed', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireMember(serverId, user.id);
    await prisma.calendarFeed.deleteMany({ where: { userId: user.id, serverId } });
    return reply.status(204).send();
  });

  // Fetched by calendar apps without cookies: the secret in the path is the credential.
  app.get('/api/calendar/:token.ics', { config: feedLimit }, async (request, reply) => {
    const { token } = parse(z.object({ token: z.string() }), request.params);
    const feedNotFound = () => new ApiError(404, 'NOT_FOUND', 'Böyle bir adres yok.');
    const feed = await prisma.calendarFeed.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { server: { select: { name: true } }, user: { select: { suspendedAt: true, suspendedUntil: true } } },
    });
    if (!feed) throw feedNotFound();
    const now = new Date();
    if (feed.user.suspendedAt && (!feed.user.suspendedUntil || feed.user.suspendedUntil > now)) throw feedNotFound();
    const authz = await getAuthz(feed.serverId);
    if (!authz?.members.has(feed.userId)) throw feedNotFound();
    const rows = await prisma.serverEvent.findMany({
      where: { serverId: feed.serverId, startsAt: { gte: new Date(now.getTime() - FEED_PAST_MS) } },
      include: { channel: { select: { name: true } } },
      orderBy: { startsAt: 'asc' },
    });
    const visible = rows.filter((row) => canSee(authz, feed.userId, row)).map((row) => ({ ...row, channelName: row.channel?.name ?? null }));
    return reply
      .header('content-type', 'text/calendar; charset=utf-8')
      .header('cache-control', 'private, no-store')
      .send(toCalendar(feed.server.name, visible));
  });
}
