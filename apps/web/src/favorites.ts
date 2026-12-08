import type { FavoritesResponse, JoinedThread, JoinedThreadsResponse, Me, MeResponse, ThreadSummary, updatePreferencesSchema, UserPreferences } from '@sisoda/shared';
import type { z } from 'zod';
import { useQuery } from '@tanstack/react-query';
import { api, meKey, queryClient } from './api';

const favoritesKey = ['favorites'] as const;
const joinedThreadsKey = ['threads-joined'] as const;

export function useFavorites() {
  return useQuery({
    queryKey: favoritesKey,
    queryFn: () => api<FavoritesResponse>('/api/favorites'),
    staleTime: Infinity,
  });
}

export const setFavorites = (favorites: FavoritesResponse) => queryClient.setQueryData(favoritesKey, favorites);

export const useIsFavorite = (channelId: string) => !!useFavorites().data?.channels.some((c) => c.id === channelId);

// The socket's favorites:updated sets the final list; removing shows at once.
export async function setFavorite(channelId: string, favorite: boolean) {
  const previous = queryClient.getQueryData<FavoritesResponse>(favoritesKey);
  // Adding waits for the server's entry, which carries the names.
  if (previous && !favorite) setFavorites({ ...previous, channels: previous.channels.filter((c) => c.id !== channelId) });
  try {
    await api<void>(`/api/favorites/${channelId}`, { method: favorite ? 'PUT' : 'DELETE' });
  } catch (err) {
    if (previous) setFavorites(previous);
    throw err;
  }
}

export async function setDmPinned(channelId: string, pinned: boolean) {
  const previous = queryClient.getQueryData<FavoritesResponse>(favoritesKey);
  if (previous) {
    setFavorites({
      ...previous,
      pinnedDmIds: pinned ? [...previous.pinnedDmIds.filter((id) => id !== channelId), channelId] : previous.pinnedDmIds.filter((id) => id !== channelId),
    });
  }
  try {
    await api<void>(`/api/dms/${channelId}/pin`, { method: pinned ? 'PUT' : 'DELETE' });
  } catch (err) {
    if (previous) setFavorites(previous);
    throw err;
  }
}

export function useJoinedThreads() {
  return useQuery({
    queryKey: joinedThreadsKey,
    queryFn: async () => (await api<JoinedThreadsResponse>('/api/threads/joined')).threads,
    staleTime: Infinity,
  });
}

export function joinedThreadIds() {
  return new Set(queryClient.getQueryData<JoinedThread[]>(joinedThreadsKey)?.map((t) => t.id));
}

export function upsertJoinedThread(thread: JoinedThread) {
  queryClient.setQueryData<JoinedThread[]>(joinedThreadsKey, (list) => list && [...list.filter((t) => t.id !== thread.id), thread]);
}

// A followed thread's new name or activity; threads the user doesn't follow are left out.
export function updateJoinedThread(thread: ThreadSummary) {
  queryClient.setQueryData<JoinedThread[]>(joinedThreadsKey, (list) => list?.map((t) => (t.id === thread.id ? { ...t, ...thread } : t)));
}

export function forgetJoinedThread(threadId: string) {
  queryClient.setQueryData<JoinedThread[]>(joinedThreadsKey, (list) => list?.filter((t) => t.id !== threadId));
}

export async function setThreadJoined(threadId: string, joined: boolean) {
  await api<void>(`/api/threads/${threadId}/members/@me`, { method: joined ? 'PUT' : 'DELETE' });
  if (!joined) forgetJoinedThread(threadId);
}

export function applyPreferences(preferences: UserPreferences) {
  queryClient.setQueryData<Me | null>(meKey, (me) => me && { ...me, preferences });
}

// While saves are in flight, older answers (a response or the socket echo of an earlier save) would
// briefly put back an older choice; only the newest save's answer is applied.
let savesInFlight = 0;
let latestSave = 0;

export async function updatePreferences(change: z.input<typeof updatePreferencesSchema>) {
  const save = ++latestSave;
  savesInFlight += 1;
  try {
    const { user } = await api<MeResponse>('/api/users/me/preferences', { method: 'PATCH', body: change });
    if (save === latestSave) applyPreferences(user.preferences);
  } finally {
    savesInFlight -= 1;
  }
}

// For preferences:updated from the socket (another device or this one's own echo).
export function applyRemotePreferences(preferences: UserPreferences) {
  if (savesInFlight === 0) applyPreferences(preferences);
}

