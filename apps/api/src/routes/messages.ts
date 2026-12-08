import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  ATTACHMENT_MAX_BYTES,
  attachmentDescriptionSchema,
  botMessageSchema,
  jumpToDateQuerySchema,
  type JumpToDateResponse,
  bulkDeleteSchema,
  CUSTOM_EMOJI_PATTERN,
  editBotMessageSchema,
  editMessageSchema,
  markReadSchema,
  MENTION_PATTERN,
  Permission,
  ROLE_MENTION_PATTERN,
  messagePageQuerySchema,
  REACTIONS_PER_MESSAGE,
  reactionEmojiSchema,
  sendMessageSchema,
  type AllowedMentions,
  type Attachment,
  type EmbedInput,
  type LinkEmbed,
  type AttachmentResponse,
  type Message,
  type MessageComponentRow,
  type MessageResponse,
  type MessagesResponse,
  type PollView,
  type PublicUser,
  type ReactionSummary,
  type UnreadResponse,
  VOICE_MESSAGE_MAX_SECONDS,
  Intent,
  reactionUsersQuerySchema,
  addReactionQuerySchema,
  type ReactionUsersResponse,
  isForumType,
} from '@sisoda/shared';
import { perUserLimit, publicUserSelect, requireUser, toPublicUser } from '../auth.ts';
import { overLimit, prisma, redis } from '../db.ts';
import { isLeader } from '../env.ts';
import { ApiError, parse, rateLimited } from '../errors.ts';
import { discordAvatarUrl } from '../discordImport.ts';
import { deleteFiles, fileUrl, putFile } from '../files.ts';
import { Prisma } from '../generated/prisma/client.ts';
import { audit } from '../audit.ts';
import { embedTexts, enforceAutoMod } from '../automod.ts';
import { deleteExpiredEmbedImages, embedImageKeys, prepareEmbeds, toMessageEmbeds, type StoredEmbed } from '../embeds.ts';
import {
  assertAgeConfirmed,
  assertCanContact,
  assertCanWrite,
  assertNotArchived,
  channelRooms,
  emitThreadJoined,
  emitThreadUpserted,
  isDm,
  loadChannelAccess,
  managesThreads,
  threadSummarySelect,
  toThreadSummary,
  type ChannelAccess,
} from '../channels.ts';
import { can, getAuthz, permissionsIn, requirePermission } from '../permissions.ts';
import { loadEmbeds, refreshPreviews } from '../previews.ts';
import { fanOutNotifications } from './inbox.ts';
import { toMessageForward, type StoredForward } from './forward.ts';
import { deleteCrossposts, syncCrossposts } from './announcements.ts';
import { pushEdited, pushRead, pushRemoved } from '../push.ts';
import { io, userRoom, withoutContent } from '../realtime.ts';
import type { User } from '../generated/prisma/client.ts';
import { resolveSticker, stickerSelect, toMessageSticker } from './stickers.ts';
import { fileContentType, processImageAttachment, readUpload, voiceContentType } from '../uploads.ts';

const MAX_PINS_PER_CHANNEL = 50;
const UNCLAIMED_ATTACHMENT_TTL_MS = 24 * 60 * 60 * 1000;
const TYPING_THROTTLE_MS = 3000;


const id = z.uuid({ error: 'Geçersiz kimlik.' });
const channelParams = z.object({ channelId: id });
const messageParams = z.object({ channelId: id, messageId: id });
const CUSTOM_EMOJI_TOKEN = new RegExp(`^${CUSTOM_EMOJI_PATTERN.source}$`);
const reactionParams = z.object({
  channelId: id,
  messageId: id,
  emoji: z.union([reactionEmojiSchema, z.string().regex(CUSTOM_EMOJI_TOKEN, { error: 'Geçersiz emoji.' })]),
});
const attachmentQuery = z.object({
  voice: z.literal('1').optional(),
  durationMs: z.coerce
    .number()
    .int()
    .min(1)
    .max(VOICE_MESSAGE_MAX_SECONDS * 1000, { error: `Sesli mesaj en fazla ${VOICE_MESSAGE_MAX_SECONDS / 60} dakika olabilir.` })
    .optional(),
});
const typingPayload = z.object({ channelId: z.uuid() });

const notFound = (message: string) => new ApiError(404, 'NOT_FOUND', message);
const invalid = (field: string, message: string) =>
  new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { [field]: message });

export const messageInclude = {
  author: { select: publicUserSelect },
  replyTo: { select: { id: true, content: true, forward: true, webhookName: true, systemType: true, author: { select: publicUserSelect } } },
  attachments: { orderBy: { createdAt: 'asc' } },
  reactions: { select: { emoji: true, userId: true, burst: true }, orderBy: { createdAt: 'asc' } },
  mentions: { select: { userId: true } },
  poll: {
    include: {
      options: { select: { id: true, text: true, startsAt: true }, orderBy: { position: 'asc' } },
      votes: { select: { optionId: true, userId: true } },
    },
  },
  startedThread: { select: threadSummarySelect },
  crosspostOf: { select: { id: true, channel: { select: { id: true, name: true, server: { select: { id: true, name: true, iconKey: true } } } } } },
  webhook: { select: { avatarKey: true } },
  ...stickerSelect,
} satisfies Prisma.MessageInclude;

type MessageRow = Prisma.MessageGetPayload<{ include: typeof messageInclude }>;

// viewerId null: a broadcast, where myVotes stays empty and each client keeps its own.
export function toPollView(poll: NonNullable<MessageRow['poll']>, viewerId: string | null): PollView {
  const counts = new Map<string, number>();
  for (const vote of poll.votes) counts.set(vote.optionId, (counts.get(vote.optionId) ?? 0) + 1);
  return {
    id: poll.id,
    question: poll.question,
    multiple: poll.multiple,
    expiresAt: poll.expiresAt?.toISOString() ?? null,
    options: poll.options.map((o) => ({ id: o.id, text: o.text, startsAt: o.startsAt?.toISOString() ?? null, votes: counts.get(o.id) ?? 0 })),
    totalVoters: new Set(poll.votes.map((v) => v.userId)).size,
    myVotes: viewerId ? poll.votes.filter((v) => v.userId === viewerId).map((v) => v.optionId) : [],
    eventId: poll.eventId,
  };
}

function summarizeReactions(rows: { emoji: string; userId: string; burst: boolean }[]): ReactionSummary[] {
  const byKind = new Map<string, ReactionSummary>();
  for (const row of rows) {
    const key = `${row.burst ? 'b' : 'n'}${row.emoji}`;
    const entry = byKind.get(key) ?? { emoji: row.emoji, burst: row.burst, count: 0, userIds: [] };
    entry.count += 1;
    entry.userIds.push(row.userId);
    byKind.set(key, entry);
  }
  return [...byKind.values()];
}

const fileUrlOrNull = (key: string | null) => (key ? fileUrl(key) : null);

export const toAttachment = (row: MessageRow['attachments'][number]): Attachment => ({
  id: row.id,
  filename: row.filename,
  contentType: row.contentType,
  size: row.size,
  url: fileUrl(row.key),
  width: row.width,
  height: row.height,
  isVoiceMessage: row.isVoiceMessage,
  durationMs: row.durationMs,
  description: row.description,
});

// The voice_recap column of a VOICE_RECAP message; who took part and the end time are in the call columns.
export interface StoredVoiceRecap {
  startedAt: string;
  screenShares: number;
  peak: number;
}

