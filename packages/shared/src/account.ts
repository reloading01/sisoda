import { z } from 'zod';
import { emailSchema, passwordSchema, twoFactorCodeSchema } from './auth.js';

// Bumped when the privacy policy or terms change materially; users must accept the new version.
export const TERMS_VERSION = 2;

export const tokenSchema = z.object({ token: z.string().min(16).max(256) });

export const forgotPasswordSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.email({ error: 'Geçerli bir e-posta adresi gir.' }).max(254)),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(16).max(256),
  password: passwordSchema,
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, { error: 'Mevcut şifreni gir.' }).max(128),
  newPassword: passwordSchema,
  // Required by the API while two-factor authentication is on.
  code: twoFactorCodeSchema.optional(),
});
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

// Also confirms freezing the account.
export const deleteAccountSchema = z.object({
  password: z.string().min(1, { error: 'Şifreni gir.' }).max(128),
  code: twoFactorCodeSchema.optional(),
});
export type DeleteAccountInput = z.infer<typeof deleteAccountSchema>;

// Turning 2FA on (with a code from the new secret), off, or regenerating backup codes.
export const twoFactorActionSchema = z.object({
  password: z.string().min(1, { error: 'Şifreni gir.' }).max(128),
  code: twoFactorCodeSchema,
});
export type TwoFactorActionInput = z.infer<typeof twoFactorActionSchema>;

export const TWO_FACTOR_BACKUP_CODE_COUNT = 10;

export interface TwoFactorSetupResponse {
  // Base32, for typing into the authenticator by hand.
  secret: string;
  uri: string;
  // data:image/svg+xml URL of the otpauth URI as a QR code.
  qr: string;
}

// Shown once; the API keeps only their hashes.
export interface TwoFactorBackupCodesResponse {
  backupCodes: string[];
}

export const changeEmailSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, { error: 'Şifreni gir.' }).max(128),
  code: twoFactorCodeSchema.optional(),
});
export type ChangeEmailInput = z.infer<typeof changeEmailSchema>;

export const sessionClients = ['web', 'desktop', 'android', 'ios'] as const;
export type SessionClient = (typeof sessionClients)[number];

// Read from the User-Agent the session started with; no IP or location is kept.
export interface SessionInfo {
  id: string;
  current: boolean;
  client: SessionClient;
  browser: string | null;
  os: string | null;
  createdAt: string;
  lastActiveAt: string;
}

export interface SessionsResponse {
  sessions: SessionInfo[];
}

export const PASSKEYS_MAX = 20;
export const passkeyNameSchema = z
  .string()
  .trim()
  .min(1, { error: 'Anahtara bir ad ver.' })
  .max(64, { error: 'Ad en fazla 64 karakter olabilir.' });
export const renamePasskeySchema = z.object({ name: passkeyNameSchema });

export interface Passkey {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  // Synced by a password manager or the platform (iCloud Keychain, Google Password Manager).
  synced: boolean;
}

export interface PasskeysResponse {
  passkeys: Passkey[];
}

export interface PasskeyResponse {
  passkey: Passkey;
}

// The browser's PublicKeyCredential as JSON; the API verifies the rest of it.
export const webAuthnCredentialSchema = z.looseObject({
  id: z.string().min(1).max(1400),
  rawId: z.string().min(1).max(1400),
  type: z.literal('public-key'),
  response: z.looseObject({}),
});

export const registerPasskeySchema = z.object({ credential: webAuthnCredentialSchema });

// `options` is PublicKeyCredentialCreationOptionsJSON or PublicKeyCredentialRequestOptionsJSON.
export interface WebAuthnOptionsResponse {
  options: Record<string, unknown>;
}

// Signing in with a passkey alone: the challenge is bound to `flow`.
export interface PasskeyLoginOptionsResponse extends WebAuthnOptionsResponse {
  flow: string;
}

export const passkeyLoginSchema = z.object({ flow: z.string().min(16).max(128), credential: webAuthnCredentialSchema });
export const passkeyTwoFactorSchema = z.object({ ticket: z.string().min(16).max(128), credential: webAuthnCredentialSchema });
export const passkeyTicketSchema = z.object({ ticket: z.string().min(16).max(128) });
