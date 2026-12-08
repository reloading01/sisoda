import { createPrivateKey, createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { connect, type ClientHttp2Session } from 'node:http2';
import { env } from './env.ts';

// Read once at start so a missing or broken key stops the API loudly.
const key = env.APNS_KEY_FILE ? createPrivateKey(readFileSync(env.APNS_KEY_FILE, 'utf8')) : null;
if (key && (!env.APNS_KEY_ID || !env.APNS_TEAM_ID)) throw new Error('APNS_KEY_ID and APNS_TEAM_ID are required with APNS_KEY_FILE');

export const apnsEnabled = key !== null;

// Apple accepts a provider token for up to an hour and rejects one refreshed more often than every 20 minutes.
let cached: { token: string; issuedAt: number } | null = null;
function providerToken() {
  if (!key) throw new Error('APNs is not configured');
  const now = Math.floor(Date.now() / 1000);
  if (cached && now - cached.issuedAt < 50 * 60) return cached.token;
  const header = Buffer.from(JSON.stringify({ alg: 'ES256', kid: env.APNS_KEY_ID })).toString('base64url');
  const claims = Buffer.from(JSON.stringify({ iss: env.APNS_TEAM_ID, iat: now })).toString('base64url');
  const signature = createSign('SHA256').update(`${header}.${claims}`).sign({ key, dsaEncoding: 'ieee-p1363' }, 'base64url');
  cached = { token: `${header}.${claims}.${signature}`, issuedAt: now };
  return cached.token;
}

let session: ClientHttp2Session | null = null;
function client() {
  if (!session || session.closed || session.destroyed) {
    session = connect(env.APNS_HOST);
    session.on('error', () => session?.destroy());
    session.on('goaway', () => session?.close());
  }
  return session;
}

export interface ApnsAlert {
  title: string;
  body: string;
  // A newer push with the same id replaces the shown one.
  collapseId: string;
  // Groups the notifications of one conversation.
  threadId: string;
  url: string;
  sender?: { id: string; avatar: string };
  // Set for group DMs and server channels.
  group?: { id: string; name: string; avatar: string };
}

// 'gone' means the token is no longer valid and should be forgotten.
export function sendApns(token: string, alert: ApnsAlert, ttlSeconds: number): Promise<'sent' | 'gone'> {
  // expo-notifications hands `body` to the app as the notification's data.
  // mutable-content lets the notification extension add the sender's avatar; it reads `sender` and `group`.
  const payload = JSON.stringify({
    aps: { alert: { title: alert.title, body: alert.body }, sound: 'default', 'thread-id': alert.threadId, 'mutable-content': 1 },
    body: { url: alert.url },
    ...(alert.sender && { sender: alert.sender }),
    ...(alert.group && { group: alert.group }),
  });
  return new Promise((resolve, reject) => {
    const request = client().request({
      ':method': 'POST',
      ':path': `/3/device/${token}`,
      authorization: `bearer ${providerToken()}`,
      'apns-topic': env.APNS_TOPIC,
      'apns-push-type': 'alert',
      'apns-priority': '10',
      'apns-expiration': String(Math.floor(Date.now() / 1000) + ttlSeconds),
      'apns-collapse-id': alert.collapseId.slice(0, 64),
      'content-type': 'application/json',
    });
    request.setTimeout(10_000, () => request.close());
    let status = 0;
    let text = '';
    request.on('response', (headers) => (status = Number(headers[':status'])));
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => (text += chunk));
    request.on('error', reject);
    request.on('end', () => {
      if (status === 200) return resolve('sent');
      if (status === 410 || (status === 400 && /BadDeviceToken|DeviceTokenNotForTopic/.test(text))) return resolve('gone');
      reject(new Error(`APNs send failed: ${status} ${text.slice(0, 300)}`));
    });
    request.end(payload);
  });
}
