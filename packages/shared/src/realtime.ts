import type { PublicUser } from './auth.js';
import type { Message, ReactionSummary } from './messages.js';
import type { ServerLayout, ServerMemberInfo, ServerRailEntry, ServerSummary } from './servers.js';
import type { DesktopListening, PresenceInfo } from './users.js';
import type {
  EventRsvpStatus,
  NotificationSetting,
  PollView,
  ServerEmoji,
  ServerEventView,
  ServerSticker,
  SoundboardSound,
  ThreadSummary,
} from './community.js';
import type { Role } from './moderation.js';
import type { DmChannel, Relationship } from './social.js';
import type { z } from 'zod';
import type { InboxItem, MessageReminder } from './inbox.js';
import type { ScheduledMessage } from './messages.js';
import type { JoinedThread } from './community.js';
import type { FavoritesResponse, UserPreferences } from './users.js';
import type { ForumPost, ForumSettings } from './forums.js';
import type { GatewayReady, Interaction, InteractionModal, MessageComponentRow, MessageEmbed } from './developer.js';
import type { AuditLogEntry } from './moderation.js';
import type { Invite } from './servers.js';
import type { ServerExport } from './archive.js';
import type { WikiUpdatedPayload } from './wiki.js';
import type { BoardCard, BoardColumn } from './boards.js';
import type {
  activityActionSchema,
  activityStartSchema,
  drawOpSchema,
  DrawStroke,
  CallEndReason,
  CallRinging,
  E2eeKeyMessage,
  E2eeKeyPayload,
  FocusTimer,
  focusStartSchema,
  GamePrivate,
  VoiceActivity,
  StageState,
  VoiceChannelState,
  VoiceSelfState,
} from './voice.js';

// Socket.IO events the API emits. Rooms: `user:<id>` (all of a user's tabs), `session:<id>`,
// `server:<id>` (every connected member).
export interface ServerToClientEvents {
  // To user room: this user created or joined a server (other tabs add it to the rail).
  'server:joined': (payload: { server: ServerSummary }) => void;
  // To user room: this user left the server.
  'server:left': (payload: { serverId: string }) => void;
  // To user room: the user's server rail order or folders changed.
  'serverRail:updated': (payload: { entries: ServerRailEntry[] }) => void;
  // To server room.
  'server:updated': (payload: { server: ServerSummary }) => void;
  'server:deleted': (payload: { serverId: string }) => void;
  // To the requester's user room: their server export changed status.
  'serverExport:updated': (payload: { serverId: string; export: ServerExport }) => void;
  'wiki:updated': (payload: WikiUpdatedPayload) => void;
  // Full categories + channels after any create/rename/delete/reorder of either.
  'server:layout': (payload: { serverId: string } & ServerLayout) => void;
  'member:joined': (payload: { serverId: string; member: ServerMemberInfo }) => void;
  // To the user rooms of members with MANAGE_SERVER: many members joined in a short time.
  'server:raid': (payload: { serverId: string; joins: number; detectedAt: string }) => void;
  // To the user room: a moderator answered one of this user's ban appeals.
  'appeal:updated': (payload: { serverId: string; status: 'ACCEPTED' | 'REJECTED' }) => void;
  'member:left': (payload: { serverId: string; userId: string }) => void;

  // Messages, to the server room of the channel (DM channels: the recipients' user rooms).
  'message:created': (payload: { serverId: string | null; message: Message }) => void;
  'message:updated': (payload: { serverId: string | null; message: Message }) => void;
  'message:deleted': (payload: { serverId: string | null; channelId: string; messageId: string }) => void;
  'reaction:updated': (payload: {
    serverId: string | null;
    channelId: string;
    messageId: string;
    reactions: ReactionSummary[];
    // Set when someone added a super reaction, so clients can play its burst.
    burst?: { userId: string; emoji: string };
  }) => void;
  // Relayed to the server room except the typist; clients drop it after 8 seconds without a repeat.
  'typing:started': (payload: { serverId: string | null; channelId: string; userId: string }) => void;
  // To the user room of the member an interaction answer is meant for only; never stored.
  'message:ephemeral': (payload: { serverId: string; message: Message }) => void;
  'message:ephemeralUpdated': (payload: {
    channelId: string;
    messageId: string;
    // Only the fields the bot changed.
    content?: string;
    richEmbeds?: MessageEmbed[];
    components?: MessageComponentRow[];
    // false when a component click updated it, which isn't shown as "(edited)".
    editedAt: string | null;
  }) => void;
  // Bots only, first on every connection; see GatewayReady.
  ready: (payload: GatewayReady) => void;
  // To the bots in the server with the permission each needs (bans: BAN_MEMBERS, audit log: VIEW_AUDIT_LOG,
  // invites: MANAGE_SERVER, webhooks: MANAGE_WEBHOOKS); people's clients don't get these.
  'ban:added': (payload: { serverId: string; user: PublicUser; reason: string | null }) => void;
  'ban:removed': (payload: { serverId: string; user: PublicUser }) => void;
  'auditLog:created': (payload: { serverId: string; entry: AuditLogEntry }) => void;
  'invite:created': (payload: { serverId: string; invite: Invite }) => void;
  'invite:deleted': (payload: { serverId: string; inviteId: string; code: string }) => void;
  'webhooks:updated': (payload: { serverId: string; channelId: string }) => void;
  // To the bots in the server: someone answered an event or took the answer back. going: holds a
  // GOING spot; a GOING answer on the waitlist has going false and waitlisted true.
  'event:rsvp': (payload: {
    serverId: string;
    eventId: string;
    userId: string;
    going: boolean;
    status: EventRsvpStatus | null;
    waitlisted: boolean;
  }) => void;
  // To the bot's user room: a member ran one of its commands or clicked one of its components.
  'interaction:create': (payload: Interaction) => void;
  // To the invoking member's user room: the bot deferred (show "thinking"), answered after deferring,
  // or did not answer in time.
  // The bot answered with a form; only the member who started the interaction gets it.
  'interaction:modal': (payload: { id: string; channelId: string; bot: PublicUser; modal: InteractionModal }) => void;
  'interaction:deferred': (payload: { id: string; channelId: string; bot: PublicUser; ephemeral: boolean }) => void;
  'interaction:resolved': (payload: { id: string; channelId: string }) => void;
  'interaction:failed': (payload: { id: string; channelId: string; bot: PublicUser }) => void;
  // To user room: another tab of this user read up to here, or marked the channel unread (an
  // earlier marker; null before its first message).
  'read:updated': (payload: { channelId: string; lastReadMessageId: string | null }) => void;

