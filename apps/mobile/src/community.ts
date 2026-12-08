import type {
  ForwardResponse,
  InboxResponse,
  MessageResponse,
  MessagesResponse,
  PollView,
  SavedIdsResponse,
  SavedResponse,
  SearchHas,
  SearchResponse,
  ServerEmoji,
  ServerEventView,
  ServerSticker,
  ThreadSummary,
} from '@sisoda/shared';
import { searchKlipy, shareKlipy, type GifResult } from '@sisoda/shared';
import { useInfiniteQuery, useQueries, useQuery } from '@tanstack/react-query';
import { api, queryClient, useMe } from './api';
import i18next from './i18n';
import { patchMessage, upsertMessage } from './chat';

export function useEmojis(serverId: string | null) {
  return useQuery({
    queryKey: ['emojis', serverId ?? ''],
    queryFn: async () => (await api<{ emojis: ServerEmoji[] }>(`/api/servers/${serverId}/emojis`)).emojis,
    enabled: serverId !== null,
    staleTime: 5 * 60_000,
  });
}

// Same key as the web; stickers:updated keeps it current.
export const stickersKey = (serverId: string) => ['stickers', serverId];

export function useStickerLists(serverIds: string[]) {
  return useQueries({
    queries: serverIds.map((id) => ({
      queryKey: stickersKey(id),
      queryFn: async () => (await api<{ stickers: ServerSticker[] }>(`/api/servers/${id}/stickers`)).stickers,
      staleTime: 60_000,
    })),
  });
}

// Announcement channels: sends the message to the channels that follow this one.
export async function publishMessage(channelId: string, messageId: string) {
  upsertMessage((await api<MessageResponse>(`/api/channels/${channelId}/messages/${messageId}/crosspost`, { method: 'POST' })).message);
}

export function usePins(channelId: string) {
  return useQuery({
    queryKey: ['pins', channelId],
    queryFn: async () => (await api<MessagesResponse>(`/api/channels/${channelId}/pins`)).messages,
  });
}

export async function setPinned(channelId: string, messageId: string, pinned: boolean) {
  await api<void>(`/api/channels/${channelId}/messages/${messageId}/pin`, { method: pinned ? 'PUT' : 'DELETE' });
  patchMessage(channelId, messageId, { pinnedAt: pinned ? new Date().toISOString() : null });
  void queryClient.invalidateQueries({ queryKey: ['pins', channelId] });
}

const savedIdsKey = ['saved-ids'];

export function useSavedIds() {
  return useQuery({
    queryKey: savedIdsKey,
    queryFn: async () => new Set((await api<SavedIdsResponse>('/api/saved/ids')).messageIds),
  });
}

export function noteSaved(messageId: string, saved: boolean) {
  queryClient.setQueryData<Set<string>>(savedIdsKey, (ids) => {
    if (!ids) return ids;
    const next = new Set(ids);
    if (saved) next.add(messageId);
    else next.delete(messageId);
    return next;
  });
  void queryClient.invalidateQueries({ queryKey: ['saved'] });
}

export async function setSaved(messageId: string, saved: boolean) {
  await api<void>(`/api/saved/${messageId}`, { method: saved ? 'PUT' : 'DELETE' });
  noteSaved(messageId, saved);
}

export function useSaved() {
  return useInfiniteQuery({
    queryKey: ['saved'],
    queryFn: ({ pageParam }) => api<SavedResponse>(`/api/saved${pageParam ? `?before=${pageParam}` : ''}`),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => (page.hasMore ? page.items.at(-1)?.message.id : undefined),
  });
}

export function useInbox() {
  return useInfiniteQuery({
    queryKey: ['inbox'],
    queryFn: ({ pageParam }) => api<InboxResponse>(`/api/inbox${pageParam ? `?before=${pageParam}` : ''}`),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => (page.hasMore ? page.items.at(-1)?.message.id : undefined),
  });
}

export async function markInboxRead(messageIds?: string[]) {
  await api<void>('/api/inbox/read', { method: 'POST', body: messageIds ? { messageIds } : {} });
  void queryClient.invalidateQueries({ queryKey: ['inbox'] });
}

export const threadsQuery = (channelId: string) => ({
  queryKey: ['threads', channelId],
  queryFn: async () => (await api<{ threads: ThreadSummary[] }>(`/api/channels/${channelId}/threads`)).threads,
});

export function useThreads(channelId: string | null) {
  return useQuery({ ...threadsQuery(channelId ?? ''), enabled: channelId !== null });
}

export function upsertThread(thread: ThreadSummary) {
  queryClient.setQueryData<ThreadSummary[]>(['threads', thread.parentId], (list) =>
    list && [thread, ...list.filter((t) => t.id !== thread.id)],
  );
}

