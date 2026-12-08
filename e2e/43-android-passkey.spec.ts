import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { admin, loginAs, register, resetRateLimits, verifyEmail } from './helpers';

// Android's Credential Manager can't run here, so a software authenticator answers the way it does:
// clientDataJSON carries the signing certificate's hash instead of the site's origin.
test.describe.configure({ mode: 'serial' });

const user = { email: 'android-passkey@ornek.test', username: 'androidpasskey', password: 'android-sifre-1' };
// SHA-256 of the certificate in docker-compose.yml's ANDROID_CERT_SHA256 default, base64url.
const appOrigin = 'android:apk-key-hash:439IDx-ajyvV96ZWGtNzGLL85VG9sPw732jHIWDtIbc';
const otherAppOrigin = `android:apk-key-hash:${randomBytes(32).toString('base64url')}`;
const rpId = 'localhost';

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest();
const b64 = (data: Buffer) => data.toString('base64url');
const cborHead = (major: number, length: number) =>
  length < 24 ? Buffer.from([(major << 5) | length]) : length < 256 ? Buffer.from([(major << 5) | 24, length]) : Buffer.from([(major << 5) | 25, length >> 8, length & 0xff]);
const cborBytes = (data: Buffer) => Buffer.concat([cborHead(2, data.length), data]);
const cborText = (text: string) => Buffer.concat([cborHead(3, text.length), Buffer.from(text)]);

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const credentialId = randomBytes(16);
let counter = 0;

function clientData(type: 'webauthn.create' | 'webauthn.get', challenge: string, origin: string) {
  return Buffer.from(JSON.stringify({ type, challenge, origin, androidPackageName: 'app.sisoda' }));
}

function authData(attested: boolean) {
  const count = Buffer.alloc(4);
  count.writeUInt32BE(counter++);
  const head = Buffer.concat([sha256(Buffer.from(rpId)), Buffer.from([attested ? 0x45 : 0x05]), count]);
  if (!attested) return head;
  const jwk = publicKey.export({ format: 'jwk' });
  // COSE EC2 key: {1: 2 (EC2), 3: -7 (ES256), -1: 1 (P-256), -2: x, -3: y}
  const coseKey = Buffer.concat([
    Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21]),
    cborBytes(Buffer.from(jwk.x!, 'base64url')),
    Buffer.from([0x22]),
    cborBytes(Buffer.from(jwk.y!, 'base64url')),
  ]);
  const idLength = Buffer.alloc(2);
  idLength.writeUInt16BE(credentialId.length);
  return Buffer.concat([head, Buffer.alloc(16), idLength, credentialId, coseKey]);
}

function registration(challenge: string, origin: string) {
  const attestationObject = Buffer.concat([
    Buffer.from([0xa3]),
    cborText('fmt'),
    cborText('none'),
    cborText('attStmt'),
    Buffer.from([0xa0]),
    cborText('authData'),
    cborBytes(authData(true)),
  ]);
  return {
    id: b64(credentialId),
    rawId: b64(credentialId),
    type: 'public-key',
    authenticatorAttachment: 'platform',
    clientExtensionResults: {},
    response: { clientDataJSON: b64(clientData('webauthn.create', challenge, origin)), attestationObject: b64(attestationObject), transports: ['internal', 'hybrid'] },
  };
}

function assertion(challenge: string, origin: string) {
  const data = authData(false);
  const client = clientData('webauthn.get', challenge, origin);
  return {
    id: b64(credentialId),
    rawId: b64(credentialId),
    type: 'public-key',
    authenticatorAttachment: 'platform',
    clientExtensionResults: {},
    response: { clientDataJSON: b64(client), authenticatorData: b64(data), signature: b64(sign('sha256', Buffer.concat([data, sha256(client)]), privateKey)) },
  };
}

let page: Page;

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  const adminPage = await (await browser.newContext()).newPage();
  await loginAs(adminPage, admin);
  const { code } = await (await adminPage.request.post('/api/admin/registration-codes', { data: { maxUses: 1, expiresInHours: 1 } })).json();
  await adminPage.context().close();
  page = await (await browser.newContext()).newPage();
  await register(page, user, code.code);
  await verifyEmail(page, user.email);
});

test('a passkey made in the signed Android app registers and signs in; other apps are refused', async () => {
  const userId = (await (await page.request.get('/api/users/me')).json()).user.id;
  const addOptions = async () => (await (await page.request.post('/api/users/me/passkeys/options', { data: { password: user.password } })).json()).options;

  const refused = await page.request.post('/api/users/me/passkeys', { data: { credential: registration((await addOptions()).challenge, otherAppOrigin) } });
  expect(refused.ok()).toBe(false);
  const added = await page.request.post('/api/users/me/passkeys', { data: { credential: registration((await addOptions()).challenge, appOrigin) } });
  expect(added.status()).toBe(201);

  await page.request.post('/api/auth/logout');
  const loginOptions = async () => (await (await page.request.post('/api/auth/passkey/options')).json()) as { flow: string; options: { challenge: string } };
  const other = await loginOptions();
  expect((await page.request.post('/api/auth/passkey', { data: { flow: other.flow, credential: assertion(other.options.challenge, otherAppOrigin) } })).status()).toBe(401);
  const app = await loginOptions();
  const signedIn = await page.request.post('/api/auth/passkey', { data: { flow: app.flow, credential: assertion(app.options.challenge, appOrigin) } });
  expect(signedIn.status()).toBe(200);
  expect((await signedIn.json()).user.id).toBe(userId);
});
