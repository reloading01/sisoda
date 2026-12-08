import { z } from 'zod';
import type { Me } from './auth.js';
import { usernameSchema } from './auth.js';
import { aboutSchema } from './community.js';
import { httpsUrlSchema } from './developer.js';
import { roleColorSchema } from './moderation.js';
import { updateAppearanceSchema, type AppearanceSettings } from './appearance.js';

export const userStatusSchema = z.enum(['ONLINE', 'IDLE', 'DND', 'INVISIBLE']);
export type UserStatus = z.infer<typeof userStatusSchema>;

// Who may send the user a friend request.
export const friendRequestPrivacySchema = z.enum(['EVERYONE', 'FRIENDS_OF_FRIENDS', 'SERVER_MEMBERS', 'NOBODY']);
export type FriendRequestPrivacy = z.infer<typeof friendRequestPrivacySchema>;
// Who sees the profile details (about, links, mutual friends and servers); SERVER_MEMBERS includes friends.
export const profileVisibilitySchema = z.enum(['EVERYONE', 'FRIENDS', 'SERVER_MEMBERS']);
export type ProfileVisibility = z.infer<typeof profileVisibilitySchema>;

function isTimeZone(zone: string) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export const timeZoneSchema = z.string().min(1).max(64).refine(isTimeZone, { error: 'Saat dilimi geçersiz.' });

// Daily "Do not disturb" window in minutes after midnight in timeZone (IANA); start > end wraps past midnight.
export const dndScheduleSchema = z
  .object({
    start: z.int().min(0).max(1439),
    end: z.int().min(0).max(1439),
    timeZone: timeZoneSchema,
  })
  .refine((value) => value.start !== value.end, { error: 'Başlangıç ve bitiş saati aynı olamaz.', path: ['end'] });
export type DndSchedule = z.infer<typeof dndScheduleSchema>;

export function minutesInZone(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date);
  const value = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return value('hour') * 60 + value('minute');
}

export function inDndWindow(schedule: DndSchedule, date = new Date()) {
  const now = minutesInZone(date, schedule.timeZone);
  return schedule.start < schedule.end ? now >= schedule.start && now < schedule.end : now >= schedule.start || now < schedule.end;
}

// What other users see. INVISIBLE and "no connected socket" both show as OFFLINE; IDLE is also
// set automatically while every tab of an ONLINE user has been inactive.
export type Presence = 'ONLINE' | 'IDLE' | 'DND' | 'OFFLINE';

export interface CustomStatus {
  text: string;
  expiresAt: string | null;
}

export const customStatusSchema = z.object({
  text: z
    .string()
    .trim()
    .min(1, { error: 'Durum mesajını gir.' })
    .max(128, { error: 'Durum mesajı en fazla 128 karakter olabilir.' }),
  // Minutes from now; null keeps it until the user clears it.
  expiresInMinutes: z
    .int()
    .min(1)
    .max(60 * 24 * 7)
    .nullable(),
});

// Control and invisible format characters would allow blank or look-alike text.
const visibleText = (max: number, error: string) =>
  z
    .string()
    .transform((text) => text.replace(/[\p{Cc}\p{Cf}]/gu, '').trim())
    .pipe(z.string().max(max, { error }));

export const displayNameSchema = visibleText(32, 'Görünen ad en fazla 32 karakter olabilir.')
  .transform((name) => name || null)
  .nullable();
export const pronounsSchema = visibleText(40, 'Zamirler en fazla 40 karakter olabilir.')
  .transform((pronouns) => pronouns || null)
  .nullable();

export interface ProfileTheme {
  primary: string;
  accent: string;
}
export const profileThemeSchema = z.object({ primary: roleColorSchema.unwrap(), accent: roleColorSchema.unwrap() }).nullable();

export interface ProfileLink {
  label: string;
  url: string;
}
export const PROFILE_LINKS_MAX = 5;
export const profileLinkSchema = z.object({
  label: visibleText(32, 'Bağlantı adı en fazla 32 karakter olabilir.').pipe(z.string().min(1, { error: 'Bağlantıya bir ad ver.' })),
  url: z.string().trim().pipe(httpsUrlSchema.max(512, { error: 'Adres en fazla 512 karakter olabilir.' })),
});
export const profileLinksSchema = z
  .array(profileLinkSchema)
  .max(PROFILE_LINKS_MAX, { error: `En fazla ${PROFILE_LINKS_MAX} bağlantı ekleyebilirsin.` });

// Day and month only, never the year. 29 February is celebrated on the 28th in other years.
export interface Birthday {
  day: number;
  month: number;
}
const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
export const birthdaySchema = z
  .object({ day: z.int().min(1).max(31), month: z.int().min(1).max(12) })
  .refine((value) => value.day <= (DAYS_IN_MONTH[value.month - 1] ?? 0), { error: 'Bu ayda o gün yok.', path: ['day'] });

