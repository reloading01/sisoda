import { z } from 'zod';
import type { PublicUser } from './auth.js';
import { reactionEmojiSchema, type Message } from './messages.js';
import type { Activity, Badge, Birthday, Connection, ProfileLink, ProfileTheme } from './users.js';

// Search ---------------------------------------------------------------------------------------
// audio includes voice messages; embed is a link preview or a bot's card.
export const searchHasValues = ['link', 'image', 'video', 'audio', 'file', 'embed', 'poll'] as const;
export type SearchHas = (typeof searchHasValues)[number];
// Date filters are instants: the client turns "after:/before: <local day>" into its own local
// midnight, so the API never needs the viewer's timezone. since is inclusive, until exclusive.
export const searchQuerySchema = z
  .object({
    q: z.string().trim().max(200).default(''),
    channelId: z.uuid().optional(),
    authorId: z.uuid().optional(),
    // Comma separated; every listed kind must be present.
    has: z
      .string()
      .transform((value) => [...new Set(value.split(',').filter(Boolean))])
      .pipe(z.array(z.enum(searchHasValues)))
      .optional(),
    // Messages that mention this person (a pinged reply counts, like Discord).
    mentionsId: z.uuid().optional(),
    pinned: z
      .literal('true')
      .transform(() => true)
      .optional(),
    since: z.iso.datetime().optional(),
    until: z.iso.datetime().optional(),
    before: z.uuid().optional(),
  })
  .refine((s) => s.q || s.channelId || s.authorId || s.mentionsId || s.pinned || s.has?.length || s.since || s.until, {
    error: 'Aranacak bir şey yaz.',
    path: ['q'],
  });
export interface SearchResponse {
  // Newest first; only channels the viewer can see.
  messages: Message[];
  // Threads that results belong to, so clients can open /threads/ routes.
  threads: { id: string; parentId: string; name: string }[];
  total: number;
  hasMore: boolean;
}

// GET /api/channels/:channelId/jump?date=: the first message at or after that instant (else the
// channel's last one before it), for "jump to date".
export const jumpToDateQuerySchema = z.object({ date: z.iso.datetime() });
export interface JumpToDateResponse {
  messageId: string | null;
}

// Link previews --------------------------------------------------------------------------------
export interface LinkEmbed {
  url: string;
  title: string | null;
  description: string | null;
  siteName: string | null;
  // Copied into our own storage, never hot-linked.
  image: { url: string; width: number; height: number } | null;
}

// GIFs (KLIPY) --------------------------------------------------------------------------------
// KLIPY's terms: the user's own app calls KLIPY and loads its media straight from KLIPY's URLs,
// unchanged. A sent GIF is a message whose whole text is that media URL.
export const KLIPY_MEDIA_URL = /^https:\/\/static\d*\.klipy\.com\/[\w./-]+\.(?:gif|webp)$/;
export const isKlipyGif = (content: string) => KLIPY_MEDIA_URL.test(content.trim());

export interface GifResult {
  slug: string;
  title: string;
  // What the message carries, and the smaller animated preview the picker shows.
  url: string;
  previewUrl: string;
  width: number;
  height: number;
}
export interface GifPage {
  gifs: GifResult[];
  next: number | null;
}

const klipyFile = z.object({ url: z.string(), width: z.number(), height: z.number() });
const klipySize = z.object({ gif: klipyFile.optional(), webp: klipyFile.optional() });
const klipyItem = z.object({
  slug: z.string(),
  title: z.string().nullish(),
  type: z.string().optional(),
  file: z.object({ md: klipySize.optional(), sm: klipySize.optional() }),
});
const klipyPage = z.object({
  data: z.object({ data: z.array(z.unknown()), current_page: z.number(), has_next: z.boolean() }),
});

const pickFile = (size: z.infer<typeof klipySize> | undefined) => {
  const file = size?.webp ?? size?.gif;
  return file && KLIPY_MEDIA_URL.test(file.url) ? file : undefined;
};

