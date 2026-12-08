import type { FastifyBaseLogger } from 'fastify';
import { RoomServiceClient, TrackSource } from 'livekit-server-sdk';
import { isForumType, Permission, type FocusTimer, type VoiceChannelState, type VoiceParticipant } from '@sisoda/shared';
import { publicUserSelect, toPublicUser } from './auth.ts';
import { prisma, redis } from './db.ts';
import { env } from './env.ts';
import { channelRooms } from './channels.ts';
import { can, getAuthz, isTimedOut, permissionsIn } from './permissions.ts';
import { canContact } from './social.ts';
import { noteCallEnded, noteCallJoined, postVoiceRecap } from './calls.ts';
import { io, serverRoom } from './realtime.ts';
import { clearStage, emitStage, forgetMember, isSpeaker, seatOnJoin } from './stage.ts';
import { countStat } from './stats.ts';
import { clearActivity } from './activities.ts';

const livekit = new RoomServiceClient(env.LIVEKIT_URL, env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET);

// voice:channel:<channelId> is a hash userId -> JSON StoredParticipant; voice:user:<userId> holds
// the one channel a user is in. LiveKit room name = channel id, participant identity = user id.
const channelKey = (channelId: string) => `voice:channel:${channelId}`;
const userKey = (userId: string) => `voice:user:${userId}`;
// A person is in one voice channel at a time; a bot in one per server, like on other chat apps.
const botKey = (userId: string, serverId: string) => `voice:bot:${userId}:${serverId}`;
async function placeKey(userId: string, serverId: string | null) {
  if (!serverId) return userKey(userId);
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { isBot: true } });
  return user?.isBot ? botKey(userId, serverId) : userKey(userId);
}

const VOICE_ROOM_TYPES = ['VOICE' as const, 'STAGE' as const];

interface StoredParticipant {
  // LiveKit participant sid: a late "left" event from an older connection must not remove a newer one.
  sid: string;
  muted: boolean;
  deafened: boolean;
  // Missing on entries stored before camera and screen were tracked.
  camera?: boolean;
  screen?: boolean;
  joinedAt: string;
}

const secondsSince = (iso: string) => Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));

async function readChannel(channelId: string) {
  const raw = await redis.hgetall(channelKey(channelId));
  return new Map(Object.entries(raw).map(([userId, json]) => [userId, JSON.parse(json) as StoredParticipant]));
}

export const participantCount = (channelId: string) => redis.hlen(channelKey(channelId));

export const participantIds = (channelId: string) => redis.hkeys(channelKey(channelId));

export const isParticipant = async (channelId: string, userId: string) =>
  (await redis.hexists(channelKey(channelId), userId)) === 1;

// room:<channelId> is a hash with `since` (when the room last became occupied) and `status`
// (the voice channel status). Outside voice:* so a restart keeps them; deleted once the room empties.
export const roomKey = (channelId: string) => `room:${channelId}`;
// The draw-and-guess canvas of the room's activity: a list of JSON strokes, outside room:* so the scan below skips it.
export const strokesKey = (channelId: string) => `strokes:${channelId}`;
// Server voice channels: everyone who joined the current session (sorted set, first join time as
// score) for the recap posted when it empties. The room hash adds `peak` and `screens` to it.
const recapKey = (channelId: string) => `recap:${channelId}`;

const RAISE_PEAK = `
  local count = redis.call('HLEN', KEYS[1])
  if count > tonumber(redis.call('HGET', KEYS[2], 'peak') or '0') then redis.call('HSET', KEYS[2], 'peak', count) end
  return count`;

async function readRoom(channelId: string) {
  const raw = await redis.hgetall(roomKey(channelId));
  return { status: raw.status ?? null, activeSince: raw.since ?? null };
}

export async function setVoiceStatus(channelId: string, status: string | null) {
  if (status) await redis.hset(roomKey(channelId), 'status', status);
  else await redis.hdel(roomKey(channelId), 'status');
  const target = await voiceTarget(channelId);
  if (target) await emitChannelState(channelId, target);
}

