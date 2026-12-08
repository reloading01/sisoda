import {
  displayNameOf,
  DM_PREVIEW_LENGTH,
  type DmChannel,
  type DmLastMessage,
  type FriendActivityResponse,
  type Message,
  type DmChannelResponse,
  type DmChannelsResponse,
  type PresenceInfo,
  type PublicUser,
  type Relationship,
  type RelationshipResponse,
  type RelationshipsResponse,
} from '@sisoda/shared';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';
import { api, queryClient } from './api';
import i18next from './i18n';
import { socket } from './socket';

export const dmsKey = ['dms'];

export function useDms() {
  return useQuery({
    queryKey: dmsKey,
    queryFn: async () => (await api<DmChannelsResponse>('/api/dms')).channels,
  });
}

export function upsertDm(channel: DmChannel) {
  queryClient.setQueryData<DmChannel[]>(dmsKey, (list) => {
    if (!list) return list;
    return list.some((c) => c.id === channel.id) ? list.map((c) => (c.id === channel.id ? channel : c)) : [channel, ...list];
  });
}

export function removeDm(channelId: string) {
  queryClient.setQueryData<DmChannel[]>(dmsKey, (list) => list?.filter((c) => c.id !== channelId));
}

// The list's preview line, built from a message as the API builds it from the row.
const lastMessageOf = (message: Message): DmLastMessage => ({
  id: message.id,
  authorId: message.author?.id ?? null,
  createdAt: message.createdAt,
  content: (message.content || message.forward?.content || message.poll?.question || '').slice(0, DM_PREVIEW_LENGTH),
  kind:
    message.system?.type === 'CALL'
      ? 'call'
      : message.poll
        ? 'poll'
        : message.sticker
          ? 'sticker'
          : message.attachments[0]?.isVoiceMessage
            ? 'voice'
            : message.attachments.length > 0 && !message.content
              ? 'attachment'
              : 'text',
});

// A new message moves the conversation to the top of the list.
export function noteDmMessage(message: Message) {
  queryClient.setQueryData<DmChannel[]>(dmsKey, (list) => {
    const channel = list?.find((c) => c.id === message.channelId);
    if (!list || !channel) return list;
    return [{ ...channel, lastMessageId: message.id, lastMessage: lastMessageOf(message) }, ...list.filter((c) => c !== channel)];
  });
}

export function noteDmMessageEdited(message: Message) {
  queryClient.setQueryData<DmChannel[]>(dmsKey, (list) =>
    list?.map((c) => (c.lastMessage?.id === message.id ? { ...c, lastMessage: lastMessageOf(message) } : c)),
  );
}

// Only the API knows which message is newest once the newest one is gone.
export function noteDmMessageDeleted(messageId: string) {
  if (queryClient.getQueryData<DmChannel[]>(dmsKey)?.some((c) => c.lastMessageId === messageId)) {
    void queryClient.invalidateQueries({ queryKey: dmsKey });
  }
}

export function applySocialUser(user: PublicUser) {
  queryClient.setQueryData<DmChannel[]>(dmsKey, (list) =>
    list?.map((c) => ({ ...c, recipients: c.recipients.map((u) => (u.id === user.id ? user : u)) })),
  );
}

export function otherRecipients(channel: DmChannel, meId: string) {
  return channel.recipients.filter((u) => u.id !== meId);
}

// A friend's private nickname from the viewer's relationship list, else their own name.
function friendName(user: PublicUser) {
  return queryClient.getQueryData<Relationship[]>(relationshipsKey)?.find((r) => r.user.id === user.id)?.nickname ?? displayNameOf(user);
}

export function dmName(channel: DmChannel, meId: string) {
  if (channel.name) return channel.name;
  const others = otherRecipients(channel, meId);
  if (others.length > 0) return others.map(friendName).join(', ');
  return channel.type === 'DM' ? i18next.t('dm.deletedUser') : i18next.t('dm.onlyYou');
}

// Closed conversations: channel id -> its last message id when closed. A newer message brings it back, like the web.
type HiddenDms = Record<string, string | null>;
const hiddenKey = 'sisoda-hidden-dms';
let hidden: HiddenDms = {};
const hiddenListeners = new Set<() => void>();

function writeHidden(next: HiddenDms) {
  hidden = next;
  for (const listener of hiddenListeners) listener();
  AsyncStorage.setItem(hiddenKey, JSON.stringify(next)).catch((err: unknown) => console.error('Saving closed conversations failed', err));
}

