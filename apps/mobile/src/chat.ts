import {
  CUSTOM_EMOJI_PATTERN,
  decodeRoleMentions,
  encodeRoleMentions,
  MENTION_PATTERN,
  ROLE_MENTION_PATTERN,
  TIMESTAMP_PATTERN,
  timestampMs,
  type AttachmentResponse,
  type InteractionModal,
  type Message,
  type MessageResponse,
  type MessagesResponse,
  type PublicUser,
  type Role,
  type ServerEmoji,
  type ServerMemberInfo,
  type TimestampStyle,
} from '@sisoda/shared';
import { useInfiniteQuery, type InfiniteData } from '@tanstack/react-query';
import { File, Paths } from 'expo-file-system';
import { Asset, requestPermissionsAsync } from 'expo-media-library';
import { useSyncExternalStore } from 'react';
import { api, errorText, fileForm, queryClient, refetchIfInFlight, upload } from './api';
import { formatTimestamp } from './format';
import { cachedRoles } from './servers';
import type { Palette } from './theme';
import { noteOwnMessage } from './unread';

// Optimistic copies carry a local state until the API confirms them (matched by nonce). A local
// notice stands for an app's interaction: still thinking, or it never answered.
export type ChatMessage = Message & { localState?: 'sending' | 'failed'; localError?: string; localNotice?: 'thinking' | 'failed' };

// Only messages the API stored can be read up to, replied to, reacted to and so on.
export const isStored = (m: ChatMessage) => !m.localState && !m.localNotice && !m.ephemeral;

const interactionNoticeId = (interactionId: string) => `interaction:${interactionId}`;

// Interactions answered before their own request returned, so a late "thinking" notice stays away.
const resolvedInteractions = new Set<string>();

export function resolveInteraction(interactionId: string, channelId: string) {
  resolvedInteractions.add(interactionId);
  setTimeout(() => resolvedInteractions.delete(interactionId), 60_000);
  removeMessage(channelId, interactionNoticeId(interactionId));
}

// interaction: the "X used /command" line; a notice shown again keeps the one it had.
export function showInteractionNotice(
  interactionId: string,
  channelId: string,
  bot: PublicUser,
  notice: 'thinking' | 'failed',
  ephemeral: boolean,
  interaction: Message['interaction'] = null,
) {
  if (notice === 'thinking' && resolvedInteractions.has(interactionId)) return;
  const id = interactionNoticeId(interactionId);
  const existing = queryClient
    .getQueryData<Pages>(messagesKey(channelId))
    ?.pages.flatMap((page) => page.messages)
    .find((m) => m.id === id);
  upsertMessage({
    id,
    channelId,
    author: bot,
    content: '',
    createdAt: existing?.createdAt ?? new Date().toISOString(),
    editedAt: null,
    pinnedAt: null,
    replyTo: null,
    attachments: [],
    reactions: [],
    mentionIds: [],
    mentionRoleIds: [],
    everyoneMention: null,
    embeds: [],
    poll: null,
    thread: null,
    webhook: null,
    richEmbeds: [],
    components: [],
    interaction: interaction ?? existing?.interaction ?? null,
    forward: null,
    publishedAt: null,
    crosspost: null,
    sticker: null,
    system: null,
    silent: false,
    suppressEmbeds: false,
    tts: false,
    ...(ephemeral && { ephemeral: true }),
    localNotice: notice,
  });
}

export interface OpenInteractionModal {
  id: string;
  channelId: string;
  bot: PublicUser;
  modal: InteractionModal;
}

let openModal: OpenInteractionModal | null = null;
const modalListeners = new Set<() => void>();

// The bot answered an interaction with a form; a newer one replaces any still open.
export function showInteractionModal(modal: OpenInteractionModal | null) {
  openModal = modal;
  for (const listener of modalListeners) listener();
}

export function useInteractionModal() {
  return useSyncExternalStore(
    (listener) => {
      modalListeners.add(listener);
      return () => modalListeners.delete(listener);
    },
    () => openModal,
  );
}
type Page = { messages: ChatMessage[]; hasMore: boolean };
type Pages = InfiniteData<Page, string | undefined>;

export const messagesKey = (channelId: string) => ['messages', channelId];

