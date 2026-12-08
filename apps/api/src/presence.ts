import type { FastifyBaseLogger } from 'fastify';
import type { Activity, Presence, PresenceInfo, UserStatus } from '@sisoda/shared';
import { customStatusOf, publicUserSelect, toPublicUser } from './auth.ts';
import { prisma, redis } from './db.ts';
import { io, userAudience, userRoom } from './realtime.ts';
import { pushFriendOnline } from './push.ts';

// presence:sockets:<userId> is a hash of socketId -> "1" (idle) / "0" (active).
const socketsKey = (userId: string) => `presence:sockets:${userId}`;
// Last PresenceInfo sent for a user, so updates go out only when something changed.
const lastSentKey = (userId: string) => `presence:last:${userId}`;

function effectivePresence(status: UserStatus, idleFlags: string[]): Presence {
  if (idleFlags.length === 0 || status === 'INVISIBLE') return 'OFFLINE';
  if (status === 'DND') return 'DND';
  if (status === 'IDLE' || idleFlags.every((flag) => flag === '1')) return 'IDLE';
  return 'ONLINE';
}

export async function presenceOf(users: { id: string; status: UserStatus }[]) {
  const pipeline = redis.pipeline();
  for (const user of users) pipeline.hvals(socketsKey(user.id));
  const results = (await pipeline.exec()) ?? [];
  return new Map(
    users.map((user, index) => {
      const [err, flags] = results[index] ?? [null, []];
      if (err) throw err;
      return [user.id, effectivePresence(user.status, flags as string[])];
    }),
  );
}

// Each source keeps its own key with a TTL, so a closed desktop app or a stopped poll fades out.
// Listening has three: the Spotify Web API, the desktop app watching the Spotify app, and Last.fm.
type ListeningKind = 'spotify' | 'desktop' | 'lastfm';
type ActivityKind = 'playing' | ListeningKind;
const activityKinds: ActivityKind[] = ['playing', 'spotify', 'desktop', 'lastfm'];
export const activityKey = (kind: ActivityKind, userId: string) => `activity:${kind}:${userId}`;

export async function setActivity(kind: 'playing', userId: string, activity: Activity | null, ttlSeconds: number) {
  if (activity) await redis.set(activityKey(kind, userId), JSON.stringify(activity), 'EX', ttlSeconds);
  else await redis.del(activityKey(kind, userId));
}

type Listening = Extract<Activity, { type: 'LISTENING' }>;
// changedAt: when this source last switched tracks; Last.fm's startedAt is only when we first saw it.
interface StoredListening {
  activity: Listening;
  changedAt: number;
}

// A source reports on every poll; only a new track, or a seek of more than 5 s, is news to others.
export async function setListening(kind: ListeningKind, userId: string, activity: Listening | null, ttlSeconds: number, log: FastifyBaseLogger) {
  if (!activity) return clearListening(kind, userId, log);
  const key = activityKey(kind, userId);
  const previous = await redis.get(key);
  const before = previous ? (JSON.parse(previous) as StoredListening) : null;
  const same =
    before !== null &&
    before.activity.track === activity.track &&
    before.activity.artists === activity.artists &&
    (activity.endsAt === null || Math.abs(Date.parse(before.activity.startedAt) - Date.parse(activity.startedAt)) < 5_000);
  const stored: StoredListening = same ? before : { activity, changedAt: Date.now() };
  await redis.set(key, JSON.stringify(stored), 'EX', ttlSeconds);
  if (!same) await publishPresence(userId, log);
}

export async function clearListening(kind: ListeningKind, userId: string, log: FastifyBaseLogger) {
  if ((await redis.del(activityKey(kind, userId))) > 0) await publishPresence(userId, log);
}

// The source that switched tracks last wins; the same track from a source that knows its length keeps the progress bar.
function freshestListening(found: StoredListening[]): Listening[] {
  const [latest] = [...found].sort((a, b) => b.changedAt - a.changedAt);
  if (!latest) return [];
  const track = latest.activity.track.toLowerCase();
  return [(found.find((s) => s.activity.endsAt && s.activity.track.toLowerCase() === track) ?? latest).activity];
}

export const presenceUserSelect = { id: true, status: true, customStatus: true, customStatusExpiresAt: true, shareActivity: true } as const;
type PresenceUser = { id: string; status: UserStatus; customStatus: string | null; customStatusExpiresAt: Date | null; shareActivity: boolean };