// Empty query = trending. `customerId` is any value that stays the same for the user.
export async function searchKlipy(
  appKey: string,
  { q, page, customerId, locale }: { q: string; page: number; customerId: string; locale: 'tr' | 'en' },
): Promise<GifPage> {
  const params = new URLSearchParams({
    page: String(page),
    per_page: '24',
    customer_id: customerId,
    locale: locale === 'tr' ? 'tr' : 'us',
    content_filter: 'medium',
    ...(q && { q }),
  });
  const res = await fetch(`https://api.klipy.com/api/v1/${encodeURIComponent(appKey)}/gifs/${q ? 'search' : 'trending'}?${params}`);
  if (!res.ok) throw new Error(`KLIPY ${res.status}`);
  const { data } = klipyPage.parse(await res.json());
  const gifs = data.data.flatMap((raw): GifResult[] => {
    const item = klipyItem.safeParse(raw);
    if (!item.success || (item.data.type && item.data.type !== 'gif')) return [];
    const full = pickFile(item.data.file.md);
    const preview = pickFile(item.data.file.sm) ?? full;
    if (!full || !preview) return [];
    return [{ slug: item.data.slug, title: item.data.title ?? '', url: full.url, previewUrl: preview.url, width: preview.width, height: preview.height }];
  });
  return { gifs, next: data.has_next ? data.current_page + 1 : null };
}

