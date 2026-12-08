import {
  effectiveNotification,
  suppressesEveryone,
  suppressesRoles,
  UNREADS_MARK_MAX,
  type Message,
  type ServerSummary,
  type UnreadResponse,
  type UnreadsResponse,
  type UnreadState,
} from '@sisoda/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useMatch } from 'react-router';
import { api, queryClient } from './api';
import { useEffect, useMemo, useRef } from 'react';
import { currentNotificationSettings, useNotificationSettings } from './notifications';
import { myRoleIds, useServers } from './servers';
import { useThreadParents } from './threadLookup';

export const unreadKey = ['unread'];

export function useUnread() {
  return useQuery({
    queryKey: unreadKey,
    queryFn: async () => (await api<UnreadResponse>('/api/unread')).channels,
    // Kept current by socket events; a reconnect invalidates it.
    staleTime: Infinity,
  });
}

// Unread states as the badges show them: muted channels only keep their mentions (DMs not even
// those), and level NONE drops the mention count. Threads follow their parent's settings.
export function useEffectiveUnread() {
  const states = useUnread().data;
  const settings = useNotificationSettings().data;
  const parents = useThreadParents();
  const servers = useServers().data;
  return useMemo(
    () =>
      states?.map((state) => {
        const { level, muted } = effectiveNotification(
          settings,
          state.serverId,
          state.channelId,
          state.parentId ?? parents.get(state.channelId),
          state.categoryId,
          undefined,
          serverDefault(servers, state.serverId),
        );
        const silent = level === 'NONE' || (muted && state.serverId === null);
        if (!muted && !silent) return state;
        return {
          ...state,
          lastMessageId: muted ? state.lastReadMessageId : state.lastMessageId,
          mentionCount: silent ? 0 : state.mentionCount,
        };
      }),
    [states, settings, parents, servers],
  );
}

const serverDefault = (servers: ServerSummary[] | undefined, serverId: string | null) =>
  servers?.find((s) => s.id === serverId)?.defaultNotificationLevel;

// One channel's or thread's unread state as badges show it.
export function useChannelUnread(channelId: string) {
  return useEffectiveUnread()?.find((s) => s.channelId === channelId);
}

// Per channel row: its own state merged with its threads' (unread if any is, mentions summed).
export function rollUpThreads(states: UnreadState[] | undefined, parents: Map<string, string>) {
  const rows = new Map<string, UnreadState>();
  for (const state of states ?? []) {
    const rowId = parents.get(state.channelId) ?? state.channelId;
    const row = rows.get(rowId);
    if (!row) {
      rows.set(rowId, { ...state, channelId: rowId });
      continue;
    }
    rows.set(rowId, {
      ...row,
      ...(isUnread(state) && !isUnread(row)
        ? { lastMessageId: state.lastMessageId, lastReadMessageId: state.lastReadMessageId }
        : {}),
      mentionCount: row.mentionCount + state.mentionCount,
    });
  }
  return rows;
}

// Message ids are UUIDv7, so string order is time order. The read marker can point past the newest
// message when the message it marked was deleted.
export function isUnread(state: UnreadState | undefined) {
  return !!state?.lastMessageId && state.lastMessageId > (state.lastReadMessageId ?? '');
}

// `serverId` is only used to add a channel we haven't seen yet: null for DMs, undefined to never add.
function updateChannel(
  channelId: string,
  serverId: string | null | undefined,
  update: (state: UnreadState) => UnreadState,
) {
  queryClient.setQueryData<UnreadState[]>(unreadKey, (states) => {
    if (!states) return states;
    const current = states.find((s) => s.channelId === channelId);
    if (current) return states.map((s) => (s === current ? update(s) : s));
    if (serverId === undefined) return states;
    const fresh: UnreadState = { serverId, channelId, categoryId: null, parentId: null, lastMessageId: null, lastReadMessageId: null, mentionCount: 0 };
    return [...states, update(fresh)];
  });
}

// @everyone/@here and role mentions count unless the user suppressed them for the server.
export const mentionsUser = (message: Message, userId: string, serverId: string | null) =>
  message.mentionIds.includes(userId) ||
  (message.everyoneMention !== null && !suppressesEveryone(currentNotificationSettings(), serverId)) ||
  (!!serverId &&
    !suppressesRoles(currentNotificationSettings(), serverId) &&
    !!myRoleIds(serverId, userId)?.some((id) => message.mentionRoleIds.includes(id)));

// In DMs every message counts like a mention.
export function noteMessage(serverId: string | null, message: Message, meId: string) {
  const own = message.author?.id === meId;
  const counts = serverId === null || mentionsUser(message, meId, serverId);
  updateChannel(message.channelId, serverId, (state) => ({
    ...state,
    lastMessageId: message.id,
    lastReadMessageId: own ? message.id : state.lastReadMessageId,
    mentionCount: own ? 0 : state.mentionCount + (counts ? 1 : 0),
  }));
}

