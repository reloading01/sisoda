import { z } from 'zod';
import type { Message } from './messages.js';

// Mentions inbox and saved messages share one shape: the message plus where it lives.
export interface MessageLocation {
  serverId: string | null;
  serverName: string | null;
  channelId: string;
  // DM channels: the other people's names joined; threads: the thread name.
  channelName: string;
  // Set when the channel is a thread, so clients can open /threads/ routes.
  threadParentId: string | null;
}

// HIGHLIGHT: a popular message from a server the user follows on "only mentions"; listed apart
// (?kind=highlights) and never counted as unread.
export type InboxReason = 'MENTION' | 'REPLY' | 'ROLE' | 'EVERYONE' | 'HIGHLIGHT';

export interface InboxItem extends MessageLocation {
  message: Message;
  reason: InboxReason;
  createdAt: string;
  readAt: string | null;
}

// GET /api/inbox?before=<messageId>&unread=true&kind=highlights -> newest first, 30 per page; only
// channels the viewer still sees. kind defaults to mentions (every reason but HIGHLIGHT).
export interface InboxResponse {
  items: InboxItem[];
  unreadCount: number;
  hasMore: boolean;
}

// POST /api/inbox/read: the listed messages, or every item when messageIds is omitted.
export const inboxReadSchema = z.object({ messageIds: z.array(z.uuid()).min(1).max(100).optional() });

export interface SavedItem extends MessageLocation {
  message: Message;
  savedAt: string;
}

// GET /api/saved?before=<messageId> -> newest saved first; PUT/DELETE /api/saved/:messageId.
export interface SavedResponse {
  items: SavedItem[];
  hasMore: boolean;
}

// GET /api/saved/ids -> every saved message id, for the save toggle on messages.
export interface SavedIdsResponse {
  messageIds: string[];
}

// "Okunmamışlar": every readable text/announcement channel, joined open thread and DM with unread
// messages, minus age-restricted ones the viewer hasn't confirmed, muted ones without mentions and
// 1:1 DMs with a blocked person (group DMs drop blocked people's messages).
export const UNREADS_MESSAGES_PER_CHANNEL = 20;
export const UNREADS_GROUPS_PER_PAGE = 5;
export type UnreadChannelType = 'TEXT' | 'ANNOUNCEMENT' | 'THREAD' | 'DM' | 'GROUP_DM';

export interface UnreadChannel extends MessageLocation {
  channelType: UnreadChannelType;
  lastReadMessageId: string | null;
  // The newest unread message, which may lie past the messages listed.
  lastMessageId: string;
  unreadCount: number;
  mentionCount: number;
  // The oldest unread messages first, at most UNREADS_MESSAGES_PER_CHANNEL.
  messages: Message[];
}

// serverId null: the DM group.
export interface UnreadGroup {
  serverId: string | null;
  serverName: string | null;
  serverIconUrl: string | null;
  // Newest unread first.
  channels: UnreadChannel[];
}

// GET /api/unreads?before=<lastMessageId of the previous page's last group> -> groups ordered by
// their newest unread message, UNREADS_GROUPS_PER_PAGE per page. `all` lists every channel of every
// page with its newest unread message, for the count and "mark all read".
export interface UnreadsResponse {
  groups: UnreadGroup[];
  all: { channelId: string; lastMessageId: string }[];
  hasMore: boolean;
}
export const unreadsQuerySchema = z.object({ before: z.uuid().optional() });

// POST /api/unreads/read: marks each channel read up to its message, as POST /api/channels/:id/read does.
export const UNREADS_MARK_MAX = 200;
export const markChannelsReadSchema = z.object({
  channels: z
    .array(z.object({ channelId: z.uuid(), messageId: z.uuid() }))
    .min(1)
    .max(UNREADS_MARK_MAX),
});

// POST /api/servers/:serverId/invites/send: posts an invite link to a friend's DM (CREATE_INVITE).
// channelId: the channel the link opens, as in createInviteSchema.
export const sendInviteSchema = z.object({ userId: z.uuid(), channelId: z.uuid().optional() });

// Message reminders ("Hatırlat") ---------------------------------------------------------------
export const REMINDERS_MAX = 100;
export const reminderSchema = z.object({ remindAt: z.iso.datetime({ error: 'Geçersiz zaman.' }) });
export const updateReminderSchema = z.object({ done: z.boolean() });

export interface MessageReminder extends MessageLocation {
  id: string;
  message: Message;
  remindAt: string;
  // Set once the reminder went off.
  firedAt: string | null;
  doneAt: string | null;
}
// GET /api/reminders -> every reminder that isn't deleted, soonest first.
export interface RemindersResponse {
  reminders: MessageReminder[];
}