// Tells KLIPY a GIF was sent, which its ranking uses; failures don't matter to the user.
export function shareKlipy(appKey: string, slug: string, customerId: string, q: string) {
  void fetch(`https://api.klipy.com/api/v1/${encodeURIComponent(appKey)}/gifs/share/${encodeURIComponent(slug)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ customer_id: customerId, q }),
  }).catch(() => {});
}

// Custom emoji ---------------------------------------------------------------------------------
export const CUSTOM_EMOJI_PATTERN = /<(a?):([a-zA-Z0-9_]{2,32}):([0-9a-f-]{36})>/g;
export const emojiNameSchema = z
  .string()
  .regex(/^[a-zA-Z0-9_]{2,32}$/, { error: 'Emoji adı 2-32 karakter; harf, rakam ve alt çizgi.' });
export const EMOJI_MAX_BYTES = 512 * 1024;
export const EMOJIS_PER_SERVER = 100;
export interface ServerEmoji {
  id: string;
  name: string;
  url: string;
  animated: boolean;
}

// Stickers: usable only inside the server they belong to (never in DMs or other servers) ---------
export const STICKER_MAX_BYTES = 512 * 1024;
export const STICKERS_PER_SERVER = 30;
// Multipart text fields: the image goes in `sticker`.
export const stickerFieldsSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, { error: 'Çıkartma adı en az 2 karakter olmalı.' })
    .max(30, { error: 'Çıkartma adı en fazla 30 karakter olabilir.' }),
  emoji: reactionEmojiSchema,
  description: z
    .string()
    .trim()
    .max(100, { error: 'Açıklama en fazla 100 karakter olabilir.' })
    .transform((description) => description || null),
});
export interface ServerSticker {
  id: string;
  // Null for Sisoda's own stickers.
  serverId: string | null;
  name: string;
  // The unicode emoji the sticker stands for; the picker's search matches it too.
  emoji: string;
  description: string | null;
  url: string;
  animated: boolean;
}

// GET /api/users/me/expressions: emoji and stickers of every server the user is in, usable in any
// server and in DMs while they stay a member. GET /api/emojis/:emojiId/image redirects to an emoji's file.
// The last group of GET /api/users/me/expressions when it has any: Sisoda's own emoji and stickers,
// usable by everyone in every server and DM.
export const BUILTIN_EXPRESSIONS_ID = 'sisoda';
export interface ExpressionServer {
  id: string;
  name: string;
  iconUrl: string | null;
  emojis: ServerEmoji[];
  stickers: ServerSticker[];
}
export interface ExpressionsResponse {
  servers: ExpressionServer[];
}

// Soundboard: short clips a member in a voice channel plays for everyone there ------------------
export const SOUND_MAX_BYTES = 1024 * 1024;
export const SOUND_MAX_SECONDS = 5;
export const SOUNDS_PER_SERVER = 24;
export const SOUND_COOLDOWN_SECONDS = 3;
export const soundFieldsSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, { error: 'Ses adı en az 2 karakter olmalı.' })
    .max(32, { error: 'Ses adı en fazla 32 karakter olabilir.' }),
  emoji: reactionEmojiSchema.nullable(),
  // Multiplies each listener's own volume for the person who played it; 1 = as uploaded.
  volume: z.coerce.number().min(0).max(1),
});
export const playSoundSchema = z.object({ soundId: z.uuid() });
// GET /api/soundboard/defaults lists Sisoda's own sounds, playable in every server; their serverId is null.
export interface SoundboardSound {
  id: string;
  serverId: string | null;
  name: string;
  emoji: string | null;
  volume: number;
  url: string;
  durationMs: number;
}

// Profile --------------------------------------------------------------------------------------
export const aboutSchema = z
  .string()
  .trim()
  .max(1000, { error: 'Biyografi en fazla 1000 karakter olabilir.' })
  .transform((about) => about || null)
  .nullable();
// Control and invisible format characters would allow blank or look-alike names.
export const nicknameSchema = z
  .string()
  .transform((nickname) => nickname.replace(/[\p{Cc}\p{Cf}]/gu, '').trim())
  .pipe(z.string().max(32, { error: 'Takma ad en fazla 32 karakter olabilir.' }))
  .transform((nickname) => nickname || null)
  .nullable();
// PATCH /api/servers/:serverId/members/me/profile; the server avatar has its own upload route.
export const memberProfileSchema = z.object({ about: aboutSchema });
export interface UserProfile {
  user: PublicUser;
  about: string | null;
  createdAt: string;
  // Only when viewed in a server context.
  // avatarUrl and about are the server profile, null where the user kept their own.
  member: { nickname: string | null; roleIds: string[]; joinedAt: string; avatarUrl: string | null; about: string | null } | null;
  pronouns: string | null;
  bannerUrl: string | null;
  bannerColor: string | null;
  theme: ProfileTheme | null;
  links: ProfileLink[];
  // Empty on your own profile and when either side blocked the other.
  mutualFriends: PublicUser[];
  mutualServers: { id: string; name: string; iconUrl: string | null }[];
  friendSince: string | null;
  // The viewer's private note about this user.
  note: string | null;
  // The user's privacy setting hides about, links and mutuals from this viewer.
  restricted: boolean;
  // The user froze their account: no messages or friend requests until they log in again.
  deactivated: boolean;
  badges: Badge[];
  // Only the ones the user shows; empty when restricted.
  connections: Connection[];
  // As of the request; live updates come with presence.
  activities: Activity[];
  // Only when the user shows it and the profile isn't restricted; the year is never shared.
  birthday: Birthday | null;
}

// Notification settings -----------------------------------------------------------------------
export const notificationLevels = ['ALL', 'MENTIONS', 'NONE'] as const;
export type NotificationLevel = (typeof notificationLevels)[number];
export const notificationSettingSchema = z.object({
  // null on a channel = inherit from the server.
  level: z.enum(notificationLevels).nullable(),
  // Minutes; null = until turned off. Omit to unmute.
  muteMinutes: z
    .int()
    .min(1)
    .max(60 * 24 * 30)
    .nullable()
    .optional(),
  muted: z.boolean(),
  // Servers only: @everyone and @here don't count as mentions (badge, inbox, push). Omit to keep.
  suppressEveryone: z.boolean().optional(),
  // Servers only: role mentions don't count as mentions either. Omit to keep.
  suppressRoles: z.boolean().optional(),
});
export interface NotificationSetting {
  scopeId: string;
  level: NotificationLevel | null;
  suppressEveryone: boolean;
  suppressRoles: boolean;
  muted: boolean;
  mutedUntil: string | null;
}

const mutedNow = (setting: NotificationSetting | undefined, now: number) =>
  !!setting?.muted && (!setting.mutedUntil || Date.parse(setting.mutedUntil) > now);

// What a channel's messages should do: a thread's setting overrides its parent channel's, which
// overrides its category's, which overrides the server's. Server channels notify on mentions by
// default; DMs on every message. In a thread the user hasn't joined (joined false), an inherited
// "all messages" only notifies on mentions.
export function effectiveNotification(
  settings: NotificationSetting[] | undefined,
  serverId: string | null,
  channelId: string,
  parentId?: string | null,
  categoryId?: string | null,
  joined?: boolean,
  // The server's default notification level (ServerSummary.defaultNotificationLevel).
  serverDefault: NotificationLevel = 'MENTIONS',
): { level: NotificationLevel; muted: boolean } {
  const now = Date.now();
  const scopes = [channelId, parentId, categoryId, serverId].map((id) => (id ? settings?.find((s) => s.scopeId === id) : undefined));
  const level = scopes.find((s) => s?.level)?.level ?? (serverId ? serverDefault : 'ALL');
  const inherited = !scopes[0]?.level;
  return {
    level: parentId && joined === false && inherited && level === 'ALL' ? 'MENTIONS' : level,
    muted: scopes.some((s) => mutedNow(s, now)),
  };
}

export const suppressesEveryone = (settings: NotificationSetting[] | undefined, serverId: string | null) =>
  !!serverId && !!settings?.find((s) => s.scopeId === serverId)?.suppressEveryone;
export const suppressesRoles = (settings: NotificationSetting[] | undefined, serverId: string | null) =>
  !!serverId && !!settings?.find((s) => s.scopeId === serverId)?.suppressRoles;

// Level ALL notifies on every message, MENTIONS on mentions (every DM message counts as one);
// a muted server or channel still lets mentions through, a muted DM nothing.
export function notifies({ level, muted }: { level: NotificationLevel; muted: boolean }, dm: boolean, mentioned: boolean) {
  if (level === 'NONE' || (muted && dm)) return false;
  if (dm || mentioned) return true;
  return !muted && level === 'ALL';
}

// Web Push ------------------------------------------------------------------------------------
// The browsers' push services; the API posts to the endpoint, so no other host is accepted.
const pushEndpointSchema = z
  .url({
    protocol: /^https$/,
    hostname: /^([\w-]+\.)*(fcm\.googleapis\.com|android\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$/,
    error: 'Bu bildirim servisi desteklenmiyor.',
  })
  .max(1024, { error: 'Geçersiz bildirim adresi.' });
const base64url = (min: number, max: number) => z.string().min(min).max(max).regex(/^[\w-]+=*$/, { error: 'Geçersiz anahtar.' });
export const pushSubscriptionSchema = z.object({
  endpoint: pushEndpointSchema,
  keys: z.object({ p256dh: base64url(80, 100), auth: base64url(16, 32) }),
  language: z.enum(['tr', 'en']),
});
export const pushUnsubscribeSchema = z.object({ endpoint: z.string().max(1024) });
// The phone app's FCM registration token (PUT/DELETE /api/push/devices).
export const pushDeviceSchema = z.object({
  platform: z.enum(['android', 'ios']),
  token: z.string().min(20).max(4096).regex(/^[\w:-]+$/, { error: 'Geçersiz cihaz anahtarı.' }),
  language: z.enum(['tr', 'en']),
});
export const pushDeviceRemoveSchema = z.object({ token: z.string().max(4096) });

export interface PushKeyResponse {
  // null: push is turned off on this instance.
  publicKey: string | null;
}

// Polls ----------------------------------------------------------------------------------------
// A scheduling poll ("ne zaman müsaitsiniz?") sends `slots` instead of `options`: people tick every
// time that suits them, and someone who may manage events turns the winner into an event.
export const createPollSchema = z
  .object({
    question: z.string().trim().min(1, { error: 'Soruyu yaz.' }).max(300),
    options: z.array(z.string().trim().min(1).max(100)).max(10, { error: 'En fazla 10 seçenek olabilir.' }).default([]),
    slots: z
      .array(z.iso.datetime())
      .min(2, { error: 'En az iki zaman seç.' })
      .max(10, { error: 'En fazla 10 zaman olabilir.' })
      .optional(),
    multiple: z.boolean(),
    durationHours: z
      .int()
      .min(1)
      .max(24 * 14)
      .nullable(),
  })
  .refine((poll) => (poll.slots ? poll.options.length === 0 : poll.options.length >= 2), {
    error: 'En az iki seçenek gerekli.',
    path: ['options'],
  });
export interface PollView {
  id: string;
  question: string;
  multiple: boolean;
  expiresAt: string | null;
  // startsAt is set on every option of a scheduling poll, whose texts are then empty.
  options: { id: string; text: string; startsAt: string | null; votes: number }[];
  totalVoters: number;
  myVotes: string[];
  // The event a scheduling poll was turned into.
  eventId: string | null;
}
// POST /api/polls/:pollId/event (MANAGE_EVENTS): the chosen time of a scheduling poll becomes an event.
export const pollEventSchema = z.object({ optionId: z.uuid() });
export const votePollSchema = z.object({ optionIds: z.array(z.uuid()).max(10) });

// Threads --------------------------------------------------------------------------------------
export const createThreadSchema = z.object({
  name: z.string().trim().min(1, { error: 'Konu adını yaz.' }).max(100),
});
// GET /api/threads/joined -> the open threads the user follows (by posting, or with "Takip et")
// that they can still see; PUT/DELETE /api/threads/:threadId/members/@me follows or unfollows one.
// Following is private: nobody else sees who follows a thread.
export interface JoinedThread extends ThreadSummary {
  serverId: string;
  parentName: string;
}
export interface JoinedThreadsResponse {
  threads: JoinedThread[];
}

export interface ThreadSummary {
  id: string;
  name: string;
  parentId: string;
  starterMessageId: string | null;
  // Who started the thread; they may rename and archive it.
  ownerId: string | null;
  messageCount: number;
  lastMessageAt: string | null;
  archived: boolean;
  // Only members who manage threads may post in a locked thread.
  locked: boolean;
}

// Events ---------------------------------------------------------------------------------------
export const eventRecurrences = ['NONE', 'DAILY', 'WEEKLY', 'MONTHLY'] as const;
export type EventRecurrence = (typeof eventRecurrences)[number];
export const EVENT_CAPACITY_MAX = 1000;
export const EVENT_SLOTS_MAX = 10;
// How many going and maybe people a view carries; GET .../events/:eventId/users lists them all.
export const EVENT_ATTENDEES_SHOWN = 20;
export const eventSlotSchema = z.object({
  // An existing slot keeps its id (and who took it); a slot without one is new.
  id: z.uuid().optional(),
  name: z.string().trim().min(1, { error: 'Rol adını yaz.' }).max(50),
  capacity: z.int().min(1).max(EVENT_CAPACITY_MAX),
});
export const eventSchema = z
  .object({
    recurrence: z.enum(eventRecurrences).default('NONE'),
    title: z.string().trim().min(1, { error: 'Etkinlik adını yaz.' }).max(100),
    description: z.string().trim().max(1000).nullable(),
    startsAt: z.iso.datetime(),
    endsAt: z.iso.datetime().nullable(),
    channelId: z.uuid().nullable(),
    location: z.string().trim().max(100).nullable(),
    // Left out on PATCH: unchanged. null: no limit.
    capacity: z.int().min(1).max(EVENT_CAPACITY_MAX).nullable().optional(),
    // Left out on PATCH: unchanged. Slots missing from the list are removed.
    slots: z.array(eventSlotSchema).max(EVENT_SLOTS_MAX).optional(),
  })
  .refine((e) => !e.endsAt || Date.parse(e.endsAt) > Date.parse(e.startsAt), {
    error: 'Bitiş başlangıçtan sonra olmalı.',
    path: ['endsAt'],
  });

export const eventRsvpStatuses = ['GOING', 'MAYBE', 'NOT_GOING'] as const;
export type EventRsvpStatus = (typeof eventRsvpStatuses)[number];
// PUT /api/servers/:serverId/events/:eventId/rsvp; an empty body means GOING. DELETE clears the answer.
export const eventRsvpSchema = z.object({
  status: z.enum(eventRsvpStatuses).default('GOING'),
  // Only with a GOING spot. Left out: keep the current slot; null: leave it.
  slotId: z.uuid().nullable().optional(),
});

export interface EventSlotView {
  id: string;
  name: string;
  capacity: number;
  users: PublicUser[];
}

export interface ServerEventView {
  id: string;
  serverId: string;
  title: string;
  description: string | null;
  startsAt: string;
  endsAt: string | null;
  channelId: string | null;
  location: string | null;
  createdBy: PublicUser | null;
  // GOING people holding a spot; the waitlist is counted apart.
  rsvpCount: number;
  // The viewer holds a GOING spot (false while on the waitlist).
  going: boolean;
  rsvpCounts: Record<EventRsvpStatus, number>;
  waitlistCount: number;
  myRsvp: EventRsvpStatus | null;
  // 1 = next to get a spot; null when the viewer isn't waiting.
  waitlistPosition: number | null;
  mySlotId: string | null;
  capacity: number | null;
  // In the order they answered, at most EVENT_ATTENDEES_SHOWN each.
  goingUsers: PublicUser[];
  maybeUsers: PublicUser[];
  slots: EventSlotView[];
  cancelled: boolean;
  // A recurring event shows its next occurrence; answers carry over to the next one.
  recurrence: EventRecurrence;
  coverUrl: string | null;
}

// A private iCalendar URL with the viewer's events of one server. The secret is shown only when
// it is made (POST, which also replaces the old one); GET only says whether one exists.
export interface CalendarFeedStatus {
  feed: { createdAt: string } | null;
}
export interface CalendarFeedSecret {
  url: string;
}

// Voice messages: a normal attachment upload with ?voice=1; the API keeps the duration.
export const VOICE_MESSAGE_MAX_SECONDS = 300;