export function useMessages(channelId: string) {
  return useInfiniteQuery({
    queryKey: messagesKey(channelId),
    queryFn: ({ pageParam }): Promise<Page> =>
      api<MessagesResponse>(`/api/channels/${channelId}/messages${pageParam ? `?before=${encodeURIComponent(pageParam)}` : ''}`),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => (page.hasMore ? page.messages[0]?.id : undefined),
    // The socket keeps loaded pages current; a reconnect invalidates them.
    staleTime: Infinity,
  });
}

// Newest first, for an inverted list. Pages are newest first; messages inside a page oldest first.
export function newestFirst(data: { pages: Page[] } | undefined) {
  return data ? data.pages.flatMap((page) => [...page.messages].reverse()) : [];
}

function setPages(channelId: string, update: (data: Pages) => Pages) {
  queryClient.setQueryData<Pages>(messagesKey(channelId), (data) => data && update(data));
  refetchIfInFlight(messagesKey(channelId));
}

export function upsertMessage(message: ChatMessage) {
  setPages(message.channelId, (data) => {
    const matches = (m: ChatMessage) => m.id === message.id || (message.nonce !== undefined && m.nonce === message.nonce);
    if (!data.pages.some((page) => page.messages.some(matches))) {
      const [newest, ...older] = data.pages;
      if (!newest) return data;
      return { ...data, pages: [{ ...newest, messages: [...newest.messages, message] }, ...older] };
    }
    let placed = false;
    return {
      ...data,
      pages: data.pages.map((page) => ({
        ...page,
        messages: page.messages.flatMap((m) => {
          if (!matches(m)) return [m];
          if (placed) return [];
          placed = true;
          return [message];
        }),
      })),
    };
  });
}

export function patchMessage(channelId: string, messageId: string, patch: Partial<ChatMessage> | ((message: ChatMessage) => Partial<ChatMessage>)) {
  setPages(channelId, (data) => ({
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      messages: page.messages.map((m) => (m.id === messageId ? { ...m, ...(typeof patch === 'function' ? patch(m) : patch) } : m)),
    })),
  }));
}

export function removeMessage(channelId: string, messageId: string) {
  setPages(channelId, (data) => ({
    ...data,
    pages: data.pages.map((page) => ({ ...page, messages: page.messages.filter((m) => m.id !== messageId) })),
  }));
}

export function updateAuthorEverywhere(user: PublicUser) {
  queryClient.setQueriesData<Pages>({ queryKey: ['messages'] }, (data) =>
    data && {
      ...data,
      pages: data.pages.map((page) => ({
        ...page,
        messages: page.messages.map((m) => ({
          ...m,
          author: m.author?.id === user.id ? user : m.author,
          replyTo: m.replyTo?.author?.id === user.id ? { ...m.replyTo, author: user } : m.replyTo,
        })),
      })),
    },
  );
}

const typingTimeoutMs = 8000;
const typing = new Map<string, Map<string, ReturnType<typeof setTimeout>>>();
const typingSnapshots = new Map<string, string[]>();
const typingListeners = new Set<() => void>();
const noTypists: string[] = [];

function typingChanged(channelId: string) {
  typingSnapshots.set(channelId, [...(typing.get(channelId)?.keys() ?? [])]);
  for (const listener of typingListeners) listener();
}

export function stopTyping(channelId: string, userId: string) {
  const users = typing.get(channelId);
  const timer = users?.get(userId);
  if (!users || timer === undefined) return;
  clearTimeout(timer);
  users.delete(userId);
  typingChanged(channelId);
}

export function startTyping(channelId: string, userId: string) {
  const users = typing.get(channelId) ?? new Map<string, ReturnType<typeof setTimeout>>();
  typing.set(channelId, users);
  clearTimeout(users.get(userId));
  users.set(
    userId,
    setTimeout(() => stopTyping(channelId, userId), typingTimeoutMs),
  );
  typingChanged(channelId);
}

export function useTypingUsers(channelId: string) {
  return useSyncExternalStore(
    (listener) => {
      typingListeners.add(listener);
      return () => typingListeners.delete(listener);
    },
    () => typingSnapshots.get(channelId) ?? noTypists,
  );
}

