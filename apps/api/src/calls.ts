import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { CallEndReason, CallRinging } from '@sisoda/shared';
import { publicUserSelect, toPublicUser } from './auth.ts';
import { prisma, redis } from './db.ts';
import { pushCall, pushCallEnded } from './push.ts';
import { io, userRoom } from './realtime.ts';
import { channelRooms } from './channels.ts';
import type { Prisma } from './generated/prisma/client.ts';
import { markRead, messageInclude, toMessages, type StoredVoiceRecap } from './routes/messages.ts';

// call:ringing:<channelId> holds the one ringing call of a DM; nothing is stored once it ends.
const ringingKey = (channelId: string) => `call:ringing:${channelId}`;
const RING_MS = 30_000;

interface StoredRinging {
  // Distinguishes this call from a later one in the same DM, so an old timer can't end a new call.
  id: string;
  callerId: string;
  video: boolean;
  expiresAt: string;
  // Callees still ringing; group DM declines remove one at a time.
  pending: string[];
}

// The worker that started or held a call times it; another worker may have held it since, so a
// timer ends only a call whose stored ring ran out and otherwise waits for the stored one.
const timers = new Map<string, NodeJS.Timeout>();

function schedule(channelId: string, ringing: StoredRinging, log: FastifyBaseLogger) {
  clearTimeout(timers.get(channelId));
  const delay = Math.max(0, Date.parse(ringing.expiresAt) - Date.now());
  timers.set(
    channelId,
    setTimeout(() => {
      timers.delete(channelId);
      readRinging(channelId, log).then(
        (current) => current && schedule(channelId, current, log),
        (err: unknown) => log.error({ err, channelId }, 'missed call end failed'),
      );
    }, delay),
  );
}

async function toCallRinging(channelId: string, ringing: StoredRinging): Promise<CallRinging | null> {
  const caller = await prisma.user.findUnique({ where: { id: ringing.callerId }, select: publicUserSelect });
  return caller && { channelId, caller: toPublicUser(caller), video: ringing.video, expiresAt: ringing.expiresAt };
}

const recipientRooms = async (channelId: string) =>
  (await prisma.channelRecipient.findMany({ where: { channelId }, select: { userId: true } })).map((r) => userRoom(r.userId));

export async function startRinging(channelId: string, callerId: string, video: boolean, calleeIds: string[], log: FastifyBaseLogger) {
  const ringing: StoredRinging = {
    id: randomUUID(),
    callerId,
    video,
    expiresAt: new Date(Date.now() + RING_MS).toISOString(),
    pending: calleeIds,
  };
  // The key outlives the ring a little so a restart can still announce "missed".
  await redis.set(ringingKey(channelId), JSON.stringify(ringing), 'PX', RING_MS + 60_000);
  schedule(channelId, ringing, log);
  const payload = await toCallRinging(channelId, ringing);
  if (payload) io.to(calleeIds.map(userRoom)).emit('call:ringing', payload);
  pushCall(channelId, ringing, calleeIds, log).catch((err: unknown) => log.error({ err, channelId }, 'call push failed'));
}

// Deletes the ringing call (only if it is still call `id`, when given) and tells every recipient.
const END_IF_CURRENT = `
  local current = redis.call('GET', KEYS[1])
  if not current then return false end
  if ARGV[1] ~= '' and cjson.decode(current).id ~= ARGV[1] then return false end
  redis.call('DEL', KEYS[1])
  return current`;

export async function endRinging(channelId: string, reason: CallEndReason, log: FastifyBaseLogger, id = '') {
  const raw = (await redis.eval(END_IF_CURRENT, 1, ringingKey(channelId), id)) as string | null;
  if (!raw) return;
  clearTimeout(timers.get(channelId));
  timers.delete(channelId);
  io.to(await recipientRooms(channelId)).emit('call:ended', { channelId, reason });
  await pushCallEnded(channelId, (JSON.parse(raw) as StoredRinging).id, reason, log);
}

async function readRinging(channelId: string, log: FastifyBaseLogger) {
  const raw = await redis.get(ringingKey(channelId));
  if (!raw) return null;
  const ringing = JSON.parse(raw) as StoredRinging;
  if (Date.parse(ringing.expiresAt) <= Date.now()) {
    await endRinging(channelId, 'missed', log, ringing.id);
    return null;
  }
  return ringing;
}

export async function currentRinging(channelId: string, log: FastifyBaseLogger) {
  const ringing = await readRinging(channelId, log);
  return ringing && toCallRinging(channelId, ringing);
}

// Drops one callee from a ringing call in a single Redis step; returns how many are still ringing,
// or -1 when that user wasn't ringing (call gone or already declined).
const DROP_CALLEE = `
  local current = redis.call('GET', KEYS[1])
  if not current then return -1 end
  local ringing = cjson.decode(current)
  local pending = {}
  local found = false
  for _, id in ipairs(ringing.pending) do
    if id == ARGV[1] then found = true else table.insert(pending, id) end
  end
  if not found then return -1 end
  ringing.pending = pending
  redis.call('SET', KEYS[1], cjson.encode(ringing), 'KEEPTTL')
  return #pending`;

// 1:1: the call ends for both. Group: only this user stops ringing, unless nobody is left.
export async function declineCall(channelId: string, userId: string, isGroup: boolean, log: FastifyBaseLogger) {
  const ringing = await readRinging(channelId, log);
  if (!ringing || !ringing.pending.includes(userId)) return;
  if (!isGroup) {
    await endRinging(channelId, 'declined', log, ringing.id);
    return;
  }
  const left = (await redis.eval(DROP_CALLEE, 1, ringingKey(channelId), userId)) as number;
  if (left === -1) return;
  if (left === 0) {
    await endRinging(channelId, 'declined', log, ringing.id);
    return;
  }
  io.to(userRoom(userId)).emit('call:ended', { channelId, reason: 'declined' });
  await pushCallEnded(channelId, ringing.id, 'declined', log, userId);
}