// Whether the birthday falls on the given local date (month 1-12).
export function isBirthdayOn(birthday: Birthday, day: number, month: number, year: number) {
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  if (birthday.month === 2 && birthday.day === 29 && !leap) return month === 2 && day === 28;
  return birthday.day === day && birthday.month === month;
}

export const updateProfileSchema = z
  .object({
    username: usernameSchema,
    displayName: displayNameSchema,
    pronouns: pronounsSchema,
    status: userStatusSchema,
    customStatus: customStatusSchema.nullable(),
    about: aboutSchema,
    bannerColor: roleColorSchema,
    theme: profileThemeSchema,
    links: profileLinksSchema,
    friendRequestPrivacy: friendRequestPrivacySchema,
    profileVisibility: profileVisibilitySchema,
    allowClips: z.boolean(),
    dndSchedule: dndScheduleSchema.nullable(),
    birthday: birthdaySchema.nullable(),
    birthdayVisible: z.boolean(),
  })
  .partial()
  .refine((value) => Object.values(value).some((v) => v !== undefined), { error: 'Değişiklik yok.' });
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

// Avatars: the API re-encodes accepted images to 256x256 WebP, like server icons.
export const AVATAR_MAX_BYTES = 4 * 1024 * 1024;
// Profile and server banners: re-encoded to a 960x384 WebP of the first frame.
export const BANNER_MAX_BYTES = 8 * 1024 * 1024;

export const TRUSTED_DOMAINS_MAX = 200;
// POST /api/users/me/trusted-domains: a hostname from a link the user chose to trust.
export const trustDomainSchema = z.object({
  domain: z
    .string()
    .trim()
    .toLowerCase()
    .max(253)
    .regex(/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/, { error: 'Geçersiz alan adı.' }),
});

export const userNoteSchema = z.object({
  // An empty note deletes it.
  note: z.string().trim().max(256, { error: 'Not en fazla 256 karakter olabilir.' }),
});

// Per-user settings kept by the API so every device shares them.
export const skinTones = ['none', 'light', 'medium-light', 'medium', 'medium-dark', 'dark'] as const;
export type SkinTone = (typeof skinTones)[number];
export interface UserPreferences {
  emojiSkinTone: SkinTone;
  // A notification when a friend comes online (at most once an hour per friend).
  notifyFriendOnline: boolean;
  // A daily push summing up new highlights ("Öne çıkanlar").
  highlightDigest: boolean;
  // Push notifications show the message text; off, they only say who wrote.
  notificationPreview: boolean;
  // Others see what the user is playing or listening to.
  shareActivity: boolean;
  // Others see "yazıyor" while the user types.
  sendTyping: boolean;
  // Friends see which voice channel the user is in.
  showVoiceStatus: boolean;
  // Friends may add the user to group DMs, call them and send server invites in DMs.
  allowGroupDms: boolean;
  allowCalls: boolean;
  allowServerInvites: boolean;
  // @everyone/@here and role mentions never count as mentions, in every server.
  suppressEveryone: boolean;
  suppressRoles: boolean;
  // Mails: sign-in from a new device, reminder of an event the user said they attend.
  emailNewLogin: boolean;
  emailEventReminders: boolean;
  appearance: AppearanceSettings;
}
export const updatePreferencesSchema = z
  .object({
    emojiSkinTone: z.enum(skinTones),
    notifyFriendOnline: z.boolean(),
    highlightDigest: z.boolean(),
    notificationPreview: z.boolean(),
    shareActivity: z.boolean(),
    sendTyping: z.boolean(),
    showVoiceStatus: z.boolean(),
    allowGroupDms: z.boolean(),
    allowCalls: z.boolean(),
    allowServerInvites: z.boolean(),
    suppressEveryone: z.boolean(),
    suppressRoles: z.boolean(),
    emailNewLogin: z.boolean(),
    emailEventReminders: z.boolean(),
    appearance: updateAppearanceSchema,
  })
  .partial()
  .refine((value) => Object.values(value).some((v) => v !== undefined), { error: 'Değişiklik yok.' });

// Favorites: channels and DMs listed in "Favoriler"; pinned DMs stay on top of the DM list.
// GET /api/favorites; PUT/DELETE /api/favorites/:channelId and /api/dms/:channelId/pin.
export const FAVORITES_MAX = 100;
export interface FavoriteChannel {
  id: string;
  // A ChannelType; DM and GROUP_DM have serverId null and take their name from the DM list.
  type: string;
  serverId: string | null;
  serverName: string | null;
  name: string;
}
export interface FavoritesResponse {
  // Oldest favorite first; channels the user can no longer see are left out.
  channels: FavoriteChannel[];
  pinnedDmIds: string[];
}