// Posts an optimistic message (or retries a failed one); the result replaces it by nonce.
export async function deliver(message: ChatMessage) {
  patchMessage(message.channelId, message.id, { localState: 'sending', localError: undefined });
  try {
    const { message: saved } = await api<MessageResponse>(`/api/channels/${message.channelId}/messages`, {
      method: 'POST',
      body: {
        content: message.content,
        replyToId: message.replyTo?.id ?? null,
        // The composer lists a pinged reply's original author among the optimistic copy's mentions.
        ...(message.replyTo?.author && { replyPing: message.mentionIds.includes(message.replyTo.author.id) }),
        attachmentIds: message.attachments.map((a) => a.id),
        stickerId: message.sticker?.id ?? undefined,
        ...(message.tts && { tts: true }),
        nonce: message.nonce,
      },
    });
    upsertMessage(saved);
    noteOwnMessage(saved.channelId, saved.id);
  } catch (err) {
    patchMessage(message.channelId, message.id, { localState: 'failed', localError: errorText(err) });
  }
}

interface PickedImage {
  uri: string;
  name: string;
  type: string;
}

export async function uploadImage(channelId: string, image: PickedImage) {
  return (await upload<AttachmentResponse>(`/api/channels/${channelId}/attachments`, fileForm('file', image))).attachment;
}

// "@name" of a member becomes "<@id>" before sending; usernames are lowercase a-z0-9_. only.
// "@Role name" of the roles the author may ping becomes "<@&id>" first.
export function encodeMentions(text: string, users: Iterable<PublicUser>, roles: Role[]) {
  const byName = new Map<string, string>();
  for (const user of users) byName.set(user.username, user.id);
  return encodeRoleMentions(text, roles).replace(/(^|[^\w@<])@([a-zA-Z0-9_.]+)/g, (match, before: string, raw: string) => {
    let name = raw.toLowerCase();
    // A sentence-ending dot is not part of the name.
    while (!byName.has(name) && name.endsWith('.')) name = name.slice(0, -1);
    const id = byName.get(name);
    return id ? `${before}<@${id}>${raw.slice(name.length)}` : match;
  });
}

export function decodeMentions(text: string, users: Map<string, PublicUser>) {
  const named = text.replace(MENTION_PATTERN, (match, id: string) => {
    const user = users.get(id);
    return user ? `@${user.username}` : match;
  });
  return decodeRoleMentions(named, cachedRoles());
}

// The box shows a server emoji as ":name:"; it goes out as "<:name:id>". The first emoji of a name
// wins, so callers list the current server's before the others.
export function encodeEmoji(text: string, emojis: ServerEmoji[]) {
  const byName = new Map<string, ServerEmoji>();
  for (const emoji of emojis) if (!byName.has(emoji.name)) byName.set(emoji.name, emoji);
  return text.replace(/(^|[^<\w]):([a-zA-Z0-9_]{2,32}):/g, (match, before: string, name: string) => {
    const emoji = byName.get(name);
    return emoji ? `${before}<${emoji.animated ? 'a' : ''}:${name}:${emoji.id}>` : match;
  });
}

// Tokens that would encode back to the same emoji become ":name:"; others stay as they are.
export function decodeEmoji(text: string, emojis: ServerEmoji[]) {
  const byName = new Map<string, ServerEmoji>();
  for (const emoji of emojis) if (!byName.has(emoji.name)) byName.set(emoji.name, emoji);
  return text.replace(CUSTOM_EMOJI_PATTERN, (match, _animated: string, name: string, id: string) => (byName.get(name)?.id === id ? `:${name}:` : match));
}

