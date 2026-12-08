import { z } from 'zod';
import type { PublicUser } from './auth.js';
import type { Message } from './messages.js';
import type { ServerSummary } from './servers.js';

// Permission bit fields travel as decimal strings; parse them with BigInt().
const permissionBitsSchema = z.string().regex(/^\d{1,20}$/, { error: 'Geçersiz izin değeri.' });

// The swatches offered for role colors; board labels may use only these.
export const ROLE_COLOR_PRESETS = ['#4a86c5', '#36939b', '#3a9372', '#a0802a', '#c4584b', '#b0699f', '#7f72c9', '#7d8894'];

export const roleColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, { error: 'Renk #rrggbb biçiminde olmalı.' })
  .transform((color) => color.toLowerCase())
  .nullable();

export const createRoleSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, { error: 'Rol adını gir.' })
    .max(64, { error: 'Rol adı en fazla 64 karakter olabilir.' }),
  color: roleColorSchema.optional(),
  // The gradient's second color; only kept while color is set.
  color2: roleColorSchema.optional(),
  // A unicode emoji shown next to the members' names; an uploaded icon image replaces it.
  iconEmoji: z
    .string()
    .trim()
    .max(16)
    .regex(/^\p{Extended_Pictographic}[\p{Extended_Pictographic}\p{Emoji_Component}\u200d\ufe0f]*$/u, { error: 'Tek bir emoji seç.' })
    .nullable()
    .optional(),
  permissions: permissionBitsSchema.optional(),
  hoist: z.boolean().optional(),
  // Anyone may ping it; without this only members with MENTION_EVERYONE can.
  mentionable: z.boolean().optional(),
  // Greeters ("karşılama ekibi") see newcomers who haven't written yet and can greet them.
  greeter: z.boolean().optional(),
});
// Role icons: the API re-encodes accepted images like custom emoji.
export const ROLE_ICON_MAX_BYTES = 1024 * 1024;
export const updateRoleSchema = createRoleSchema
  .partial()
  .refine((value) => Object.values(value).some((v) => v !== undefined), { error: 'Değişiklik yok.' });

// Every non-default role id once, lowest first; the default role always stays at the bottom.
export const reorderRolesSchema = z.object({ roleIds: z.array(z.uuid()).max(250) });

export const overwriteSchema = z
  .object({
    roleId: z.uuid().optional(),
    userId: z.uuid().optional(),
    allow: permissionBitsSchema,
    deny: permissionBitsSchema,
  })
  .refine((value) => (value.roleId === undefined) !== (value.userId === undefined), {
    error: 'Bir rol ya da bir üye seçilmeli.',
  });

const reasonSchema = z
  .string()
  .trim()
  .max(512, { error: 'Sebep en fazla 512 karakter olabilir.' })
  .transform((reason) => reason || null)
  .nullable()
  .optional();

export const kickSchema = z.object({ reason: reasonSchema });
export const banSchema = z.object({
  reason: reasonSchema,
  // Also delete the member's messages from the last N hours (0 = none).
  deleteMessagesHours: z
    .int()
    .min(0)
    .max(24 * 7)
    .default(0),
});
// null lifts the timeout.
export const timeoutSchema = z.object({
  minutes: z
    .int()
    .min(1)
    .max(60 * 24 * 28)
    .nullable(),
  reason: reasonSchema,
});

export const transferOwnershipSchema = z.object({
  userId: z.uuid(),
  password: z.string().min(1, { error: 'Şifreni gir.' }).max(128),
});

export const rulesTextSchema = z
  .string()
  .trim()
  .max(4000, { error: 'Kurallar en fazla 4000 karakter olabilir.' })
  .transform((text) => text || null)
  .nullable();

export const voiceModerationSchema = z
  .object({ muted: z.boolean().optional(), deafened: z.boolean().optional() })
  .refine((value) => value.muted !== undefined || value.deafened !== undefined, { error: 'Değişiklik yok.' });
export const voiceMoveSchema = z.object({ channelId: z.uuid() });

// CHILD_SAFETY reports skip the server's moderators and go straight to the instance admins.
export const reportCategories = ['GENERAL', 'CHILD_SAFETY'] as const;
export type ReportCategory = (typeof reportCategories)[number];

