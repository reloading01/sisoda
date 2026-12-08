import { randomBytes } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import {
  DISCORD_IMPORT_MAX_MESSAGES,
  MESSAGE_MAX_LENGTH,
  normalizeTextChannelName,
  Permission,
  type ChannelType,
  type DiscordImport,
  type DiscordImportError,
  type TemplateCategory,
  type TemplateChannel,
  type TemplateOverwrite,
  type TemplateRole,
  type TemplateSnapshot,
} from '@sisoda/shared';
import { prisma } from './db.ts';
import { env, isLeader } from './env.ts';
import { ApiError } from './errors.ts';
import { botRequest, guildLookup } from './discordBot.ts';
import { deleteFiles, readFile } from './files.ts';
import type { DiscordImport as DiscordImportRow, Prisma } from './generated/prisma/client.ts';
import { io } from './realtime.ts';

// Discord permission bit -> the Sisoda permission it grants. Bits with no Sisoda equivalent
// (priority speaker, embed links, read history, external emoji...) are dropped.
const PERMISSION_MAP: [number, bigint][] = [
  [0, Permission.CREATE_INVITE],
  [1, Permission.KICK_MEMBERS],
  [2, Permission.BAN_MEMBERS],
  [3, Permission.ADMINISTRATOR],
  [4, Permission.MANAGE_CHANNELS],
  [5, Permission.MANAGE_SERVER],
  [6, Permission.ADD_REACTIONS],
  [7, Permission.VIEW_AUDIT_LOG],
  [9, Permission.VIDEO],
  [10, Permission.VIEW_CHANNEL],
  [11, Permission.SEND_MESSAGES],
  [12, Permission.SEND_TTS],
  [13, Permission.MANAGE_MESSAGES],
  [15, Permission.ATTACH_FILES],
  [17, Permission.MENTION_EVERYONE],
  [19, Permission.VIEW_INSIGHTS],
  [20, Permission.CONNECT],
  [21, Permission.SPEAK],
  [22, Permission.MUTE_MEMBERS],
  [23, Permission.DEAFEN_MEMBERS],
  [24, Permission.MOVE_MEMBERS],
  [26, Permission.CHANGE_NICKNAME],
  [27, Permission.MANAGE_NICKNAMES],
  [28, Permission.MANAGE_ROLES],
  [29, Permission.MANAGE_WEBHOOKS],
  [30, Permission.MANAGE_EMOJIS],
  [33, Permission.MANAGE_EVENTS],
  [35, Permission.CREATE_THREADS],
  [39, Permission.USE_ACTIVITIES],
  [40, Permission.MODERATE_MEMBERS],
  [48, Permission.SET_VOICE_CHANNEL_STATUS],
];

const CHANNEL_TYPES: Record<number, ChannelType> = { 0: 'TEXT', 2: 'VOICE', 5: 'ANNOUNCEMENT', 13: 'STAGE', 15: 'FORUM', 16: 'MEDIA' };
const CATEGORY = 4;
const MAX_ROLES = 100;
const MAX_CHANNELS = 300;
const MAX_BYTES = 2 * 1024 * 1024;

interface DiscordOverwrite {
  id: number | string;
  type: number;
  allow: string;
  deny: string;
}
interface DiscordRole {
  id: number | string;
  name: string;
  permissions: string;
  color: number;
  hoist: boolean;
}
interface DiscordChannel {
  id: number | string;
  type: number;
  name: string;
  position: number;
  topic: string | null;
  rate_limit_per_user: number | null;
  user_limit: number | null;
  parent_id: number | string | null;
  permission_overwrites: DiscordOverwrite[];
}
interface DiscordTemplate {
  code: string;
  name: string;
  description: string | null;
  serialized_source_guild: { name: string; roles: DiscordRole[]; channels: DiscordChannel[] };
}

function toPermissions(discord: string) {
  const bits = BigInt(discord);
  return PERMISSION_MAP.reduce((all, [bit, permission]) => ((bits >> BigInt(bit)) & 1n ? all | permission : all), 0n).toString();
}

const clip = (text: string, max: number) => text.trim().slice(0, max);
const colorOf = (color: number) => (color > 0 ? `#${color.toString(16).padStart(6, '0').slice(-6)}` : null);