// Mentions as @name, custom emoji as :name: (or kept as tokens to draw inline) and markdown markers
// dropped, for one-line previews.
export function plainSnippet(text: string, users: Map<string, PublicUser>, unknown: string, keepEmoji = false) {
  return text
    .replace(/\*\*|__|~~|\|\||`/g, '')
    .replace(/(^|\s)[*_]([^*_\s](?:[^*_]*[^*_\s])?)[*_](?=$|[\s.,!?])/g, '$1$2')
    .replace(MENTION_PATTERN, (_match, id: string) => `@${users.get(id)?.username ?? unknown}`)
    .replace(ROLE_MENTION_PATTERN, (_match, id: string) => `@${cachedRoles().get(id)?.name ?? unknown}`)
    .replace(CUSTOM_EMOJI_PATTERN, (match, _animated: string, name: string) => (keepEmoji ? match : `:${name}:`))
    .replace(TIMESTAMP_PATTERN, (match, seconds: string, style: TimestampStyle | undefined) => {
      const ms = timestampMs(seconds);
      return ms === null ? match : formatTimestamp(ms, style ?? 'f');
    });
}

const hexChannels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

function luminance(hex: string) {
  const [r = 0, g = 0, b = 0] = hexChannels(hex).map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const mix = (base: string, color: string, weight: number) =>
  `#${hexChannels(base)
    .map((v, i) => Math.round(v + ((hexChannels(color)[i] ?? v) - v) * weight).toString(16).padStart(2, '0'))
    .join('')}`;

// Like the web: a role color too close to the background is blended toward the text color until it reads.
// Light backgrounds ask for 4.5:1, since pastel role colors chosen on the dark theme wash out there.
export function readableColor(color: string, colors: Palette) {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return color;
  const background = luminance(colors.base);
  const target = background > 0.5 ? 4.5 : 3;
  for (let weight = 0; weight < 1; weight += 0.05) {
    const candidate = mix(color, colors.text, weight);
    const [light, dark] = [luminance(candidate), background].sort((x, y) => y - x) as [number, number];
    if ((light + 0.05) / (dark + 0.05) >= target) return candidate;
  }
  return colors.text;
}

// Display color of each member: their highest role that has a color.
// showColors is the account's "show role colors" setting; off, every name keeps the text color.
export function memberColors(members: ServerMemberInfo[] | undefined, roles: Role[], showColors: boolean, colors: Palette) {
  if (!showColors) return new Map<string, string>();
  const ranked = roles.filter((r) => r.color).sort((a, b) => b.position - a.position);
  const result = new Map<string, string>();
  for (const member of members ?? []) {
    const color = ranked.find((r) => member.roleIds.includes(r.id))?.color;
    if (color) result.set(member.user.id, readableColor(color, colors));
  }
  return result;
}

// Gradient names and role icons come from the highest role that has one, like the web's memberLooks.
export interface RoleLook {
  gradient: [string, string] | null;
  icon: Pick<Role, 'name' | 'iconUrl' | 'iconEmoji'> | null;
}

export function memberLooks(members: ServerMemberInfo[] | undefined, roles: Role[], showColors: boolean, colors: Palette) {
  const ranked = [...roles].sort((a, b) => b.position - a.position);
  const looks = new Map<string, RoleLook>();
  for (const member of members ?? []) {
    const own = ranked.filter((r) => member.roleIds.includes(r.id));
    const colored = showColors ? own.find((r) => r.color) : undefined;
    const gradient: [string, string] | null = colored?.color && colored.color2 ? [readableColor(colored.color, colors), readableColor(colored.color2, colors)] : null;
    const icon = own.find((r) => r.iconUrl || r.iconEmoji) ?? null;
    if (gradient || icon) looks.set(member.user.id, { gradient, icon });
  }
  return looks;
}

// React Native can't clip text to a gradient, so each character gets its step of the blend.
export function gradientColors(text: string, [from, to]: [string, string]) {
  const chars = [...text];
  return chars.map((char, i) => ({ char, color: mix(from, to, chars.length > 1 ? i / (chars.length - 1) : 0) }));
}

// Downloads an image into the cache and adds it to the phone's gallery. The gallery goes by the
// file extension, so a known content type replaces the one in the name. False: permission denied.
export async function saveToGallery(url: string, name: string, contentType?: string) {
  const { granted } = await requestPermissionsAsync(true, ['photo']);
  if (!granted) return false;
  const subtype = contentType?.startsWith('image/') ? contentType.slice(6).replace('jpeg', 'jpg') : null;
  const base = name.replace(/[^\w.-]+/g, '_').slice(-80) || 'image';
  const safe = subtype ? `${base.replace(/\.\w+$/, '')}.${subtype}` : base;
  const file = await File.downloadFileAsync(url, new File(Paths.cache, `${Date.now()}-${safe}`), { idempotent: true });
  try {
    await Asset.create(file.uri);
  } finally {
    file.delete();
  }
  return true;
}
