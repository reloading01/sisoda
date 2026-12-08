import { z } from 'zod';
import type { PublicUser } from './auth.js';
import { usernameSchema } from './auth.js';
import type { PresenceInfo } from './users.js';

export const relationshipTypes = ['FRIEND', 'INCOMING', 'OUTGOING', 'BLOCKED'] as const;
export type RelationshipType = (typeof relationshipTypes)[number];

// From the viewer's side: INCOMING = they asked me, OUTGOING = I asked them, BLOCKED = I blocked them.
// Nobody learns that they were blocked: the blocker's row is the only trace.
export interface Relationship {
  user: PublicUser;
  type: RelationshipType;
  since: string;
  // Only for FRIEND; others see no presence.
  presence: PresenceInfo | null;
  // FRIEND only: the viewer's private name for this friend.
  nickname: string | null;
  // INCOMING and OUTGOING: the message sent with the request.
  note: string | null;
}

// Control and invisible format characters would allow blank or look-alike text.
const plainText = (max: number, error: string) =>
  z
    .string()
    .transform((text) => text.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim())
    .pipe(z.string().max(max, { error }))
    .transform((text) => text || null);

export const FRIEND_REQUEST_NOTE_MAX = 200;
export const friendRequestSchema = z.object({
  username: usernameSchema,
  note: plainText(FRIEND_REQUEST_NOTE_MAX, 'Not en fazla 200 karakter olabilir.').nullish(),
});
// PUT /api/relationships/:userId/nickname; null or empty clears it.
export const friendNicknameSchema = z.object({
  nickname: plainText(32, 'Takma ad en fazla 32 karakter olabilir.').nullable(),
});

// Group DM icons are re-encoded to 256x256 WebP like server icons.
export const GROUP_DM_ICON_MAX_BYTES = 4 * 1024 * 1024;

export const DM_GROUP_MAX_MEMBERS = 10;

export const createDmSchema = z.object({
  // One id opens (or reuses) a direct message; two or more create a group (creator included in the limit).
  userIds: z
    .array(z.uuid())
    .min(1)
    .max(DM_GROUP_MAX_MEMBERS - 1),
});

export const updateGroupDmSchema = z.object({
  name: z
    .string()
    .trim()
    .max(100, { error: 'Grup adı en fazla 100 karakter olabilir.' })
    .transform((name) => name || null)
    .nullable(),
});

export interface DmChannel {
  id: string;
  type: 'DM' | 'GROUP_DM';
  // Group DMs only; null shows the member names.
  name: string | null;
  // Group DMs only: the creator, who can add and remove people.
  ownerId: string | null;
  // Group DMs only; null shows the member avatars.
  iconUrl: string | null;
  // Everyone in the conversation, the viewer included.
  recipients: PublicUser[];
  lastMessageId: string | null;
  // The newest message, for the conversation list's preview line; null before the first one.
  lastMessage: DmLastMessage | null;
}

export const DM_PREVIEW_LENGTH = 200;
export interface DmLastMessage {
  id: string;
  // Null once the author's account is deleted.
  authorId: string | null;
  createdAt: string;
  // Cut to DM_PREVIEW_LENGTH: the text, a forward's text or a poll's question; empty for files and calls.
  content: string;
  kind: 'text' | 'attachment' | 'voice' | 'sticker' | 'poll' | 'call';
}

export interface RelationshipsResponse {
  relationships: Relationship[];
}
export interface RelationshipResponse {
  relationship: Relationship;
}
export interface DmChannelsResponse {
  channels: DmChannel[];
}
export interface DmChannelResponse {
  channel: DmChannel;
}

// A friend in a voice room the viewer can see: a server voice channel they may view, or a DM call
// they are a recipient of (serverId and channelName null).
export interface FriendActivity {
  userId: string;
  channelId: string;
  serverId: string | null;
  channelName: string | null;
  stage: boolean;
}
export interface FriendActivityResponse {
  activities: FriendActivity[];
}