// voice:mod:<serverId> is a hash userId -> JSON ServerModeration. It outlives a connection, so
// a server-muted member is still muted after rejoining (like Discord).
const moderationKey = (serverId: string) => `voice:mod:${serverId}`;

interface ServerModeration {
  muted: boolean;
  deafened: boolean;
}

async function readModeration(serverId: string, userId: string): Promise<ServerModeration> {
  const raw = await redis.hget(moderationKey(serverId), userId);
  return raw ? (JSON.parse(raw) as ServerModeration) : { muted: false, deafened: false };
}

async function toChannelStates(
  serverId: string | null,
  entries: [string, Map<string, StoredParticipant>][],
): Promise<VoiceChannelState[]> {
  const userIds = [...new Set(entries.flatMap(([, participants]) => [...participants.keys()]))];
  const [users, moderation, rooms] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: userIds } }, select: { ...publicUserSelect, allowClips: true } }),
    serverId ? redis.hgetall(moderationKey(serverId)) : ({} as Record<string, string>),
    Promise.all(entries.map(([channelId, participants]) => (participants.size > 0 ? readRoom(channelId) : null))),
  ]);
  const userById = new Map(users.map((user) => [user.id, { user: toPublicUser(user), allowClips: user.allowClips }]));
  return entries.map(([channelId, participants], index) => ({
    channelId,
    status: rooms[index]?.status ?? null,
    activeSince: rooms[index]?.activeSince ?? null,
    participants: [...participants]
      .flatMap(([userId, p]): VoiceParticipant[] => {
        const found = userById.get(userId);
        const raw = moderation[userId];
        const mod = raw ? (JSON.parse(raw) as ServerModeration) : null;
        return found
          ? [
              {
                user: found.user,
                allowClips: found.allowClips,
                muted: p.muted,
                deafened: p.deafened,
                serverMuted: mod?.muted ?? false,
                serverDeafened: mod?.deafened ?? false,
                camera: p.camera ?? false,
                screen: p.screen ?? false,
                joinedAt: p.joinedAt,
              },
            ]
          : [];
      })
      .sort((a, b) => a.joinedAt.localeCompare(b.joinedAt)),
  }));
}

// Voice channels of the server the viewer can see, with at least one participant.
export async function serverVoiceStates(serverId: string, viewerId: string) {
  const authz = await getAuthz(serverId);
  if (!authz) return [];
  const channels = await prisma.channel.findMany({ where: { serverId, type: { in: VOICE_ROOM_TYPES } }, select: { id: true } });
  const visible = channels.filter((c) => can(permissionsIn(authz, viewerId, c.id), Permission.VIEW_CHANNEL));
  const entries = await Promise.all(visible.map(async (c) => [c.id, await readChannel(c.id)] as [string, Map<string, StoredParticipant>]));
  return toChannelStates(
    serverId,
    entries.filter(([, participants]) => participants.size > 0),
  );
}

const oneChannelState = async (channelId: string, serverId: string | null) =>
  (await toChannelStates(serverId, [[channelId, await readChannel(channelId)]]))[0]!;

export const channelVoiceState = async (channelId: string, serverId: string | null) =>
  (await oneChannelState(channelId, serverId)).participants;

// Where a voice room's state goes: the server room for voice channels, the recipients' tabs for
// DM calls. Null for text channels and unknown ids.
export async function voiceTarget(channelId: string) {
  const channel = await prisma.channel.findUnique({
    where: { id: channelId },
    select: { type: true, serverId: true, recipients: { select: { userId: true } } },
  });
  if (!channel || channel.type === 'TEXT' || channel.type === 'ANNOUNCEMENT' || isForumType(channel.type) || channel.type === 'THREAD' || channel.type === 'BOARD') return null;
  const recipientIds = channel.recipients.map((r) => r.userId);
  const rooms = await channelRooms({ id: channelId, serverId: channel.serverId, recipientIds });
  return { type: channel.type, serverId: channel.serverId, recipientIds, rooms };
}
export type VoiceTarget = NonNullable<Awaited<ReturnType<typeof voiceTarget>>>;

export const serverTarget = (serverId: string) => ({ serverId, rooms: [serverRoom(serverId)] });