export const createReportSchema = z
  .object({
    messageId: z.uuid().optional(),
    userId: z.uuid().optional(),
    // For a user report from a server context (member list, user card); omit for DMs/profile.
    serverId: z.uuid().optional(),
    reason: z
      .string()
      .trim()
      .min(3, { error: 'Kısaca sebebini yaz.' })
      .max(1000, { error: 'Sebep en fazla 1000 karakter olabilir.' }),
    category: z.enum(reportCategories).default('GENERAL'),
  })
  .refine((value) => (value.messageId === undefined) !== (value.userId === undefined), {
    error: 'Bir mesaj ya da bir kişi seçilmeli.',
  });
export const updateReportSchema = z.object({ status: z.enum(['RESOLVED', 'DISMISSED']) });

export interface Role {
  id: string;
  name: string;
  color: string | null;
  position: number;
  permissions: string;
  hoist: boolean;
  mentionable: boolean;
  greeter: boolean;
  isDefault: boolean;
  // Set for a bot's own role: it can't be deleted or given to anyone else.
  botId: string | null;
  // With color: the name is drawn as a gradient from color to color2.
  color2: string | null;
  // The uploaded icon wins over the emoji.
  iconUrl: string | null;
  iconEmoji: string | null;
}

export interface ChannelOverwrite {
  id: string;
  roleId: string | null;
  userId: string | null;
  allow: string;
  deny: string;
}

export interface BanInfo {
  user: PublicUser;
  reason: string | null;
  bannedBy: PublicUser | null;
  createdAt: string;
}

export const auditActions = [
  'SERVER_UPDATE',
  'OWNERSHIP_TRANSFER',
  'CHANNEL_CREATE',
  'CHANNEL_UPDATE',
  'CHANNEL_DELETE',
  'CHANNEL_OVERWRITE_UPDATE',
  'CHANNEL_OVERWRITE_DELETE',
  'CATEGORY_CREATE',
  'CATEGORY_UPDATE',
  'CATEGORY_DELETE',
  'CATEGORY_OVERWRITE_UPDATE',
  'CATEGORY_OVERWRITE_DELETE',
  'ROLE_CREATE',
  'ROLE_UPDATE',
  'ROLE_DELETE',
  'MEMBER_ROLE_ADD',
  'MEMBER_ROLE_REMOVE',
  'MEMBER_NICKNAME_UPDATE',
  'MEMBER_KICK',
  'MEMBER_BAN',
  'MEMBER_UNBAN',
  'MEMBER_TIMEOUT',
  'MEMBER_VOICE_MUTE',
  'MEMBER_VOICE_DEAFEN',
  'MEMBER_VOICE_MOVE',
  'MEMBER_VOICE_DISCONNECT',
  'VOICE_STATUS_UPDATE',
  'STAGE_START',
  'STAGE_END',
  'STAGE_REMOVE',
  'MESSAGE_DELETE',
  'MESSAGE_BULK_DELETE',
  'MESSAGE_PIN',
  'MESSAGE_UNPIN',
  'MESSAGE_PUBLISH',
  'CHANNEL_FOLLOW',
  'CHANNEL_UNFOLLOW',
  'INVITE_CREATE',
  'INVITE_DELETE',
  'REPORT_RESOLVE',
  'WEBHOOK_CREATE',
  'WEBHOOK_UPDATE',
  'WEBHOOK_TOKEN_RESET',
  'WEBHOOK_DELETE',
  'BOT_ADD',
  'AUTOMOD_RULE_CREATE',
  'AUTOMOD_RULE_UPDATE',
  'AUTOMOD_RULE_DELETE',
  'AUTOMOD_BLOCK',
  'AUTOMOD_TIMEOUT',
  'TEMPLATE_CREATE',
  'TEMPLATE_SYNC',
  'TEMPLATE_DELETE',
  'VANITY_UPDATE',
  'DISCOVERY_UPDATE',
  'DISCOVERY_DELIST',
  'EMOJI_CREATE',
  'EMOJI_UPDATE',
  'EMOJI_DELETE',
  'STICKER_CREATE',
  'STICKER_UPDATE',
  'STICKER_DELETE',
  'SOUND_CREATE',
  'SOUND_UPDATE',
  'SOUND_DELETE',
  'MEMBER_PRUNE',
  'BAN_APPEAL_ACCEPT',
  'BAN_APPEAL_REJECT',
  'SAFETY_UPDATE',
  'ONBOARDING_UPDATE',
  'SERVER_EXPORT',
  'DISCORD_IMPORT',
  'DISCORD_LINK',
  'DISCORD_UNLINK',
  'WIKI_PAGE_CREATE',
  'WIKI_PAGE_UPDATE',
  'WIKI_PAGE_RESTORE',
  'WIKI_PAGE_DELETE',
  'BOARD_CARD_DELETE',
] as const;
export type AuditAction = (typeof auditActions)[number];