function channelName(name: string, type: ChannelType) {
  const voiceRoom = type === 'VOICE' || type === 'STAGE';
  const cleaned = voiceRoom ? clip(name, 100) : normalizeTextChannelName(name).slice(0, 100);
  return cleaned || (voiceRoom ? 'Ses' : 'kanal');
}

export function snapshotFromDiscord(template: DiscordTemplate): TemplateSnapshot {
  const guild = template.serialized_source_guild;
  const roles = guild.roles.slice(0, MAX_ROLES);
  const roleIndex = new Map(roles.map((role, index) => [String(role.id), index]));
  const overwrites = (list: DiscordOverwrite[]): TemplateOverwrite[] =>
    list.flatMap((o) => {
      // Member overwrites point at people of the Discord server, who don't exist here.
      const role = o.type === 0 ? roleIndex.get(String(o.id)) : undefined;
      return role === undefined ? [] : [{ role, allow: toPermissions(o.allow), deny: toPermissions(o.deny) }];
    });

  const byPosition = (a: DiscordChannel, b: DiscordChannel) => a.position - b.position || Number(a.id) - Number(b.id);
  const toChannel = (channel: DiscordChannel): TemplateChannel | null => {
    const type = CHANNEL_TYPES[channel.type];
    if (!type) return null;
    return {
      name: channelName(channel.name, type),
      type,
      topic: channel.topic ? clip(channel.topic, 1024) || null : null,
      slowModeSeconds: Math.min(21600, Math.max(0, channel.rate_limit_per_user ?? 0)),
      userLimit: Math.min(99, Math.max(0, channel.user_limit ?? 0)),
      overwrites: overwrites(channel.permission_overwrites),
    };
  };
  const all = [...guild.channels].sort(byPosition);
  const categories = all.filter((c) => c.type === CATEGORY);
  const categoryIds = new Set(categories.map((c) => String(c.id)));
  let budget = MAX_CHANNELS;
  const take = (list: DiscordChannel[]) =>
    list.flatMap((channel) => {
      const converted = budget > 0 ? toChannel(channel) : null;
      if (converted) budget--;
      return converted ? [converted] : [];
    });

  return {
    roles: roles.map(
      (role, index): TemplateRole => ({
        name: index === 0 ? 'everyone' : clip(role.name, 64) || 'rol',
        color: colorOf(role.color),
        permissions: toPermissions(role.permissions),
        hoist: role.hoist,
      }),
    ),
    channels: take(all.filter((c) => c.type !== CATEGORY && (c.parent_id === null || !categoryIds.has(String(c.parent_id))))),
    categories: categories.map(
      (category): TemplateCategory => ({
        name: clip(category.name, 100) || 'Kategori',
        overwrites: overwrites(category.permission_overwrites),
        channels: take(all.filter((c) => c.type !== CATEGORY && String(c.parent_id) === String(category.id))),
      }),
    ),
    rulesText: null,
    automodRules: [],
  };
}

export async function fetchDiscordTemplate(code: string): Promise<DiscordTemplate> {
  let response: Response;
  try {
    response = await fetch(`${env.DISCORD_API_URL}/guilds/templates/${encodeURIComponent(code)}`, {
      signal: AbortSignal.timeout(8000),
      headers: { accept: 'application/json' },
      redirect: 'error',
    });
  } catch {
    throw new ApiError(502, 'INTERNAL', "Discord'a şu an ulaşılamıyor. Biraz sonra tekrar dene.");
  }
  if (response.status === 404) throw new ApiError(404, 'NOT_FOUND', 'Bu Discord şablonu bulunamadı ya da silinmiş.');
  if (!response.ok) throw new ApiError(502, 'INTERNAL', "Discord'a şu an ulaşılamıyor. Biraz sonra tekrar dene.");
  const body = await response.text();
  if (body.length > MAX_BYTES) throw new ApiError(502, 'INTERNAL', 'Discord şablonu çok büyük.');
  const template = JSON.parse(body) as DiscordTemplate;
  if (!Array.isArray(template.serialized_source_guild?.roles) || !Array.isArray(template.serialized_source_guild?.channels)) {
    throw new ApiError(502, 'INTERNAL', 'Discord şablonu okunamadı.');
  }
  return template;
}

// Message history -------------------------------------------------------------------------------