async function emitChannelState(channelId: string, target: Pick<VoiceTarget, 'serverId' | 'rooms'>) {
  io.to(target.rooms).emit('voice:state', { serverId: target.serverId, ...(await oneChannelState(channelId, target.serverId)) });
}

async function canConnect(serverId: string, channelId: string, userId: string) {
  const authz = await getAuthz(serverId);
  return authz !== null && can(permissionsIn(authz, userId, channelId), Permission.CONNECT);
}

// 1:1 DM calls need the same friendship and no-block rule as sending messages.
async function canContactInDm(userId: string, recipientIds: string[]) {
  const otherId = recipientIds.find((id) => id !== userId);
  return otherId !== undefined && (await canContact(prisma, userId, otherId));
}

// Returns whether the participant was recorded (false for unknown rooms and removed users).
export async function addParticipant(channelId: string, userId: string, sid: string, log: FastifyBaseLogger) {
  const target = await voiceTarget(channelId);
  if (!target) return false;
  // Tokens outlive membership: someone removed from the server or DM since must not stay in the room.
  const allowed =
    isUuid(userId) &&
    (target.serverId
      ? await canConnect(target.serverId, channelId, userId)
      : target.recipientIds.includes(userId) &&
        (target.type !== 'DM' || (await canContactInDm(userId, target.recipientIds))));
  if (!allowed) {
    await kickFromRoom(channelId, userId, log);
    return false;
  }
  const previousChannel = await redis.set(await placeKey(userId, target.serverId), channelId, 'GET');
  if (previousChannel && previousChannel !== channelId) {
    await removeParticipant(previousChannel, userId, null);
    await kickFromRoom(previousChannel, userId, log);
  }
  const existing = (await readChannel(channelId)).get(userId);
  const participant: StoredParticipant = {
    sid,
    muted: existing?.muted ?? false,
    deafened: existing?.deafened ?? false,
    camera: existing?.sid === sid && (existing.camera ?? false),
    screen: existing?.sid === sid && (existing.screen ?? false),
    joinedAt: existing?.joinedAt ?? new Date().toISOString(),
  };
  await redis.hset(channelKey(channelId), userId, JSON.stringify(participant));
  await redis.hsetnx(roomKey(channelId), 'since', participant.joinedAt);
  if (target.type === 'VOICE' && target.serverId) {
    await redis.zadd(recapKey(channelId), 'NX', Date.parse(participant.joinedAt), userId);
    await redis.eval(RAISE_PEAK, 2, channelKey(channelId), roomKey(channelId));
  }
  await emitChannelState(channelId, target);
  if (!target.serverId) await noteCallJoined(channelId, userId);
  if (target.type === 'STAGE' && target.serverId) {
    await seatOnJoin(target.serverId, channelId, userId);
    await emitStage(target.serverId, channelId);
  }
  // A token issued before a server mute or timeout must not keep publishing rights.
  if (target.serverId) await applyGrant(target.serverId, channelId, userId, log);
  return true;
}

// sid null removes regardless of which connection is stored. Returns whether an entry was removed.
export async function removeParticipant(channelId: string, userId: string, sid: string | null) {
  const current = (await readChannel(channelId)).get(userId);
  if (!current || (sid !== null && current.sid !== sid)) return false;
  await redis.hdel(channelKey(channelId), userId);
  const target = await voiceTarget(channelId);
  const key = await placeKey(userId, target?.serverId ?? null);
  if ((await redis.get(key)) === channelId) await redis.del(key);
  if (target?.serverId) await countStat(target.serverId, 'voice_seconds', secondsSince(current.joinedAt));
  if (target) {
    const empty = (await participantCount(channelId)) === 0;
    if (empty && target.type === 'VOICE' && target.serverId) await postSessionRecap(channelId, target.serverId);
    if (empty) await clearRoomState(channelId, target);
    if (empty && !target.serverId) await noteCallEnded(channelId);
    await emitChannelState(channelId, target);
      if (target.type === 'STAGE' && target.serverId) {
      if (empty) await clearStage(channelId);
      else await forgetMember(channelId, userId);
      await emitStage(target.serverId, channelId);
    }
  }
  return true;
}

