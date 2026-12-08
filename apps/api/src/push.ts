import type { FastifyBaseLogger } from 'fastify';
import webpush from 'web-push';
import { z } from 'zod';
import {
  CUSTOM_EMOJI_PATTERN,
  displayNameOf,
  effectiveNotification,
  MENTION_PATTERN,
  notifies,
  ROLE_MENTION_PATTERN,
  stripMarkdown,
  type CallEndReason,
  type Message,
  type PublicUser,
} from '@sisoda/shared';
import type { ChannelAccess } from './channels.ts';
import { prisma, redis } from './db.ts';
import { env } from './env.ts';
import type { Language } from './i18n.ts';
import { apnsEnabled, sendApns, type ApnsAlert } from './apns.ts';
import { fcmEnabled, sendFcm } from './fcm.ts';
import { fileUrl } from './files.ts';
import { io, userRoom } from './realtime.ts';
import { toSetting } from './routes/users.ts';

export const webPushEnabled = env.VAPID_PUBLIC_KEY !== '' && env.VAPID_PRIVATE_KEY !== '' && env.VAPID_SUBJECT !== '';
if (webPushEnabled) webpush.setVapidDetails(env.VAPID_SUBJECT, env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
const pushEnabled = webPushEnabled || fcmEnabled || apnsEnabled;
// Phone platforms this server can reach.
const devicePlatforms = [...(fcmEnabled ? ['android'] : []), ...(apnsEnabled ? ['ios'] : [])];

// Read by public/sw.js, and by the phone app as FCM data.
interface PushPayload {
  type: 'message' | 'call';
  title: string;
  body: string;
  url: string;
  // A newer push with the same tag replaces the shown one.
  tag: string;
  // FCM only: what the phone app draws its own conversation and call notifications from.
  data?: Record<string, string>;
}

type Build = (language: Language, userId: string) => Omit<PushPayload, 'tag'>;

const texts = {
  tr: { hidden: 'Yeni mesaj', attachment: 'Dosya gönderdi', unknown: 'bilinmeyen', call: 'Gelen arama', videoCall: 'Gelen görüntülü arama', online: 'çevrimiçi oldu' },
  en: { hidden: 'New message', attachment: 'Sent a file', unknown: 'unknown', call: 'Incoming call', videoCall: 'Incoming video call', online: 'is online' },
};
const languageOf = (value: string): Language => (value === 'en' ? 'en' : 'tr');

const EXCERPT_LENGTH = 140;
const MESSAGE_TTL_SECONDS = 24 * 60 * 60;
// A ring that arrives after the call stopped ringing is just noise.
const CALL_TTL_SECONDS = 30;
// FCM data is capped at 4 KB, so long lists of removed messages go out in parts.
const REMOVED_PER_PUSH = 50;

// push:shown:<channelId> maps each user whose phone got a message push in that channel to the
// newest pushed message id, so reads, deletes and edits reach only phones that may show something.
const shownKey = (channelId: string) => `push:shown:${channelId}`;
// push:call:<channelId> holds the users whose phones were rung for the current call.
const callPushKey = (channelId: string) => `push:call:${channelId}`;

const absoluteUrl = (path: string | null) => (path ? new URL(path, env.PUBLIC_URL).href : '');

// Every push goes through here. People with a client in front of them get the socket event instead,
// and nothing is pushed while their status is Do Not Disturb. Resolves to the users a phone got it for.
export async function sendPush(userIds: string[], tag: string, ttl: number, build: Build, log: FastifyBaseLogger): Promise<string[]> {
  if (!pushEnabled || userIds.length === 0) return [];
  // Someone counts as reachable live only through a client that is in front of them.
  const sockets = await io.in(userIds.map(userRoom)).fetchSockets();
  const online = new Set(sockets.filter((socket) => socket.data.attentive !== false).map((socket) => socket.data.userId));
  const where = { userId: { in: userIds.filter((id) => !online.has(id)) }, user: { status: { not: 'DND' as const }, suspendedAt: null } };
  const [subscriptions, devices] = await Promise.all([
    webPushEnabled ? prisma.pushSubscription.findMany({ where }) : [],
    devicePlatforms.length ? prisma.pushDevice.findMany({ where: { ...where, platform: { in: devicePlatforms } } }) : [],
  ]);
  if (subscriptions.length === 0 && devices.length === 0) return [];
  log.info({ userIds: [...new Set([...subscriptions, ...devices].map((s) => s.userId))], tag }, 'push sending');
  const [, reached] = await Promise.all([
    sendWebPush(subscriptions, tag, ttl, build, log),
    sendToDevices(
      devices,
      ttl,
      'HIGH',
      (language, userId) => {
        const { data, ...payload } = build(language, userId);
        // The app draws conversations and calls from `data` itself. The rest, and older app versions, go
        // through expo-notifications, which shows `message` in the Android channel named in `channelId`.
        return { ...payload, tag, message: payload.body, channelId: payload.type === 'call' ? 'calls' : 'messages_v2', ...data };
      },
      log,
    ),
  ]);
  return reached;
}

interface Device {
  id: string;
  userId: string;
  platform: string;
  token: string;
  language: string;
}

// `origin` is where the app sends replies, read marks and call declines made from a notification.
async function sendToDevices(
  devices: Device[],
  ttl: number,
  priority: 'HIGH' | 'NORMAL',
  data: (language: Language, userId: string) => Record<string, string>,
  log: FastifyBaseLogger,
) {
  const delivered: Device[] = [];
  await Promise.all(
    devices.map(async (device) => {
      const language = languageOf(device.language);
      try {
        const fields: Record<string, string> = { ...data(language, device.userId), origin: env.PUBLIC_URL, lang: language };
        // iOS shows what APNs carries as is, so it gets only messages and calls, as a plain alert.
        if (device.platform === 'ios' && fields.type !== 'message' && fields.type !== 'call') return;
        const result =
          device.platform === 'ios'
            ? await sendApns(device.token, apnsAlertOf(fields), ttl)
            : await sendFcm(device.token, fields, ttl, priority);
        if (result === 'gone') {
          await prisma.pushDevice.deleteMany({ where: { id: device.id } });
        } else {
          delivered.push(device);
        }
      } catch (err) {
        log.warn({ err, deviceId: device.id }, 'push delivery failed');
      }
    }),
  );
  if (delivered.length) {
    await prisma.pushDevice.updateMany({ where: { id: { in: delivered.map((d) => d.id) } }, data: { lastUsedAt: new Date() } });
  }
  return [...new Set(delivered.map((d) => d.userId))];
}

// iOS shows the alert as sent; its notification extension adds the sender's avatar (a communication
// notification), so a one-to-one DM reads as the person and a group as the conversation.
function apnsAlertOf(fields: Record<string, string>): ApnsAlert {
  const base = { collapseId: fields.tag ?? '', threadId: fields.tag ?? '', url: fields.url ?? '' };
  if (fields.type === 'call') {
    return { ...base, title: fields.title ?? '', body: fields.body ?? '', sender: { id: fields.callerId ?? '', avatar: fields.callerAvatar ?? '' } };
  }
  const sender = { id: fields.authorId ?? '', avatar: fields.authorAvatar ?? '' };
  if (!fields.conversation) return { ...base, title: fields.authorName ?? fields.title ?? '', body: fields.text ?? fields.body ?? '', sender };
  return {
    ...base,
    title: fields.conversation,
    body: fields.body ?? '',
    sender,
    group: { id: fields.tag ?? '', name: fields.conversation, avatar: fields.serverIcon || sender.avatar },
  };
}

// Changes to what phones already show: a read, a removed or edited message, a call that stopped
// ringing. They reach every phone of these users, also while they sit at another client, since
// that is usually where the change came from.
async function syncDevices(
  userIds: string[],
  type: 'read' | 'remove' | 'edit' | 'call_end',
  tag: string,
  fields: (language: Language) => Record<string, string>,
  log: FastifyBaseLogger,
) {
  if (!fcmEnabled || userIds.length === 0) return;
  const devices = await prisma.pushDevice.findMany({ where: { userId: { in: userIds }, platform: 'android' } });
  if (devices.length === 0) return;
  log.info({ userIds: [...new Set(devices.map((d) => d.userId))], tag, type }, 'push sync');
  // A ringing phone must stop right away, even in Doze; the rest may wait for the device to wake up.
  const call = type === 'call_end';
  await sendToDevices(devices, call ? CALL_TTL_SECONDS : MESSAGE_TTL_SECONDS, call ? 'HIGH' : 'NORMAL', (language) => ({ type, tag, ...fields(language) }), log);
}

async function sendWebPush(
  subscriptions: { id: string; userId: string; endpoint: string; p256dh: string; auth: string; language: string }[],
  tag: string,
  ttl: number,
  build: Build,
  log: FastifyBaseLogger,
) {
  const delivered: string[] = [];
  await Promise.all(
    subscriptions.map(async (sub) => {
      const payload: PushPayload = { ...build(languageOf(sub.language), sub.userId), tag };
      try {
        await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(payload), {
          TTL: ttl,
          urgency: 'high',
          timeout: 10_000,
        });
        delivered.push(sub.id);
      } catch (err) {
        // The push service says this subscription is gone for good.
        if (err instanceof webpush.WebPushError && (err.statusCode === 404 || err.statusCode === 410)) {
          await prisma.pushSubscription.deleteMany({ where: { id: sub.id } });
        } else {
          log.warn({ err, subscriptionId: sub.id }, 'push delivery failed');
        }
      }
    }),
  );
  if (delivered.length) await prisma.pushSubscription.updateMany({ where: { id: { in: delivered } }, data: { lastUsedAt: new Date() } });
}