  // To every server room the user is in (and the user room).
  'user:updated': (payload: { user: PublicUser }) => void;
  'presence:updated': (payload: { userId: string } & PresenceInfo) => void;

  // Voice: full participant list of one channel, to its server room.
  // serverId is null for DM calls, which go to the recipients' user rooms.
  'voice:state': (payload: { serverId: string | null } & VoiceChannelState) => void;

  // Roles, permissions and moderation, to the server room. After server:permissions clients refetch
  // the server detail (channel visibility may have changed) and the member list.
  'server:roles': (payload: { serverId: string; roles: Role[] }) => void;
  'server:permissions': (payload: { serverId: string }) => void;
  'member:updated': (payload: { serverId: string; member: ServerMemberInfo }) => void;
  // To the user room: a moderator moved this user to another voice channel; the client reconnects there.
  'voice:move': (payload: { serverId: string; channelId: string }) => void;

  // Polls and threads go to the viewers of their channel; emoji lists to the server room;
  // events to the user rooms of members who can see them.
  'poll:updated': (payload: { serverId: string | null; channelId: string; messageId: string; poll: PollView }) => void;
  'thread:upserted': (payload: { serverId: string; thread: ThreadSummary }) => void;
  'thread:deleted': (payload: { serverId: string; threadId: string; parentId: string }) => void;
  // Forum posts are threads: thread:upserted/deleted carry their counts and removal, these the rest.
  'forumPost:upserted': (payload: { serverId: string; post: ForumPost }) => void;
  'forum:updated': (payload: { serverId: string; forum: ForumSettings }) => void;
  // Boards, to everyone who can see the board. A move also carries the new order of the columns it
  // touched (cards that aren't archived), since other cards' positions shift with it.
  'boardCard:upserted': (payload: { serverId: string; card: BoardCard }) => void;
  'boardCard:moved': (payload: { serverId: string; card: BoardCard; columns: { id: string; cardIds: string[] }[] }) => void;
  'boardCard:deleted': (payload: { serverId: string; channelId: string; cardId: string }) => void;
  'board:columns': (payload: { serverId: string; channelId: string; columns: BoardColumn[] }) => void;
  'emojis:updated': (payload: { serverId: string; emojis: ServerEmoji[] }) => void;
  'stickers:updated': (payload: { serverId: string; stickers: ServerSticker[] }) => void;
  'soundboard:updated': (payload: { serverId: string; sounds: SoundboardSound[] }) => void;
  // To the user rooms of everyone connected to the voice channel; each client plays it locally.
  'soundboard:played': (payload: { serverId: string; channelId: string; userId: string; sound: SoundboardSound }) => void;
  'event:upserted': (payload: { event: ServerEventView }) => void;
  // To the user room of everyone going or maybe going, shortly before the start.
  'event:reminder': (payload: { event: ServerEventView }) => void;
  // To the user room of someone who just got a spot off the waitlist.
  'event:promoted': (payload: { event: ServerEventView }) => void;
  'notifications:updated': (payload: { setting: NotificationSetting }) => void;