AsyncStorage.getItem(hiddenKey).then(
  (saved) => {
    if (!saved) return;
    hidden = JSON.parse(saved) as HiddenDms;
    for (const listener of hiddenListeners) listener();
  },
  (err: unknown) => console.error('Reading closed conversations failed', err),
);

export function hideDm(channel: DmChannel) {
  writeHidden({ ...hidden, [channel.id]: channel.lastMessageId });
}

function unhideDm(channelId: string) {
  if (!(channelId in hidden)) return;
  const { [channelId]: _removed, ...rest } = hidden;
  writeHidden(rest);
}

export function useVisibleDms(channels: DmChannel[] | undefined) {
  const current = useSyncExternalStore(
    (listener) => {
      hiddenListeners.add(listener);
      return () => hiddenListeners.delete(listener);
    },
    () => hidden,
  );
  return channels?.filter((c) => !(c.id in current) || current[c.id] !== c.lastMessageId);
}

export async function renameGroupDm(channelId: string, name: string) {
  upsertDm((await api<DmChannelResponse>(`/api/dms/${channelId}`, { method: 'PATCH', body: { name } })).channel);
}

// Only for a 1:1 conversation whose other side deleted their account.
export async function deleteDm(channelId: string) {
  await api<void>(`/api/dms/${channelId}`, { method: 'DELETE' });
  removeDm(channelId);
}

export async function leaveGroupDm(channelId: string, meId: string) {
  await api<void>(`/api/dms/${channelId}/recipients/${meId}`, { method: 'DELETE' });
  removeDm(channelId);
}

const friendActivityKey = ['friend-activity'];

// Voice events only reach people who may see the channel, so each one is a cue to refetch; one refetch follows a burst.
export function useFriendActivity() {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refetch = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void queryClient.invalidateQueries({ queryKey: friendActivityKey }), 1500);
    };
    const events = ['voice:state', 'relationship:upserted', 'relationship:removed', 'connect'] as const;
    for (const event of events) socket.on(event, refetch);
    return () => {
      clearTimeout(timer);
      for (const event of events) socket.off(event, refetch);
    };
  }, []);
  return useQuery({
    queryKey: friendActivityKey,
    queryFn: async () => (await api<FriendActivityResponse>('/api/friends/activity')).activities,
  });
}

const relationshipsKey = ['relationships'];

export function useRelationships() {
  return useQuery({
    queryKey: relationshipsKey,
    queryFn: async () => (await api<RelationshipsResponse>('/api/relationships')).relationships,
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

export function applyRelationshipPresence(userId: string, presence: PresenceInfo) {
  queryClient.setQueryData<Relationship[]>(relationshipsKey, (list) =>
    list?.map((r) => (r.user.id === userId && r.type === 'FRIEND' ? { ...r, presence } : r)),
  );
}

export async function setFriendNickname(userId: string, nickname: string | null) {
  const { relationship } = await api<RelationshipResponse>(`/api/relationships/${userId}/nickname`, { method: 'PUT', body: { nickname } });
  upsertRelationship(relationship);
}

export async function sendFriendRequest(username: string, note = '') {
  const { relationship } = await api<RelationshipResponse>('/api/relationships', { method: 'POST', body: { username, note } });
  upsertRelationship(relationship);
  return relationship;
}

export async function acceptFriend(userId: string) {
  upsertRelationship((await api<RelationshipResponse>(`/api/relationships/${userId}/accept`, { method: 'PUT' })).relationship);
}

// Removes a friend, cancels our request or declines theirs.
export async function removeFriend(userId: string) {
  await api<void>(`/api/relationships/${userId}`, { method: 'DELETE' });
  removeRelationship(userId);
}

export async function blockUser(userId: string) {
  upsertRelationship((await api<RelationshipResponse>(`/api/blocks/${userId}`, { method: 'PUT' })).relationship);
}

export async function unblockUser(userId: string) {
  await api<void>(`/api/blocks/${userId}`, { method: 'DELETE' });
  removeRelationship(userId);
}

// One person opens (or reuses) their DM; more make a group.
export async function openDm(userIds: string[]) {
  const { channel } = await api<DmChannelResponse>('/api/dms', { method: 'POST', body: { userIds } });
  upsertDm(channel);
  unhideDm(channel.id);
  return channel;
}
