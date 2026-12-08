import { z } from 'zod';
import type { PublicUser } from './auth.js';
import type { LinkEmbed, PollView, ThreadSummary } from './community.js';
import type { MessageComponentRow, MessageEmbed } from './developer.js';

export const MESSAGE_MAX_LENGTH = 4000;
export const MESSAGE_PAGE_SIZE = 50;
export const ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;
export const ATTACHMENTS_PER_MESSAGE = 10;
export const REACTIONS_PER_MESSAGE = 20;

// Mentions travel as <@userId> inside content. The client turns "@username" into this form
// before sending (and back when editing); the API only stores ids of members of the server.
export const MENTION_PATTERN = /<@([0-9a-f-]{36})>/g;
// Role mentions travel as <@&roleId>; the client writes "@Role name" for the roles it may mention.
export const ROLE_MENTION_PATTERN = /<@&([0-9a-f-]{36})>/g;

// Longer names first, so "@Mod team" isn't read as "@Mod" followed by " team".
export function encodeRoleMentions(text: string, roles: { id: string; name: string }[]) {
  const named = roles.filter((role) => role.name).sort((a, b) => b.name.length - a.name.length);
  if (named.length === 0) return text;
  const byName = new Map(named.map((role) => [role.name, role.id]));
  const names = named.map((role) => role.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  return text.replace(new RegExp(`(^|[^\\w@<])@(${names})(?![\\p{L}\\p{N}_])`, 'gu'), (_match, before: string, name: string) => `${before}<@&${byName.get(name)}>`);
}

export function decodeRoleMentions(text: string, roles: Map<string, { name: string }>) {
  return text.replace(ROLE_MENTION_PATTERN, (match, id: string) => {
    const role = roles.get(id);
    return role ? `@${role.name}` : match;
  });
}

export const SPOILER_MASK = '▮▮▮▮';

// Markdown source as plain text for one-line previews and notifications; spoilers stay hidden.
export function stripMarkdown(text: string) {
  return text
    .split(/(\\[*_~`|>#[\]\\-]|```[\s\S]*?```|`[^`\n]+`)/)
    .map((part, i) => {
      if (i % 2) {
        if (part.startsWith('\\')) return part.slice(1);
        return part.startsWith('```') ? part.slice(3, -3).replace(/^[\w+-]*\n/, '') : part.slice(1, -1);
      }
      return part
        .replace(/\|\|[\s\S]+?\|\|/g, SPOILER_MASK)
        .replace(/^ {0,3}(?:#{1,3} |-# |>>> |> |[-*] )/gm, '')
        .replace(/\[([^\]\n]+)\]\(<?https?:\/\/[^)\s>]+>?\)/g, '$1')
        .replace(/(\*\*|__|~~)(?=\S)([\s\S]*?\S)\1/g, '$2')
        .replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?![\w*])/g, '$1$2')
        .replace(/(^|[^\p{L}\p{N}_])_(?=\S)([^_\n]*?\S)_(?![\p{L}\p{N}_])/gu, '$1$2');
    })
    .join('');
}

export const messageContentSchema = z
  .string()
  .max(MESSAGE_MAX_LENGTH, { error: `Mesaj en fazla ${MESSAGE_MAX_LENGTH} karakter olabilir.` })
  .transform((content) => content.trim());

// A message needs text, a sticker or at least one attachment; the API enforces that after trimming.
export const sendMessageSchema = z.object({
  // Bots may send embeds only; the API still refuses a message with nothing in it.
  content: messageContentSchema.default(''),
  replyToId: z.uuid().nullable().optional(),
  // false: the reply doesn't mention (ping) the replied-to author. Bots use allowedMentions.repliedUser.
  replyPing: z.boolean().optional(),
  attachmentIds: z.array(z.uuid()).max(ATTACHMENTS_PER_MESSAGE).optional(),
  // A sticker of any server the author is a member of.
  stickerId: z.uuid().optional(),
  // Read aloud by the clients of members who turned text-to-speech on; needs SEND_TTS in servers.
  tts: z.boolean().optional(),
  // Echoed back on the created message so the sender can replace its optimistic copy.
  nonce: z.string().max(64).optional(),
});
export type SendMessageInput = z.infer<typeof sendMessageSchema>;

export const editMessageSchema = z.object({
  content: messageContentSchema.pipe(z.string().min(1, { error: 'Mesaj boş olamaz.' })),
});

// before pages back from the newest; after pages forward from the given message. Not both.
export const messagePageQuerySchema = z
  .object({
    before: z.uuid().optional(),
    after: z.uuid().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(MESSAGE_PAGE_SIZE),
  })
  .refine((q) => !(q.before && q.after), { error: 'before ve after birlikte kullanılamaz.' });

// One emoji (unicode, possibly with ZWJ/skin-tone/variation sequences); custom emoji come later.
export const reactionEmojiSchema = z
  .string()
  .max(64)
  .regex(
    /^\p{Extended_Pictographic}(?:[\u{1F3FB}-\u{1F3FF}\u{FE0F}\u{20E3}]|\u{200D}\p{Extended_Pictographic})*$|^\p{Regional_Indicator}{2}$|^[0-9#*]\u{FE0F}?\u{20E3}$/u,
    { error: 'Geçersiz emoji.' },
  );

// Exact name, then name prefix, then word start, then substring or tag; ties keep the input
// (Emojibase) order, so "thumbs" lists 👍 before 👎. Underscores in shortcodes count as spaces.
export function searchEmojis<T>(
  items: readonly T[],
  query: string,
  names: (item: T) => readonly string[],
  tags: (item: T) => readonly string[] = () => [],
): T[] {
  const q = query.trim().toLowerCase().replaceAll('_', ' ');
  if (!q) return [...items];
  const rankOf = (item: T) => {
    let best = Infinity;
    for (const raw of names(item)) {
      const name = raw.toLowerCase().replaceAll('_', ' ');
      if (name === q) return 0;
      if (name.startsWith(q)) best = Math.min(best, 1);
      else if (name.split(/[\s-]+/).some((word) => word.startsWith(q))) best = Math.min(best, 2);
      else if (name.includes(q)) best = Math.min(best, 3);
    }
    if (best === Infinity && tags(item).some((tag) => tag.toLowerCase().includes(q))) best = 3;
    return best;
  };
  return items
    .map((item) => ({ item, rank: rankOf(item) }))
    .filter((entry) => entry.rank !== Infinity)
    .sort((a, b) => a.rank - b.rank)
    .map((entry) => entry.item);
}

export const FORWARD_TARGETS_MAX = 5;
export const FORWARD_COMMENT_MAX_LENGTH = 1000;
export const forwardMessageSchema = z.object({
  channelIds: z
    .array(z.uuid())
    .min(1, { error: 'İletmek için bir yer seç.' })
    .max(FORWARD_TARGETS_MAX, { error: `En fazla ${FORWARD_TARGETS_MAX} yere iletebilirsin.` })
    .refine((ids) => new Set(ids).size === ids.length, { error: 'Aynı yer birden fazla seçilmiş.' }),
  comment: z
    .string()
    .max(FORWARD_COMMENT_MAX_LENGTH, { error: `Not en fazla ${FORWARD_COMMENT_MAX_LENGTH} karakter olabilir.` })
    .optional(),
});

export const markReadSchema = z.object({ messageId: z.uuid() });
export const BULK_DELETE_MAX = 100;
// Either the channel's newest `count` messages, or these 2-100 messages of the channel.
export const bulkDeleteSchema = z.union([
  z.object({ count: z.int().min(1).max(BULK_DELETE_MAX) }),
  z.object({
    messageIds: z
      .array(z.uuid())
      .min(2)
      .max(BULK_DELETE_MAX)
      .refine((ids) => new Set(ids).size === ids.length, { error: 'Aynı mesaj iki kez verilmiş.' }),
  }),
]);
// GET /api/channels/:channelId/messages/:messageId/reactions/:emoji?after=<userId>&limit=&burst=: who
// reacted; burst true/false narrows to super or normal reactions, omitted lists both.
export const reactionUsersQuerySchema = z.object({
  after: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  burst: z.stringbool().optional(),
});
// PUT .../reactions/:emoji(/@me)?burst=true adds a super reaction (or turns the own reaction into one).
export const addReactionQuerySchema = z.object({ burst: z.stringbool().optional() });
export interface ReactionUsersResponse {
  users: PublicUser[];
}

export interface Attachment {
  id: string;
  filename: string;
  contentType: string;
  size: number;
  url: string;
  // Set for images only.
  width: number | null;
  height: number | null;
  // Alt text the uploader wrote for screen readers; null when none.
  description: string | null;
  // Voice messages recorded in the composer.
  isVoiceMessage: boolean;
  durationMs: number | null;
}

// Discord's convention: an attachment whose file name starts with SPOILER_ is hidden until clicked.
export const SPOILER_PREFIX = 'SPOILER_';
export const isSpoilerAttachment = (attachment: Pick<Attachment, 'filename'>) => attachment.filename.startsWith(SPOILER_PREFIX);

// "X joined" messages pick one of this many texts at random; clients hold the texts.
export const JOIN_MESSAGE_VARIANTS = 8;
export type SystemMessage =
  | { type: 'MEMBER_JOIN'; variant: number }
  // A DM call: posted by whoever joined first; endedAt stays null while someone is still in it.
  // A viewer missing from participantIds missed the call.
  | { type: 'CALL'; participantIds: string[]; endedAt: string | null }
  // In a board card's thread: the author assigned the card to the people in mentionIds.
  | { type: 'BOARD_ASSIGN' }
  // In a board card's thread: the author moved the card into the board's last column.
  | { type: 'BOARD_DONE' }
  // Posted in a server voice channel's chat when it empties: participantIds in join order (the
  // author started the session), screenShares started and the most people in it at once.
  | { type: 'VOICE_RECAP'; participantIds: string[]; startedAt: string; endedAt: string; screenShares: number; peak: number }
  // Question of the day in content; the author suggested it, null for built-in questions.
  | { type: 'DAILY_QUESTION' }
  // Birthday celebration with no author; mentionIds are the members whose birthday it is.
  | { type: 'BIRTHDAY' };

export const ATTACHMENT_DESCRIPTION_MAX = 1024;
// PATCH /api/channels/:channelId/attachments/:attachmentId, by the uploader, before or after sending.
export const attachmentDescriptionSchema = z.object({
  description: z
    .string()
    .transform((text) => text.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim())
    .pipe(z.string().max(ATTACHMENT_DESCRIPTION_MAX, { error: `Alt metin en fazla ${ATTACHMENT_DESCRIPTION_MAX} karakter olabilir.` }))
    .transform((text) => text || null)
    .nullable(),
});

// Text, code and markdown files clients preview inline: the highlight.js language for each extension.
const textPreviewLanguages: Record<string, string> = {
  txt: 'plaintext', log: 'plaintext', csv: 'plaintext', tsv: 'plaintext', ini: 'ini', cfg: 'ini', conf: 'ini', env: 'ini',
  md: 'markdown', markdown: 'markdown',
  json: 'json', js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript',
  py: 'python', rb: 'ruby', go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', kts: 'kotlin', swift: 'swift', c: 'c', h: 'c',
  cpp: 'cpp', cc: 'cpp', hpp: 'cpp', cs: 'csharp', php: 'php', lua: 'lua', sql: 'sql', sh: 'bash', bash: 'bash', zsh: 'bash',
  css: 'css', scss: 'scss', html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml', yml: 'yaml', yaml: 'yaml', toml: 'ini',
  diff: 'diff', patch: 'diff', dockerfile: 'dockerfile',
};
export function textPreviewLanguage(filename: string): string | null {
  const name = filename.toLowerCase();
  const extension = name === 'dockerfile' ? name : (/\.([a-z0-9]+)$/.exec(name)?.[1] ?? '');
  return textPreviewLanguages[extension] ?? null;
}
// Clients read at most this much of a text file (an HTTP range) and say when the rest was cut.
export const TEXT_PREVIEW_MAX_BYTES = 64 * 1024;
export const TEXT_PREVIEW_COLLAPSED_LINES = 8;
export const TEXT_PREVIEW_MAX_LINES = 400;

// Discord's timestamp markup: <t:unix seconds> or <t:seconds:style>, shown in each viewer's own time.
export const timestampStyles = ['t', 'T', 'd', 'D', 'f', 'F', 'R'] as const;
export type TimestampStyle = (typeof timestampStyles)[number];
export const TIMESTAMP_PATTERN = /<t:(-?\d{1,13})(?::([tTdDfFR]))?>/g;
// Explicit fields instead of dateStyle/timeStyle: Hermes on Android supports only these.
export const timestampFormats: Record<Exclude<TimestampStyle, 'R'>, Intl.DateTimeFormatOptions> = {
  t: { hour: '2-digit', minute: '2-digit' },
  T: { hour: '2-digit', minute: '2-digit', second: '2-digit' },
  d: { day: '2-digit', month: '2-digit', year: 'numeric' },
  D: { day: 'numeric', month: 'long', year: 'numeric' },
  f: { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' },
  F: { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' },
};
// Milliseconds since the epoch, or null when the number is out of the Date range.
export function timestampMs(seconds: string) {
  const ms = Number(seconds) * 1000;
  return Number.isFinite(new Date(ms).getTime()) ? ms : null;
}
export const timestampMarkup = (date: Date, style: TimestampStyle) => `<t:${Math.floor(date.getTime() / 1000)}:${style}>`;
export type RelativeUnit = 'second' | 'minute' | 'hour' | 'day' | 'month' | 'year';
// "3 hours ago" / "in 2 days" as a signed value and unit, rounded the way Discord does.
export function relativeTime(ms: number, now: number): { value: number; unit: RelativeUnit } {
  const seconds = (ms - now) / 1000;
  const abs = Math.abs(seconds);
  const steps: [RelativeUnit, number, number][] = [
    ['second', 1, 60],
    ['minute', 60, 3600],
    ['hour', 3600, 86400],
    ['day', 86400, 86400 * 30],
    ['month', 86400 * 30, 86400 * 365],
  ];
  for (const [unit, size, limit] of steps) {
    if (abs < limit) return { value: Math.round(seconds / size), unit };
  }
  return { value: Math.round(seconds / (86400 * 365)), unit: 'year' };
}
// How often an R timestamp has to be redrawn to stay right.
export const relativeRefreshMs = (ms: number, now: number) => (Math.abs(ms - now) < 3_600_000 ? 1000 : 60_000);

// Players that links to these sites open inline (privacy-enhanced hosts only); `parent` is the host
// the page runs on, which Twitch requires.
export type PlayableProvider = 'youtube' | 'vimeo' | 'twitch' | 'spotify';
export interface PlayableEmbed {
  provider: PlayableProvider;
  src: string;
  // Spotify: a fixed-height audio player instead of a 16:9 video.
  height: number | null;
}
export const PLAYABLE_FRAME_ORIGINS = [
  'https://www.youtube-nocookie.com',
  'https://player.vimeo.com',
  'https://player.twitch.tv',
  'https://clips.twitch.tv',
  'https://open.spotify.com',
];
const youtubeId = /^[\w-]{11}$/;
const twitchReserved = new Set(['directory', 'videos', 'p', 'settings', 'downloads', 'jobs', 'search', 'subscriptions', 'inventory', 'wallet', 'friends', 'messages']);
function youtubeStart(value: string | null) {
  if (!value) return 0;
  if (/^\d+$/.test(value)) return Number(value);
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(value);
  return match ? Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0) : 0;
}
export function playableEmbedOf(raw: string, parent: string): PlayableEmbed | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.replace(/^(www|m|music)\./, '');
  const segments = url.pathname.split('/').filter(Boolean);
  if (host === 'youtube.com' || host === 'youtu.be' || host === 'youtube-nocookie.com') {
    const id =
      host === 'youtu.be'
        ? segments[0]
        : segments[0] === 'watch'
          ? url.searchParams.get('v')
          : ['shorts', 'live', 'embed'].includes(segments[0] ?? '')
            ? segments[1]
            : null;
    if (!id || !youtubeId.test(id)) return null;
    const start = youtubeStart(url.searchParams.get('t') ?? url.searchParams.get('start'));
    return { provider: 'youtube', src: `https://www.youtube-nocookie.com/embed/${id}?autoplay=1${start ? `&start=${start}` : ''}`, height: null };
  }
  if (host === 'vimeo.com' && /^\d+$/.test(segments[0] ?? '')) {
    return { provider: 'vimeo', src: `https://player.vimeo.com/video/${segments[0]}?autoplay=1&dnt=1`, height: null };
  }
  const twitchParent = `parent=${encodeURIComponent(parent)}&autoplay=true`;
  if (host === 'clips.twitch.tv' && /^[\w-]+$/.test(segments[0] ?? '')) {
    return { provider: 'twitch', src: `https://clips.twitch.tv/embed?clip=${segments[0]}&${twitchParent}`, height: null };
  }
  if (host === 'twitch.tv') {
    if (segments[0] === 'videos' && /^\d+$/.test(segments[1] ?? '')) {
      return { provider: 'twitch', src: `https://player.twitch.tv/?video=v${segments[1]}&${twitchParent}`, height: null };
    }
    if (segments[1] === 'clip' && /^[\w-]+$/.test(segments[2] ?? '')) {
      return { provider: 'twitch', src: `https://clips.twitch.tv/embed?clip=${segments[2]}&${twitchParent}`, height: null };
    }
    const channel = segments[0]?.toLowerCase();
    if (segments.length === 1 && channel && /^\w{3,25}$/.test(channel) && !twitchReserved.has(channel)) {
      return { provider: 'twitch', src: `https://player.twitch.tv/?channel=${channel}&${twitchParent}`, height: null };
    }
    return null;
  }
  if (host === 'open.spotify.com') {
    const parts = segments[0]?.startsWith('intl-') ? segments.slice(1) : segments;
    const [kind, id] = parts;
    if (!kind || !id || !['track', 'album', 'playlist', 'episode', 'show', 'artist'].includes(kind) || !/^[A-Za-z0-9]{22}$/.test(id)) return null;
    return { provider: 'spotify', src: `https://open.spotify.com/embed/${kind}/${id}`, height: kind === 'track' || kind === 'episode' ? 152 : 352 };
  }
  return null;
}

// One entry per emoji and kind: a super (burst) reaction is listed apart from the normal ones.
export interface ReactionSummary {
  emoji: string;
  burst: boolean;
  count: number;
  userIds: string[];
}

export interface MessageReference {
  id: string;
  author: PublicUser | null;
  // Set when the original was posted through a webhook (author is null then).
  webhookName: string | null;
  // The original is a question of the day; clients name it instead of its author.
  dailyQuestion: boolean;
  // First 200 characters. A reply whose original was deleted has replyTo = null.
  content: string;
}

// A copy of another message taken when it was forwarded; later edits or deletion of the original
// don't change it. Mentions in content are plain "@name" text and never ping.
export interface MessageForward {
  content: string;
  // Both null once the original author's account is gone.
  author: PublicUser | null;
  webhookName: string | null;
  createdAt: string;
  // Null for a 1:1 DM (and an unnamed group DM); sourceServerName is null for any DM.
  sourceChannelName: string | null;
  sourceServerName: string | null;
  // Where the original was posted. Clients link to it only when the viewer can open that channel;
  // null when it was a DM forwarded into a server channel. parentId is set for threads.
  source: { serverId: string | null; channelId: string; parentId: string | null; messageId: string } | null;
  // Copies owned by the forward: they outlive the original and go away with the forward.
  attachments: Attachment[];
}

// On a published announcement copied into a follower channel, which shows it as "<server> #<channel>".
export interface MessageCrosspost {
  serverId: string;
  serverName: string;
  serverIconUrl: string | null;
  channelId: string;
  channelName: string;
  messageId: string;
}

export interface Message {
  id: string;
  channelId: string;
  author: PublicUser | null;
  content: string;
  createdAt: string;
  editedAt: string | null;
  pinnedAt: string | null;
  replyTo: MessageReference | null;
  attachments: Attachment[];
  reactions: ReactionSummary[];
  mentionIds: string[];
  // Roles the message pings: mentionable ones, or any with MENTION_EVERYONE.
  mentionRoleIds: string[];
  // Set when the author was allowed to ping everyone (@everyone) or everyone online (@here).
  everyoneMention: 'everyone' | 'here' | null;
  // Previews of the first links in the content; filled in shortly after sending (message:updated).
  embeds: LinkEmbed[];
  poll: PollView | null;
  // The thread started from this message, if any.
  thread: ThreadSummary | null;
  // Set for messages posted through a webhook; author is null then and the name is shown instead.
  // id is null once the webhook itself has been deleted; the name stays.
  webhook: { id: string | null; name: string; avatarUrl: string | null } | null;
  // Set for messages imported from a Discord export; webhook then holds the original author's name
  // and avatar (null when it can't be shown). Reactions are the original counts, nobody behind them.
  imported?: { reactions: { emoji: string; count: number }[] };
  // Cards and buttons/menus sent by bots and webhooks (embeds above are link previews).
  richEmbeds: MessageEmbed[];
  components: MessageComponentRow[];
  // Set on a bot's answer to a slash command: who ran which command (user null once deleted).
  interaction: { commandName: string; user: PublicUser | null } | null;
  // Set when this message forwards another one; content is then the forwarder's own note (may be empty).
  forward: MessageForward | null;
  // Announcement channels: when this message was published to the channels that follow it.
  publishedAt: string | null;
  // Set on the copies of a published announcement; null once the original is gone.
  crosspost: MessageCrosspost | null;
  // id and url are null once the sticker was deleted from its server; clients show a placeholder.
  sticker: { id: string | null; name: string; url: string | null } | null;
  // Set on messages the server posts itself; author is the member the message is about.
  system: SystemMessage | null;
  // Sent without push or sound for the people it pings.
  silent: boolean;
  // Link previews are off for this message (embeds stays empty).
  suppressEmbeds: boolean;
  // Sent with /tts: clients with text-to-speech on read it aloud when it arrives.
  tts: boolean;
  // Only on messages from message:ephemeral: never stored, seen by the one member they were for.
  ephemeral?: true;
  nonce?: string;
}

// Scheduled messages: sent by the API at sendAt with the same checks as a normal send ------------
export const SCHEDULED_MESSAGES_MAX = 50;
export const SCHEDULE_MAX_DAYS = 30;
const sendAtSchema = z.iso.datetime({ error: 'Geçersiz zaman.' });
export const scheduleMessageSchema = z.object({
  content: messageContentSchema.pipe(z.string().min(1, { error: 'Mesaj boş olamaz.' })),
  replyToId: z.uuid().nullable().optional(),
  sendAt: sendAtSchema,
});
export const editScheduledMessageSchema = z
  .object({
    content: messageContentSchema.pipe(z.string().min(1, { error: 'Mesaj boş olamaz.' })),
    sendAt: sendAtSchema,
  })
  .partial()
  .refine((value) => value.content !== undefined || value.sendAt !== undefined, { error: 'Değişiklik yok.' });

export interface ScheduledMessage {
  id: string;
  channelId: string;
  // Server name / channel name, or the DM's other people; null once the channel is out of reach.
  serverId: string | null;
  serverName: string | null;
  channelName: string;
  threadParentId: string | null;
  content: string;
  replyToId: string | null;
  sendAt: string;
  // Set when the send was refused at sendAt (no permission, AutoMod, slow mode...); editing retries it.
  failedAt: string | null;
  failureReason: string | null;
}
// GET /api/scheduled-messages -> the author's pending and failed ones, soonest first.
export interface ScheduledMessagesResponse {
  messages: ScheduledMessage[];
}

export interface UnreadState {
  // Null for DM and group DM channels.
  serverId: string | null;
  channelId: string;
  // The channel's category (a thread's is its parent's), for category notification settings.
  categoryId: string | null;
  // A thread's parent channel; null for anything else.
  parentId: string | null;
  lastMessageId: string | null;
  lastReadMessageId: string | null;
  mentionCount: number;
}

export interface MessagesResponse {
  // Oldest first. hasMore: more in the paging direction (older for before, newer for after).
  messages: Message[];
  hasMore: boolean;
}
export interface MessageResponse {
  message: Message;
}
export interface ForwardResponse {
  // One per target, in the order given.
  messages: Message[];
}
export interface AttachmentResponse {
  attachment: Attachment;
}
export interface UnreadResponse {
  channels: UnreadState[];
}