function toVoiceRecap(row: MessageRow): Message['system'] {
  const recap = row.voiceRecap as unknown as StoredVoiceRecap;
  return {
    type: 'VOICE_RECAP',
    participantIds: row.callParticipantIds,
    startedAt: recap.startedAt,
    endedAt: (row.callEndedAt ?? row.createdAt).toISOString(),
    screenShares: recap.screenShares,
    peak: recap.peak,
  };
}

const toMessage = (row: MessageRow, embeds: LinkEmbed[], viewerId: string | null, users: Map<string, PublicUser>): Message => ({
  id: row.id,
  channelId: row.channelId,
  author: row.author && toPublicUser(row.author),
  content: row.content,
  createdAt: row.createdAt.toISOString(),
  editedAt: row.editedAt?.toISOString() ?? null,
  pinnedAt: row.pinnedAt?.toISOString() ?? null,
  replyTo: row.replyTo && {
    id: row.replyTo.id,
    author: row.replyTo.author && toPublicUser(row.replyTo.author),
    webhookName: row.replyTo.webhookName,
    dailyQuestion: row.replyTo.systemType === 'DAILY_QUESTION',
    content: (row.replyTo.content || (row.replyTo.forward as StoredForward | null)?.content || '').slice(0, 200),
  },
  attachments: row.forward ? [] : row.attachments.map(toAttachment),
  reactions: summarizeReactions(row.reactions),
  mentionIds: row.mentions.map((m) => m.userId),
  mentionRoleIds: row.mentionRoleIds,
  everyoneMention: row.everyoneMention === 'everyone' || row.everyoneMention === 'here' ? row.everyoneMention : null,
  embeds: row.suppressEmbeds ? [] : embeds,
  poll: row.poll && toPollView(row.poll, viewerId),
  thread: row.startedThread && toThreadSummary(row.startedThread),
  webhook:
    row.webhookName === null
      ? null
      : {
          id: row.webhookId,
          name: row.webhookName,
          avatarUrl:
            row.importedId === null ? fileUrlOrNull(row.webhookAvatarKey ?? row.webhook?.avatarKey ?? null) : discordAvatarUrl(row.importedAvatarUrl),
        },
  ...(row.importedId !== null && { imported: { reactions: (row.importedReactions ?? []) as unknown as NonNullable<Message['imported']>['reactions'] } }),
  richEmbeds: toMessageEmbeds((row.richEmbeds ?? []) as unknown as StoredEmbed[]),
  components: (row.components ?? []) as unknown as MessageComponentRow[],
  interaction:
    row.commandName === null
      ? null
      : { commandName: row.commandName, user: (row.commandUserId && users.get(row.commandUserId)) || null },
  forward: row.forward ? toMessageForward(row.forward as unknown as StoredForward, row.attachments.map(toAttachment), users) : null,
  publishedAt: row.publishedAt?.toISOString() ?? null,
  crosspost: toCrosspost(row.crosspostOf),
  sticker: toMessageSticker(row),
  system:
    row.systemType === 'MEMBER_JOIN'
      ? { type: 'MEMBER_JOIN', variant: row.systemVariant ?? 0 }
      : row.systemType === 'CALL'
        ? { type: 'CALL', participantIds: row.callParticipantIds, endedAt: row.callEndedAt?.toISOString() ?? null }
        : row.systemType === 'VOICE_RECAP'
          ? toVoiceRecap(row)
          : row.systemType === 'BOARD_ASSIGN' || row.systemType === 'BOARD_DONE' || row.systemType === 'DAILY_QUESTION' || row.systemType === 'BIRTHDAY'
            ? { type: row.systemType }
            : null,
  silent: row.silent,
  suppressEmbeds: row.suppressEmbeds,
  tts: row.tts,
});

function toCrosspost(original: MessageRow['crosspostOf']): Message['crosspost'] {
  const server = original?.channel.server;
  if (!original || !server) return null;
  return {
    serverId: server.id,
    serverName: server.name,
    serverIconUrl: server.iconKey ? fileUrl(server.iconKey) : null,
    channelId: original.channel.id,
    channelName: original.channel.name,
    messageId: original.id,
  };
}

export async function toMessages(rows: MessageRow[], viewerId: string | null) {
  const userIds = [
    ...new Set(
      rows.flatMap((r) => [r.commandUserId, (r.forward as StoredForward | null)?.authorId].filter((id): id is string => !!id)),
    ),
  ];
  const [embeds, userRows] = await Promise.all([
    loadEmbeds(rows.map((r) => r.content)),
    userIds.length ? prisma.user.findMany({ where: { id: { in: userIds } }, select: publicUserSelect }) : [],
  ]);
  const users = new Map(userRows.map((u) => [u.id, toPublicUser(u)]));
  return rows.map((row, i) => toMessage(row, embeds[i] ?? [], viewerId, users));
}

export const emitMessage = async (event: 'message:created' | 'message:updated', channel: ChannelAccess, message: Message) =>
  io.to(await channelRooms(channel)).emit(event, { serverId: channel.serverId, message });

// Previews are fetched after the response; the message goes out again once they're in.
export function schedulePreviews(channel: ChannelAccess, messageId: string, content: string, log: FastifyBaseLogger) {
  refreshPreviews(content, log)
    .then(async (changed) => {
      if (!changed) return;
      const row = await prisma.message.findUnique({ where: { id: messageId }, include: messageInclude });
      if (!row) return;
      const [message] = await toMessages([row], null);
      if (message) await emitMessage('message:updated', channel, message);
    })
    .catch((err: unknown) => log.error({ err, messageId }, 'link preview failed'));
}

// Control characters (other than newline and tab) can hide or reorder text in clients. Format
// characters (zero-width etc.) stay, since emoji sequences need ZWJ, but a message made only of
// them and whitespace counts as empty.
export function cleanContent(content: string) {
  const cleaned = content
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, '')
    .trim();
  return cleaned.replace(/[\p{Cf}\s]/gu, '') === '' ? '' : cleaned;
}

function cleanFilename(name: string) {
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = base.replace(/[\u0000-\u001F\u007F-\u009F]/g, '').trim().slice(0, 200);
  return cleaned || 'dosya';
}