// Imported avatars and linked server icons are shown through /api/discord-avatars, since the app's
// CSP allows images from our own origin only; anything else is not shown at all.
const AVATAR_PATH =
  /^\/((?:avatars\/\d{1,20}|icons\/\d{1,20}|guilds\/\d{1,20}\/users\/\d{1,20}\/avatars)\/(?:a_)?[0-9a-f]{32}\.(?:png|webp|gif|jpg)|embed\/avatars\/\d\.png)$/;
export const isDiscordAvatarPath = (path: string) => AVATAR_PATH.test(`/${path}`);

export function discordAvatarUrl(url: string | null) {
  if (!url || !URL.canParse(url)) return null;
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'cdn.discordapp.com') return null;
  const path = AVATAR_PATH.exec(parsed.pathname)?.[1];
  return path ? `/api/discord-avatars/${path}` : null;
}

const AVATAR_MAX_BYTES = 1024 * 1024;

// Null when Discord has no such avatar any more (people change them); the client then draws initials.
export async function fetchDiscordAvatar(path: string) {
  const response = await fetch(`${env.DISCORD_CDN_URL}/${path}?size=128`, { signal: AbortSignal.timeout(5000), redirect: 'error' }).catch(() => null);
  const type = response?.headers.get('content-type') ?? '';
  if (!response?.ok || !/^image\/(png|webp|gif|jpeg)$/.test(type)) return null;
  const body = Buffer.from(await response.arrayBuffer());
  return body.length > AVATAR_MAX_BYTES ? null : { body, type };
}

// DiscordChatExporter writes "guild" first, so a wrong file is refused before it is stored.
export const looksLikeExport = (start: string) => /^﻿?\s*\{\s*"guild"\s*:/.test(start);

// The fields of DiscordChatExporter's JSON format (JsonMessageWriter) that are kept; the rest is ignored.
const exportUser = z.object({ name: z.string(), nickname: z.string().nullish(), avatarUrl: z.string().nullish() });
const exportHeader = z.object({ guild: z.object({ name: z.string() }), channel: z.object({ id: z.string(), name: z.string() }) });
const exportMessage = z.object({
  id: z.string().regex(/^\d{1,20}$/),
  timestamp: z.string(),
  timestampEdited: z.string().nullish(),
  content: z.string().default(''),
  author: exportUser,
  attachments: z.array(z.object({ url: z.string(), fileName: z.string().default('') })).default([]),
  embeds: z.array(z.object({ url: z.string().nullish() })).default([]),
  stickers: z.array(z.object({ name: z.string(), sourceUrl: z.string().nullish() })).default([]),
  reactions: z.array(z.object({ emoji: z.object({ id: z.string().nullish(), name: z.string() }), count: z.number().int().positive() })).default([]),
  mentions: z.array(exportUser.extend({ id: z.string() })).default([]),
  reference: z.object({ messageId: z.string().nullish() }).nullish(),
});

const HEADER_MAX_CHARS = 1024 * 1024;
const MESSAGE_MAX_CHARS = 4 * 1024 * 1024;

class NotAnExport extends Error {}

// Streams the export instead of holding it in memory: the header before "messages" is parsed once,
// then every element of the messages array is cut out by bracket depth and parsed on its own.
async function* readExport(body: AsyncIterable<Buffer>, onBytes: (bytes: number) => void) {
  const decoder = new StringDecoder('utf8');
  let depth = 0;
  let inString = false;
  let escaped = false;
  let key = '';
  let header: string | null = '';
  let inMessages = false;
  let current: string | null = null;
  let bytes = 0;
  for await (const chunk of body) {
    bytes += chunk.length;
    const text = decoder.write(chunk);
    let start = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') inString = false;
        else if (depth === 1 && key.length < 16) key += c;
        continue;
      }
      if (c === '"') {
        inString = true;
        if (depth === 1) key = '';
      } else if (c === '{' || c === '[') {
        depth++;
        if (header !== null && depth === 2 && c === '[' && key === 'messages') {
          const prefix = header + text.slice(start, i);
          const head = `${prefix.slice(0, prefix.lastIndexOf('"messages"')).replace(/,\s*$/, '')}}`;
          const parsed = exportHeader.safeParse(JSON.parse(head));
          if (!parsed.success) throw new NotAnExport();
          yield { header: parsed.data };
          header = null;
          inMessages = true;
        } else if (inMessages && depth === 3) {
          current = '';
          start = i;
        }
      } else if (c === '}' || c === ']') {
        if (inMessages && depth === 3 && current !== null) {
          const raw = current + text.slice(start, i + 1);
          current = null;
          yield { message: JSON.parse(raw) as unknown };
        } else if (inMessages && depth === 2) {
          return;
        }
        depth--;
      }
    }
    if (header !== null) {
      header += text.slice(start);
      if (header.length > HEADER_MAX_CHARS) throw new NotAnExport();
    } else if (current !== null) {
      current += text.slice(start);
      if (current.length > MESSAGE_MAX_CHARS) throw new NotAnExport();
    }
    onBytes(bytes);
  }
  throw new NotAnExport();
}


