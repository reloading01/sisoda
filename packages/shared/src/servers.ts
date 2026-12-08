import { z } from 'zod';
import type { PublicUser } from './auth.js';
import type { Activity, CustomStatus, Presence } from './users.js';
import { roleColorSchema, rulesTextSchema, type Role } from './moderation.js';

const serverNameSchema = z
  .string()
  .trim()
  .min(2, { error: 'Sunucu adı en az 2 karakter olmalı.' })
  .max(100, { error: 'Sunucu adı en fazla 100 karakter olabilir.' });

export const SERVER_DESCRIPTION_MAX = 300;
export const serverDescriptionSchema = z
  .string()
  .trim()
  .max(SERVER_DESCRIPTION_MAX, { error: `Açıklama en fazla ${SERVER_DESCRIPTION_MAX} karakter olabilir.` })
  .transform((text) => text || null)
  .nullable();

// Starting layouts offered when creating a server; the layouts are starterTemplates in discovery.ts.
export const serverTemplates = ['custom', 'friends', 'gaming', 'study', 'community'] as const;
export type ServerTemplate = (typeof serverTemplates)[number];

const categoryNameSchema = z
  .string()
  .trim()
  .min(1, { error: 'Kategori adını gir.' })
  .max(100, { error: 'Kategori adı en fazla 100 karakter olabilir.' });

// Text channel names are slugs ("genel-sohbet"); voice and stage channel names are free text.
export function normalizeTextChannelName(name: string) {
  return name
    .trim()
    .toLocaleLowerCase('tr-TR')
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}_-]/gu, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-|-$/g, '');
}

// ANNOUNCEMENT is a text channel whose messages can be published to the channels following it.
// MEDIA is a forum whose posts must carry an image or video, shown as a gallery.
// BOARD holds task cards in columns instead of messages; each card's comments are a thread.
export const channelTypeSchema = z.enum(['TEXT', 'VOICE', 'FORUM', 'MEDIA', 'ANNOUNCEMENT', 'STAGE', 'BOARD']);
export type ChannelType = z.infer<typeof channelTypeSchema>;
// Channels made of posts (threads) instead of messages.
export const isForumType = (type: string | undefined) => type === 'FORUM' || type === 'MEDIA';
// Channels people chat in and that show as "#name".
export const isTextChannelType = (type: string | undefined) => type === 'TEXT' || type === 'ANNOUNCEMENT';
// Archived channels are read-only for everyone; moderators may still delete messages.
export const canArchiveChannelType = (type: string | undefined) => isForumType(type) || isTextChannelType(type);

const channelNameSchema = z
  .string()
  .trim()
  .min(1, { error: 'Kanal adını gir.' })
  .max(100, { error: 'Kanal adı en fazla 100 karakter olabilir.' });

const channelTopicSchema = z
  .string()
  .trim()
  .max(1024, { error: 'Konu en fazla 1024 karakter olabilir.' })
  .transform((topic) => topic || null)
  .nullable();

export const createServerSchema = z.object({
  name: serverNameSchema,
  description: serverDescriptionSchema.optional(),
  rulesText: rulesTextSchema.optional(),
  template: z.enum(serverTemplates).default('custom'),
  // A shared template's code (/template/:code); takes the place of `template`.
  templateCode: z.string().trim().toLowerCase().min(1).max(64).optional(),
  // A Discord server template link or code; its layout takes the place of `template`.
  discordTemplate: z.lazy(() => discordTemplateCodeSchema).optional(),
});

// discord.new/CODE, discord.com/template/CODE or the bare code.
export const discordTemplateCodeSchema = z
  .string()
  .trim()
  .max(200)
  .transform((value) => /^(?:https?:\/\/)?(?:(?:www\.)?discord\.new\/|(?:www\.)?discord(?:app)?\.com\/template\/)?([A-Za-z0-9]{6,32})\/?$/.exec(value)?.[1] ?? '')
  .pipe(z.string().min(1, { error: 'Geçerli bir Discord şablon bağlantısı gir.' }));
// Discord's verification levels; each includes the ones below it. Members with a role are exempt.
export const verificationLevels = [0, 1, 2, 3] as const;
export type VerificationLevel = (typeof verificationLevels)[number];
export const VERIFICATION_ACCOUNT_AGE_MINUTES = 5;
export const VERIFICATION_MEMBER_AGE_MINUTES = 10;
export type VerificationGate =
  | { reason: 'EMAIL'; until: null }
  // until: when the account or the membership is old enough.
  | { reason: 'ACCOUNT_AGE' | 'MEMBER_AGE'; until: string };

// Without a scanning service nothing is detected: the filter blurs images by who posted them.
export const mediaFilters = ['OFF', 'NO_ROLES', 'ALL'] as const;
export type MediaFilter = (typeof mediaFilters)[number];

