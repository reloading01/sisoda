import { z } from 'zod';
import type { PublicUser } from './auth.js';
import type { Presence } from './users.js';

export const ADMIN_PAGE_SIZE = 50;

export const adminListQuerySchema = z.object({
  q: z.string().trim().max(100).default(''),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});
export type AdminListQuery = z.infer<typeof adminListQuerySchema>;

export const adminUserFilters = ['all', 'admins', 'bots', 'suspended', 'twoFactor'] as const;
export const adminUserSorts = ['newest', 'oldest', 'name'] as const;
export const adminUsersQuerySchema = adminListQuerySchema.extend({
  filter: z.enum(adminUserFilters).default('all'),
  sort: z.enum(adminUserSorts).default('newest'),
});

export const adminServerFilters = ['all', 'listed', 'delisted'] as const;
export const adminServerSorts = ['newest', 'oldest', 'name', 'members'] as const;
export const adminServersQuerySchema = adminListQuerySchema.extend({
  filter: z.enum(adminServerFilters).default('all'),
  sort: z.enum(adminServerSorts).default('newest'),
});

export const suspendUserSchema = z.object({
  reason: z
    .string()
    .trim()
    .max(500, { error: 'Sebep en fazla 500 karakter olabilir.' })
    .transform((value) => value || null),
  // null = until an admin lifts it.
  durationHours: z
    .int()
    .min(1)
    .max(24 * 365)
    .nullable()
    .default(null),
});
export type SuspendUserInput = z.input<typeof suspendUserSchema>;

export const setAdminSchema = z.object({ isAdmin: z.boolean() });
export type SetAdminInput = z.infer<typeof setAdminSchema>;

// GET/PUT /api/admin/settings
export const instanceSettingsSchema = z.object({ registrationOpen: z.boolean() });
export type InstanceSettings = z.infer<typeof instanceSettingsSchema>;

// Bots are counted only in `bots` and `suspended`. Session-based numbers only see sessions that
// still exist: logging out deletes the row.
export interface AdminOverview {
  users: { total: number; bots: number; activeLast7Days: number; suspended: number; connectedNow: number };
  servers: number;
  messages: { total: number; last24Hours: number };
  attachments: { count: number; bytes: number };
  // Open reports in the instance queue (DMs and reports without a server).
  openReports: number;
  activeRegistrationCodes: number;
  feedback: number;
}

export interface AdminUser extends PublicUser {
  email: string;
  isAdmin: boolean;
  createdAt: string;
  // Latest use of any remaining session; null when the user has none (logged out, or a bot).
  lastSeenAt: string | null;
  presence: Presence;
  suspendedAt: string | null;
  suspensionReason: string | null;
  suspendedUntil: string | null;
  twoFactorEnabled: boolean;
  botOwner: PublicUser | null;
  ownedServers: number;
}

export interface AdminUsersResponse {
  users: AdminUser[];
  total: number;
}

export interface AdminServer {
  id: string;
  name: string;
  iconUrl: string | null;
  owner: PublicUser;
  memberCount: number;
  createdAt: string;
  // The owner turned on discovery listing; delisted: an admin took it off.
  discovery: { enabled: boolean; delisted: boolean } | null;
}

export const FEEDBACK_MAX_LENGTH = 2000;
export const feedbackSchema = z.object({
  message: z
    .string()
    .trim()
    .min(1, { error: 'Bir şeyler yaz.' })
    .max(FEEDBACK_MAX_LENGTH, { error: `Geri bildirim en fazla ${FEEDBACK_MAX_LENGTH} karakter olabilir.` }),
  page: z.string().max(300).nullable(),
});
export type FeedbackInput = z.infer<typeof feedbackSchema>;

export interface FeedbackEntry {
  id: string;
  user: PublicUser;
  message: string;
  page: string | null;
  createdAt: string;
}
export interface FeedbackListResponse {
  feedback: FeedbackEntry[];
  total: number;
}

export interface AdminServersResponse {
  servers: AdminServer[];
  total: number;
}