// The sender has read everything up to their own message.
export function noteOwnMessage(channelId: string, messageId: string) {
  updateChannel(channelId, undefined, (state) => ({
    ...state,
    lastMessageId: messageId,
    lastReadMessageId: messageId,
    mentionCount: 0,
  }));
}

// The newest message is gone; only the server knows which one is newest now.
export function noteDeleted(channelId: string, messageId: string) {
  const state = queryClient.getQueryData<UnreadState[]>(unreadKey)?.find((s) => s.channelId === channelId);
  if (state?.lastMessageId === messageId) void queryClient.invalidateQueries({ queryKey: unreadKey });
}

export function noteRead(channelId: string, messageId: string | null) {
  const current = queryClient.getQueryData<UnreadState[]>(unreadKey)?.find((s) => s.channelId === channelId)?.lastReadMessageId;
  // Marked unread (in another tab): only the server can count the mentions after the earlier marker.
  if (messageId === null || (current && messageId < current)) return void queryClient.invalidateQueries({ queryKey: unreadKey });
  updateChannel(channelId, undefined, (state) => ({
    ...state,
    lastReadMessageId: messageId,
    mentionCount: state.lastMessageId === messageId ? 0 : state.mentionCount,
  }));
}

export async function markRead(channelId: string, messageId: string) {
  noteRead(channelId, messageId);
  try {
    await api<void>(`/api/channels/${channelId}/read`, { method: 'POST', body: { messageId } });
  } catch (err) {
    console.error('Marking the channel read failed', err);
    void queryClient.invalidateQueries({ queryKey: unreadKey });
  }
}

const unreadsKey = ['unreads'];

export const unreadsQuery = {
  queryKey: unreadsKey,
  queryFn: ({ pageParam }: { pageParam: string | undefined }) =>
    api<UnreadsResponse>(`/api/unreads${pageParam ? `?before=${pageParam}` : ''}`),
  initialPageParam: undefined as string | undefined,
  getNextPageParam: (page: UnreadsResponse) => (page.hasMore ? page.groups.at(-1)?.channels[0]?.lastMessageId : undefined),
  // Every header mounts this; only a change in which channels are unread refetches it (useUnreadsCount).
  staleTime: Infinity,
  refetchOnWindowFocus: false,
};

// The page's data is a snapshot; read markers that moved since (here, in another tab, by opening the
// channel) hide what they cover without a refetch.
export const readUpTo = (states: UnreadState[] | undefined, channelId: string, messageId: string) => {
  const read = states?.find((s) => s.channelId === channelId)?.lastReadMessageId;
  return !!read && read >= messageId;
};

// The header button's count. A channel newly unread (or read elsewhere) refetches it, except on the
// page itself, whose content must not move under the reader.
export function useUnreadsCount() {
  const onPage = !!useMatch('/app/unreads');
  const query = useInfiniteQuery(unreadsQuery);
  const states = useUnread().data;
  const signature = useEffectiveUnread()
    ?.filter((s) => isUnread(s) || s.mentionCount > 0)
    .map((s) => s.channelId)
    .sort()
    .join();
  const seen = useRef(signature);
  useEffect(() => {
    if (seen.current === signature || onPage) return;
    // A burst of messages across channels refetches once.
    const timer = setTimeout(() => {
      seen.current = signature;
      void queryClient.invalidateQueries({ queryKey: unreadsKey });
    }, 2000);
    return () => clearTimeout(timer);
  }, [signature, onPage]);
  return query.data?.pages[0]?.all.filter((c) => !readUpTo(states, c.channelId, c.lastMessageId)).length ?? 0;
}

// Several channels at once (the Okunmamışlar page), each as markRead moves one.
export async function markChannelsRead(channels: { channelId: string; messageId: string }[]) {
  for (const { channelId, messageId } of channels) noteRead(channelId, messageId);
  try {
    for (let i = 0; i < channels.length; i += UNREADS_MARK_MAX) {
      await api<void>('/api/unreads/read', { method: 'POST', body: { channels: channels.slice(i, i + UNREADS_MARK_MAX) } });
    }
  } catch (err) {
    void queryClient.invalidateQueries({ queryKey: unreadKey });
    throw err;
  }
}

// A channel marked unread by hand stays unread while it is open; leaving it ends the hold.
const heldUnread = new Set<string>();
export const isHeldUnread = (channelId: string) => heldUnread.has(channelId);
export const releaseUnread = (channelId: string) => heldUnread.delete(channelId);

export async function markUnread(channelId: string, messageId: string) {
  heldUnread.add(channelId);
  try {
    await api<void>(`/api/channels/${channelId}/unread`, { method: 'POST', body: { messageId } });
  } catch (err) {
    heldUnread.delete(channelId);
    throw err;
  } finally {
    void queryClient.invalidateQueries({ queryKey: unreadKey });
  }
}

// serverId null aggregates all DMs.
export function serverUnread(states: UnreadState[] | undefined, serverId: string | null) {
  let unread = false;
  let mentions = 0;
  for (const state of states ?? []) {
    if (state.serverId !== serverId) continue;
    unread ||= isUnread(state);
    mentions += state.mentionCount;
  }
  return { unread, mentions };
}
