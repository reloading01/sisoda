import { randomBytes } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { SessionClient } from '@sisoda/shared';
import { hashToken } from './auth.ts';
import { prisma } from './db.ts';
import type { User } from './generated/prisma/client.ts';
import { requestLanguage } from './i18n.ts';
import { mailEnabled, sendNewLoginMail } from './mail.ts';

const DEVICE_COOKIE = 'sisoda_did';
const DEVICE_COOKIE_MAX_AGE = 400 * 24 * 60 * 60;
const DEVICE_ID = /^[\w-]{43}$/;

interface DeviceDescription {
  client: SessionClient;
  browser: string | null;
  os: string | null;
}

const browsers: [RegExp, string][] = [
  [/Edg(A|iOS)?\//, 'Edge'],
  [/(OPR|Opera)\//, 'Opera'],
  [/(Firefox|FxiOS)\//, 'Firefox'],
  [/SamsungBrowser\//, 'Samsung Internet'],
  [/(Chrome|CriOS)\//, 'Chrome'],
  [/Version\/[\d.]+.*Safari\//, 'Safari'],
];

const systems: [RegExp, string][] = [
  [/Windows NT/, 'Windows'],
  [/Android/, 'Android'],
  [/(iPhone|iPad|iPod)/, 'iOS'],
  [/CrOS/, 'ChromeOS'],
  [/Mac OS X|Macintosh/, 'macOS'],
  [/Linux/, 'Linux'],
];

// The phone app sends "SisodaAndroid/<version> (Android <release>; <model>)" or "SisodaIOS/<version> (iOS <release>)";
// okhttp is React Native's default on Android.
export function describeUserAgent(userAgent: string | null): DeviceDescription {
  const ua = userAgent ?? '';
  const android = /^SisodaAndroid\/\S+ \(Android ([^;)]+)(?:; ([^)]+))?\)/.exec(ua);
  if (android) return { client: 'android', browser: android[2]?.trim() || null, os: `Android ${android[1]}` };
  const ios = /^SisodaIOS\/\S+ \(iOS ([^)]+)\)/.exec(ua);
  if (ios) return { client: 'ios', browser: null, os: `iOS ${ios[1]}` };
  if (/^okhttp\//.test(ua)) return { client: 'android', browser: null, os: 'Android' };
  const os = systems.find(([pattern]) => pattern.test(ua))?.[1] ?? null;
  if (/Electron\//.test(ua)) return { client: 'desktop', browser: null, os };
  return { client: 'web', browser: browsers.find(([pattern]) => pattern.test(ua))?.[1] ?? null, os };
}

// Every browser or app gets a long-lived random id; a sign-in from an id the account hasn't used yet
// is a new device and gets an email, unless the account had no devices before (first login).
export async function noteDevice(request: FastifyRequest, reply: FastifyReply, user: Pick<User, 'id' | 'email' | 'username' | 'emailNewLogin'>) {
  const presented = request.cookies[DEVICE_COOKIE];
  const deviceId = presented && DEVICE_ID.test(presented) ? presented : randomBytes(32).toString('base64url');
  reply.setCookie(DEVICE_COOKIE, deviceId, { httpOnly: true, secure: true, sameSite: 'strict', path: '/api/auth', maxAge: DEVICE_COOKIE_MAX_AGE });
  const deviceHash = hashToken(deviceId);
  const { count } = await prisma.knownDevice.updateMany({ where: { userId: user.id, deviceHash }, data: { lastSeenAt: new Date() } });
  if (count > 0) return;
  const hadDevices = (await prisma.knownDevice.count({ where: { userId: user.id } })) > 0;
  await prisma.knownDevice.createMany({ data: { userId: user.id, deviceHash }, skipDuplicates: true });
  if (!hadDevices || !mailEnabled || !user.emailNewLogin) return;
  sendNewLoginMail(user.email, user.username, describeUserAgent(request.headers['user-agent'] ?? null), new Date(), requestLanguage(request)).catch(
    (err: unknown) => request.log.error({ err }, 'new login mail failed'),
  );
}
