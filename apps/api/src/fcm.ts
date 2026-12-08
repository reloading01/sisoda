import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { env } from './env.ts';

// Firebase service account key; read once at start so a missing or broken file stops the API loudly.
const account = env.FCM_SERVICE_ACCOUNT_FILE
  ? z
      .object({ project_id: z.string(), client_email: z.string(), private_key: z.string(), token_uri: z.url() })
      .parse(JSON.parse(readFileSync(env.FCM_SERVICE_ACCOUNT_FILE, 'utf8')))
  : null;

export const fcmEnabled = account !== null;

let cached: { token: string; expiresAt: number } | null = null;

const base64url = (value: string | Buffer) => Buffer.from(value).toString('base64url');

// OAuth 2.0 service-account flow: a signed JWT is traded for an hour-long access token.
async function accessToken() {
  if (!account) throw new Error('FCM is not configured');
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64url(
    JSON.stringify({
      iss: account.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: account.token_uri,
      iat: now,
      exp: now + 3600,
    }),
  );
  const signature = createSign('RSA-SHA256').update(`${header}.${claims}`).sign(account.private_key, 'base64url');
  const res = await fetch(account.token_uri, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${header}.${claims}.${signature}` }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`FCM token request failed: ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { access_token: string; expires_in: number };
  cached = { token: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };
  return cached.token;
}

// Data-only message: the app builds the notification itself (channels, call screen, language).
// 'gone' means the token is no longer valid and should be forgotten.
export async function sendFcm(
  token: string,
  data: Record<string, string>,
  ttlSeconds: number,
  priority: 'HIGH' | 'NORMAL' = 'HIGH',
): Promise<'sent' | 'gone'> {
  if (!account) throw new Error('FCM is not configured');
  const res = await fetch(`${env.FCM_API_URL}/v1/projects/${account.project_id}/messages:send`, {
    method: 'POST',
    headers: { authorization: `Bearer ${await accessToken()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ message: { token, data, android: { priority, ttl: `${ttlSeconds}s` } } }),
    signal: AbortSignal.timeout(10_000),
  });
  if (res.ok) return 'sent';
  const text = await res.text();
  if (res.status === 404 || (res.status === 400 && text.includes('registration token'))) return 'gone';
  throw new Error(`FCM send failed: ${res.status} ${text.slice(0, 300)}`);
}
