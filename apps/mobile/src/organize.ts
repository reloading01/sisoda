import type {
  ExpressionsResponse,
  FavoritesResponse,
  InboxResponse,
  JoinedThread,
  JoinedThreadsResponse,
  Me,
  MeResponse,
  MessageReminder,
  RemindersResponse,
  ScheduledMessage,
  ScheduledMessagesResponse,
  ThreadSummary,
  UserPreferences,
} from '@sisoda/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api, meKey, queryClient } from './api';

// Favorites, reminders, scheduled messages, joined threads, highlights and synced preferences: the
// same endpoints and socket events as the web.

// The web path of a conversation, as pushes and notification taps carry it.
export const pathOf = (location: { serverId: string | null; channelId: string; threadParentId: string | null }) =>
  !location.serverId
    ? `/app/dm/${location.channelId}`
    : location.threadParentId
      ? `/app/servers/${location.serverId}/${location.threadParentId}/threads/${location.channelId}`
      : `/app/servers/${location.serverId}/${location.channelId}`;

const favoritesKey = ['favorites'];
const remindersKey = ['reminders'];
const scheduledKey = ['scheduled-messages'];
export const joinedThreadsKey = ['threads-joined'];
const expressionsKey = ['expressions'];

export function useFavorites() {
  return useQuery({ queryKey: favoritesKey, queryFn: () => api<FavoritesResponse>('/api/favorites'), staleTime: Infinity });
}

export const setFavorites = (favorites: FavoritesResponse) => queryClient.setQueryData(favoritesKey, favorites);

export async function setFavorite(channelId: string, favorite: boolean) {
  await api<void>(`/api/favorites/${channelId}`, { method: favorite ? 'PUT' : 'DELETE' });
}

export async function setDmPinned(channelId: string, pinned: boolean) {
  await api<void>(`/api/dms/${channelId}/pin`, { method: pinned ? 'PUT' : 'DELETE' });
}

export function useReminders() {
  return useQuery({ queryKey: remindersKey, queryFn: async () => (await api<RemindersResponse>('/api/reminders')).reminders });
}

export function upsertReminder(reminder: MessageReminder) {
  queryClient.setQueryData<MessageReminder[]>(remindersKey, (list) =>
    list && [...list.filter((r) => r.id !== reminder.id), reminder].sort((a, b) => a.remindAt.localeCompare(b.remindAt)),
  );
}

export const forgetReminder = (id: string) => queryClient.setQueryData<MessageReminder[]>(remindersKey, (list) => list?.filter((r) => r.id !== id));

export async function createReminder(channelId: string, messageId: string, remindAt: Date) {
  const { reminder } = await api<{ reminder: MessageReminder }>(`/api/channels/${channelId}/messages/${messageId}/reminders`, {
    method: 'POST',
    body: { remindAt: remindAt.toISOString() },
  });
  upsertReminder(reminder);
  return reminder;
}

export async function setReminderDone(id: string, done: boolean) {
  upsertReminder((await api<{ reminder: MessageReminder }>(`/api/reminders/${id}`, { method: 'PATCH', body: { done } })).reminder);
}

export async function deleteReminder(id: string) {
  await api<void>(`/api/reminders/${id}`, { method: 'DELETE' });
  forgetReminder(id);
}

// The web's presets: 30 minutes, 1 and 3 hours, tomorrow at 09:00.
export const reminderPresets = ['30m', '1h', '3h', 'tomorrow'] as const;
export function presetTime(preset: (typeof reminderPresets)[number], now = new Date()) {
  if (preset === 'tomorrow') {
    const at = new Date(now);
    at.setDate(at.getDate() + 1);
    at.setHours(9, 0, 0, 0);
    return at;
  }
  return new Date(now.getTime() + { '30m': 30, '1h': 60, '3h': 180 }[preset] * 60_000);
}

export function useScheduledMessages() {
  return useQuery({
    queryKey: scheduledKey,
    queryFn: async () => (await api<ScheduledMessagesResponse>('/api/scheduled-messages')).messages,
  });
}

export function upsertScheduled(scheduled: ScheduledMessage) {
  queryClient.setQueryData<ScheduledMessage[]>(scheduledKey, (list) =>
    list && [...list.filter((s) => s.id !== scheduled.id), scheduled].sort((a, b) => a.sendAt.localeCompare(b.sendAt)),
  );
}

export const forgetScheduled = (id: string) => queryClient.setQueryData<ScheduledMessage[]>(scheduledKey, (list) => list?.filter((s) => s.id !== id));

export async function scheduleMessage(channelId: string, input: { content: string; replyToId: string | null; sendAt: Date }) {
  const { scheduled } = await api<{ scheduled: ScheduledMessage }>(`/api/channels/${channelId}/scheduled-messages`, {
    method: 'POST',
    body: { content: input.content, replyToId: input.replyToId, sendAt: input.sendAt.toISOString() },
  });
  upsertScheduled(scheduled);
}

export async function editScheduled(id: string, input: { content?: string; sendAt?: Date }) {
  const { scheduled } = await api<{ scheduled: ScheduledMessage }>(`/api/scheduled-messages/${id}`, {
    method: 'PATCH',
    body: { content: input.content, sendAt: input.sendAt?.toISOString() },
  });
  upsertScheduled(scheduled);
}

export async function cancelScheduled(id: string) {
  await api<void>(`/api/scheduled-messages/${id}`, { method: 'DELETE' });
  forgetScheduled(id);
}

export function useHighlights() {
  return useInfiniteQuery({
    queryKey: ['inbox', 'highlights'],
    queryFn: ({ pageParam }) => api<InboxResponse>(`/api/inbox?kind=highlights${pageParam ? `&before=${pageParam}` : ''}`),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => (page.hasMore ? page.items.at(-1)?.message.id : undefined),
  });
}

export function useJoinedThreads() {
  return useQuery({
    queryKey: joinedThreadsKey,
    queryFn: async () => (await api<JoinedThreadsResponse>('/api/threads/joined')).threads,
    staleTime: Infinity,
  });
}

export function upsertJoinedThread(thread: JoinedThread) {
  queryClient.setQueryData<JoinedThread[]>(joinedThreadsKey, (list) => list && [...list.filter((t) => t.id !== thread.id), thread]);
}

// A followed thread's new name or activity; threads the user doesn't follow are left out.
export function updateJoinedThread(thread: ThreadSummary) {
  queryClient.setQueryData<JoinedThread[]>(joinedThreadsKey, (list) => list?.map((t) => (t.id === thread.id ? { ...t, ...thread } : t)));
}

export const forgetJoinedThread = (threadId: string) =>
  queryClient.setQueryData<JoinedThread[]>(joinedThreadsKey, (list) => list?.filter((t) => t.id !== threadId));

export async function setThreadJoined(threadId: string, joined: boolean) {
  await api<void>(`/api/threads/${threadId}/members/@me`, { method: joined ? 'PUT' : 'DELETE' });
  if (!joined) forgetJoinedThread(threadId);
}

// Emoji and stickers of every server the user is in, usable everywhere.
export function useExpressions() {
  return useQuery({
    queryKey: expressionsKey,
    queryFn: async () => (await api<ExpressionsResponse>('/api/users/me/expressions')).servers,
    staleTime: 5 * 60_000,
  });
}

export function applyPreferences(preferences: UserPreferences) {
  queryClient.setQueryData<Me | null>(meKey, (me) => me && { ...me, preferences });
}

export async function updatePreferences(change: Partial<UserPreferences>) {
  applyPreferences((await api<MeResponse>('/api/users/me/preferences', { method: 'PATCH', body: change })).user.preferences);
}