// rooms/serverId are passed in because the channel row may already be deleted.
async function clearChannel(channelId: string, target: Pick<VoiceTarget, 'serverId' | 'rooms'>) {
  const participants = await readChannel(channelId);
  await redis.del(channelKey(channelId));
  if (target.serverId) {
    const seconds = [...participants.values()].reduce((sum, p) => sum + secondsSince(p.joinedAt), 0);
    await countStat(target.serverId, 'voice_seconds', seconds);
  }
  for (const userId of participants.keys()) {
    const key = await placeKey(userId, target.serverId);
    if ((await redis.get(key)) === channelId) await redis.del(key);
  }
  if (participants.size > 0) {
    io.to(target.rooms).emit('voice:state', { serverId: target.serverId, channelId, participants: [], status: null, activeSince: null });
  }
  await clearRoomState(channelId, target);
  if (!target.serverId) await noteCallEnded(channelId);
  if ((await clearStage(channelId)) && target.serverId) {
    io.to(target.rooms).emit('stage:state', { serverId: target.serverId, channelId, live: null, speakerIds: [], hands: [], invitedIds: [] });
  }
}

// What only lives while someone is in the room: status, active-since, focus timer and activity.
async function clearRoomState(channelId: string, target: Pick<VoiceTarget, 'serverId' | 'rooms'>) {
  await clearActivity(channelId, target);
  await redis.del(roomKey(channelId), recapKey(channelId));
  await clearFocus(channelId, target);
}

export async function clearRoom(channelId: string) {
  const target = await voiceTarget(channelId);
  if (target) await clearChannel(channelId, target);
}

// Updates in one Redis step so a concurrent "left" can't be undone by writing the entry back.
const SET_SELF_STATE = `
  local current = redis.call('HGET', KEYS[1], ARGV[1])
  if not current then return 0 end
  local participant = cjson.decode(current)
  participant.muted = ARGV[2] == '1'
  participant.deafened = ARGV[3] == '1'
  redis.call('HSET', KEYS[1], ARGV[1], cjson.encode(participant))
  return 1`;

export async function setSelfState(channelId: string, userId: string, muted: boolean, deafened: boolean) {
  const updated = await redis.eval(SET_SELF_STATE, 1, channelKey(channelId), userId, muted ? '1' : '0', deafened ? '1' : '0');
  if (updated !== 1) return;
  const target = await voiceTarget(channelId);
  if (target) await emitChannelState(channelId, target);
}

// Only for the connection that published, so a late event from an older one changes nothing.
// A screen share that starts counts towards the session recap (KEYS[2] is the room hash).
const SET_PUBLISHING = `
  local current = redis.call('HGET', KEYS[1], ARGV[1])
  if not current then return 0 end
  local participant = cjson.decode(current)
  if participant.sid ~= ARGV[2] then return 0 end
  local on = ARGV[4] == '1'
  if on and ARGV[3] == 'screen' and participant.screen ~= true then redis.call('HINCRBY', KEYS[2], 'screens', 1) end
  participant[ARGV[3]] = on
  redis.call('HSET', KEYS[1], ARGV[1], cjson.encode(participant))
  return 1`;

export async function setPublishing(channelId: string, userId: string, sid: string, source: TrackSource, on: boolean) {
  const field = source === TrackSource.CAMERA ? 'camera' : source === TrackSource.SCREEN_SHARE ? 'screen' : null;
  if (!field) return;
  const updated = await redis.eval(SET_PUBLISHING, 2, channelKey(channelId), roomKey(channelId), userId, sid, field, on ? '1' : '0');
  if (updated !== 1) return;
  const target = await voiceTarget(channelId);
  if (target) await emitChannelState(channelId, target);
}