// Recipients follow the same rules as the in-app notification: the effective level and mutes of
// the channel, every DM message, mentions and replies (`mentioned`) in server channels.
export async function pushMessage(
  channel: ChannelAccess,
  message: Message,
  readers: string[],
  mentioned: Set<string>,
  log: FastifyBaseLogger,
) {
  const author = message.author;
  if (!pushEnabled || !author) return;
  const candidates = readers.filter((id) => id !== author.id);
  const [subscribed, devices] = await Promise.all([
    prisma.pushSubscription.findMany({ where: { userId: { in: candidates } }, select: { userId: true }, distinct: ['userId'] }),
    prisma.pushDevice.findMany({ where: { userId: { in: candidates } }, select: { userId: true }, distinct: ['userId'] }),
  ]);
  const ids = [...new Set([...subscribed, ...devices].map((s) => s.userId))];
  if (ids.length === 0) return;
  const categoryId = channel.authz?.channelCategories.get(channel.parentId ?? channel.id) ?? null;
  const scopes = [channel.id, channel.parentId, categoryId, channel.serverId].filter((scope) => scope !== null);
  const [blocks, settings, location, members, threadMembers, previewOff] = await Promise.all([
    prisma.block.findMany({
      where: { OR: [{ blockerId: author.id, blockedId: { in: ids } }, { blockedId: author.id, blockerId: { in: ids } }] },
      select: { blockerId: true, blockedId: true },
    }),
    prisma.notificationSetting.findMany({ where: { userId: { in: ids }, scopeId: { in: scopes } } }),
    prisma.channel.findUniqueOrThrow({
      where: { id: channel.id },
      select: {
        name: true,
        server: { select: { name: true, defaultNotificationLevel: true, iconKey: true } },
        parent: { select: { name: true } },
        recipients: { select: { user: { select: { id: true, username: true, displayName: true } } }, orderBy: { joinedAt: 'asc' } },
      },
    }),
    channel.serverId
      ? prisma.serverMember.findMany({
          where: { serverId: channel.serverId, userId: { in: [author.id, ...message.mentionIds] } },
          select: { userId: true, nickname: true, user: { select: { username: true } } },
        })
      : Promise.resolve([]),
    channel.type === 'THREAD'
      ? prisma.threadMember.findMany({ where: { threadId: channel.id, userId: { in: ids } }, select: { userId: true } })
      : Promise.resolve(null),
    prisma.user.findMany({ where: { id: { in: ids }, notificationPreview: false }, select: { id: true } }),
  ]);
  const hidePreview = new Set(previewOff.map((u) => u.id));
  const joined = threadMembers && new Set(threadMembers.map((m) => m.userId));
  const blocked = new Set(blocks.map((b) => (b.blockerId === author.id ? b.blockedId : b.blockerId)));
  const dm = channel.serverId === null;
  const targets = ids.filter((id) => {
    if (blocked.has(id)) return false;
    const own = settings.filter((s) => s.userId === id).map(toSetting);
    const level = effectiveNotification(
      own,
      channel.serverId,
      channel.id,
      channel.parentId,
      categoryId,
      joined ? joined.has(id) : undefined,
      location.server?.defaultNotificationLevel,
    );
    return notifies(level, dm, mentioned.has(id));
  });

  const nicknames = new Map(members.map((m) => [m.userId, m.nickname]));
  const mentionNames = new Map([
    ...location.recipients.map((r): [string, string] => [r.user.id, r.user.username]),
    ...members.map((m): [string, string] => [m.userId, m.nickname ?? m.user.username]),
    ...[...(channel.authz?.roles.values() ?? [])].map((r): [string, string] => [r.id, r.name]),
  ]);
  const authorName = nicknames.get(author.id) ?? displayNameOf(author);
  const thread = channel.type === 'THREAD';
  const url = dm
    ? `/app/dm/${channel.id}`
    : thread
      ? `/app/servers/${channel.serverId}/${channel.parentId}/threads/${channel.id}`
      : `/app/servers/${channel.serverId}/${channel.id}`;
  const serverTitle = location.server && `${location.server.name} / #${location.parent?.name ?? location.name}${thread ? ` / ${location.name}` : ''}`;
  const direct = channel.type === 'DM';

  const reached = await sendPush(
    targets,
    channel.id,
    MESSAGE_TTL_SECONDS,
    (language, userId) => {
      const title =
        serverTitle ??
        (location.name ||
          location.recipients
            .filter((r) => r.user.id !== userId)
            .map((r) => displayNameOf(r.user))
            .join(', '));
      const text = hidePreview.has(userId) ? texts[language].hidden : excerpt(message.content, mentionNames, language) || texts[language].attachment;
      return {
        type: 'message',
        title,
        body: `${authorName}: ${text}`,
        url,
        data: {
          messageId: message.id,
          authorId: author.id,
          authorName,
          authorUsername: author.username,
          authorAvatar: absoluteUrl(author.avatarUrl),
          text,
          sentAt: String(Date.parse(message.createdAt)),
          // Empty for a one-to-one DM: the sender's name is the conversation's name there.
          conversation: direct ? '' : title,
          serverIcon: absoluteUrl(location.server?.iconKey ? fileUrl(location.server.iconKey) : null),
          kind: dm ? 'dm' : mentioned.has(userId) ? 'mention' : 'server',
        },
      };
    },
    log,
  );
  if (reached.length) {
    const key = shownKey(channel.id);
    await redis
      .multi()
      .hset(key, Object.fromEntries(reached.map((id) => [id, message.id])))
      .expire(key, MESSAGE_TTL_SECONDS)
      .exec();
  }
}

