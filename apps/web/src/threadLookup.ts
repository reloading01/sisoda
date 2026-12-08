import { isForumType, isTextChannelType } from '@sisoda/shared';
import type { Channel, ServerDetail, ThreadSummary, UnreadState } from '@sisoda/shared';
import { useQueries } from '@tanstack/react-query';
import { useMemo, useSyncExternalStore } from 'react';
import { api, queryClient } from './api';

// Same key and data as the thread lists in pages/threads.tsx, so both share one cache.
export const threadListQuery = (channelId: string) => ({
  queryKey: ['threads', channelId],
  queryFn: async () => (await api<{ threads: ThreadSummary[] }>(`/api/channels/${channelId}/threads`)).threads,
});

// Forum posts and board cards' discussions are threads too.
const hasThreads = (channel: Channel) => isTextChannelType(channel.type) || isForumType(channel.type) || channel.type === 'BOARD';

export function cachedThreads() {
  return queryClient
    .getQueriesData<ThreadSummary[]>({ queryKey: ['threads'] })
    .flatMap(([, threads]) => threads ?? []);
}

const cachedThread = (threadId: string) => cachedThreads().find((t) => t.id === threadId);

// A thread of this server; loads the server's thread lists when it isn't cached yet.
export async function findThread(server: ServerDetail, threadId: string) {
  const cached = cachedThread(threadId);
  if (cached) return cached;
  await Promise.all(
    server.channels.filter(hasThreads).map((c) => queryClient.fetchQuery(threadListQuery(c.id))),
  );
  return cachedThread(threadId);
}

let version = 0;
queryClient.getQueryCache().subscribe((event) => {
  if (event.query.queryKey[0] === 'threads' && event.type === 'updated') version += 1;
});

// threadId -> parent channel id for every thread list in the cache; re-renders as lists change.
export function useThreadParents() {
  const snapshot = useSyncExternalStore(
    (listener) => queryClient.getQueryCache().subscribe(listener),
    () => version,
  );
  return useMemo(() => new Map(cachedThreads().map((t) => [t.id, t.parentId])), [snapshot]);
}

// threadId -> parent for the server's unread states. Unread states name their parent; the
// server's thread lists are loaded only while one doesn't (a thread first seen over the socket).
export function useLoadThreadsFor(server: ServerDetail | undefined, states: UnreadState[]) {
  const cached = useThreadParents();
  const parents = useMemo(() => {
    const merged = new Map(cached);
    for (const s of states) if (s.parentId) merged.set(s.channelId, s.parentId);
    return merged;
  }, [cached, states]);
  const unknown =
    !!server && states.some((s) => !parents.has(s.channelId) && !server.channels.some((c) => c.id === s.channelId));
  useQueries({
    queries: (unknown && server ? server.channels.filter(hasThreads) : []).map((c) => threadListQuery(c.id)),
  });
  return parents;
}
