import type { MessageLocation } from '@sisoda/shared';
import { useEffect } from 'react';
import { apiUrl } from './config';

export interface Location {
  // null: direct messages.
  serverId: string | null;
  channelId: string;
  // Set when the channel is a thread of this text channel.
  parentId?: string;
}

export const locationOf = (item: MessageLocation): Location =>
  item.serverId
    ? { serverId: item.serverId, channelId: item.channelId, ...(item.threadParentId && { parentId: item.threadParentId }) }
    : { serverId: null, channelId: item.channelId };

// Screens outside the main view (notifications, search, inbox, profiles) ask it to open a conversation.
let pending: Location | null = null;
let opener: ((location: Location) => void) | null = null;

export function openLocation(location: Location) {
  if (opener) opener(location);
  else pending = location;
}

export function useLocationOpener(open: (location: Location) => void) {
  useEffect(() => {
    opener = open;
    if (pending) {
      open(pending);
      pending = null;
    }
    return () => {
      if (opener === open) opener = null;
    };
  }, [open]);
}

// A message to scroll to once its conversation is on screen (search results, jump to date).
let jumpTarget: { channelId: string; messageId: string } | null = null;

export function openMessage(location: Location, messageId: string) {
  jumpTarget = { channelId: location.channelId, messageId };
  openLocation(location);
}

export function takeJumpTarget(channelId: string) {
  if (jumpTarget?.channelId !== channelId) return null;
  const { messageId } = jumpTarget;
  jumpTarget = null;
  return messageId;
}

// The web app's address of a conversation, or of one message in it.
export function webLink(location: Location, messageId?: string) {
  const path =
    location.serverId === null
      ? `/app/dm/${location.channelId}`
      : location.parentId
        ? `/app/servers/${location.serverId}/${location.parentId}/threads/${location.channelId}`
        : `/app/servers/${location.serverId}/${location.channelId}`;
  return `${apiUrl}${path}${messageId ? `?message=${messageId}` : ''}`;
}

// The web app's paths, which push notifications and shared links carry.
export function locationFromPath(path: string): Location | null {
  const dm = /^\/app\/dms?\/([0-9a-f-]{36})/.exec(path);
  if (dm) return { serverId: null, channelId: dm[1]! };
  const thread = /^\/app\/servers\/([0-9a-f-]{36})\/([0-9a-f-]{36})\/threads\/([0-9a-f-]{36})/.exec(path);
  if (thread) return { serverId: thread[1]!, channelId: thread[3]!, parentId: thread[2]! };
  const channel = /^\/app\/servers\/([0-9a-f-]{36})\/([0-9a-f-]{36})/.exec(path);
  if (channel) return { serverId: channel[1]!, channelId: channel[2]! };
  return null;
}