// Forgets the phone's notification once it is read up to its newest message, in one Redis step so a
// message pushed meanwhile stays on record. Returns whether a phone may still show some of it.
const CLEAR_SHOWN = `
  local newest = redis.call('HGET', KEYS[1], ARGV[1])
  if not newest then return 0 end
  if newest <= ARGV[2] then redis.call('HDEL', KEYS[1], ARGV[1]) end
  return 1`;

// Message ids are UUIDv7, so their text order is their time order (as in Postgres).
export async function pushRead(userId: string, channelId: string, lastReadMessageId: string, log: FastifyBaseLogger) {
  if (!fcmEnabled) return;
  if ((await redis.eval(CLEAR_SHOWN, 1, shownKey(channelId), userId, lastReadMessageId)) === 0) return;
  await syncDevices([userId], 'read', channelId, () => ({ lastReadMessageId }), log);
}

export async function pushRemoved(channelId: string, messageIds: string[], log: FastifyBaseLogger) {
  if (!fcmEnabled || messageIds.length === 0) return;
  const userIds = await redis.hkeys(shownKey(channelId));
  for (let i = 0; i < messageIds.length; i += REMOVED_PER_PUSH) {
    const part = messageIds.slice(i, i + REMOVED_PER_PUSH).join(',');
    await syncDevices(userIds, 'remove', channelId, () => ({ messageIds: part }), log);
  }
}

