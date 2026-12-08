import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import QRCode from 'qrcode';
import { TWO_FACTOR_BACKUP_CODE_COUNT, type TwoFactorSetupResponse } from '@sisoda/shared';
import { generateCode } from './codes.ts';
import { prisma, redis } from './db.ts';
import { env } from './env.ts';
import { ApiError } from './errors.ts';
import type { User } from './generated/prisma/client.ts';

// RFC 6238 with the parameters every authenticator app defaults to: SHA-1, 6 digits, 30 s.
const STEP_SECONDS = 30;
const ISSUER = 'Sisoda';
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const SETUP_TTL_SECONDS = 10 * 60;

export const twoFactorAvailable = env.TOTP_ENCRYPTION_KEY !== '';

const subkey = (info: string) => Buffer.from(hkdfSync('sha256', env.TOTP_ENCRYPTION_KEY, '', info, 32));
const keys = twoFactorAvailable ? { secret: subkey('sisoda/totp-secret'), backup: subkey('sisoda/backup-code') } : null;

function requireKeys() {
  if (!keys) throw new ApiError(503, 'INTERNAL', 'İki adımlı doğrulama bu sunucuda kapalı.');
  return keys;
}

// Without the key the stored secrets can't be read, and skipping the check would let those accounts in on the password alone.
export async function assertTwoFactorKey() {
  if (twoFactorAvailable) return;
  const enabled = await prisma.user.count({ where: { twoFactorEnabledAt: { not: null } } });
  if (enabled > 0) {
    throw new Error(
      `TOTP_ENCRYPTION_KEY tanımlı değil ama ${enabled} hesapta iki adımlı doğrulama açık. Eski anahtarı .env dosyasına geri koy.`,
    );
  }
}

const codeError = (message: string) => new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { code: message });
export const wrongCode = () => codeError('Kod hatalı.');

export const twoFactorOff = {
  twoFactorSecret: null,
  twoFactorEnabledAt: null,
  twoFactorLastStep: null,
  twoFactorBackupCodes: [],
} satisfies Partial<User>;

function base32(bytes: Buffer) {
  let out = '';
  let value = 0;
  let bits = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  return bits > 0 ? out + BASE32[(value << (5 - bits)) & 31] : out;
}

const currentStep = () => Math.floor(Date.now() / 1000 / STEP_SECONDS);

function hotp(secret: Buffer, step: number) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', secret).update(counter).digest();
  const offset = mac.readUInt8(mac.length - 1) & 0xf;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

// The step (±1 around now, after lastStep) whose code matches, or null.
function matchingStep(secret: Buffer, code: string, lastStep: number | null) {
  const now = currentStep();
  for (const step of [now - 1, now, now + 1]) {
    if (lastStep !== null && step <= lastStep) continue;
    if (timingSafeEqual(Buffer.from(hotp(secret, step)), Buffer.from(code))) return step;
  }
  return null;
}

// The user id is the associated data, so a ciphertext copied onto another row fails to decrypt.
function encryptSecret(secret: Buffer, userId: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', requireKeys().secret, iv).setAAD(Buffer.from(userId));
  const data = Buffer.concat([cipher.update(secret), cipher.final()]);
  return ['v1', iv, data, cipher.getAuthTag()].map((part) => (typeof part === 'string' ? part : part.toString('base64url'))).join('.');
}

function decryptSecret(stored: string, userId: string) {
  const [version, iv, data, tag] = stored.split('.');
  if (version !== 'v1' || !iv || !data || !tag) throw new Error('unknown two-factor secret format');
  const decipher = createDecipheriv('aes-256-gcm', requireKeys().secret, Buffer.from(iv, 'base64url'))
    .setAAD(Buffer.from(userId))
    .setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]);
}

// Keyed, so a leaked database alone is not enough to test guesses offline.
const hashBackupCode = (code: string) =>
  createHmac('sha256', requireKeys().backup).update(code.toLowerCase().replace(/[^a-z0-9]/g, '')).digest('hex');

export function newBackupCodes() {
  const codes = Array.from({ length: TWO_FACTOR_BACKUP_CODE_COUNT }, () => generateCode(10));
  return { codes: codes.map((code) => `${code.slice(0, 5)}-${code.slice(5)}`), hashes: codes.map(hashBackupCode) };
}

const setupKey = (userId: string) => `sisoda-2fa-setup:${userId}`;

export async function startSetup(user: User): Promise<TwoFactorSetupResponse> {
  requireKeys();
  const secret = randomBytes(20);
  await redis.set(setupKey(user.id), secret.toString('hex'), 'EX', SETUP_TTL_SECONDS);
  const encoded = base32(secret);
  const params = new URLSearchParams({ secret: encoded, issuer: ISSUER, algorithm: 'SHA1', digits: '6', period: String(STEP_SECONDS) });
  const uri = `otpauth://totp/${encodeURIComponent(ISSUER)}:${encodeURIComponent(user.username)}?${params}`;
  const svg = await QRCode.toString(uri, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 });
  return { secret: encoded, uri, qr: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}` };
}

// Turns 2FA on with the pending secret once a code from it checks out; returns the backup codes.
export async function finishSetup(user: User, code: string) {
  const pending = await redis.get(setupKey(user.id));
  if (!pending) throw codeError('Kurulumun süresi doldu, baştan başla.');
  const step = /^\d{6}$/.test(code) ? matchingStep(Buffer.from(pending, 'hex'), code, null) : null;
  if (step === null) throw wrongCode();
  const backup = newBackupCodes();
  const { count } = await prisma.user.updateMany({
    where: { id: user.id, twoFactorEnabledAt: null },
    data: {
      twoFactorSecret: encryptSecret(Buffer.from(pending, 'hex'), user.id),
      twoFactorEnabledAt: new Date(),
      twoFactorLastStep: step,
      twoFactorBackupCodes: backup.hashes,
    },
  });
  if (count === 0) throw new ApiError(409, 'CONFLICT', 'İki adımlı doğrulama zaten açık.');
  await redis.del(setupKey(user.id));
  return backup.codes;
}

// A fresh authenticator code or an unused backup code, which is used up. The conditional updates
// make each step and each backup code count once even under concurrent requests.
export async function consumeTwoFactorCode(user: User, input: string) {
  const code = input.replace(/\s/g, '');
  if (/^\d{6}$/.test(code)) {
    if (!user.twoFactorSecret) return false;
    const step = matchingStep(decryptSecret(user.twoFactorSecret, user.id), code, user.twoFactorLastStep);
    if (step === null) return false;
    const updated = await prisma.$executeRaw`
      UPDATE users SET two_factor_last_step = ${step}
      WHERE id = ${user.id}::uuid AND (two_factor_last_step IS NULL OR two_factor_last_step < ${step})`;
    return updated === 1;
  }
  const hash = hashBackupCode(code);
  const updated = await prisma.$executeRaw`
    UPDATE users SET two_factor_backup_codes = array_remove(two_factor_backup_codes, ${hash})
    WHERE id = ${user.id}::uuid AND ${hash} = ANY(two_factor_backup_codes)`;
  return updated === 1;
}

// For sensitive account actions: passes when 2FA is off, otherwise needs a valid code.
export async function requireTwoFactorCode(user: User, code: string | undefined) {
  if (!user.twoFactorEnabledAt) return;
  if (!code) throw codeError('Doğrulama kodunu gir.');
  if (!(await consumeTwoFactorCode(user, code))) throw wrongCode();
}