  // To the user room: a new mentions inbox item, items marked read (null = all), the saved list changed.
  'inbox:new': (payload: { item: InboxItem }) => void;
  'inbox:read': (payload: { messageIds: string[] | null }) => void;
  'saved:updated': (payload: { messageId: string; saved: boolean }) => void;
  // To the user room: a reminder was set, marked done or went off (reminder:due), or was deleted.
  'reminder:upserted': (payload: { reminder: MessageReminder }) => void;
  'reminder:due': (payload: { reminder: MessageReminder }) => void;
  'reminder:deleted': (payload: { id: string }) => void;
  // To the author's user room: a scheduled message changed, was sent or cancelled (deleted), or
  // was refused at its send time (failed, with the reason).
  'scheduled:upserted': (payload: { scheduled: ScheduledMessage }) => void;
  'scheduled:deleted': (payload: { id: string }) => void;
  'scheduled:failed': (payload: { scheduled: ScheduledMessage }) => void;
  // To the user room: favorites or pinned DMs changed, settings synced across devices.
  'favorites:updated': (payload: FavoritesResponse) => void;
  'preferences:updated': (payload: { preferences: UserPreferences }) => void;
  // To the user room: joined or left a thread (posting joins it too).
  'thread:joined': (payload: { thread: JoinedThread }) => void;
  'thread:left': (payload: { threadId: string }) => void;
  // To the user room of friends who turned on online notifications.
  'friend:online': (payload: { user: PublicUser }) => void;
  // To the server room: the focus timer of a voice channel changed (null = stopped).
  'focus:state': (payload: { serverId: string; channelId: string; focus: FocusTimer | null }) => void;
  // To the viewers of a voice channel: its activity changed (null = stopped).
  'activity:state': (payload: { serverId: string; channelId: string; activity: VoiceActivity | null }) => void;
  // Draw and guess, to the voice room's participants: a canvas change, a wrong guess for the game chat,
  // or someone guessing right (the word itself is never sent here).
  // On the whiteboard an undo names whose last stroke goes.
  'activity:draw': (payload: { channelId: string } & ({ op: 'stroke'; stroke: DrawStroke } | { op: 'undo'; by?: string } | { op: 'clear' })) => void;
  'activity:chat': (payload: { channelId: string; userId: string; text: string } | { channelId: string; userId: string; correct: true }) => void;
  // Draw and guess, to the drawer's user room only: the three words to choose from, then the chosen word.
  'activity:secret': (payload: { channelId: string; choices: string[] | null; word: string | null }) => void;
  // Card games, to one seated player's user room: their own hand.
  'activity:private': (payload: { channelId: string; private: GamePrivate }) => void;
  // To the user rooms of the other participants of that voice room: someone needs the room key.
  'e2ee:hello': (payload: { channelId: string; userId: string; publicKey: string }) => void;
  // To the user room of the recipient: the room key, sealed for one connection's public key.
  'e2ee:key': (payload: E2eeKeyMessage) => void;
  // To the viewers of a stage channel: its speakers, hands, invitations or live topic changed.
  'stage:state': (payload: { serverId: string } & StageState) => void;
  // To the viewers of a stage channel when a moderator starts it with "notify".
  'stage:started': (payload: { serverId: string; channelId: string; topic: string; startedBy: PublicUser }) => void;

  // Friends and DMs, to the user room.
  'relationship:upserted': (payload: { relationship: Relationship }) => void;
  'relationship:removed': (payload: { userId: string }) => void;
  'dm:upserted': (payload: { channel: DmChannel }) => void;
  'dm:removed': (payload: { channelId: string }) => void;
  // DM calls, to the user rooms of the other recipients. call:ended stops ringing on every tab.
  'call:ringing': (payload: CallRinging) => void;
  'call:ended': (payload: { channelId: string; reason: CallEndReason }) => void;
}

export interface ClientToServerEvents {
  'typing:start': (payload: { channelId: string }) => void;
  // Sent when this tab becomes idle/active; the user is IDLE only while all tabs are idle.
  'presence:idle': (payload: { idle: boolean }) => void;
  // Whether this client is in front of the user right now (app in the foreground, tab visible and
  // recently used). Push notifications skip the user only while one of their clients is.
  'presence:attention': (payload: { active: boolean }) => void;
  // Desktop app only: the game it sees running (playingActivitySchema), null when none.
  'activity:set': (payload: { name: string } | null) => void;
  // Desktop app only: what the Spotify app plays (desktopListeningSchema), null when nothing plays.
  'activity:listening': (payload: DesktopListening | null) => void;
  // Mute/deafen as shown to others; ignored unless the user is in that voice channel.
  'voice:self': (payload: { channelId: string } & VoiceSelfState) => void;
  // Focus room: anyone connected to that voice channel may start, skip to the next phase or stop it.
  'focus:start': (payload: z.input<typeof focusStartSchema>, ack: (error: string | null) => void) => void;
  'focus:skip': (payload: { channelId: string }, ack: (error: string | null) => void) => void;
  'focus:stop': (payload: { channelId: string }, ack: (error: string | null) => void) => void;
  // End-to-end encryption key exchange; relayed only between participants of that voice room.
  'e2ee:hello': (payload: { channelId: string; publicKey: string }) => void;
  'e2ee:key': (payload: E2eeKeyPayload) => void;
  // Voice channel activities; acks carry an error code like the focus events.
  'activity:start': (payload: z.input<typeof activityStartSchema>, ack: (error: string | null) => void) => void;
  'activity:action': (payload: z.input<typeof activityActionSchema>, ack: (error: string | null) => void) => void;
  'activity:draw': (payload: z.input<typeof drawOpSchema>, ack: (error: string | null) => void) => void;
}
