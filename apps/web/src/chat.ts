import {
  CUSTOM_EMOJI_PATTERN,
  decodeRoleMentions,
  encodeRoleMentions,
  MENTION_PATTERN,
  ROLE_MENTION_PATTERN,
  stripMarkdown,
  TIMESTAMP_PATTERN,
  timestampMs,
  type InteractionModal,
  type Message,
  type MessageResponse,
  type MessagesResponse,
  type PublicUser,
  type Role,
  type TimestampStyle,
} from '@sisoda/shared';
import { useInfiniteQuery, useQuery, type InfiniteData } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { api, ApiError, queryClient, refetchIfInFlight } from './api';
import { formatTimestamp } from './format';
import { cachedRoles } from './servers';
import { noteOwnMessage } from './unread';

// Optimistic copies carry a local state until the API confirms them (matched by nonce). A local
// notice stands for an app's interaction: still thinking, or it never answered.
// localOffline: the send failed only because the network was down, so it goes out again once it is back.
export type ChatMessage = Message & {
  localState?: 'sending' | 'failed';
  localError?: string;
  localOffline?: boolean;
  localNotice?: 'thinking' | 'failed';
};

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

interface Page {
  messages: ChatMessage[];
  hasMore: boolean;
}
type Pages = InfiniteData<Page, string | undefined>;

export const messagesKey = (channelId: string) => ['messages', channelId];
export const pinsKey = (channelId: string) => ['pins', channelId];

export function useMessages(channelId: string) {
  return useInfiniteQuery({
    queryKey: messagesKey(channelId),
    queryFn: ({ pageParam }): Promise<Page> =>
      api<MessagesResponse>(
        `/api/channels/${channelId}/messages${pageParam ? `?before=${encodeURIComponent(pageParam)}` : ''}`,
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => (page.hasMore ? page.messages[0]?.id : undefined),
    // The socket keeps loaded pages current; a reconnect invalidates them.
    staleTime: Infinity,
  });
}

export function usePins(channelId: string, enabled: boolean) {
  return useQuery({
    queryKey: pinsKey(channelId),
    queryFn: async () => (await api<{ messages: Message[] }>(`/api/channels/${channelId}/pins`)).messages,
    enabled,
  });
}

// Pages are newest first; messages inside a page are oldest first.
export function flattenPages(data: { pages: Page[] } | undefined) {
  return data ? [...data.pages].reverse().flatMap((page) => page.messages) : [];
}

function setPages(channelId: string, update: (data: Pages) => Pages) {
  queryClient.setQueryData<Pages>(messagesKey(channelId), (data) => data && update(data));
  refetchIfInFlight(messagesKey(channelId));
}

export function upsertMessage(message: ChatMessage) {
  setPages(message.channelId, (data) => {
    const matches = (m: ChatMessage) =>
      m.id === message.id || (message.nonce !== undefined && m.nonce === message.nonce);
    const exists = data.pages.some((page) => page.messages.some(matches));
    if (!exists) {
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

export function patchMessage(channelId: string, messageId: string, patch: Partial<ChatMessage>) {
  setPages(channelId, (data) => ({
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      messages: page.messages.map((m) => (m.id === messageId ? { ...m, ...patch } : m)),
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
    data
      ? {
          ...data,
          pages: data.pages.map((page) => ({
            ...page,
            messages: page.messages.map((m) => ({
              ...m,
              author: m.author?.id === user.id ? user : m.author,
              replyTo:
                m.replyTo?.author?.id === user.id ? { ...m.replyTo, author: user } : m.replyTo,
            })),
          })),
        }
      : data,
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
// Resolves to the error when sending failed.
export async function deliver(message: ChatMessage): Promise<unknown> {
  patchMessage(message.channelId, message.id, { localState: 'sending', localError: undefined, localOffline: undefined });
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
    return null;
  } catch (err) {
    patchMessage(message.channelId, message.id, {
      localState: 'failed',
      localError: err instanceof Error ? err.message : String(err),
      localOffline: err instanceof ApiError && err.status === 0,
    });
    return err;
  }
}

export function retryOfflineMessages() {
  for (const query of queryClient.getQueryCache().findAll({ queryKey: ['messages'] })) {
    for (const message of flattenPages(query.state.data as Pages | undefined)) {
      if (message.localState === 'failed' && message.localOffline) void deliver(message);
    }
  }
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

// Read aloud with the browser's voices; queue waits for what is already being read.
export function speak(text: string, queue = false) {
  if (!queue) speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = document.documentElement.lang;
  speechSynthesis.speak(utterance);
}

// Mentions as @name, custom emoji as :name: and no markdown syntax, for one-line previews.
export function plainSnippet(text: string, users: Map<string, PublicUser>, unknown: string) {
  return stripMarkdown(text)
    .replace(MENTION_PATTERN, (_match, id: string) => `@${users.get(id)?.username ?? unknown}`)
    .replace(ROLE_MENTION_PATTERN, (_match, id: string) => `@${cachedRoles().get(id)?.name ?? unknown}`)
    .replace(CUSTOM_EMOJI_PATTERN, (_match, _animated: string, name: string) => `:${name}:`)
    .replace(TIMESTAMP_PATTERN, (match, seconds: string, style: TimestampStyle | undefined) => {
      const ms = timestampMs(seconds);
      return ms === null ? match : formatTimestamp(ms, style ?? 'f');
    });
}
