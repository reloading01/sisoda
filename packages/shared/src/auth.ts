import { z } from 'zod';
import type { Birthday, CustomStatus, DndSchedule, FriendRequestPrivacy, ProfileLink, ProfileTheme, ProfileVisibility, UserPreferences, UserStatus } from './users.js';

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email({ error: 'Geçerli bir e-posta adresi gir.' }).max(254));

// Lowercase ASCII only so @mentions stay unambiguous.
export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(2, { error: 'Kullanıcı adı en az 2 karakter olmalı.' })
  .max(32, { error: 'Kullanıcı adı en fazla 32 karakter olabilir.' })
  .regex(/^[a-z0-9_.]+$/, { error: 'Kullanıcı adında yalnızca a-z, 0-9, nokta ve alt çizgi olabilir.' });

export const passwordSchema = z
  .string()
  .min(8, { error: 'Şifre en az 8 karakter olmalı.' })
  .max(128, { error: 'Şifre en fazla 128 karakter olabilir.' });

// Ages are the lowest a birth year allows: someone born in 2010 counts as 15 for all of 2026.
export const ageFromBirthYear = (birthYear: number) => new Date().getUTCFullYear() - birthYear - 1;
export const MIN_SIGNUP_AGE = 13;
export const ADULT_AGE = 18;

// Null: the account predates the birth year question; it is not treated as a minor.
export const isMinor = (birthYear: number | null) => birthYear !== null && ageFromBirthYear(birthYear) < ADULT_AGE;

export const birthYearSchema = z
  .int({ error: 'Doğum yılını gir.' })
  .min(1900, { error: 'Geçerli bir doğum yılı gir.' })
  .refine((year) => year <= new Date().getUTCFullYear(), { error: 'Geçerli bir doğum yılı gir.' })
  .refine((year) => ageFromBirthYear(year) >= MIN_SIGNUP_AGE, {
    error: `Sisoda'yı kullanmak için en az ${MIN_SIGNUP_AGE} yaşında olmalısın.`,
  });

export const setBirthYearSchema = z.object({ birthYear: birthYearSchema });

export const registerSchema = z.object({
  email: emailSchema,
  username: usernameSchema,
  password: passwordSchema,
  // For the very first account (the instance admin) this is the setup code printed in the API log.
  // Optional while registration is open.
  inviteCode: z.string().trim().min(1).max(64).optional(),
  birthYear: birthYearSchema.optional(),
  acceptTerms: z.literal(true, {
    error: 'Devam etmek için gizlilik politikasını ve kullanım şartlarını kabul etmelisin.',
  }),
});
export type RegisterInput = z.infer<typeof registerSchema>;

export const loginSchema = z.object({
  // An email or a username; the key stays `email` so installed app builds keep signing in.
  email: z.string().trim().toLowerCase().min(1, { error: 'E-posta adresini veya kullanıcı adını gir.' }).max(254),
  password: z.string().min(1, { error: 'Şifreni gir.' }).max(128),
});
export type LoginInput = z.infer<typeof loginSchema>;

// A 6-digit authenticator code or a backup code; the API tells them apart.
export const twoFactorCodeSchema = z.string().trim().min(1, { error: 'Doğrulama kodunu gir.' }).max(32);

export const loginTwoFactorSchema = z.object({
  ticket: z.string().min(16).max(128),
  code: twoFactorCodeSchema,
});
export type LoginTwoFactorInput = z.infer<typeof loginTwoFactorSchema>;

// The password was right but the account has 2FA: no session yet, the ticket goes to /api/auth/login/2fa.
export interface TwoFactorChallenge {
  twoFactorRequired: true;
  ticket: string;
  // The account has a passkey that can stand in for the code.
  passkey: boolean;
}

export type LoginResponse = UserResponse | TwoFactorChallenge;

export interface PublicUser {
  id: string;
  username: string;
  // Shown instead of the username when set (a server nickname still wins); see displayNameOf.
  displayName: string | null;
  avatarUrl: string | null;
  // Bot accounts get a BOT badge wherever a name is shown.
  bot: boolean;
  // The server tag the user chose to show next to their name; null while none or that server's tags are off.
  tag: { serverId: string; text: string } | null;
}

export interface Me extends PublicUser {
  email: string;
  isAdmin: boolean;
  createdAt: string;
  status: UserStatus;
  customStatus: CustomStatus | null;
  // Always true when the instance has no SMTP server configured.
  emailVerified: boolean;
  // False when the user never accepted, or accepted an older TERMS_VERSION.
  termsAccepted: boolean;
  twoFactorEnabled: boolean;
  // The address waiting for its confirmation link; the change applies only after it is clicked.
  pendingEmail: string | null;
  friendRequestPrivacy: FriendRequestPrivacy;
  profileVisibility: ProfileVisibility;
  // Whether others in a voice room may include this user in their clips.
  allowClips: boolean;
  dndSchedule: DndSchedule | null;
  about: string | null;
  pronouns: string | null;
  bannerUrl: string | null;
  bannerColor: string | null;
  theme: ProfileTheme | null;
  links: ProfileLink[];
  // The server picked for the name tag, even while that server has its tag turned off.
  tagServerId: string | null;
  // Confirmed being 18 or older; age-restricted channels ask until then.
  ageConfirmed: boolean;
  // Null until the user gives it; set once and never changed by the user.
  birthYear: number | null;
  minor: boolean;
  birthday: Birthday | null;
  // Shown on the profile card and celebrated in servers with a birthday channel.
  birthdayVisible: boolean;
  // Hosts the user chose to open from masked links without the "leaving Sisoda" warning.
  trustedDomains: string[];
  preferences: UserPreferences;
}

export const displayNameOf = (user: Pick<PublicUser, 'username' | 'displayName'>) => user.displayName ?? user.username;

export interface AuthStatusResponse {
  needsSetup: boolean;
  // SMTP is configured: email verification and "forgot password" are available.
  emailEnabled: boolean;
  // Shown on the legal pages as the data controller's contact; null when not configured.
  contactEmail: string | null;
  // Anyone may register; otherwise a registration code is required (setup still needs its code).
  registrationOpen: boolean;
  // The instance has TOTP_ENCRYPTION_KEY set, so users can turn on two-factor authentication.
  twoFactorAvailable: boolean;
}

export interface UserResponse {
  user: Me;
}

export const createRegistrationCodeSchema = z.object({
  maxUses: z.int().min(1).max(1000).nullable(),
  expiresInHours: z
    .int()
    .min(1)
    .max(24 * 365)
    .nullable(),
});
export type CreateRegistrationCodeInput = z.infer<typeof createRegistrationCodeSchema>;

export interface RegistrationCode {
  id: string;
  code: string;
  maxUses: number | null;
  uses: number;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  createdBy: PublicUser;
}

export interface RegistrationCodesResponse {
  codes: RegistrationCode[];
}

export interface RegistrationCodeResponse {
  code: RegistrationCode;
}