export async function pushEdited(message: Message, log: FastifyBaseLogger) {
  if (!fcmEnabled) return;
  const shown = await redis.hkeys(shownKey(message.channelId));
  // Phones that show no message text have nothing to update.
  const userIds = (await prisma.user.findMany({ where: { id: { in: shown }, notificationPreview: true }, select: { id: true } })).map((u) => u.id);
  if (userIds.length === 0) return;
  const names = await mentionNames(message);
  await syncDevices(
    userIds,
    'edit',
    message.channelId,
    (language) => ({ messageId: message.id, text: excerpt(message.content, names, language) || texts[language].attachment }),
    log,
  );
}

// Usernames and role names for the mentions of a message, by id.
export async function mentionNames(message: Message) {
  const roleIds = [...message.content.matchAll(ROLE_MENTION_PATTERN)].map((match) => match[1] ?? '').filter((value) => z.uuid().safeParse(value).success);
  const [users, roles] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: message.mentionIds } }, select: { id: true, username: true } }),
    prisma.role.findMany({ where: { id: { in: roleIds } }, select: { id: true, name: true } }),
  ]);
  return new Map([...users.map((u): [string, string] => [u.id, u.username]), ...roles.map((r): [string, string] => [r.id, r.name])]);
}

// Spoilers never reach the lock screen. names holds user and role ids.
export function excerpt(content: string, names: Map<string, string>, language: Language) {
  const text = stripMarkdown(content)
    .replace(MENTION_PATTERN, (_match, id: string) => `@${names.get(id) ?? texts[language].unknown}`)
    .replace(ROLE_MENTION_PATTERN, (_match, id: string) => `@${names.get(id) ?? texts[language].unknown}`)
    .replace(CUSTOM_EMOJI_PATTERN, (_match, _animated: string, name: string) => `:${name}:`)
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > EXCERPT_LENGTH ? `${text.slice(0, EXCERPT_LENGTH - 1)}…` : text;
}