export async function presenceInfos(users: PresenceUser[]): Promise<Map<string, PresenceInfo>> {
  const presence = await presenceOf(users);
  const sharing = users.filter((user) => user.shareActivity && presence.get(user.id) !== 'OFFLINE');
  const stored = sharing.length ? await redis.mget(sharing.flatMap((user) => activityKinds.map((kind) => activityKey(kind, user.id)))) : [];
  const parsed = <T>(raw: string | null | undefined) => (raw ? [JSON.parse(raw) as T] : []);
  const activities = new Map(
    sharing.map((user, i) => {
      const [playing, ...listening] = stored.slice(i * activityKinds.length, (i + 1) * activityKinds.length);
      return [user.id, [...parsed<Activity>(playing), ...freshestListening(listening.flatMap((raw) => parsed<StoredListening>(raw)))]];
    }),
  );
  return new Map(
    users.map((user) => {
      const value = presence.get(user.id) ?? 'OFFLINE';
      // Invisible users must not reveal anything, custom status and activity included.
      return [
        user.id,
        { presence: value, customStatus: value === 'OFFLINE' ? null : customStatusOf(user), activities: activities.get(user.id) ?? [] },
      ];
    }),
  );
}

export async function presenceInfo(userId: string): Promise<PresenceInfo> {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: presenceUserSelect });
  return (await presenceInfos([user])).get(userId) as PresenceInfo;
}

export async function publishPresence(userId: string, log: FastifyBaseLogger) {
  const info = await presenceInfo(userId);
  const serialized = JSON.stringify(info);
  const previous = await redis.set(lastSentKey(userId), serialized, 'GET');
  if (previous === serialized) return;
  io.to(await userAudience(userId)).emit('presence:updated', { userId, ...info });
  // No previous value right after an API restart: everyone reconnecting isn't "coming online".
  if (previous && (JSON.parse(previous) as PresenceInfo).presence === 'OFFLINE' && info.presence !== 'OFFLINE') {
    await notifyFriendsOnline(userId, log);
  }
}

const FRIEND_ONLINE_PAIR_SECONDS = 60 * 60;
const FRIEND_ONLINE_PER_HOUR = 10;

// Friends who asked for it hear about it at most once an hour per friend and ten times an hour overall.
async function notifyFriendsOnline(userId: string, log: FastifyBaseLogger) {
  const friends = await prisma.user.findMany({
    where: {
      notifyFriendOnline: true,
      OR: [
        { friendshipsA: { some: { userBId: userId, status: 'ACCEPTED' } } },
        { friendshipsB: { some: { userAId: userId, status: 'ACCEPTED' } } },
      ],
    },
    select: { id: true },
  });
  if (friends.length === 0) return;
  const user = toPublicUser(await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: publicUserSelect }));
  const notified: string[] = [];
  for (const { id: friendId } of friends) {
    if ((await redis.set(`friend-online:${friendId}:${userId}`, '1', 'EX', FRIEND_ONLINE_PAIR_SECONDS, 'NX')) !== 'OK') continue;
    const countKey = `friend-online-count:${friendId}`;
    const count = await redis.incr(countKey);
    if (count === 1) await redis.expire(countKey, 60 * 60);
    if (count > FRIEND_ONLINE_PER_HOUR) continue;
    io.to(userRoom(friendId)).emit('friend:online', { user });
    notified.push(friendId);
  }
  await pushFriendOnline(notified, user, log);
}

export async function setSocketPresence(userId: string, socketId: string, state: 'idle' | 'active' | 'gone', log: FastifyBaseLogger) {
  if (state === 'gone') await redis.hdel(socketsKey(userId), socketId);
  else await redis.hset(socketsKey(userId), socketId, state === 'idle' ? '1' : '0');
  await publishPresence(userId, log);
}

// Redis drops a hash with no fields left, so every remaining key has at least one socket.
export async function connectedUserIds() {
  const ids: string[] = [];
  for await (const batch of redis.scanStream({ match: socketsKey('*'), count: 500 })) {
    ids.push(...(batch as string[]).map((key) => key.slice(socketsKey('').length)));
  }
  return ids;
}

// Socket ids from a previous process are dead; this API is the only writer of these keys.
export async function resetPresence() {
  const keys: string[] = [];
  for await (const batch of redis.scanStream({ match: 'presence:*', count: 500 })) keys.push(...(batch as string[]));
  if (keys.length) await redis.del(...keys);
}