// RFC 6266/5987: percent-encode everything outside attr-char.
const attachmentDisposition = (filename: string) =>
  `attachment; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;

export async function loadMessage(channelId: string, messageId: string) {
  const row = await prisma.message.findFirst({ where: { id: messageId, channelId }, include: messageInclude });
  if (!row) throw notFound('Mesaj bulunamadı.');
  return row;
}

// Messages as a bot sees them: without the MESSAGE_CONTENT intent, other people's are emptied.
export const forViewer = (viewer: User, messages: Message[]) =>
  viewer.isBot && (viewer.botPrivilegedIntents & Intent.MESSAGE_CONTENT) === 0 ? messages.map((m) => withoutContent(m, viewer.id)) : messages;

// Only people who can read the channel can be mentioned in it; allowed narrows who of them is pinged.
// repliedId: the replied-to author when the reply pings them, as Discord lists them among the mentions.
async function memberMentions(
  tx: Prisma.TransactionClient,
  channel: ChannelAccess,
  content: string,
  allowed: AllowedMentions | undefined,
  repliedId: string | null,
) {
  const ids = [
    ...new Set([
      ...[...content.matchAll(MENTION_PATTERN)]
        .map((match) => match[1] ?? '')
        .filter(
          (value) => z.uuid().safeParse(value).success && (!allowed || allowed.parse.includes('users') || !!allowed.users?.includes(value)),
        ),
      ...(repliedId ? [repliedId] : []),
    ]),
  ];
  if (ids.length === 0) return [];
  if (!channel.serverId) return ids.filter((id) => channel.recipientIds.includes(id));
  const members = await tx.serverMember.findMany({
    where: { serverId: channel.serverId, userId: { in: ids } },
    select: { userId: true },
  });
  return members.map((m) => m.userId);
}

// Every channel the user is in with its read marker and mention count; server channels need VIEW_CHANNEL.
export async function loadUnreadStates(userId: string) {
  const rows = await prisma.$queryRaw<
    {
      server_id: string | null;
      channel_id: string;
      last_message_id: string | null;
      last_read_message_id: string | null;
      mention_count: number;
    }[]
  >`
    WITH visible AS (
      SELECT c.id, c.server_id FROM server_members sm JOIN channels c ON c.server_id = sm.server_id
      WHERE sm.user_id = ${userId}::uuid
        -- As on Discord, a thread counts only once joined; forum posts are the forum's content, so they always do.
        AND (c.type <> 'THREAD'
          OR EXISTS (SELECT 1 FROM thread_members tm WHERE tm.thread_id = c.id AND tm.user_id = ${userId}::uuid)
          OR EXISTS (SELECT 1 FROM channels p WHERE p.id = c.parent_id AND p.type IN ('FORUM', 'MEDIA')))
      UNION ALL
      SELECT c.id, c.server_id FROM channel_recipients cr JOIN channels c ON c.id = cr.channel_id
      WHERE cr.user_id = ${userId}::uuid
    )
    SELECT v.server_id, v.id AS channel_id,
      -- Imported history is old news: it never makes a channel unread.
      (SELECT m.id FROM messages m WHERE m.channel_id = v.id AND m.imported_id IS NULL ORDER BY m.id DESC LIMIT 1) AS last_message_id,
      rs.last_read_message_id,
      -- In DMs every message from someone else counts like a mention. The nil id stands in for "nothing
      -- read yet" so the condition stays an index range.
      CASE WHEN v.server_id IS NULL THEN
        (SELECT count(*)::int FROM messages m
          WHERE m.channel_id = v.id AND m.imported_id IS NULL AND m.author_id IS DISTINCT FROM ${userId}::uuid
            AND m.id > COALESCE(rs.last_read_message_id, '00000000-0000-0000-0000-000000000000'::uuid))
      ELSE
        (SELECT count(*)::int FROM messages m
          WHERE m.channel_id = v.id AND m.imported_id IS NULL AND m.author_id IS DISTINCT FROM ${userId}::uuid
            AND m.id > COALESCE(rs.last_read_message_id, '00000000-0000-0000-0000-000000000000'::uuid)
            AND ((m.everyone_mention IS NOT NULL AND NOT EXISTS (SELECT 1 FROM notification_settings ns
                  WHERE ns.user_id = ${userId}::uuid AND ns.scope_id = v.server_id AND ns.suppress_everyone))
              OR EXISTS (SELECT 1 FROM message_mentions mm WHERE mm.message_id = m.id AND mm.user_id = ${userId}::uuid)
              OR (cardinality(m.mention_role_ids) > 0
                AND EXISTS (SELECT 1 FROM member_roles mr WHERE mr.server_id = v.server_id AND mr.user_id = ${userId}::uuid
                  AND mr.role_id = ANY(m.mention_role_ids))
                AND NOT EXISTS (SELECT 1 FROM notification_settings ns
                  WHERE ns.user_id = ${userId}::uuid AND ns.scope_id = v.server_id AND ns.suppress_roles))))
      END AS mention_count
    FROM visible v
    LEFT JOIN channel_read_states rs ON rs.user_id = ${userId}::uuid AND rs.channel_id = v.id`;
  // Server channels the user can't see are dropped here, using the cached permissions.
  const serverIds = [...new Set(rows.flatMap((r) => (r.server_id ? [r.server_id] : [])))];
  const authzById = new Map(await Promise.all(serverIds.map(async (id) => [id, await getAuthz(id)] as const)));
  const visible = rows.filter((r) => {
    if (!r.server_id) return true;
    const authz = authzById.get(r.server_id);
    return !!authz && can(permissionsIn(authz, userId, r.channel_id), Permission.VIEW_CHANNEL);
  });
  return { rows: visible, authzById };
}

// Only moves forward; returns whether the read marker changed.
export async function markRead(db: Prisma.TransactionClient, userId: string, channelId: string, messageId: string) {
  const changed = await db.$executeRaw`
    INSERT INTO channel_read_states (user_id, channel_id, last_read_message_id, updated_at)
    VALUES (${userId}::uuid, ${channelId}::uuid, ${messageId}::uuid, now() AT TIME ZONE 'UTC')
    ON CONFLICT (user_id, channel_id) DO UPDATE
      SET last_read_message_id = EXCLUDED.last_read_message_id, updated_at = EXCLUDED.updated_at
      WHERE channel_read_states.last_read_message_id IS NULL
         OR channel_read_states.last_read_message_id < EXCLUDED.last_read_message_id`;
  return changed > 0;
}

export const BLOCKED_DM = 'Bu kişiye mesaj gönderemezsin.';

export const NO_SEND = 'Bu kanala mesaj gönderme iznin yok.';

// Mentionable roles ping for anyone; the others only for authors with MENTION_EVERYONE, as on Discord.
function roleMentionsOf(channel: ChannelAccess, content: string, allowed?: AllowedMentions) {
  const { authz } = channel;
  if (!authz) return [];
  const all = can(channel.permissions, Permission.MENTION_EVERYONE);
  const ids = new Set([...content.matchAll(ROLE_MENTION_PATTERN)].map((match) => match[1] ?? ''));
  return [...ids].filter((id) => {
    const role = authz.roles.get(id);
    if (!role || role.isDefault || !(role.mentionable || all)) return false;
    return !allowed || allowed.parse.includes('roles') || !!allowed.roles?.includes(id);
  });
}

// Only authors with MENTION_EVERYONE turn @everyone/@here into a ping; otherwise it stays text.
function everyoneMentionOf(channel: ChannelAccess, content: string, allowed?: AllowedMentions) {
  if (isDm(channel) || !can(channel.permissions, Permission.MENTION_EVERYONE)) return null;
  if (allowed && !allowed.parse.includes('everyone')) return null;
  // Code blocks and inline code show the text literally, so they never ping.
  const text = content.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');
  if (/(^|\s)@everyone\b/.test(text)) return 'everyone';
  if (/(^|\s)@here\b/.test(text)) return 'here';
  return null;
}

// Custom emoji must be Sisoda's own or belong to a server the reactor is a member of, and are stored
// in their current <:name:id> form.
async function reactionEmoji(userId: string, emoji: string) {
  const match = CUSTOM_EMOJI_TOKEN.exec(emoji);
  if (!match) return emoji;
  const row = await prisma.serverEmoji.findFirst({
    where: { id: match[3] ?? '', OR: [{ serverId: null }, { server: { members: { some: { userId } } } }] },
    select: { id: true, name: true, animated: true },
  });
  if (!row) throw invalid('emoji', 'Bu emoji burada kullanılamaz.');
  return `<${row.animated ? 'a' : ''}:${row.name}:${row.id}>`;
}

// Server emoji work anywhere while the author is a member of their server, Sisoda's own always; others
// (left server, deleted emoji) are written as plain :name: text.
async function usableEmojiContent(content: string, userId: string) {
  const ids = [...new Set([...content.matchAll(CUSTOM_EMOJI_PATTERN)].map((match) => match[3] ?? ''))];
  if (ids.length === 0) return content;
  const rows = await prisma.serverEmoji.findMany({
    where: { id: { in: ids }, OR: [{ serverId: null }, { server: { members: { some: { userId } } } }] },
    select: { id: true, name: true, animated: true },
  });
  const usable = new Map(rows.map((row) => [row.id, `<${row.animated ? 'a' : ''}:${row.name}:${row.id}>`]));
  return content.replace(CUSTOM_EMOJI_PATTERN, (_match, _animated: string, name: string, emojiId: string) => usable.get(emojiId) ?? `:${name}:`);
}

// Members with MANAGE_MESSAGES skip slow mode. Claims the slot up front so two quick sends can't both
// pass; the caller releases it when the send fails.
export async function claimSlowModeSlot(channel: ChannelAccess, userId: string) {
  if (channel.slowModeSeconds === 0 || can(channel.permissions, Permission.MANAGE_MESSAGES)) return null;
  const key = `slowmode:${channel.id}:${userId}`;
  if ((await redis.set(key, '1', 'EX', channel.slowModeSeconds, 'NX')) === 'OK') return key;
  const remaining = Math.max(1, await redis.ttl(key));
  throw rateLimited(remaining, `Yavaş mod açık. ${remaining} saniye sonra tekrar yazabilirsin.`);
}

interface NewMessage {
  content: string;
  replyToId?: string | null;
  // Defaults to allowedMentions.repliedUser, then true.
  replyPing?: boolean | undefined;
  attachmentIds: string[];
  stickerId?: string | undefined;
  nonce?: string;
  poll?: { question: string; options: { text: string; startsAt: Date | null }[]; multiple: boolean; expiresAt: Date | null };
  // Bots only.
  embeds?: EmbedInput[] | undefined;
  components?: MessageComponentRow[] | undefined;
  allowedMentions?: AllowedMentions | undefined;
  silent?: boolean;
  suppressEmbeds?: boolean;
  tts?: boolean | undefined;
  interaction?: { commandName: string; userId: string };
  forward?: StoredForward;
}

const jsonOrNull = (rows: unknown[] | undefined) => (rows?.length ? (rows as Prisma.InputJsonValue) : Prisma.DbNull);

// Every way of posting (text, GIF, poll) goes through here: permissions, timeout and rules gate,
// DM contact rule, slow mode, mentions, read marker, thread bookkeeping and the broadcast.
export async function createMessage(channel: ChannelAccess, userId: string, input: NewMessage, log: FastifyBaseLogger) {
  const content = await usableEmojiContent(cleanContent(input.content), userId);
  const attachmentIds = [...new Set(input.attachmentIds)];
  if (!content && attachmentIds.length === 0 && !input.stickerId && !input.embeds?.length && !input.forward) {
    throw invalid('content', 'Mesaj boş olamaz.');
  }
  if (isForumType(channel.type)) throw new ApiError(400, 'VALIDATION', 'Foruma mesaj gönderilmez; yeni bir gönderi aç.');
  if (channel.type === 'BOARD') throw new ApiError(400, 'VALIDATION', 'Panoya mesaj gönderilmez; kartlara yorum yaz.');
  assertCanWrite(channel, Permission.SEND_MESSAGES, NO_SEND);
  if (channel.lockedAt && !managesThreads(channel.permissions)) throw new ApiError(403, 'FORBIDDEN', 'Bu konu kilitli.');
  if (attachmentIds.length > 0) requirePermission(channel.permissions, Permission.ATTACH_FILES, 'Bu kanala dosya gönderme iznin yok.');
  // DMs have no permission bits; anyone in them may send /tts, as on Discord.
  if (input.tts && !isDm(channel)) requirePermission(channel.permissions, Permission.SEND_TTS, 'Bu kanala sesli okunan mesaj gönderme iznin yok.');
  await assertCanContact(channel, userId, BLOCKED_DM);
  const sticker = input.stickerId ? await resolveSticker(userId, input.stickerId) : null;
  // Forwarded text counts too, or another server's message could carry blocked words in.
  const texts = [content, input.forward?.content ?? '', ...(input.poll?.options.map((o) => o.text) ?? []), ...embedTexts(input.embeds)];
  await enforceAutoMod(channel, { userId }, texts, 'send', log);
  const slowModeKey = await claimSlowModeSlot(channel, userId);
  const channelId = channel.id;
  let richEmbeds: StoredEmbed[] | undefined;
  let row: MessageRow;
  try {
    // Fetched only once every check passed: each embed image is a request to an outside host.
    richEmbeds = input.embeds && (await prepareEmbeds(input.embeds, log));
    row = await prisma.$transaction(async (tx) => {
      let repliedId: string | null = null;
      if (input.replyToId) {
        const target = await tx.message.findFirst({ where: { id: input.replyToId, channelId }, select: { authorId: true } });
        if (!target) throw invalid('replyToId', 'Yanıtlanan mesaj bulunamadı.');
        const ping = input.replyPing ?? input.allowedMentions?.repliedUser ?? true;
        if (ping && target.authorId !== userId) repliedId = target.authorId;
      }
      const mentionIds = await memberMentions(tx, channel, content, input.allowedMentions, repliedId);
      const message = await tx.message.create({
        data: {
          channelId,
          authorId: userId,
          content,
          everyoneMention: everyoneMentionOf(channel, content, input.allowedMentions),
          mentionRoleIds: roleMentionsOf(channel, content, input.allowedMentions),
          silent: input.silent ?? false,
          suppressEmbeds: input.suppressEmbeds ?? false,
          tts: !!input.tts && !!content,
          replyToId: input.replyToId ?? null,
          richEmbeds: jsonOrNull(richEmbeds),
          components: jsonOrNull(input.components),
          commandName: input.interaction?.commandName ?? null,
          commandUserId: input.interaction?.userId ?? null,
          ...(input.forward && { forward: input.forward as unknown as Prisma.InputJsonValue }),
          ...(sticker && { stickerId: sticker.id, stickerName: sticker.name }),
          mentions: { createMany: { data: mentionIds.map((id) => ({ userId: id })) } },
          ...(input.poll && {
            poll: {
              create: {
                question: input.poll.question,
                multiple: input.poll.multiple,
                expiresAt: input.poll.expiresAt,
                options: { createMany: { data: input.poll.options.map((option, position) => ({ ...option, position })) } },
              },
            },
          }),
        },
      });
      if (attachmentIds.length > 0) {
        const { count } = await tx.attachment.updateMany({
          where: { id: { in: attachmentIds }, uploaderId: userId, channelId, messageId: null },
          data: { messageId: message.id },
        });
        if (count !== attachmentIds.length) throw invalid('attachmentIds', 'Ekler bulunamadı ya da zaten kullanılmış.');
      }
      if (isDm(channel)) await tx.channel.update({ where: { id: channelId }, data: { lastMessageId: message.id } });
      // A new message brings an archived thread back; posting joins it.
      if (channel.type === 'THREAD' && channel.archivedAt) await tx.channel.update({ where: { id: channelId }, data: { archivedAt: null } });
      if (channel.type === 'THREAD') await tx.threadMember.createMany({ data: { threadId: channelId, userId }, skipDuplicates: true });
      await markRead(tx, userId, channelId, message.id);
      return tx.message.findUniqueOrThrow({ where: { id: message.id }, include: messageInclude });
    });
  } catch (error) {
    if (slowModeKey) await redis.del(slowModeKey);
    await deleteFiles(embedImageKeys(richEmbeds), log);
    throw error;
  }

  const [serialized] = await toMessages([row], userId);
  if (!serialized) throw new Error('message serialization failed');
  const message = { ...serialized, ...(input.nonce !== undefined && { nonce: input.nonce }) };
  await emitMessage('message:created', channel, message);
  io.to(userRoom(userId)).emit('read:updated', { channelId, lastReadMessageId: message.id });
  pushRead(userId, channelId, message.id, log).catch((err: unknown) => log.error({ err, channelId }, 'read push failed'));
  if (channel.type === 'THREAD') {
    await emitThreadUpserted(channelId);
    await emitThreadJoined(channelId, userId);
  }
  // The message is already out; a failed inbox write must not report the send as failed.
  fanOutNotifications(channel, message, { edited: false }, log).catch((err: unknown) =>
    log.error({ err, messageId: message.id }, 'inbox fan-out failed'),
  );
  if (!message.suppressEmbeds) schedulePreviews(channel, message.id, content, log);
  return message;
}

// Fields left undefined keep their value. edited: false for a bot updating the message a component
// was clicked on, which isn't shown as "(edited)".
export async function editMessage(
  channel: ChannelAccess,
  existing: MessageRow,
  input: {
    content?: string | undefined;
    embeds?: EmbedInput[] | undefined;
    components?: MessageComponentRow[] | undefined;
    allowedMentions?: AllowedMentions | undefined;
    suppressEmbeds?: boolean | undefined;
  },
  log: FastifyBaseLogger,
  options: { edited: boolean } = { edited: true },
) {
  if (existing.poll) throw new ApiError(400, 'VALIDATION', 'Anketler düzenlenemez.');
  if (existing.systemType) throw new ApiError(400, 'VALIDATION', 'Sistem mesajları düzenlenemez.');
  assertCanWrite(channel, Permission.SEND_MESSAGES, NO_SEND);
  await assertCanContact(channel, existing.authorId ?? '', BLOCKED_DM);
  const content = input.content === undefined ? existing.content : await usableEmojiContent(cleanContent(input.content), existing.authorId ?? '');
  const embedCount = input.embeds ? input.embeds.length : ((existing.richEmbeds as unknown[] | null)?.length ?? 0);
  if (!content && existing.attachments.length === 0 && embedCount === 0 && existing.stickerName === null) {
    throw invalid('content', 'Mesaj boş olamaz.');
  }
  const messageId = existing.id;
  if (input.content !== undefined || input.embeds) {
    await enforceAutoMod(channel, { userId: existing.authorId ?? '' }, [content, ...embedTexts(input.embeds)], 'edit', log);
  }

  const richEmbeds = input.embeds && (await prepareEmbeds(input.embeds, log));
  const row = await prisma
    .$transaction(async (tx) => {
      // A pinged reply keeps pinging; the replied-to author isn't in the content to be found again.
      const repliedId = existing.replyTo?.author?.id ?? null;
      const pinged = !!repliedId && existing.mentions.some((m) => m.userId === repliedId);
      const mentionIds = await memberMentions(tx, channel, content, input.allowedMentions, pinged ? repliedId : null);
      await tx.messageMention.deleteMany({ where: { messageId } });
      return tx.message.update({
        where: { id: messageId },
        data: {
          content,
          everyoneMention: everyoneMentionOf(channel, content, input.allowedMentions),
          mentionRoleIds: roleMentionsOf(channel, content, input.allowedMentions),
          suppressEmbeds: input.suppressEmbeds,
          ...(options.edited && { editedAt: new Date() }),
          ...(richEmbeds && { richEmbeds: jsonOrNull(richEmbeds) }),
          ...(input.components && { components: jsonOrNull(input.components) }),
          mentions: { createMany: { data: mentionIds.map((userId) => ({ userId })) } },
        },
        include: messageInclude,
      });
    })
    .catch(async (error: unknown) => {
      await deleteFiles(embedImageKeys(richEmbeds), log);
      throw error;
    });
  if (richEmbeds) await deleteFiles(embedImageKeys(existing.richEmbeds), log);
  const [message] = await toMessages([row], existing.authorId);
  if (!message) throw new Error('message serialization failed');
  await emitMessage('message:updated', channel, message);
  if (input.content !== undefined) pushEdited(message, log).catch((err: unknown) => log.error({ err, messageId }, 'edit push failed'));
  fanOutNotifications(channel, message, { edited: true }, log).catch((err: unknown) => log.error({ err, messageId }, 'inbox fan-out failed'));
  if (!message.suppressEmbeds) schedulePreviews(channel, messageId, content, log);
  if (row.publishedAt) await syncCrossposts(row, !!richEmbeds, log);
  return message;
}

export async function deleteMessage(
  channel: ChannelAccess,
  existing: Awaited<ReturnType<typeof loadMessage>>,
  actorId: string,
  log: FastifyBaseLogger,
) {
  const { channelId } = existing;
  const messageId = existing.id;
  const moderating = existing.authorId !== actorId;
  if (existing.publishedAt) await deleteCrossposts([messageId], log);
  await prisma.$transaction(async (tx) => {
    await tx.message.delete({ where: { id: messageId } });
    if (isDm(channel)) {
      const latest = await tx.message.findFirst({ where: { channelId }, orderBy: { id: 'desc' }, select: { id: true } });
      await tx.channel.update({ where: { id: channelId }, data: { lastMessageId: latest?.id ?? null } });
    }
  });
  io.to(await channelRooms(channel)).emit('message:deleted', { serverId: channel.serverId, channelId, messageId });
  pushRemoved(channelId, [messageId], log).catch((err: unknown) => log.error({ err, messageId }, 'remove push failed'));
  if (channel.type === 'THREAD') await emitThreadUpserted(channelId);
  if (existing.startedThread) await emitThreadUpserted(existing.startedThread.id);
  if (moderating && channel.serverId) {
    // No content: the audit log is readable by people who may not see this channel.
    const { name } = await prisma.channel.findUniqueOrThrow({ where: { id: channelId }, select: { name: true } });
    await audit(channel.serverId, actorId, 'MESSAGE_DELETE', messageId, { channelId, channelName: name, authorId: existing.authorId });
  }
  await deleteFiles([...existing.attachments.map((a) => a.key), ...embedImageKeys(existing.richEmbeds)], log);
}

export async function messageRoutes(app: FastifyInstance) {
  async function emitReactions(channel: ChannelAccess, messageId: string, burst?: { userId: string; emoji: string }) {
    const rows = await prisma.reaction.findMany({
      where: { messageId },
      select: { emoji: true, userId: true, burst: true },
      orderBy: { createdAt: 'asc' },
    });
    io.to(await channelRooms(channel)).emit('reaction:updated', {
      serverId: channel.serverId,
      channelId: channel.id,
      messageId,
      reactions: summarizeReactions(rows),
      ...(burst && { burst }),
    });
  }

  const runCleanup = () =>
    Promise.all([deleteUnclaimedAttachments(), deleteExpiredEmbedImages(app.log)]).catch((err: unknown) =>
      app.log.error({ err }, 'file cleanup failed'),
    );
  if (isLeader) {
    // Also once at startup, so a restart doesn't push cleanup back by an hour.
    app.addHook('onReady', async () => void runCleanup());
    const cleanup = setInterval(runCleanup, 60 * 60 * 1000);
    app.addHook('onClose', async () => clearInterval(cleanup));
  }

  async function deleteUnclaimedAttachments() {
    const cutoff = new Date(Date.now() - UNCLAIMED_ATTACHMENT_TTL_MS);
    // DELETE ... RETURNING picks exactly the rows removed, so a file claimed meanwhile survives.
    const rows = await prisma.$queryRaw<{ key: string }[]>`
      DELETE FROM attachments WHERE message_id IS NULL AND created_at < ${cutoff} RETURNING key`;
    if (rows.length === 0) return;
    await deleteFiles(
      rows.map((r) => r.key),
      app.log,
    );
    app.log.info({ count: rows.length }, 'unclaimed attachments deleted');
  }

  app.get('/api/channels/:channelId/messages', async (request): Promise<MessagesResponse> => {
    const user = await requireUser(request);
    const { channelId } = parse(channelParams, request.params);
    assertAgeConfirmed(await loadChannelAccess(channelId, user.id), user);
    const { before, after, limit } = parse(messagePageQuerySchema, request.query);
    const rows = await prisma.message.findMany({
      where: { channelId, ...(before && { id: { lt: before } }), ...(after && { id: { gt: after } }) },
      include: messageInclude,
      orderBy: { id: after ? 'asc' : 'desc' },
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    return { messages: forViewer(user, await toMessages(after ? page : page.reverse(), user.id)), hasMore: rows.length > limit };
  });

  app.get('/api/channels/:channelId/messages/:messageId', async (request): Promise<MessageResponse> => {
    const user = await requireUser(request);
    const { channelId, messageId } = parse(messageParams, request.params);
    assertAgeConfirmed(await loadChannelAccess(channelId, user.id), user);
    const [message] = forViewer(user, await toMessages([await loadMessage(channelId, messageId)], user.id));
    return { message: message! };
  });

  app.post(
    '/api/channels/:channelId/messages',
    { config: perUserLimit(10, '10 seconds') },
    async (request, reply): Promise<MessageResponse> => {
      const user = await requireUser(request);
      const { channelId } = parse(channelParams, request.params);
      const channel = await loadChannelAccess(channelId, user.id);
      // Embeds and components are for bots; other clients' extra fields are dropped by the schema.
      const { embeds, components, ...input } = user.isBot
        ? parse(botMessageSchema, request.body)
        : { ...parse(sendMessageSchema, request.body), embeds: undefined, components: undefined, allowedMentions: undefined, silent: false, suppressEmbeds: false };
      const message = await createMessage(
        channel,
        user.id,
        { ...input, attachmentIds: input.attachmentIds ?? [], embeds, components },
        request.log,
      );
      reply.status(201);
      return { message };
    },
  );

  app.patch('/api/channels/:channelId/messages/:messageId', async (request): Promise<MessageResponse> => {
    const user = await requireUser(request);
    const { channelId, messageId } = parse(messageParams, request.params);
    const channel = await loadChannelAccess(channelId, user.id);
    const existing = await loadMessage(channelId, messageId);
    if (existing.authorId !== user.id) throw new ApiError(403, 'FORBIDDEN', 'Yalnızca kendi mesajını düzenleyebilirsin.');
    const input = user.isBot ? parse(editBotMessageSchema, request.body) : parse(editMessageSchema, request.body);
    const message = await editMessage(channel, existing, input, request.log);
    return { message };
  });

  app.delete('/api/channels/:channelId/messages/:messageId', async (request, reply) => {
    const user = await requireUser(request);
    const { channelId, messageId } = parse(messageParams, request.params);
    const channel = await loadChannelAccess(channelId, user.id);
    const existing = await loadMessage(channelId, messageId);
    // DM permissions have no MANAGE_MESSAGES, so there only the author deletes. An archive
    // only lets moderators clean up, their own messages included.
    const moderating = existing.authorId !== user.id;
    if (moderating || channel.archived) requirePermission(channel.permissions, Permission.MANAGE_MESSAGES, 'Bu mesajı silemezsin.');
    await deleteMessage(channel, existing, user.id, request.log);
    return reply.status(204).send();
  });

  // Deletes the channel's newest messages, for clearing out spam in one go.
  app.post('/api/channels/:channelId/messages/bulk-delete', { config: perUserLimit(10, '1 minute') }, async (request) => {
    const user = await requireUser(request);
    const { channelId } = parse(channelParams, request.params);
    const channel = await loadChannelAccess(channelId, user.id);
    if (!channel.serverId) throw new ApiError(400, 'VALIDATION', 'Toplu silme yalnızca sunucu kanallarında var.');
    requirePermission(channel.permissions, Permission.MANAGE_MESSAGES, 'Mesajları silme iznin yok.');
    const input = parse(bulkDeleteSchema, request.body);
    const rows =
      'count' in input
        ? await prisma.message.findMany({ where: { channelId }, orderBy: { id: 'desc' }, take: input.count, include: messageInclude })
        : await prisma.message.findMany({ where: { channelId, id: { in: input.messageIds } }, include: messageInclude });
    if ('messageIds' in input && rows.length !== input.messageIds.length) throw invalid('messageIds', 'Mesajların bazıları bu kanalda yok.');
    const ids = rows.map((row) => row.id);
    await deleteCrossposts(
      rows.filter((row) => row.publishedAt).map((row) => row.id),
      request.log,
    );
    await prisma.message.deleteMany({ where: { id: { in: ids } } });
    const rooms = await channelRooms(channel);
    for (const messageId of ids) io.to(rooms).emit('message:deleted', { serverId: channel.serverId, channelId, messageId });
    pushRemoved(channelId, ids, request.log).catch((err: unknown) => request.log.error({ err, channelId }, 'remove push failed'));
    if (channel.type === 'THREAD') await emitThreadUpserted(channelId);
    for (const row of rows) if (row.startedThread) await emitThreadUpserted(row.startedThread.id);
    if (ids.length > 0) {
      const { name } = await prisma.channel.findUniqueOrThrow({ where: { id: channelId }, select: { name: true } });
      await audit(channel.serverId, user.id, 'MESSAGE_BULK_DELETE', channelId, { channelName: name, count: ids.length });
    }
    await deleteFiles(rows.flatMap((row) => [...row.attachments.map((a) => a.key), ...embedImageKeys(row.richEmbeds)]), request.log);
    return { deleted: ids.length };
  });

  async function addReaction(request: FastifyRequest, reply: FastifyReply) {
    const user = await requireUser(request);
    const { channelId, messageId, emoji: rawEmoji } = parse(reactionParams, request.params);
    const channel = await loadChannelAccess(channelId, user.id);
    assertCanWrite(channel, Permission.ADD_REACTIONS, 'Bu kanalda tepki ekleme iznin yok.');
    await assertCanContact(channel, user.id, BLOCKED_DM);
    const burst = parse(addReactionQuerySchema, request.query).burst ?? false;
    const emoji = await reactionEmoji(user.id, rawEmoji);
    let addedBurst = false;
    await prisma.$transaction(async (tx) => {
      // Locks the message so two new emoji can't both slip under the per-message limit.
      const locked = await tx.$queryRaw<unknown[]>`
        SELECT 1 FROM messages WHERE id = ${messageId}::uuid AND channel_id = ${channelId}::uuid FOR UPDATE`;
      if (locked.length === 0) throw notFound('Mesaj bulunamadı.');
      const emojis = await tx.reaction.findMany({ where: { messageId }, distinct: ['emoji'], select: { emoji: true } });
      if (!emojis.some((e) => e.emoji === emoji) && emojis.length >= REACTIONS_PER_MESSAGE) {
        throw new ApiError(409, 'CONFLICT', `Bir mesaja en fazla ${REACTIONS_PER_MESSAGE} farklı tepki eklenebilir.`);
      }
      const existing = await tx.reaction.findUnique({ where: { messageId_userId_emoji: { messageId, userId: user.id, emoji } }, select: { burst: true } });
      if (!existing) await tx.reaction.create({ data: { messageId, userId: user.id, emoji, burst } });
      // A super reaction replaces the normal one of the same emoji; a normal one never downgrades it.
      else if (burst && !existing.burst) await tx.reaction.update({ where: { messageId_userId_emoji: { messageId, userId: user.id, emoji } }, data: { burst } });
      addedBurst = burst && !existing?.burst;
    });
    await emitReactions(channel, messageId, addedBurst ? { userId: user.id, emoji } : undefined);
    return reply.status(204).send();
  }
  app.put('/api/channels/:channelId/messages/:messageId/reactions/:emoji', addReaction);
  app.put('/api/channels/:channelId/messages/:messageId/reactions/:emoji/@me', addReaction);

  // Own reaction; ".../reactions/:emoji/@me" is the same. Someone else's, all of one emoji (".../all")
  // or every reaction (".../reactions") need MANAGE_MESSAGES.
  async function removeReactions(request: FastifyRequest, scope: 'own' | 'user' | 'emoji' | 'all') {
    const user = await requireUser(request);
    const params = request.params as Record<string, string>;
    const { channelId, messageId } = parse(messageParams, params);
    const emoji = scope === 'all' ? null : parse(reactionParams, params).emoji;
    const channel = await loadChannelAccess(channelId, user.id);
    const message = await prisma.message.findFirst({ where: { id: messageId, channelId }, select: { id: true } });
    if (!message) throw notFound('Mesaj bulunamadı.');
    let userId: string | undefined = user.id;
    if (scope === 'user' && params.userId !== '@me') userId = parse(z.object({ userId: id }), params).userId;
    if (scope === 'emoji' || scope === 'all') userId = undefined;
    if (userId !== user.id || channel.archived) requirePermission(channel.permissions, Permission.MANAGE_MESSAGES, 'Tepkileri kaldırma iznin yok.');
    await prisma.reaction.deleteMany({ where: { messageId, ...(userId && { userId }), ...(emoji && { emoji: await storedEmoji(emoji) }) } });
    await emitReactions(channel, messageId);
  }

  // Custom emoji are stored in their <:name:id> form; the request may use an old name.
  async function storedEmoji(emoji: string) {
    const match = CUSTOM_EMOJI_TOKEN.exec(emoji);
    if (!match) return emoji;
    const row = await prisma.serverEmoji.findUnique({ where: { id: match[3] ?? '' }, select: { name: true, animated: true, id: true } });
    return row ? `<${row.animated ? 'a' : ''}:${row.name}:${row.id}>` : emoji;
  }

  app.delete('/api/channels/:channelId/messages/:messageId/reactions/:emoji', async (request, reply) => {
    await removeReactions(request, 'own');
    return reply.status(204).send();
  });
  app.delete('/api/channels/:channelId/messages/:messageId/reactions/:emoji/all', async (request, reply) => {
    await removeReactions(request, 'emoji');
    return reply.status(204).send();
  });
  app.delete('/api/channels/:channelId/messages/:messageId/reactions/:emoji/:userId', async (request, reply) => {
    await removeReactions(request, 'user');
    return reply.status(204).send();
  });
  app.delete('/api/channels/:channelId/messages/:messageId/reactions', async (request, reply) => {
    await removeReactions(request, 'all');
    return reply.status(204).send();
  });

  app.get('/api/channels/:channelId/messages/:messageId/reactions/:emoji', async (request): Promise<ReactionUsersResponse> => {
    const user = await requireUser(request);
    const { channelId, messageId, emoji } = parse(reactionParams, request.params);
    const { after, limit, burst } = parse(reactionUsersQuerySchema, request.query);
    await loadChannelAccess(channelId, user.id);
    const message = await prisma.message.findFirst({ where: { id: messageId, channelId }, select: { id: true } });
    if (!message) throw notFound('Mesaj bulunamadı.');
    const rows = await prisma.reaction.findMany({
      where: { messageId, emoji: await storedEmoji(emoji), ...(burst !== undefined && { burst }), ...(after && { userId: { gt: after } }) },
      orderBy: { userId: 'asc' },
      take: limit,
      select: { user: { select: publicUserSelect } },
    });
    return { users: rows.map((row) => toPublicUser(row.user)) };
  });

  async function setPinned(request: Parameters<typeof requireUser>[0], pinned: boolean) {
    const user = await requireUser(request);
    const { channelId, messageId } = parse(messageParams, request.params);
    const channel = await loadChannelAccess(channelId, user.id);
    assertNotArchived(channel);
    await assertCanContact(channel, user.id, BLOCKED_DM);
    // Any recipient may pin in a DM; in servers it takes MANAGE_MESSAGES.
    if (!isDm(channel)) requirePermission(channel.permissions, Permission.MANAGE_MESSAGES, 'Mesaj sabitleme iznin yok.');
    const row = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;
      const existing = await tx.message.findFirst({ where: { id: messageId, channelId }, select: { pinnedAt: true } });
      if (!existing) throw notFound('Mesaj bulunamadı.');
      if ((existing.pinnedAt !== null) === pinned) return null;
      if (pinned && (await tx.message.count({ where: { channelId, pinnedAt: { not: null } } })) >= MAX_PINS_PER_CHANNEL) {
        throw new ApiError(409, 'CONFLICT', `Bir kanalda en fazla ${MAX_PINS_PER_CHANNEL} mesaj sabitlenebilir.`);
      }
      return tx.message.update({
        where: { id: messageId },
        data: pinned ? { pinnedAt: new Date(), pinnedById: user.id } : { pinnedAt: null, pinnedById: null },
        include: messageInclude,
      });
    });
    if (!row) return;
    const [message] = await toMessages([row], null);
    if (message) await emitMessage('message:updated', channel, message);
    if (channel.serverId) {
      await audit(channel.serverId, user.id, pinned ? 'MESSAGE_PIN' : 'MESSAGE_UNPIN', messageId, { channelId });
    }
  }

  app.put('/api/channels/:channelId/messages/:messageId/pin', async (request, reply) => {
    await setPinned(request, true);
    return reply.status(204).send();
  });

  app.delete('/api/channels/:channelId/messages/:messageId/pin', async (request, reply) => {
    await setPinned(request, false);
    return reply.status(204).send();
  });

  app.get('/api/channels/:channelId/pins', async (request): Promise<MessagesResponse> => {
    const user = await requireUser(request);
    const { channelId } = parse(channelParams, request.params);
    assertAgeConfirmed(await loadChannelAccess(channelId, user.id), user);
    const rows = await prisma.message.findMany({
      where: { channelId, pinnedAt: { not: null } },
      include: messageInclude,
      orderBy: { pinnedAt: 'desc' },
    });
    return { messages: forViewer(user, await toMessages(rows, user.id)), hasMore: false };
  });

  app.post(
    '/api/channels/:channelId/attachments',
    { config: perUserLimit(30, '1 minute') },
    async (request, reply): Promise<AttachmentResponse> => {
      const user = await requireUser(request);
      const { channelId } = parse(channelParams, request.params);
      const channel = await loadChannelAccess(channelId, user.id);
      assertCanWrite(channel, Permission.ATTACH_FILES, 'Bu kanala dosya gönderme iznin yok.');
      await assertCanContact(channel, user.id, BLOCKED_DM);
      const query = parse(attachmentQuery, request.query);
      const voice = query.voice === '1';
      if (voice && query.durationMs === undefined) throw invalid('durationMs', 'Sesli mesajın süresi eksik.');
      const upload = await readUpload(request, 'file', ATTACHMENT_MAX_BYTES);
      if (upload.buffer.length === 0) throw invalid('file', 'Dosya boş.');
      const filename = cleanFilename(upload.filename);

      const image = voice ? null : await processImageAttachment(upload.buffer);
      const contentType = voice ? voiceContentType(upload.buffer) : fileContentType(upload.buffer, upload.mimetype);
      if (!contentType) {
        throw new ApiError(415, 'UNSUPPORTED_MEDIA', 'Sesli mesaj yalnızca ses içeren bir webm, ogg ya da mp4 kaydı olmalı.');
      }
      const stored = image ?? { buffer: upload.buffer, contentType, width: null, height: null };
      // Images, audio and video play inline; anything else downloads.
      const inline = image !== null || /^(audio|video)\//.test(stored.contentType);

      const key = `attachments/${randomUUID()}`;
      await putFile(key, stored.buffer, stored.contentType, inline ? undefined : attachmentDisposition(filename));
      let row;
      try {
        row = await prisma.attachment.create({
          data: {
            channelId,
            uploaderId: user.id,
            key,
            filename,
            contentType: stored.contentType,
            size: stored.buffer.length,
            width: stored.width,
            height: stored.height,
            isVoiceMessage: voice,
            durationMs: voice ? (query.durationMs ?? null) : null,
          },
        });
      } catch (error) {
        await deleteFiles([key], request.log);
        throw error;
      }
      reply.status(201);
      return { attachment: toAttachment(row) };
    },
  );

  // Alt text of the user's own upload: before sending, or later on the sent message.
  app.patch(
    '/api/channels/:channelId/attachments/:attachmentId',
    { config: perUserLimit(30, '1 minute') },
    async (request): Promise<AttachmentResponse> => {
      const user = await requireUser(request);
      const { channelId, attachmentId } = parse(z.object({ channelId: id, attachmentId: id }), request.params);
      const channel = await loadChannelAccess(channelId, user.id);
      const { description } = parse(attachmentDescriptionSchema, request.body);
      const existing = await prisma.attachment.findFirst({ where: { id: attachmentId, channelId, uploaderId: user.id } });
      if (!existing) throw notFound('Dosya bulunamadı.');
      if (!existing.contentType.startsWith('image/')) throw invalid('description', 'Alt metin yalnızca resimlere eklenebilir.');
      if (existing.messageId) {
        assertCanWrite(channel, Permission.SEND_MESSAGES, NO_SEND);
        await assertCanContact(channel, user.id, BLOCKED_DM);
      }
      const row = await prisma.attachment.update({ where: { id: attachmentId }, data: { description } });
      if (row.messageId) {
        const [message] = await toMessages([await loadMessage(channelId, row.messageId)], null);
        if (message) await emitMessage('message:updated', channel, message);
      }
      return { attachment: toAttachment(row) };
    },
  );

  // Jump to date: the first message at or after the instant, else the last one before it.
  app.get('/api/channels/:channelId/jump', async (request): Promise<JumpToDateResponse> => {
    const user = await requireUser(request);
    const { channelId } = parse(channelParams, request.params);
    await loadChannelAccess(channelId, user.id);
    const date = new Date(parse(jumpToDateQuerySchema, request.query).date);
    const select = { id: true } as const;
    const row =
      (await prisma.message.findFirst({ where: { channelId, createdAt: { gte: date } }, orderBy: { id: 'asc' }, select })) ??
      (await prisma.message.findFirst({ where: { channelId }, orderBy: { id: 'desc' }, select }));
    return { messageId: row?.id ?? null };
  });

  app.post('/api/channels/:channelId/read', async (request, reply) => {
    const user = await requireUser(request);
    const { channelId } = parse(channelParams, request.params);
    await loadChannelAccess(channelId, user.id);
    const { messageId } = parse(markReadSchema, request.body);
    const message = await prisma.message.findFirst({ where: { id: messageId, channelId }, select: { id: true } });
    if (!message) throw notFound('Mesaj bulunamadı.');
    if (await markRead(prisma, user.id, channelId, messageId)) {
      io.to(userRoom(user.id)).emit('read:updated', { channelId, lastReadMessageId: messageId });
    }
    await pushRead(user.id, channelId, messageId, request.log);
    return reply.status(204).send();
  });

  // "Mark unread": the read marker moves back to just before this message, or is cleared before the first.
  app.post('/api/channels/:channelId/unread', async (request, reply) => {
    const user = await requireUser(request);
    const { channelId } = parse(channelParams, request.params);
    await loadChannelAccess(channelId, user.id);
    const { messageId } = parse(markReadSchema, request.body);
    const message = await prisma.message.findFirst({ where: { id: messageId, channelId }, select: { id: true } });
    if (!message) throw notFound('Mesaj bulunamadı.');
    const previous = await prisma.message.findFirst({
      where: { channelId, id: { lt: messageId } },
      orderBy: { id: 'desc' },
      select: { id: true },
    });
    const lastReadMessageId = previous?.id ?? null;
    await prisma.channelReadState.upsert({
      where: { userId_channelId: { userId: user.id, channelId } },
      create: { userId: user.id, channelId, lastReadMessageId },
      update: { lastReadMessageId },
    });
    io.to(userRoom(user.id)).emit('read:updated', { channelId, lastReadMessageId });
    return reply.status(204).send();
  });

  app.get('/api/unread', async (request): Promise<UnreadResponse> => {
    const user = await requireUser(request);
    const { rows, authzById } = await loadUnreadStates(user.id);
    const categoryOf = (r: (typeof rows)[number]) => {
      const authz = r.server_id ? authzById.get(r.server_id) : null;
      return (authz && authz.channelCategories.get(authz.threadParents.get(r.channel_id) ?? r.channel_id)) ?? null;
    };
    return {
      channels: rows.map((r) => ({
        serverId: r.server_id,
        channelId: r.channel_id,
        categoryId: categoryOf(r),
        parentId: (r.server_id && authzById.get(r.server_id)?.threadParents.get(r.channel_id)) ?? null,
        lastMessageId: r.last_message_id,
        lastReadMessageId: r.last_read_message_id,
        mentionCount: r.mention_count,
      })),
    };
  });

  io.on('connection', (socket) => {
    socket.on('typing:start', async (payload) => {
      const parsed = typingPayload.safeParse(payload);
      if (!parsed.success) return;
      const { channelId } = parsed.data;
      const now = Date.now();
      if (now - (socket.data.typingAt.get(channelId) ?? 0) < TYPING_THROTTLE_MS) return;
      for (const [id, at] of socket.data.typingAt) if (now - at >= TYPING_THROTTLE_MS) socket.data.typingAt.delete(id);
      socket.data.typingAt.set(channelId, now);
      const { userId } = socket.data;
      // The throttle is per channel; this caps how many channels one user can claim to type in.
      if (await overLimit(`sisoda-rl-typing:${userId}`, 20, 10_000)) return;
      const relay = async () => {
        const channel = await loadChannelAccess(channelId, userId);
        assertCanWrite(channel, Permission.SEND_MESSAGES, NO_SEND);
        await assertCanContact(channel, userId, BLOCKED_DM);
        if (!(await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { sendTyping: true } })).sendTyping) return;
        // Skips every tab of the typist, not only this socket.
        socket
          .to(await channelRooms(channel))
          .except(userRoom(userId))
          .emit('typing:started', { serverId: channel.serverId, channelId, userId });
      };
      // ApiError here means no access or a blocked DM: the event is dropped silently.
      relay().catch((err: unknown) => {
        if (!(err instanceof ApiError)) app.log.error({ err }, 'typing relay failed');
      });
    });
  });
}