export interface AuditLogEntry {
  id: string;
  action: AuditAction;
  actor: PublicUser | null;
  targetId: string | null;
  details: Record<string, unknown> | null;
  createdAt: string;
}

export interface Report {
  id: string;
  reporter: PublicUser | null;
  serverId: string | null;
  targetUser: PublicUser | null;
  // Current message when it still exists.
  message: Message | null;
  // What the message said when it was reported.
  messageContent: string | null;
  reason: string;
  category: ReportCategory;
  status: 'OPEN' | 'RESOLVED' | 'DISMISSED';
  resolvedBy: PublicUser | null;
  resolvedAt: string | null;
  createdAt: string;
}

export interface RolesResponse {
  roles: Role[];
}
export interface RoleResponse {
  role: Role;
}
export interface OverwritesResponse {
  overwrites: ChannelOverwrite[];
  // The viewer's own permissions in that channel or category: what they may grant or deny there.
  permissions: string;
}
export interface BansResponse {
  bans: BanInfo[];
}
export interface AuditLogResponse {
  entries: AuditLogEntry[];
  hasMore: boolean;
}
export interface ReportsResponse {
  reports: Report[];
}

// Ban appeals --------------------------------------------------------------------------------
export const banAppealSchema = z.object({
  text: z
    .string()
    .trim()
    .min(10, { error: 'Biraz daha anlat (en az 10 karakter).' })
    .max(1000, { error: 'İtiraz en fazla 1000 karakter olabilir.' }),
});
export const resolveAppealSchema = z.object({
  status: z.enum(['ACCEPTED', 'REJECTED']),
  response: z
    .string()
    .trim()
    .max(500, { error: 'Yanıt en fazla 500 karakter olabilir.' })
    .transform((text) => text || null)
    .nullable()
    .optional(),
});
export type AppealStatus = 'OPEN' | 'ACCEPTED' | 'REJECTED';

export interface BanAppeal {
  id: string;
  serverId: string;
  user: PublicUser;
  text: string;
  status: AppealStatus;
  response: string | null;
  resolvedBy: PublicUser | null;
  resolvedAt: string | null;
  createdAt: string;
  // Null once the ban was lifted some other way.
  banReason: string | null;
}
export interface BanAppealsResponse {
  appeals: BanAppeal[];
}

// A server the viewer is banned from, as the viewer sees it.
export interface MyBan {
  server: ServerSummary;
  reason: string | null;
  bannedAt: string;
  appealsEnabled: boolean;
  appeal: Pick<BanAppeal, 'id' | 'text' | 'status' | 'response' | 'createdAt' | 'resolvedAt'> | null;
}
export interface MyBansResponse {
  bans: MyBan[];
  // Appeals accepted in the last 30 days (the ban is gone), so the appellant sees the answer.
  accepted: (Pick<BanAppeal, 'id' | 'response' | 'resolvedAt'> & { server: ServerSummary })[];
}

// Member prune ---------------------------------------------------------------------------------
// Members without a role who joined at least `days` ago and sent nothing in the server since.
export const pruneSchema = z.object({ days: z.int().min(1).max(365) });
export const PRUNE_DAY_OPTIONS = [7, 14, 30, 90, 180] as const;
export interface PruneResponse {
  count: number;
}

// Insights -------------------------------------------------------------------------------------
export const INSIGHTS_RANGES = [7, 30, 90] as const;
export interface InsightsDay {
  // YYYY-MM-DD (UTC).
  day: string;
  // Members at the end of the day.
  members: number;
  joins: number;
  leaves: number;
  messages: number;
  voiceMinutes: number;
}
export interface InsightsResponse {
  days: InsightsDay[];
  // Only channels the viewer can see, most messages first.
  topChannels: { id: string; name: string; messages: number }[];
}
