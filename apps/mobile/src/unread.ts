import {
  effectiveNotification,
  suppressesEveryone,
  suppressesRoles,
  UNREADS_MARK_MAX,
  type Message,
  type NotificationSetting,
  type UnreadResponse,
  type UnreadsResponse,
  type UnreadState,
} from '@sisoda/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { usePathname } from 'expo-router';
import { useEffect, useRef } from 'react';
import { api, queryClient } from './api';
import { myRoleIds, useNotificationSettings } from './servers';

const unreadKey = ['unread'];

export function useUnread() {
  return useQuery({
    queryKey: unreadKey,
    queryFn: async () => (await api<UnreadResponse>('/api/unread')).channels,
    // Kept current by socket events; a reconnect invalidates it.
    staleTime: Infinity,
  });
}

// Message ids are UUIDv7, so string order is time order.
export function isUnread(state: UnreadState | undefined) {
  return !!state?.lastMessageId && state.lastMessageId > (state.lastReadMessageId ?? '');
}

// `serverId` is only used to add a channel we haven't seen yet: null for DMs, undefined to never add.
function updateChannel(channelId: string, serverId: string | null | undefined, update: (state: UnreadState) => UnreadState) {
  queryClient.setQueryData<UnreadState[]>(unreadKey, (states) => {
    if (!states) return states;
    const current = states.find((s) => s.channelId === channelId);
    if (current) return states.map((s) => (s === current ? update(s) : s));
    if (serverId === undefined) return states;
    const fresh: UnreadState = { serverId, channelId, categoryId: null, parentId: null, lastMessageId: null, lastReadMessageId: null, mentionCount: 0 };
    return [...states, update(fresh)];
  });
}

// @everyone/@here and role mentions count unless the user suppressed them for the server (same key as servers.ts).
function mentionsUser(message: Message, userId: string, serverId: string | null) {
  const settings = queryClient.getQueryData<NotificationSetting[]>(['notification-settings']);
  return (
    message.mentionIds.includes(userId) ||
    (message.everyoneMention !== null && !suppressesEveryone(settings, serverId)) ||
    (!!serverId && !suppressesRoles(settings, serverId) && !!myRoleIds(serverId, userId)?.some((id) => message.mentionRoleIds.includes(id)))
  );
}

// In DMs every message counts like a mention.
export function noteMessage(serverId: string | null, message: Message, meId: string) {
  const own = message.author?.id === meId;
  const counts = serverId === null || mentionsUser(message, meId, serverId);
  // Without the server's members the viewer's roles are unknown; the API counts the role mention.
  if (serverId && message.mentionRoleIds.length > 0 && !myRoleIds(serverId, meId)) void queryClient.invalidateQueries({ queryKey: unreadKey });
  updateChannel(message.channelId, serverId, (state) => ({
    ...state,
    lastMessageId: message.id,
    lastReadMessageId: own ? message.id : state.lastReadMessageId,
    mentionCount: own ? 0 : state.mentionCount + (counts ? 1 : 0),
  }));
}

export function noteOwnMessage(channelId: string, messageId: string) {
  updateChannel(channelId, undefined, (state) => ({ ...state, lastMessageId: messageId, lastReadMessageId: messageId, mentionCount: 0 }));
}

// The newest message is gone; only the server knows which one is newest now.
export function noteDeleted(channelId: string, messageId: string) {
  const state = queryClient.getQueryData<UnreadState[]>(unreadKey)?.find((s) => s.channelId === channelId);
  if (state?.lastMessageId === messageId) void queryClient.invalidateQueries({ queryKey: unreadKey });
}

export function noteRead(channelId: string, messageId: string | null) {
  const current = queryClient.getQueryData<UnreadState[]>(unreadKey)?.find((s) => s.channelId === channelId)?.lastReadMessageId;
  // Marked unread on another device: only the server can count the mentions after the earlier marker.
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

export function useUnreads() {
  return useInfiniteQuery({
    queryKey: unreadsKey,
    queryFn: ({ pageParam }) => api<UnreadsResponse>(`/api/unreads${pageParam ? `?before=${pageParam}` : ''}`),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => (page.hasMore ? page.groups.at(-1)?.channels[0]?.lastMessageId : undefined),
    // The badge mounts this; only a change in which channels are unread refetches it (useUnreadsCount).
    staleTime: Infinity,
  });
}

// The screen's data is a snapshot; read markers that moved since (here, on another device, by
// opening the channel) hide what they cover without a refetch.
export function readUpTo(states: UnreadState[] | undefined, channelId: string, messageId: string) {
  const read = states?.find((s) => s.channelId === channelId)?.lastReadMessageId;
  return !!read && read >= messageId;
}

// The entry's badge. A channel newly unread (or read elsewhere) refetches it, except while the
// screen is open, whose content must not move under the reader.
export function useUnreadsCount() {
  const onScreen = usePathname() === '/unreads';
  const query = useUnreads();
  const states = useUnread().data;
  const settings = useNotificationSettings().data;
  const signature = states
    ?.filter((s) => {
      const badge = channelBadge(s, settings);
      return badge.unread || badge.mentions > 0;
    })
    .map((s) => s.channelId)
    .sort()
    .join();
  const seen = useRef(signature);
  useEffect(() => {
    if (seen.current === signature || onScreen) return;
    // A burst of messages across channels refetches once.
    const timer = setTimeout(() => {
      seen.current = signature;
      void queryClient.invalidateQueries({ queryKey: unreadsKey });
    }, 2000);
    return () => clearTimeout(timer);
  }, [signature, onScreen]);
  return query.data?.pages[0]?.all.filter((c) => !readUpTo(states, c.channelId, c.lastMessageId)).length ?? 0;
}

// Several channels at once (the unreads screen), each as markRead moves one.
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

// `previousId` is the message before `messageId` (null for the first): the marker moves there at once,
// and the refetch brings the mention count the server works out.
export async function markUnread(channelId: string, messageId: string, previousId: string | null) {
  heldUnread.add(channelId);
  updateChannel(channelId, undefined, (state) => ({ ...state, lastReadMessageId: previousId }));
  try {
    await api<void>(`/api/channels/${channelId}/unread`, { method: 'POST', body: { messageId } });
  } catch (err) {
    heldUnread.delete(channelId);
    throw err;
  } finally {
    void queryClient.invalidateQueries({ queryKey: unreadKey });
  }
}

// What a channel shows: muted channels get no unread dot, a "nothing" level no mention count either.
export function channelBadge(state: UnreadState | undefined, settings: NotificationSetting[] | undefined) {
  if (!state) return { unread: false, mentions: 0, muted: false };
  const notify = effectiveNotification(settings, state.serverId, state.channelId, state.parentId, state.categoryId);
  return {
    unread: !notify.muted && isUnread(state),
    mentions: notify.level === 'NONE' ? 0 : state.mentionCount,
    muted: notify.muted,
  };
}

// Unread dot and mention count for a server; serverId null covers all DMs.
export function scopeUnread(states: UnreadState[] | undefined, serverId: string | null, settings?: NotificationSetting[]) {
  let unread = false;
  let mentions = 0;
  for (const state of states ?? []) {
    if (state.serverId !== serverId) continue;
    const badge = channelBadge(state, settings);
    unread ||= badge.unread;
    mentions += badge.mentions;
  }
  return { unread, mentions };
}