// What a member may publish and hear in a server voice channel right now. LiveKit enforces it:
// it is both the token grant and what updateParticipant applies to a live connection.
// On a stage only speakers publish; the audience just listens.
export async function serverVoiceGrant(serverId: string, channelId: string, userId: string) {
  const authz = await getAuthz(serverId);
  const perms = authz ? permissionsIn(authz, userId, channelId) : 0n;
  const moderation = await readModeration(serverId, userId);
  const channel = await prisma.channel.findUnique({ where: { id: channelId }, select: { type: true } });
  const publishes = channel?.type !== 'STAGE' || (await isSpeaker(channelId, userId));
  const sources: TrackSource[] = [];
  // A timeout already strips SPEAK and VIDEO in permissionsIn.
  if (publishes && can(perms, Permission.SPEAK) && !moderation.muted) sources.push(TrackSource.MICROPHONE);
  if (publishes && can(perms, Permission.VIDEO)) {
    sources.push(TrackSource.CAMERA, TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO);
  }
  return {
    canSubscribe: !moderation.deafened,
    canPublish: sources.length > 0,
    canPublishData: false,
    canPublishSources: sources,
  };
}

export async function setServerModeration(serverId: string, userId: string, change: Partial<ServerModeration>, log: FastifyBaseLogger) {
  const next = { ...(await readModeration(serverId, userId)), ...change };
  if (next.muted || next.deafened) await redis.hset(moderationKey(serverId), userId, JSON.stringify(next));
  else await redis.hdel(moderationKey(serverId), userId);
  await refreshVoicePermissions(serverId, userId, log);
}

// Re-applies the member's grant to their live connection (after a server mute, deafen or timeout)
// and mutes tracks they may no longer publish.
export async function refreshVoicePermissions(serverId: string, userId: string, log: FastifyBaseLogger) {
  const channelId = await redis.get(await placeKey(userId, serverId));
  if (!channelId) return;
  const channel = await prisma.channel.findFirst({ where: { id: channelId, serverId }, select: { id: true } });
  if (!channel) return;
  await applyGrant(serverId, channelId, userId, log);
  const target = await voiceTarget(channelId);
  if (target) await emitChannelState(channelId, target);
}

// After role or overwrite changes: everyone in the server's voice channels gets their current grant,
// and whoever can no longer see or connect to their channel is removed from it.
export async function refreshServerVoice(serverId: string, log: FastifyBaseLogger) {
  const authz = await getAuthz(serverId);
  if (!authz) return;
  const channels = await prisma.channel.findMany({ where: { serverId, type: { in: VOICE_ROOM_TYPES } }, select: { id: true } });
  for (const { id: channelId } of channels) {
    for (const userId of (await readChannel(channelId)).keys()) {
      if (can(permissionsIn(authz, userId, channelId), Permission.CONNECT)) {
        await applyGrant(serverId, channelId, userId, log);
      } else {
        await removeParticipant(channelId, userId, null);
        await kickFromRoom(channelId, userId, log);
      }
    }
  }
}

async function applyGrant(serverId: string, channelId: string, userId: string, log: FastifyBaseLogger) {
  const grant = await serverVoiceGrant(serverId, channelId, userId);
  try {
    await livekit.updateParticipant(channelId, userId, undefined, grant);
    const participant = await livekit.getParticipant(channelId, userId);
    for (const track of participant.tracks) {
      if (!track.muted && !grant.canPublishSources.includes(track.source)) {
        await livekit.mutePublishedTrack(channelId, userId, track.sid, true);
      }
    }
  } catch (err) {
    if (!isNotFound(err)) log.error({ err, channelId, userId }, 'livekit permission update failed');
  }
}

export async function clearServerModeration(serverId: string, userId: string) {
  await redis.hdel(moderationKey(serverId), userId);
}

export const currentVoiceChannel = (userId: string) => redis.get(userKey(userId));

// LiveKit answers 404 when the participant or room is already gone, which is the goal anyway.
async function kickFromRoom(channelId: string, userId: string, log: FastifyBaseLogger) {
  await livekit.removeParticipant(channelId, userId).catch((err: unknown) => {
    if (!isNotFound(err)) log.error({ err, channelId, userId }, 'livekit removeParticipant failed');
  });
}

async function deleteRoom(channelId: string, log: FastifyBaseLogger) {
  await livekit.deleteRoom(channelId).catch((err: unknown) => {
    if (!isNotFound(err)) log.error({ err, channelId }, 'livekit deleteRoom failed');
  });
}