const isWebUrl = (url: string | null | undefined): url is string => !!url && /^https?:\/\/\S+$/i.test(url);
const displayName = (name: string, nickname?: string | null) => clip(nickname || name, 80) || 'Discord';
const linkText = (text: string, max: number) => clip(text, max).replace(/[[\]]/g, '');

// One message on its way in, from either source.
interface IncomingMessage {
  id: string;
  createdAt: Date;
  editedAt: Date | null;
  content: string;
  authorName: string;
  avatarUrl: string | null;
  reactions: { emoji: string; count: number }[];
  replyTo: string | null;
}

interface Names {
  people: Map<string, string>;
  roles: Map<string, string>;
  channels: Map<string, string>;
}

// Mentions become plain text so nobody here is pinged and Discord ids never pass for Sisoda ones;
// exports made with markdown formatting on (the default) already carry "@name".
function plainContent(
  content: string,
  names: Names,
  attachments: { name: string; url: string }[],
  embedUrls: (string | null | undefined)[],
  stickers: { name: string; url: string | null | undefined }[],
) {
  const text = content
    .replace(/<@!?(\d+)>/g, (_, id: string) => `@${names.people.get(id) ?? 'unknown'}`)
    .replace(/<@&(\d+)>/g, (_, id: string) => `@${names.roles.get(id) ?? 'role'}`)
    .replace(/<#(\d+)>/g, (_, id: string) => `#${names.channels.get(id) ?? 'channel'}`)
    .replace(/<\/([\w -]+):\d+>/g, '/$1')
    .replace(/<a?:(\w+):\d+>/g, ':$1:')
    .slice(0, MESSAGE_MAX_LENGTH)
    .trim();
  const links = [
    ...attachments.map((a) => (isWebUrl(a.url) ? `[${linkText(a.name, 200) || a.url}](${a.url})` : clip(a.name, 200))),
    ...embedUrls.flatMap((url) => (isWebUrl(url) && !text.includes(url) ? [url] : [])),
    ...stickers.map((s) => (isWebUrl(s.url) ? `[${linkText(s.name, 100) || s.url}](${s.url})` : clip(s.name, 100))),
  ];
  return [text, ...links].filter(Boolean).join('\n');
}

const reactionsOf = (list: { emoji: { id?: string | null; name?: string | null }; count: number }[]) =>
  list
    .filter((r) => r.emoji.name)
    .slice(0, 20)
    .map((r) => ({ emoji: r.emoji.id ? `:${clip(r.emoji.name!, 32)}:` : clip(r.emoji.name!, 32), count: r.count }));

const parseDate = (value: string | null | undefined) => {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date : null;
};

function fromExport(raw: unknown, channel: { id: string; name: string }): IncomingMessage | null {
  const parsed = exportMessage.safeParse(raw);
  const createdAt = parsed.success ? parseDate(parsed.data.timestamp) : null;
  if (!parsed.success || !createdAt) return null;
  const message = parsed.data;
  const names = {
    people: new Map(message.mentions.map((user) => [user.id, displayName(user.name, user.nickname)])),
    roles: new Map<string, string>(),
    channels: new Map([[channel.id, channel.name]]),
  };
  return {
    id: message.id,
    createdAt,
    editedAt: parseDate(message.timestampEdited),
    content: plainContent(
      message.content,
      names,
      message.attachments.map((a) => ({ name: a.fileName, url: a.url })),
      message.embeds.map((e) => e.url),
      message.stickers.map((s) => ({ name: s.name, url: s.sourceUrl })),
    ),
    authorName: displayName(message.author.name, message.author.nickname),
    avatarUrl: isWebUrl(message.author.avatarUrl) ? message.author.avatarUrl.slice(0, 500) : null,
    reactions: reactionsOf(message.reactions),
    replyTo: message.reference?.messageId ?? null,
  };
}

// Discord's REST message object; only these types carry what people wrote (default, reply, slash and context-menu commands).
const apiUser = z.object({
  id: z.string().regex(/^\d{1,20}$/),
  username: z.string(),
  global_name: z.string().nullish(),
  avatar: z.string().nullish(),
  member: z.object({ nick: z.string().nullish() }).nullish(),
});
const apiMessage = z.object({
  id: z.string().regex(/^\d{1,20}$/),
  type: z.number(),
  content: z.string().default(''),
  timestamp: z.string(),
  edited_timestamp: z.string().nullish(),
  author: apiUser,
  attachments: z.array(z.object({ filename: z.string(), url: z.string() })).default([]),
  embeds: z.array(z.object({ url: z.string().nullish() })).default([]),
  sticker_items: z.array(z.object({ name: z.string() })).default([]),
  reactions: z.array(z.object({ count: z.number().int().positive(), emoji: z.object({ id: z.string().nullish(), name: z.string().nullish() }) })).default([]),
  mentions: z.array(apiUser).default([]),
  message_reference: z.object({ message_id: z.string().nullish() }).nullish(),
});
const USER_MESSAGE_TYPES = new Set([0, 19, 20, 23]);

const userAvatarUrl = (user: z.infer<typeof apiUser>) =>
  user.avatar
    ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.${user.avatar.startsWith('a_') ? 'gif' : 'png'}`
    : `https://cdn.discordapp.com/embed/avatars/${(BigInt(user.id) >> 22n) % 6n}.png`;

function fromApi(raw: unknown, names: Omit<Names, 'people'>): IncomingMessage | null {
  const parsed = apiMessage.safeParse(raw);
  const createdAt = parsed.success ? parseDate(parsed.data.timestamp) : null;
  if (!parsed.success || !createdAt || !USER_MESSAGE_TYPES.has(parsed.data.type)) return null;
  const message = parsed.data;
  const people = new Map(message.mentions.map((u) => [u.id, displayName(u.global_name || u.username, u.member?.nick)]));
  return {
    id: message.id,
    createdAt,
    editedAt: parseDate(message.edited_timestamp),
    content: plainContent(
      message.content,
      { ...names, people },
      message.attachments.map((a) => ({ name: a.filename, url: a.url })),
      message.embeds.map((e) => e.url),
      message.sticker_items.map((s) => ({ name: s.name, url: null })),
    ),
    authorName: displayName(message.author.global_name || message.author.username, message.author.member?.nick),
    avatarUrl: userAvatarUrl(message.author),
    reactions: reactionsOf(message.reactions),
    replyTo: message.message_reference?.message_id ?? null,
  };
}

// A UUIDv7 carrying the original time: messages are ordered by id, so history sorts in by when it was said.
function idAt(time: Date) {
  const bytes = randomBytes(16);
  bytes.writeUIntBE(Math.min(time.getTime(), Date.now()), 0, 6);
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const BATCH_SIZE = 500;
const DISCORD_EPOCH = 1420070400000;
const snowflakeTime = (id: string) => Number(BigInt(id) >> 22n) + DISCORD_EPOCH;

// Bot imports have no file size: progress is how far the copied messages reach into the channel's lifetime.
function progressOf(row: DiscordImportRow) {
  if (row.status === 'DONE') return 100;
  if (!row.discordChannelId) return Math.min(99, Math.floor((row.bytesRead / Math.max(1, row.fileSize)) * 100));
  const start = snowflakeTime(row.discordChannelId);
  const reached = row.cursor ? snowflakeTime(row.cursor) : start;
  return Math.max(0, Math.min(99, Math.floor(((reached - start) / Math.max(1, row.createdAt.getTime() - start)) * 100)));
}

export const toDiscordImport = (row: DiscordImportRow): DiscordImport => ({
  id: row.id,
  source: row.discordChannelId ? 'BOT' : 'FILE',
  channelId: row.channelId,
  status: row.status,
  fileName: row.fileName,
  fileSize: row.fileSize,
  sourceChannel: row.sourceChannel,
  progress: progressOf(row),
  imported: row.imported,
  duplicates: row.duplicates,
  skipped: row.skipped,
  limitReached: row.limitReached,
  error: row.error as DiscordImportError | null,
  createdAt: row.createdAt.toISOString(),
  finishedAt: row.finishedAt?.toISOString() ?? null,
});

// The server (and with it the row) may be deleted mid-run; false then stops the run.
async function update(id: string, data: Prisma.DiscordImportUpdateManyMutationInput) {
  return (await prisma.discordImport.updateMany({ where: { id }, data })).count > 0;
}

class ImportStopped extends Error {
  constructor(readonly reason: DiscordImportError) {
    super(reason);
  }
}

interface Counts {
  imported: number;
  duplicates: number;
  skipped: number;
}

// Inserts one batch in order. ids maps Discord ids to Sisoda ones for replies; messages imported
// earlier into the channel are looked up as needed, which also makes a second run skip them.
async function insertMessages(channelId: string, batch: (IncomingMessage | null)[], ids: Map<string, string>, counts: Counts) {
  const messages = batch.filter((m) => m !== null);
  counts.skipped += batch.length - messages.length;
  const wanted = new Set(messages.flatMap((m) => [m.id, ...(m.replyTo ? [m.replyTo] : [])]));
  const known = await prisma.message.findMany({
    where: { channelId, importedId: { in: [...wanted].filter((id) => !ids.has(id)) } },
    select: { id: true, importedId: true },
  });
  for (const m of known) if (m.importedId) ids.set(m.importedId, m.id);
  const rows: Prisma.MessageCreateManyInput[] = [];
  for (const message of messages) {
    if (ids.has(message.id)) {
      counts.duplicates++;
      continue;
    }
    if (!message.content) {
      counts.skipped++;
      continue;
    }
    const id = idAt(message.createdAt);
    ids.set(message.id, id);
    rows.push({
      id,
      channelId,
      content: message.content,
      createdAt: message.createdAt,
      editedAt: message.editedAt,
      replyToId: (message.replyTo && ids.get(message.replyTo)) || null,
      webhookName: message.authorName,
      importedId: message.id,
      importedAvatarUrl: message.avatarUrl,
      importedReactions: message.reactions.length > 0 ? message.reactions : undefined,
      silent: true,
      suppressEmbeds: true,
    });
  }
  if (rows.length > 0) counts.imported += (await prisma.message.createMany({ data: rows, skipDuplicates: true })).count;
}

async function importFile(row: DiscordImportRow, fileKey: string, channelId: string) {
  const counts: Counts = { imported: row.imported, duplicates: row.duplicates, skipped: row.skipped };
  // A restarted import passes over what its earlier run already counted instead of counting it again as duplicates.
  let done = row.imported + row.duplicates + row.skipped;
  let channel = { id: '', name: '' };
  let bytesRead = 0;
  let batch: unknown[] = [];
  const ids = new Map<string, string>();

  async function flush() {
    await insertMessages(
      channelId,
      batch.map((raw) => fromExport(raw, channel)),
      ids,
      counts,
    );
    batch = [];
    return update(row.id, { ...counts, bytesRead });
  }

  const { body } = await readFile(fileKey);
  try {
    for await (const item of readExport(body, (bytes) => (bytesRead = bytes))) {
      if (item.header) {
        channel = { id: item.header.channel.id, name: clip(item.header.channel.name, 100) };
        if (!(await update(row.id, { sourceChannel: channel.name }))) return;
        continue;
      }
      if (done > 0) {
        done--;
        continue;
      }
      if (counts.imported + counts.duplicates + batch.length >= DISCORD_IMPORT_MAX_MESSAGES) {
        await update(row.id, { limitReached: true });
        break;
      }
      batch.push(item.message);
      if (batch.length >= BATCH_SIZE && !(await flush())) return;
    }
    if (batch.length > 0) await flush();
  } finally {
    body.destroy();
  }
}

const PAGE_SIZE = 100;

// Pages forward from the channel's first message (after=cursor), so replies find what they answer
// and a restart continues from the saved cursor.
async function importFromBot(row: DiscordImportRow, discordChannelId: string, channelId: string) {
  const link = await prisma.discordGuildLink.findUnique({ where: { serverId: row.serverId } });
  if (!link) throw new ImportStopped('UNLINKED');
  const { channelNames, roleNames } = await guildLookup(link.guildId).catch((err: unknown) => {
    throw err instanceof ApiError && err.statusCode === 409 ? new ImportStopped('NO_ACCESS') : err;
  });
  const counts: Counts = { imported: row.imported, duplicates: row.duplicates, skipped: row.skipped };
  const ids = new Map<string, string>();
  let cursor = row.cursor ?? '0';
  for (;;) {
    const stillLinked = await prisma.discordGuildLink.count({ where: { serverId: row.serverId, guildId: link.guildId } });
    if (!stillLinked) throw new ImportStopped('UNLINKED');
    const response = await botRequest(`/channels/${discordChannelId}/messages?after=${cursor}&limit=${PAGE_SIZE}`);
    if ([401, 403, 404].includes(response.status)) throw new ImportStopped('NO_ACCESS');
    if (!response.ok) throw new Error(`discord messages ${response.status}`);
    const page = z.array(z.object({ id: z.string().regex(/^\d{1,20}$/) }).loose()).parse(await response.json());
    if (page.length === 0) return;
    page.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
    // Counted like a file import: duplicates take room too, and the limit is never passed.
    const room = DISCORD_IMPORT_MAX_MESSAGES - counts.imported - counts.duplicates;
    if (room <= 0) {
      await update(row.id, { limitReached: true });
      return;
    }
    const taken = page.slice(0, room);
    await insertMessages(
      channelId,
      taken.map((raw) => fromApi(raw, { roles: roleNames, channels: channelNames })),
      ids,
      counts,
    );
    cursor = taken.at(-1)!.id;
    const limitReached = counts.imported + counts.duplicates >= DISCORD_IMPORT_MAX_MESSAGES;
    if (!(await update(row.id, { ...counts, cursor, limitReached }))) return;
    if (limitReached || page.length < PAGE_SIZE) return;
  }
}

async function runDiscordImport(id: string, log: FastifyBaseLogger) {
  if (!(await update(id, { status: 'RUNNING' }))) return;
  const row = await prisma.discordImport.findUnique({ where: { id } });
  if (!row) return;
  let error: DiscordImportError | null = row.channelId ? null : 'CHANNEL_GONE';
  try {
    if (row.channelId && row.discordChannelId) await importFromBot(row, row.discordChannelId, row.channelId);
    else if (row.channelId && row.fileKey) await importFile(row, row.fileKey, row.channelId);
  } catch (err) {
    const channelLeft = row.channelId && (await prisma.channel.count({ where: { id: row.channelId } })) > 0;
    error = !channelLeft
      ? 'CHANNEL_GONE'
      : err instanceof ImportStopped
        ? err.reason
        : err instanceof NotAnExport || err instanceof SyntaxError
          ? 'NOT_EXPORT'
          : 'INTERNAL';
    if (error === 'INTERNAL') log.error({ err, importId: id }, 'discord import failed');
  }
  const finishedAt = new Date();
  await update(id, error ? { status: 'FAILED', error, finishedAt, fileKey: null } : { status: 'DONE', finishedAt, bytesRead: row.fileSize, fileKey: null });
  if (row.fileKey) await deleteFiles([row.fileKey], log);
}

// Imports run one at a time in the leader worker (so the bot reads one Discord server at a time), which
// the others hand uploads to; an upload during a run is picked up by the same loop.
let draining = false;
let again = false;

export function drainDiscordImports(log: FastifyBaseLogger) {
  if (!isLeader) {
    io.serverSideEmit('imports:drain');
    return;
  }
  again = true;
  if (draining) return;
  draining = true;
  void (async () => {
    try {
      while (again) {
        again = false;
        for (;;) {
          const next = await prisma.discordImport.findFirst({ where: { status: 'PENDING' }, orderBy: { createdAt: 'asc' }, select: { id: true } });
          if (!next) break;
          await runDiscordImport(next.id, log);
        }
      }
    } catch (err) {
      log.error({ err }, 'discord import queue failed');
    } finally {
      draining = false;
    }
  })();
}