// "Oynuyor" comes from the desktop app's game detection. "Dinliyor" comes from a linked Spotify or
// Last.fm account, or from the Spotify app the desktop app sees; only the freshest one is shown.
export type ListeningSource = 'SPOTIFY' | 'LASTFM';
export type Activity =
  | { type: 'PLAYING'; name: string; startedAt: string }
  | {
      type: 'LISTENING';
      source: ListeningSource;
      track: string;
      artists: string;
      album: string | null;
      // The track on open.spotify.com or last.fm.
      url: string | null;
      startedAt: string;
      // null when the source does not tell where in the track the user is (Last.fm, Spotify's window title).
      endsAt: string | null;
    };

// POST socket event activity:set from the desktop app; null clears it.
export const ACTIVITY_NAME_MAX = 64;
export const playingActivitySchema = z
  .object({ name: visibleText(ACTIVITY_NAME_MAX, 'Oyun adı en fazla 64 karakter olabilir.').pipe(z.string().min(1)) })
  .nullable();

// Socket event activity:listening from the desktop app: what the Spotify app plays; null clears it.
export const LISTENING_TEXT_MAX = 200;
export const desktopListeningSchema = z
  .object({
    track: visibleText(LISTENING_TEXT_MAX, 'Şarkı adı çok uzun.').pipe(z.string().min(1)),
    artists: visibleText(LISTENING_TEXT_MAX, 'Sanatçı adı çok uzun.'),
    album: visibleText(LISTENING_TEXT_MAX, 'Albüm adı çok uzun.').nullable(),
    // The <id> of spotify:track:<id>, when the app tells it.
    spotifyTrackId: z.string().regex(/^[A-Za-z0-9]{22}$/).nullable(),
    // Both or neither: only the macOS app tells them.
    positionMs: z.number().int().min(0).max(86_400_000).nullable(),
    durationMs: z.number().int().min(1).max(86_400_000).nullable(),
  })
  .nullable();
export type DesktopListening = NonNullable<z.infer<typeof desktopListeningSchema>>;

export interface PresenceInfo {
  presence: Presence;
  customStatus: CustomStatus | null;
  // Empty while offline, invisible, or when the user hides their activity.
  activities: Activity[];
}

// Account connections shown on the profile. Steam links over OpenID 2.0; Spotify and GitHub need
// the instance's OAuth app keys, Last.fm an API key; each is hidden while its key is missing.
export const connectionProviders = ['SPOTIFY', 'STEAM', 'GITHUB', 'LASTFM'] as const;
export type ConnectionProvider = (typeof connectionProviders)[number];
export interface Connection {
  provider: ConnectionProvider;
  name: string;
  url: string | null;
  // Shown on the profile card.
  visible: boolean;
  // Spotify and Last.fm: the listening activity comes from this account.
  showActivity: boolean;
}
export interface ConnectionsResponse {
  // Providers this instance can link.
  available: ConnectionProvider[];
  connections: Connection[];
}
export const updateConnectionSchema = z
  .object({ visible: z.boolean(), showActivity: z.boolean() })
  .partial()
  .refine((value) => Object.values(value).some((v) => v !== undefined), { error: 'Değişiklik yok.' });
// POST /api/connections/lastfm: reading public scrobbles needs no sign-in, so the name is enough.
export const lastfmConnectSchema = z.object({
  username: z
    .string()
    .trim()
    .regex(/^[A-Za-z][A-Za-z0-9_-]{1,14}$/, { error: 'Last.fm kullanıcı adı 2-15 karakterdir ve harfle başlar.' }),
});
// POST /api/connections/:provider/start: the provider's sign-in page to open.
export interface ConnectionStartResponse {
  url: string;
}

// Earned, never bought: worked out from the account each time a profile is read.
export const badges = ['STAFF', 'EARLY_MEMBER', 'BOT_DEVELOPER', 'SERVER_OWNER', 'MODERATOR'] as const;
export type Badge = (typeof badges)[number];
// Accounts created before this date are early members.
export const EARLY_MEMBER_BEFORE = '2027-01-01T00:00:00Z';

export interface MeResponse {
  user: Me;
}

// The server whose tag shows next to the name; null hides it.
export const userTagSchema = z.object({ serverId: z.uuid().nullable() });

// GET /api/users/me/server-profiles: what the user shows in each server they are in.
export interface ServerProfile {
  serverId: string;
  nickname: string | null;
  // False while the user lacks the CHANGE_NICKNAME permission there.
  canChangeNickname: boolean;
}
export interface ServerProfilesResponse {
  profiles: ServerProfile[];
}