const isNotFound = (err: unknown) => (err as { status?: number }).status === 404;

// Called after the user stopped being a member of the server.
export async function disconnectFromServer(serverId: string, userId: string, log: FastifyBaseLogger) {
  const channelId = await redis.get(await placeKey(userId, serverId));
  if (!channelId) return;
  const channel = await prisma.channel.findFirst({ where: { id: channelId, serverId }, select: { id: true } });
  if (!channel) return;
  await removeParticipant(channelId, userId, null);
  await kickFromRoom(channelId, userId, log);
}

// Called when a DM recipient is removed or an account is deleted.
export async function disconnectFromChannel(channelId: string, userId: string, log: FastifyBaseLogger) {
  if (!(await isParticipant(channelId, userId))) return;
  await removeParticipant(channelId, userId, null);
  await kickFromRoom(channelId, userId, log);
}

export async function disconnectUser(userId: string, log: FastifyBaseLogger) {
  const channelId = await redis.get(userKey(userId));
  if (channelId) await disconnectFromChannel(channelId, userId, log);
}

// Called after the channel rows are deleted (channel, whole server or an emptied group DM).
export async function closeRooms(channelIds: string[], target: Pick<VoiceTarget, 'serverId' | 'rooms'>, log: FastifyBaseLogger) {
  for (const channelId of channelIds) {
    await clearChannel(channelId, target);
    await deleteRoom(channelId, log);
  }
}

// LiveKit fixes maxParticipants when a room is created; an empty room is dropped so the next
// join recreates it with the new limit. The token endpoint enforces the limit in any case.
export async function applyUserLimit(channelId: string, log: FastifyBaseLogger) {
  if ((await participantCount(channelId)) === 0) await deleteRoom(channelId, log);
}

export async function ensureRoom(channelId: string, userLimit: number) {
  await livekit.createRoom({ name: channelId, maxParticipants: userLimit, emptyTimeout: 60, departureTimeout: 20 });
}

// Rebuilds Redis from LiveKit so participants that joined or left while the API was down are right.
export async function reconcileVoiceState(log: FastifyBaseLogger) {
  const rooms = await livekit.listRooms();
  const channels = await prisma.channel.findMany({
    where: { id: { in: rooms.map((room) => room.name).filter(isUuid) }, type: { in: [...VOICE_ROOM_TYPES, 'DM', 'GROUP_DM'] } },
    select: { id: true, serverId: true },
  });
  const known = new Map(channels.map((c) => [c.id, c.serverId]));

  const staleKeys: string[] = [];
  // Server mutes and deafens (voice:mod:*) outlive connections, so they also outlive a restart.
  for await (const batch of redis.scanStream({ match: 'voice:*', count: 500 })) {
    staleKeys.push(...(batch as string[]).filter((key) => !key.startsWith('voice:mod:')));
  }
  const previous = new Map<string, Map<string, StoredParticipant>>();
  for (const key of staleKeys.filter((k) => k.startsWith('voice:channel:'))) {
    const channelId = key.slice('voice:channel:'.length);
    previous.set(channelId, await readChannel(channelId));
  }
  if (staleKeys.length) await redis.del(...staleKeys);

  let total = 0;
  for (const [channelId] of known) {
    for (const p of await livekit.listParticipants(channelId)) {
      if (!isUuid(p.identity)) continue;
      const old = previous.get(channelId)?.get(p.identity);
      const joinedAt = old?.joinedAt ?? new Date(Number(p.joinedAt) * 1000).toISOString();
      const stored: StoredParticipant = {
        sid: p.sid,
        muted: old?.muted ?? false,
        deafened: old?.deafened ?? false,
        camera: p.tracks.some((t) => t.source === TrackSource.CAMERA),
        screen: p.tracks.some((t) => t.source === TrackSource.SCREEN_SHARE),
        joinedAt,
      };
      await redis.hset(channelKey(channelId), p.identity, JSON.stringify(stored));
      await redis.set(await placeKey(p.identity, known.get(channelId) ?? null), channelId);
      total++;
    }
  }
  // Rooms that emptied while the API was down lose their status; occupied ones keep or regain `since`.
  for await (const batch of redis.scanStream({ match: 'room:*', count: 500 })) {
    for (const key of batch as string[]) {
      const channelId = key.slice('room:'.length);
      if ((await participantCount(channelId)) === 0) await redis.del(key, strokesKey(channelId), recapKey(channelId));
    }
  }
  for (const [channelId] of known) {
    const joined = [...(await readChannel(channelId)).values()].map((p) => p.joinedAt).sort();
    if (joined[0]) await redis.hsetnx(roomKey(channelId), 'since', joined[0]);
  }
  log.info({ rooms: known.size, participants: total }, 'voice state reconciled');
}