export const SERVER_TAG_MAX = 4;
export const serverTagSchema = z
  .string()
  .trim()
  .min(1, { error: 'Etiketi yaz.' })
  .max(SERVER_TAG_MAX, { error: `Etiket en fazla ${SERVER_TAG_MAX} karakter olabilir.` })
  .regex(/^[\p{L}\p{N}]+$/u, { error: 'Etikette yalnızca harf ve rakam olabilir.' });

export const updateServerSchema = z
  .object({
    name: serverNameSchema,
    description: serverDescriptionSchema,
    rulesText: rulesTextSchema,
    verificationLevel: z.literal(verificationLevels),
    systemChannelId: z.uuid().nullable(),
    joinMessages: z.boolean(),
    defaultNotificationLevel: z.enum(['ALL', 'MENTIONS']),
    mediaFilter: z.enum(mediaFilters),
    banAppeals: z.boolean(),
    tag: serverTagSchema.nullable(),
    // Owner only: archived channels everyone may see become readable without an account at /archive/:serverId.
    publicArchive: z.boolean(),
  })
  .partial()
  .refine((value) => Object.values(value).some((v) => v !== undefined), { error: 'Değişiklik yok.' });

export const createCategorySchema = z.object({ name: categoryNameSchema });
export const updateCategorySchema = z.object({ name: categoryNameSchema });

// Voice channels: people in it; stage channels: speakers. 0 means no limit. Text channels have none.
const channelUserLimitSchema = z.int().min(0).max(99);

// The API applies normalizeTextChannelName to every channel without a voice room (text, announcement, forum) and rejects names that end up empty.
export const createChannelSchema = z.object({
  name: channelNameSchema,
  type: channelTypeSchema,
  categoryId: z.uuid().nullable(),
  userLimit: channelUserLimitSchema.optional(),
});
export const updateChannelSchema = z
  .object({
    name: channelNameSchema,
    topic: channelTopicSchema,
    userLimit: channelUserLimitSchema,
    slowModeSeconds: z.int().min(0).max(21600),
    nsfw: z.boolean(),
    // Only for channel types that hold messages (canArchiveChannelType).
    archived: z.boolean(),
  })
  .partial()
  .refine((value) => Object.values(value).some((v) => v !== undefined), { error: 'Değişiklik yok.' });

// The complete new order: every category id once, every channel id once. A channel's position
// is its index among the channels that share its categoryId, in array order.
export const updateLayoutSchema = z.object({
  categoryIds: z.array(z.uuid()).max(500),
  channels: z.array(z.object({ id: z.uuid(), categoryId: z.uuid().nullable() })).max(500),
});
export type UpdateLayoutInput = z.infer<typeof updateLayoutSchema>;

export const createInviteSchema = z.object({
  // The channel the link opens; omitted for a plain server invite.
  channelId: z.uuid().optional(),
  maxUses: z.int().min(1).max(1000).nullable(),
  expiresInMinutes: z
    .int()
    .min(30)
    .max(60 * 24 * 30)
    .nullable(),
});
export type CreateInviteInput = z.infer<typeof createInviteSchema>;

// Server icons: the API re-encodes accepted images to 256x256 WebP.
export const SERVER_ICON_MAX_BYTES = 4 * 1024 * 1024;
export const SERVER_ICON_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;

export interface ServerSummary {
  id: string;
  name: string;
  iconUrl: string | null;
  bannerUrl: string | null;
  ownerId: string;
  description: string | null;
  // Used for members without a server-level notification setting of their own.
  defaultNotificationLevel: 'ALL' | 'MENTIONS';
  // Null while the server has tags turned off.
  tag: string | null;
}

export interface Category {
  id: string;
  name: string;
  position: number;
}

export interface Channel {
  id: string;
  name: string;
  type: ChannelType;
  topic: string | null;
  categoryId: string | null;
  position: number;
  userLimit: number;
  slowModeSeconds: number;
  // The viewer's effective permissions in this channel (decimal string). Channels without
  // VIEW_CHANNEL are never sent.
  permissions: string;
  // @everyone alone cannot see it; the list marks it with a lock.
  private: boolean;
  // Age-restricted: clients ask the viewer to confirm being 18 or older before showing it.
  nsfw: boolean;
  // Read-only for everyone (its threads too); listed in the "Arşiv" section at the bottom.
  archived: boolean;
}

export interface ServerLayout {
  categories: Category[];
  channels: Channel[];
}

export interface ServerDetail extends ServerSummary, ServerLayout {
  roles: Role[];
  // The viewer's server-wide permissions (decimal string).
  permissions: string;
  rulesText: string | null;
  // False while the server has rules the viewer hasn't accepted yet.
  rulesAccepted: boolean;
  verificationLevel: VerificationLevel;
  // Why the viewer may not write yet under the verification level; null once they may.
  verificationGate: VerificationGate | null;
  systemChannelId: string | null;
  joinMessages: boolean;
  mediaFilter: MediaFilter;
  banAppeals: boolean;
  invitesPausedUntil: string | null;
  dmsPausedUntil: string | null;
  // When a burst of joins raised the raid alert; only sent to viewers with MANAGE_SERVER.
  raidDetectedAt: string | null;
  // pending: the viewer still has to answer the onboarding questions (after the rules).
  onboarding: { enabled: boolean; pending: boolean };
  // Archived channels that @everyone can see are readable at /archive/:serverId without an account.
  publicArchive: boolean;
}