export async function pushCall(
  channelId: string,
  ringing: { id: string; callerId: string; video: boolean; expiresAt: string },
  calleeIds: string[],
  log: FastifyBaseLogger,
) {
  if (!pushEnabled) return;
  const caller = await prisma.user.findUniqueOrThrow({
    where: { id: ringing.callerId },
    select: { username: true, displayName: true, avatarKey: true },
  });
  const callerName = displayNameOf(caller);
  const reached = await sendPush(
    calleeIds,
    `call:${channelId}`,
    CALL_TTL_SECONDS,
    (language) => ({
      type: 'call',
      title: callerName,
      body: ringing.video ? texts[language].videoCall : texts[language].call,
      url: `/app/dm/${channelId}`,
      data: {
        channel: channelId,
        callId: ringing.id,
        callerId: ringing.callerId,
        callerName,
        callerUsername: caller.username,
        callerAvatar: absoluteUrl(caller.avatarKey && fileUrl(caller.avatarKey)),
        video: ringing.video ? '1' : '0',
        expiresAt: String(Date.parse(ringing.expiresAt)),
      },
    }),
    log,
  );
  if (reached.length) {
    await redis.multi().sadd(callPushKey(channelId), ...reached).expire(callPushKey(channelId), CALL_TTL_SECONDS * 3).exec();
  }
}

// Stops the ringing on the phones that were rung: for everyone, or (a group DM decline) for one person.
export async function pushCallEnded(channelId: string, callId: string, reason: CallEndReason, log: FastifyBaseLogger, userId?: string) {
  if (!fcmEnabled) return;
  const key = callPushKey(channelId);
  let userIds: string[];
  if (userId) {
    userIds = (await redis.srem(key, userId)) > 0 ? [userId] : [];
  } else {
    const [members] = (await redis.multi().smembers(key).del(key).exec()) ?? [];
    userIds = (members?.[1] as string[] | undefined) ?? [];
  }
  await syncDevices(userIds, 'call_end', `call:${channelId}`, () => ({ channel: channelId, callId, reason }), log);
}

const FRIEND_ONLINE_TTL_SECONDS = 15 * 60;

export async function pushFriendOnline(userIds: string[], friend: PublicUser, log: FastifyBaseLogger) {
  await sendPush(
    userIds,
    `online:${friend.id}`,
    FRIEND_ONLINE_TTL_SECONDS,
    (language) => ({ type: 'message', title: displayNameOf(friend), body: `${displayNameOf(friend)} ${texts[language].online}`, url: '/app/friends' }),
    log,
  );
}