export function removeThread(parentId: string, threadId: string) {
  queryClient.setQueryData<ThreadSummary[]>(['threads', parentId], (list) => list?.filter((t) => t.id !== threadId));
}

export async function createThread(channelId: string, name: string, messageId?: string) {
  const path = messageId ? `/api/channels/${channelId}/messages/${messageId}/threads` : `/api/channels/${channelId}/threads`;
  const { thread } = await api<{ thread: ThreadSummary }>(path, { method: 'POST', body: { name } });
  upsertThread(thread);
  return thread;
}

export async function votePoll(channelId: string, messageId: string, pollId: string, optionIds: string[]) {
  const { poll } = await api<{ poll: PollView }>(`/api/polls/${pollId}/votes`, { method: 'POST', body: { optionIds } });
  patchMessage(channelId, messageId, { poll });
}

export async function createPoll(channelId: string, input: { question: string; options: string[]; slots?: string[] | undefined; multiple: boolean; durationHours: number | null }) {
  upsertMessage((await api<MessageResponse>(`/api/channels/${channelId}/polls`, { method: 'POST', body: input })).message);
}

// A scheduling poll's chosen time becomes a server event; the poll then links to it.
export async function createPollEvent(channelId: string, messageId: string, pollId: string, optionId: string) {
  const { event } = await api<{ event: ServerEventView }>(`/api/polls/${pollId}/event`, { method: 'POST', body: { optionId } });
  patchMessage(channelId, messageId, (m) => ({ poll: m.poll && { ...m.poll, eventId: event.id } }));
  return event;
}

export async function forwardMessage(channelId: string, messageId: string, channelIds: string[], comment: string) {
  return (
    await api<ForwardResponse>(`/api/channels/${channelId}/messages/${messageId}/forward`, {
      method: 'POST',
      body: { channelIds, ...(comment.trim() && { comment }) },
    })
  ).messages;
}

// Null until the API hands out a KLIPY key; the GIF button stays hidden without one.
function useGifKey() {
  return (
    useQuery({
      queryKey: ['gif-config'],
      queryFn: async () => (await api<{ appKey: string | null }>('/api/gifs/config')).appKey,
      staleTime: Infinity,
    }).data ?? null
  );
}

export const useGifsEnabled = () => useGifKey() !== null;

// The app calls KLIPY itself, as KLIPY's terms require.
export function useGifSearch(query: string) {
  const appKey = useGifKey();
  const meId = useMe().data?.id ?? '';
  const locale = i18next.language.startsWith('en') ? 'en' : 'tr';
  return useQuery({
    queryKey: ['gifs', query, locale],
    queryFn: () => searchKlipy(appKey!, { q: query, page: 1, customerId: meId, locale }),
    enabled: appKey !== null,
    staleTime: 60_000,
  });
}

// A sent GIF is a message carrying the KLIPY media URL.
export function useSendGif() {
  const appKey = useGifKey();
  const meId = useMe().data?.id ?? '';
  return async (channelId: string, gif: GifResult, query: string) => {
    const { message } = await api<MessageResponse>(`/api/channels/${channelId}/messages`, {
      method: 'POST',
      body: { content: gif.url },
    });
    upsertMessage(message);
    shareKlipy(appKey!, gif.slug, meId, query);
  };
}

export interface SearchFilters {
  q: string;
  channelId?: string;
  authorId?: string;
  mentionsId?: string | undefined;
  pinned?: boolean;
  has: SearchHas[];
  // ISO times: messages from `since` on and before `until`.
  since?: string | undefined;
  until?: string | undefined;
}

export function useSearch(scope: { serverId: string } | { dmId: string }, filters: SearchFilters, enabled: boolean) {
  const params = new URLSearchParams();
  if (filters.q.trim()) params.set('q', filters.q.trim());
  if (filters.channelId) params.set('channelId', filters.channelId);
  if (filters.authorId) params.set('authorId', filters.authorId);
  if (filters.mentionsId) params.set('mentionsId', filters.mentionsId);
  if (filters.pinned) params.set('pinned', 'true');
  if (filters.has.length) params.set('has', filters.has.join(','));
  if (filters.since) params.set('since', filters.since);
  if (filters.until) params.set('until', filters.until);
  const base = 'serverId' in scope ? `/api/servers/${scope.serverId}/search` : `/api/dms/${scope.dmId}/search`;
  return useInfiniteQuery({
    queryKey: ['search', base, params.toString()],
    queryFn: ({ pageParam }) => {
      const page = new URLSearchParams(params);
      if (pageParam) page.set('before', pageParam);
      return api<SearchResponse>(`${base}?${page.toString()}`);
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => (page.hasMore ? page.messages.at(-1)?.id : undefined),
    enabled,
  });
}