// Sessions shorter than this, or with one person, leave no recap.
const RECAP_MIN_MS = 2 * 60_000;

async function postSessionRecap(channelId: string, serverId: string) {
  const [room, joined] = await Promise.all([redis.hgetall(roomKey(channelId)), redis.zrange(recapKey(channelId), '0', '-1')]);
  const startedAt = room.since;
  // The last two leaving together both see an empty room; only the one that removes `since` posts.
  if (!startedAt || (await redis.hdel(roomKey(channelId), 'since')) !== 1) return;
  const peak = Number(room.peak ?? 0);
  if (!startedAt || peak < 2 || Date.now() - Date.parse(startedAt) < RECAP_MIN_MS) return;
  await postVoiceRecap(channelId, serverId, joined, { startedAt, screenShares: Number(room.screens ?? 0), peak });
}

const isUuid = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);

// Focus room: focus:<channelId> holds the shared timer of a server voice channel (outside voice:*,
// which reconcileVoiceState wipes). This process advances phases with one setTimeout per timer.
const focusKey = (channelId: string) => `focus:${channelId}`;
const MINUTE_MS = 60_000;
// The key outlives its phase so a restart can still catch up; an emptied channel deletes it anyway.
const FOCUS_GRACE_MS = 6 * 60 * MINUTE_MS;
const focusTimers = new Map<string, NodeJS.Timeout>();

export type FocusError = 'NOT_IN_CHANNEL' | 'NOT_FOUND' | 'TIMED_OUT';

export async function readFocus(channelId: string) {
  const raw = await redis.get(focusKey(channelId));
  return raw ? (JSON.parse(raw) as FocusTimer) : null;
}

const focusTtl = (timer: FocusTimer) => Math.max(1, Date.parse(timer.endsAt) - Date.now()) + FOCUS_GRACE_MS;

// Only a work phase that ran out counts as a completed round; skipping one does not.
function nextPhase(timer: FocusTimer, from: number, completed: boolean): FocusTimer {
  const toWork = timer.phase === 'break';
  const minutes = toWork ? timer.workMinutes : timer.breakMinutes;
  return {
    ...timer,
    phase: toWork ? 'work' : 'break',
    round: !toWork && completed ? timer.round + 1 : timer.round,
    endsAt: new Date(from + minutes * MINUTE_MS).toISOString(),
  };
}

// Replaces the timer only if it is still the phase ending at ARGV[1], so a skip and a phase
// change racing each other advance it once.
const REPLACE_FOCUS = `
  local current = redis.call('GET', KEYS[1])
  if not current or cjson.decode(current).endsAt ~= ARGV[1] then return 0 end
  redis.call('SET', KEYS[1], ARGV[2], 'PX', ARGV[3])
  return 1`;

async function replaceFocus(channelId: string, expectedEndsAt: string, next: FocusTimer) {
  const replaced = await redis.eval(REPLACE_FOCUS, 1, focusKey(channelId), expectedEndsAt, JSON.stringify(next), focusTtl(next));
  return replaced === 1;
}

function emitFocus(channelId: string, target: Pick<VoiceTarget, 'serverId' | 'rooms'>, focus: FocusTimer | null) {
  if (target.serverId) io.to(target.rooms).emit('focus:state', { serverId: target.serverId, channelId, focus });
}