// Hours; 0 lifts the pause. Fields left out keep their current state.
export const SAFETY_PAUSE_HOURS = [1, 2, 4, 6, 12, 24] as const;
export const serverSafetySchema = z
  .object({
    invitesPausedHours: z.literal([0, ...SAFETY_PAUSE_HOURS]),
    dmsPausedHours: z.literal([0, ...SAFETY_PAUSE_HOURS]),
  })
  .partial()
  .refine((value) => value.invitesPausedHours !== undefined || value.dmsPausedHours !== undefined, { error: 'Değişiklik yok.' });
// A raid alert goes up when this many members join within the window.
export const RAID_JOIN_COUNT = 10;
export const RAID_WINDOW_MINUTES = 10;

export interface ServerMemberInfo {
  user: PublicUser;
  joinedAt: string;
  presence: Presence;
  // Hidden (null) while the member shows as offline.
  customStatus: CustomStatus | null;
  activities: Activity[];
  // The server avatar; null shows the user's own.
  avatarUrl: string | null;
  // Non-default roles.
  roleIds: string[];
  timeoutUntil: string | null;
  nickname: string | null;
  // Which invite brought them in; only sent to viewers with MANAGE_SERVER. code null: joined from
  // server discovery. inviter is null for the vanity address too.
  joinedVia: { code: string | null; inviter: PublicUser | null } | null;
}

export interface Invite {
  id: string;
  code: string;
  maxUses: number | null;
  uses: number;
  expiresAt: string | null;
  createdAt: string;
  createdBy: PublicUser;
  channel: InviteChannel | null;
}

export interface InviteChannel {
  id: string;
  name: string;
  type: ChannelType;
}

export interface InvitePreview {
  code: string;
  server: ServerSummary & { memberCount: number; onlineCount: number };
  channel: InviteChannel | null;
  expiresAt: string | null;
  alreadyMember: boolean;
  // A moderator paused invites; the link can't be used until then.
  invitesPaused: boolean;
}

export interface ServersResponse {
  servers: ServerSummary[];
}
export interface ServerResponse {
  server: ServerSummary;
}
export interface ServerDetailResponse {
  server: ServerDetail;
}
export interface MembersResponse {
  members: ServerMemberInfo[];
}
export interface MemberResponse {
  member: ServerMemberInfo;
}
export interface CategoryResponse {
  category: Category;
}
export interface ChannelResponse {
  channel: Channel;
}
export interface InvitesResponse {
  invites: Invite[];
}
export interface InviteResponse {
  invite: Invite;
}
export interface InvitePreviewResponse {
  invite: InvitePreview;
}

// The server rail: each user's own order of their servers, some of them grouped into folders.
export const SERVER_FOLDER_NAME_MAX = 32;
const serverRailEntrySchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('server'), id: z.uuid() }),
  z.object({
    type: z.literal('folder'),
    id: z.uuid(),
    name: z
      .string()
      .trim()
      .max(SERVER_FOLDER_NAME_MAX, { error: `Klasör adı en fazla ${SERVER_FOLDER_NAME_MAX} karakter olabilir.` })
      .transform((name) => name || null)
      .nullable(),
    color: roleColorSchema,
    serverIds: z.array(z.uuid()).min(1).max(200),
  }),
]);
export type ServerRailEntry = z.output<typeof serverRailEntrySchema>;
export type ServerRailFolder = Extract<ServerRailEntry, { type: 'folder' }>;

export const serverRailSchema = z
  .object({ entries: z.array(serverRailEntrySchema).max(200) })
  .refine(
    ({ entries }) => {
      const ids = entries.flatMap((e) => (e.type === 'server' ? [e.id] : [e.id, ...e.serverIds]));
      return new Set(ids).size === ids.length;
    },
    { error: 'Bir sunucu ya da klasör birden fazla yerde olamaz.' },
  );

export interface ServerRailResponse {
  entries: ServerRailEntry[];
}

// Drops servers the user is no longer in and folders left empty; servers missing from the layout
// (joined later) go to the end in the given order.
export function normalizeServerRail(entries: ServerRailEntry[], serverIds: string[]): ServerRailEntry[] {
  const remaining = new Set(serverIds);
  const kept = entries.flatMap((entry): ServerRailEntry[] => {
    if (entry.type === 'server') return remaining.delete(entry.id) ? [entry] : [];
    const ids = entry.serverIds.filter((id) => remaining.delete(id));
    return ids.length ? [{ ...entry, serverIds: ids }] : [];
  });
  return [...kept, ...[...remaining].map((id) => ({ type: 'server' as const, id }))];
}