// Answered from a locked phone: unlocking and starting the app can outlast the ring, so the callee
// who is on the way gets this long before it counts as missed.
const ANSWERING_MS = 45_000;
const HOLD_FOR_CALLEE = `
  local current = redis.call('GET', KEYS[1])
  if not current then return false end
  local ringing = cjson.decode(current)
  for _, id in ipairs(ringing.pending) do
    if id == ARGV[1] then
      ringing.expiresAt = ARGV[2]
      local stored = cjson.encode(ringing)
      redis.call('SET', KEYS[1], stored, 'PX', ARGV[3])
      return stored
    end
  end
  return false`;

export async function holdRinging(channelId: string, userId: string, log: FastifyBaseLogger) {
  const expiresAt = new Date(Date.now() + ANSWERING_MS).toISOString();
  const raw = (await redis.eval(HOLD_FOR_CALLEE, 1, ringingKey(channelId), userId, expiresAt, ANSWERING_MS + 60_000)) as string | null;
  if (raw) schedule(channelId, JSON.parse(raw) as StoredRinging, log);
}

export async function callParticipantJoined(channelId: string, userId: string, log: FastifyBaseLogger) {
  const ringing = await readRinging(channelId, log);
  if (ringing && ringing.callerId !== userId) await endRinging(channelId, 'answered', log, ringing.id);
}

export async function callParticipantLeft(channelId: string, userId: string, log: FastifyBaseLogger) {
  const ringing = await readRinging(channelId, log);
  if (ringing && ringing.callerId === userId) await endRinging(channelId, 'cancelled', log, ringing.id);
}

// After a restart: end calls that ran out while the API was down, re-arm timers for the rest.
export async function resumeRinging(log: FastifyBaseLogger) {
  for await (const batch of redis.scanStream({ match: 'call:ringing:*', count: 500 })) {
    for (const key of batch as string[]) {
      const channelId = key.slice('call:ringing:'.length);
      const ringing = await readRinging(channelId, log);
      if (ringing) schedule(channelId, ringing, log);
    }
  }
}

// A DM call leaves a CALL message in the conversation, like Discord: posted when the first person
// joins the room, it collects who took part and gets its end time when the room empties.
// call:log:<channelId> holds the id of the message of the call in progress.
const callLogKey = (channelId: string) => `call:log:${channelId}`;

async function emitCallMessage(event: 'message:created' | 'message:updated', channelId: string, messageId: string) {
  const row = await prisma.message.findUnique({ where: { id: messageId }, include: messageInclude });
  if (!row) return;
  const [message] = await toMessages([row], null);
  if (message) io.to(await recipientRooms(channelId)).emit(event, { serverId: null, message });
}

export async function noteCallJoined(channelId: string, userId: string) {
  const change = await prisma.$transaction(async (tx) => {
    // Two people joining at once must not post two messages.
    await tx.$executeRaw`SELECT 1 FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;
    const openId = await redis.get(callLogKey(channelId));
    if (openId) {
      const added = await tx.$executeRaw`
        UPDATE messages SET call_participant_ids = array_append(call_participant_ids, ${userId}::uuid)
        WHERE id = ${openId}::uuid AND NOT (${userId}::uuid = ANY(call_participant_ids))`;
      return added > 0 ? { event: 'message:updated' as const, id: openId } : null;
    }
    const message = await tx.message.create({ data: { channelId, authorId: userId, content: '', systemType: 'CALL', callParticipantIds: [userId] } });
    await tx.channel.update({ where: { id: channelId }, data: { lastMessageId: message.id } });
    await markRead(tx, userId, channelId, message.id);
    await redis.set(callLogKey(channelId), message.id);
    return { event: 'message:created' as const, id: message.id };
  });
  if (change) await emitCallMessage(change.event, channelId, change.id);
}

export async function noteCallEnded(channelId: string) {
  const id = await redis.getdel(callLogKey(channelId));
  if (!id) return;
  const { count } = await prisma.message.updateMany({ where: { id, callEndedAt: null }, data: { callEndedAt: new Date() } });
  if (count > 0) await emitCallMessage('message:updated', channelId, id);
}

// After a restart (and reconcileVoiceState): end the calls whose room emptied while the API was down.
export async function endStaleCalls(participantCount: (channelId: string) => Promise<number>) {
  for await (const batch of redis.scanStream({ match: 'call:log:*', count: 500 })) {
    for (const key of batch as string[]) {
      const channelId = key.slice('call:log:'.length);
      if ((await participantCount(channelId)) === 0) await noteCallEnded(channelId);
    }
  }
}

// A server voice session's recap in the channel's own chat, authored by whoever started it. It
// reaches the channel's viewers directly and pings nobody.
export async function postVoiceRecap(channelId: string, serverId: string, participantIds: string[], recap: StoredVoiceRecap) {
  const channel = await prisma.channel.findUnique({ where: { id: channelId }, select: { nsfw: true } });
  const authorId = participantIds[0];
  if (!channel || !authorId) return;
  const row = await prisma.message.create({
    data: {
      channelId,
      authorId,
      content: '',
      systemType: 'VOICE_RECAP',
      callParticipantIds: participantIds,
      callEndedAt: new Date(),
      voiceRecap: recap as unknown as Prisma.InputJsonValue,
    },
    include: messageInclude,
  });
  const [message] = await toMessages([row], null);
  if (message) io.to(await channelRooms({ id: channelId, serverId, recipientIds: [], nsfw: channel.nsfw })).emit('message:created', { serverId, message });
}