function scheduleFocus(timer: FocusTimer, log: FastifyBaseLogger) {
  clearTimeout(focusTimers.get(timer.channelId));
  focusTimers.set(
    timer.channelId,
    setTimeout(
      () => {
        focusTimers.delete(timer.channelId);
        advanceFocus(timer.channelId, timer.endsAt, log).catch((err: unknown) =>
          log.error({ err, channelId: timer.channelId }, 'focus phase change failed'),
        );
      },
      Math.max(0, Date.parse(timer.endsAt) - Date.now()),
    ),
  );
}

// Moves past every phase that ended by now (more than one after a long restart).
async function advanceFocus(channelId: string, endsAt: string, log: FastifyBaseLogger) {
  const current = await readFocus(channelId);
  if (!current || current.endsAt !== endsAt) return;
  let next = current;
  while (Date.parse(next.endsAt) <= Date.now()) next = nextPhase(next, Date.parse(next.endsAt), true);
  if (!(await replaceFocus(channelId, endsAt, next))) return;
  scheduleFocus(next, log);
  const target = await voiceTarget(channelId);
  if (target) emitFocus(channelId, target, next);
}

// Server voice channels only, and only for someone connected to it who is not timed out.
async function focusRoom(channelId: string, userId: string) {
  const target = await voiceTarget(channelId);
  if (!target || target.type !== 'VOICE' || !target.serverId) return 'NOT_FOUND' as const;
  if (!(await isParticipant(channelId, userId))) return 'NOT_IN_CHANNEL' as const;
  const authz = await getAuthz(target.serverId);
  if (isTimedOut(authz?.members.get(userId))) return 'TIMED_OUT' as const;
  return target;
}

export async function startFocus(
  channelId: string,
  userId: string,
  workMinutes: number,
  breakMinutes: number,
  log: FastifyBaseLogger,
): Promise<FocusError | null> {
  const target = await focusRoom(channelId, userId);
  if (typeof target === 'string') return target;
  const timer: FocusTimer = {
    channelId,
    phase: 'work',
    endsAt: new Date(Date.now() + workMinutes * MINUTE_MS).toISOString(),
    workMinutes,
    breakMinutes,
    round: 0,
    startedBy: userId,
  };
  await redis.set(focusKey(channelId), JSON.stringify(timer), 'PX', focusTtl(timer));
  scheduleFocus(timer, log);
  emitFocus(channelId, target, timer);
  return null;
}

export async function skipFocus(channelId: string, userId: string, log: FastifyBaseLogger): Promise<FocusError | null> {
  const target = await focusRoom(channelId, userId);
  if (typeof target === 'string') return target;
  const current = await readFocus(channelId);
  if (!current) return 'NOT_FOUND';
  const next = nextPhase(current, Date.now(), false);
  // Lost the race against the phase change: that already moved it on.
  if (!(await replaceFocus(channelId, current.endsAt, next))) return null;
  scheduleFocus(next, log);
  emitFocus(channelId, target, next);
  return null;
}

export async function endFocus(channelId: string, userId: string): Promise<FocusError | null> {
  const target = await focusRoom(channelId, userId);
  if (typeof target === 'string') return target;
  await clearFocus(channelId, target);
  return null;
}

async function clearFocus(channelId: string, target: Pick<VoiceTarget, 'serverId' | 'rooms'>) {
  clearTimeout(focusTimers.get(channelId));
  focusTimers.delete(channelId);
  if ((await redis.del(focusKey(channelId))) > 0) emitFocus(channelId, target, null);
}

// After a restart (and reconcileVoiceState): drop timers of channels that emptied meanwhile and
// re-arm the rest; phases that ended while the API was down advance right away.
export async function resumeFocus(log: FastifyBaseLogger) {
  const keys: string[] = [];
  for await (const batch of redis.scanStream({ match: 'focus:*', count: 500 })) keys.push(...(batch as string[]));
  for (const key of keys) {
    const timer = await readFocus(key.slice('focus:'.length));
    if (!timer) continue;
    if ((await participantCount(timer.channelId)) > 0) {
      scheduleFocus(timer, log);
      continue;
    }
    const target = await voiceTarget(timer.channelId);
    if (target) await clearFocus(timer.channelId, target);
    else await redis.del(key);
  }
}
