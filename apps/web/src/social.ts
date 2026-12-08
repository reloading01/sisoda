import type {
  DmChannel,
  DmChannelResponse,
  DmChannelsResponse,
  PresenceInfo,
  PublicUser,
  Relationship,
  RelationshipsResponse,
} from '@sisoda/shared';
import { displayNameOf } from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import i18next from 'i18next';
import { useSyncExternalStore } from 'react';
import { useNavigate } from 'react-router';
import { api, queryClient } from './api';

const relationshipsKey = ['relationships'];
export const dmsKey = ['dms'];

export function useRelationships() {
  return useQuery({
    queryKey: relationshipsKey,
    queryFn: async () => (await api<RelationshipsResponse>('/api/relationships')).relationships,
  });
}

export function useDms(enabled = true) {
  return useQuery({
    queryKey: dmsKey,
    queryFn: async () => (await api<DmChannelsResponse>('/api/dms')).channels,
    enabled,
  });
}

export function upsertRelationship(relationship: Relationship) {
  queryClient.setQueryData<Relationship[]>(relationshipsKey, (list) =>
    list && [relationship, ...list.filter((r) => r.user.id !== relationship.user.id)],
  );
}

export function removeRelationship(userId: string) {
  queryClient.setQueryData<Relationship[]>(relationshipsKey, (list) => list?.filter((r) => r.user.id !== userId));
}

export function upsertDm(channel: DmChannel) {
  queryClient.setQueryData<DmChannel[]>(dmsKey, (list) => {
    if (!list) return list;
    const existing = list.some((c) => c.id === channel.id);
    return existing ? list.map((c) => (c.id === channel.id ? channel : c)) : [channel, ...list];
  });
}

export function removeDm(channelId: string) {
  queryClient.setQueryData<DmChannel[]>(dmsKey, (list) => list?.filter((c) => c.id !== channelId));
}

// A new message moves the conversation to the top of the list.
export function noteDmMessage(channelId: string, messageId: string) {
  queryClient.setQueryData<DmChannel[]>(dmsKey, (list) => {
    const channel = list?.find((c) => c.id === channelId);
    if (!list || !channel) return list;
    return [{ ...channel, lastMessageId: messageId }, ...list.filter((c) => c !== channel)];
  });
}

export function applyRelationshipPresence(userId: string, presence: PresenceInfo) {
  queryClient.setQueryData<Relationship[]>(relationshipsKey, (list) =>
    list?.map((r) => (r.user.id === userId && r.presence ? { ...r, presence } : r)),
  );
}

export function applySocialUser(user: PublicUser) {
  queryClient.setQueryData<Relationship[]>(relationshipsKey, (list) =>
    list?.map((r) => (r.user.id === user.id ? { ...r, user } : r)),
  );
  queryClient.setQueryData<DmChannel[]>(dmsKey, (list) =>
    list?.map((c) => ({ ...c, recipients: c.recipients.map((u) => (u.id === user.id ? user : u)) })),
  );
}

export function otherRecipients(channel: DmChannel, meId: string) {
  return channel.recipients.filter((u) => u.id !== meId);
}

// A friend's private nickname from the viewer's relationship list, else their own name.
export function friendName(user: Pick<PublicUser, 'id' | 'username' | 'displayName'>) {
  const nickname = queryClient.getQueryData<Relationship[]>(relationshipsKey)?.find((r) => r.user.id === user.id)?.nickname;
  return nickname ?? displayNameOf(user);
}

export function dmName(channel: DmChannel, meId: string) {
  if (channel.name) return channel.name;
  const others = otherRecipients(channel, meId);
  if (others.length > 0) return others.map(friendName).join(', ');
  return channel.type === 'DM' ? i18next.t('dm.deletedUser') : i18next.t('dm.onlyYou');
}

// 1:1 DMs can't be left, so "close" hides them locally until a newer message arrives.
const hiddenKey = 'sisoda-hidden-dms';
const hiddenListeners = new Set<() => void>();
let hiddenSnapshot = localStorage.getItem(hiddenKey) ?? '{}';

type HiddenDms = Record<string, string | null>;

function parseHidden(snapshot: string): HiddenDms {
  try {
    return JSON.parse(snapshot) as HiddenDms;
  } catch (err) {
    console.error('Ignoring unreadable hidden-DM state', err);
    return {};
  }
}

function hiddenChanged() {
  for (const listener of hiddenListeners) listener();
}

window.addEventListener('storage', (e) => {
  if (e.key !== hiddenKey) return;
  hiddenSnapshot = e.newValue ?? '{}';
  hiddenChanged();
});

function writeHidden(hidden: HiddenDms) {
  hiddenSnapshot = JSON.stringify(hidden);
  localStorage.setItem(hiddenKey, hiddenSnapshot);
  hiddenChanged();
}

export function hideDm(channel: DmChannel) {
  writeHidden({ ...parseHidden(hiddenSnapshot), [channel.id]: channel.lastMessageId });
}

export function unhideDm(channelId: string) {
  const { [channelId]: _removed, ...rest } = parseHidden(hiddenSnapshot);
  writeHidden(rest);
}

export function useVisibleDms(channels: DmChannel[] | undefined) {
  const snapshot = useSyncExternalStore(
    (listener) => {
      hiddenListeners.add(listener);
      return () => hiddenListeners.delete(listener);
    },
    () => hiddenSnapshot,
  );
  const hidden = parseHidden(snapshot);
  return channels?.filter((c) => !(c.id in hidden) || hidden[c.id] !== c.lastMessageId);
}

// A 1:1 DM whose other person deleted their account.
export function isOrphanDm(channel: DmChannel, meId: string) {
  return channel.type === 'DM' && otherRecipients(channel, meId).length === 0;
}

// Opens (or reuses) the 1:1 conversation with a friend and navigates to it.
export function useOpenDm() {
  const navigate = useNavigate();
  return useMutation({
    mutationFn: (userIds: string[]) => api<DmChannelResponse>('/api/dms', { method: 'POST', body: { userIds } }),
    onSuccess: ({ channel }) => {
      upsertDm(channel);
      unhideDm(channel.id);
      navigate(`/app/dm/${channel.id}`);
    },
  });
}

export function useRelationshipActions() {
  const accept = useMutation({
    mutationFn: (userId: string) =>
      api<{ relationship: Relationship }>(`/api/relationships/${userId}/accept`, { method: 'PUT' }),
    onSuccess: ({ relationship }) => upsertRelationship(relationship),
  });
  const remove = useMutation({
    mutationFn: (userId: string) => api<void>(`/api/relationships/${userId}`, { method: 'DELETE' }),
    onSuccess: (_data, userId) => removeRelationship(userId),
  });
  const block = useMutation({
    mutationFn: (userId: string) => api<{ relationship: Relationship }>(`/api/blocks/${userId}`, { method: 'PUT' }),
    onSuccess: ({ relationship }) => upsertRelationship(relationship),
  });
  const unblock = useMutation({
    mutationFn: (userId: string) => api<void>(`/api/blocks/${userId}`, { method: 'DELETE' }),
    onSuccess: (_data, userId) => removeRelationship(userId),
  });
  const request = useMutation({
    mutationFn: (input: string | { username: string; note: string }) =>
      api<{ relationship: Relationship }>('/api/relationships', { method: 'POST', body: typeof input === 'string' ? { username: input } : input }),
    onSuccess: ({ relationship }) => upsertRelationship(relationship),
  });
  return { accept, remove, block, unblock, request };
}
