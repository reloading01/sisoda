import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, latestMailLink, login, loginAs, register, resetRateLimits, verifyEmail } from './helpers';

// Runs after 01, which creates the admin.
test.describe.configure({ mode: 'serial' });
test.setTimeout(90_000);

const user = { email: 'guvenlik@ornek.test', username: 'guvenlik', password: 'guvenli-sifre-1' };
const newEmail = 'guvenlik-yeni@ornek.test';
const mailpit = 'http://localhost:18025/api/v1';

let adminPage: Page;
let userPage: Page;
let userId: string;

async function freshPage(browser: Browser) {
  return (await browser.newContext()).newPage();
}

async function mailsWithSubject(to: string, subject: string) {
  const search = await fetch(`${mailpit}/search?query=${encodeURIComponent(`to:"${to}" subject:"${subject}"`)}`).then((r) => r.json());
  return (search.messages ?? []).length as number;
}

function sql(statement: string) {
  execFileSync('docker', [
    ...['compose', '-p', 'sisoda-e2e', '-f', 'docker-compose.yml', '-f', 'e2e/compose.e2e.yml'],
    ...['exec', '-T', 'postgres', 'psql', '-U', 'sisoda', '-d', 'sisoda', '-c', statement],
  ]);
}

async function shoot(page: Page, name: string) {
  if (!process.env.SP) return;
  await page.screenshot({ path: `${process.env.SP}/${name}-desktop.png` });
  const size = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: `${process.env.SP}/${name}-phone.png` });
  if (size) await page.setViewportSize(size);
}

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  adminPage = await freshPage(browser);
  await loginAs(adminPage, admin);
  const { code } = await (await adminPage.request.post('/api/admin/registration-codes', { data: { maxUses: 1, expiresInHours: 1 } })).json();
  userPage = await freshPage(browser);
  await userPage.setViewportSize({ width: 1400, height: 850 });
  await register(userPage, user, code.code);
  await verifyEmail(userPage, user.email);
  userId = (await (await userPage.request.get('/api/users/me')).json()).user.id;
});

test('a login from a new browser sends an alert and can be logged out from the device list', async ({ browser }) => {
  // Registering recorded the first browser, so it got no alert.
  expect(await mailsWithSubject(user.email, 'yeni bir cihazdan')).toBe(0);
  const other = await freshPage(browser);
  await loginAs(other, user);
  await expect.poll(() => mailsWithSubject(user.email, 'yeni bir cihazdan')).toBe(1);
  // The same browser signing in again is known.
  await other.request.post('/api/auth/logout');
  await loginAs(other, user);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  expect(await mailsWithSubject(user.email, 'yeni bir cihazdan')).toBe(1);

  await userPage.goto('/app/settings/devices');
  await expect(userPage.getByRole('heading', { name: 'Cihazlar', exact: true })).toBeVisible();
  const others = userPage.getByRole('list', { name: 'Diğer cihazlar' }).getByRole('listitem');
  await expect(others).toHaveCount(1);
  await expect(others.first()).toContainText('Chrome');
  await shoot(userPage, 'devices');
  await others.first().getByRole('button', { name: /^Çıkış yaptır/ }).click();
  await userPage.getByRole('dialog', { name: 'Bu cihazdan çıkış yaptırılsın mı?' }).getByRole('button', { name: 'Çıkış yaptır' }).click();
  await expect(userPage.getByText('Başka cihazda açık oturum yok.')).toBeVisible();
  expect((await other.request.get('/api/users/me')).status()).toBe(401);
  await other.context().close();
});

test('an email change applies only after the link sent to the new address is opened', async () => {
  await userPage.goto('/app/settings/account');
  await userPage.getByRole('button', { name: 'E-postayı değiştir' }).click();
  const dialog = userPage.getByRole('dialog', { name: 'E-postayı değiştir' });
  await dialog.getByLabel('Yeni e-posta adresi').fill(admin.email);
  await dialog.getByLabel('Şifre').fill(user.password);
  await dialog.getByRole('button', { name: 'Onay bağlantısı gönder' }).click();
  await expect(dialog.getByText('Bu e-posta adresiyle zaten bir hesap var.')).toBeVisible();
  await dialog.getByLabel('Yeni e-posta adresi').fill(newEmail);
  await dialog.getByRole('button', { name: 'Onay bağlantısı gönder' }).click();
  await expect(dialog.getByText(`Onay bağlantısını ${newEmail} adresine gönderdik.`)).toBeVisible();
  await dialog.getByRole('button', { name: 'Kapat' }).last().click();
  await expect(userPage.getByText(`${newEmail} onay bekliyor`)).toBeVisible();
  await shoot(userPage, 'account-security');

  await expect.poll(() => mailsWithSubject(user.email, 'istendi')).toBe(1);
  expect((await (await userPage.request.get('/api/users/me')).json()).user.email).toBe(user.email);

  await userPage.goto(await latestMailLink(newEmail, '/confirm-email'));
  await expect(userPage.getByText('E-posta adresin değişti.')).toBeVisible();
  const { user: me } = await (await userPage.request.get('/api/users/me')).json();
  expect(me.email).toBe(newEmail);
  expect(me.pendingEmail).toBeNull();
  user.email = newEmail;
});

test('friend request and profile privacy are enforced by the API', async () => {
  await userPage.goto('/app/settings/privacy');
  await userPage.getByRole('radio', { name: 'Hiç kimse' }).click();
  await expect.poll(async () => (await (await userPage.request.get('/api/users/me')).json()).user.friendRequestPrivacy).toBe('NOBODY');
  await shoot(userPage, 'privacy');

  const request = () => adminPage.request.post('/api/relationships', { data: { username: user.username } });
  let res = await request();
  expect(res.status()).toBe(403);
  expect((await res.json()).error.message).toBe('Bu kişi şu an arkadaşlık isteği almıyor.');

  await userPage.getByRole('radio', { name: 'Arkadaşlarımın arkadaşları' }).click();
  await expect.poll(async () => (await (await userPage.request.get('/api/users/me')).json()).user.friendRequestPrivacy).toBe('FRIENDS_OF_FRIENDS');
  expect((await request()).status()).toBe(403);

  await userPage.getByRole('radio', { name: 'Herkes' }).first().click();
  await expect.poll(async () => (await (await userPage.request.get('/api/users/me')).json()).user.friendRequestPrivacy).toBe('EVERYONE');
  res = await request();
  expect(res.status()).toBe(201);

  await userPage.request.patch('/api/users/me', { data: { about: 'Gizli hakkımda yazısı', profileVisibility: 'FRIENDS' } });
  let profile = await (await adminPage.request.get(`/api/users/${userId}/profile`)).json();
  expect(profile.restricted).toBe(true);
  expect(profile.about).toBeNull();

  expect((await userPage.request.put(`/api/relationships/${(await adminPage.request.get('/api/users/me').then((r) => r.json())).user.id}/accept`)).ok()).toBe(true);
  profile = await (await adminPage.request.get(`/api/users/${userId}/profile`)).json();
  expect(profile.restricted).toBe(false);
  expect(profile.about).toBe('Gizli hakkımda yazısı');
});

test('the DND schedule switches the status during its window and hands it back', async () => {
  await userPage.goto('/app/settings/notifications');
  const now = new Date();
  const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  await userPage.getByRole('switch', { name: 'Zamanlamayı kullan' }).check();
  await userPage.getByLabel('Başlangıç').fill(hhmm(new Date(now.getTime() - 60 * 60_000)));
  await userPage.getByLabel('Bitiş').fill(hhmm(new Date(now.getTime() + 60 * 60_000)));
  await userPage.getByRole('button', { name: 'Değişiklikleri kaydet' }).click();
  await expect(userPage.getByRole('status').filter({ hasText: 'Kaydedildi.' })).toBeVisible();
  let me = (await (await userPage.request.get('/api/users/me')).json()).user;
  expect(me.status).toBe('DND');
  expect(me.dndSchedule.timeZone).toBeTruthy();
  await shoot(userPage, 'dnd-schedule');

  await userPage.getByRole('switch', { name: 'Zamanlamayı kullan' }).uncheck();
  await expect.poll(async () => (await (await userPage.request.get('/api/users/me')).json()).user.status).toBe('ONLINE');
  me = (await (await userPage.request.get('/api/users/me')).json()).user;
  expect(me.dndSchedule).toBeNull();
});

test('a frozen account is shown as deactivated, cannot be messaged, and the next login reactivates it', async ({ browser }) => {
  await userPage.goto('/app/settings/account');
  await userPage.getByRole('button', { name: 'Hesabı dondur' }).click();
  const dialog = userPage.getByRole('dialog', { name: 'Hesabı dondur' });
  await dialog.getByLabel('Şifre').fill(user.password);
  await dialog.getByRole('button', { name: 'Hesabı dondur' }).click();
  await expect(userPage).toHaveURL(/\/login/);

  const profile = await (await adminPage.request.get(`/api/users/${userId}/profile`)).json();
  expect(profile.deactivated).toBe(true);
  const dm = await adminPage.request.post('/api/dms', { data: { userIds: [userId] } });
  expect(dm.status()).toBe(403);
  expect((await dm.json()).error.message).toBe('Bu hesap dondurulmuş.');

  const page = await freshPage(browser);
  await loginAs(page, user);
  expect((await (await adminPage.request.get(`/api/users/${userId}/profile`)).json()).deactivated).toBe(false);
  expect((await adminPage.request.post('/api/dms', { data: { userIds: [userId] } })).ok()).toBe(true);
  await page.context().close();
  await loginAs(userPage, user);
});

test('a timed suspension shows its reason and end, and lifts itself once it runs out', async () => {
  expect((await adminPage.request.put(`/api/admin/users/${userId}/suspension`, { data: { reason: 'kural ihlali', durationHours: 24 } })).status()).toBe(204);
  const res = await userPage.request.post('/api/auth/login', { data: { email: user.email, password: user.password } });
  expect(res.status()).toBe(403);
  const { error } = await res.json();
  expect(error.code).toBe('ACCOUNT_SUSPENDED');
  expect(error.suspension.reason).toBe('kural ihlali');
  expect(Date.parse(error.suspension.until)).toBeGreaterThan(Date.now() + 23 * 3600_000);

  await login(userPage, user.email, user.password);
  const notice = userPage.getByRole('alert').filter({ hasText: 'Hesabın askıya alındı' });
  await expect(notice).toContainText('Sebep: kural ihlali');
  await expect(notice).toContainText('tarihinde kalkacak');
  await shoot(userPage, 'suspended-login');

  sql(`UPDATE users SET suspended_until = now() - interval '1 minute' WHERE id = '${userId}'`);
  await loginAs(userPage, user);
});

// TOTP for the 2FA step, as in 28-two-factor.
function totp(secret: string) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let value = 0;
  let bits = 0;
  const key: number[] = [];
  for (const char of secret) {
    value = (value << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      key.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
      value &= (1 << bits) - 1;
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const mac = createHmac('sha1', Buffer.from(key)).update(counter).digest();
  const offset = mac.readUInt8(mac.length - 1) & 0xf;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

test('a passkey signs in on its own and stands in for the code', async () => {
  const cdp = await userPage.context().newCDPSession(userPage);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });

  await userPage.goto('/app/settings/account');
  const section = userPage.locator('section').filter({ has: userPage.getByRole('heading', { name: 'Passkey ve güvenlik anahtarları' }) }).last();
  await section.getByRole('button', { name: 'Anahtar ekle' }).click();
  const dialog = userPage.getByRole('dialog', { name: 'Anahtar ekle' });
  await dialog.getByLabel('Şifre').fill('yanlis-sifre');
  await dialog.getByRole('button', { name: 'Devam et' }).click();
  await expect(dialog.getByText('Şifre hatalı.')).toBeVisible();
  await dialog.getByLabel('Şifre').fill(user.password);
  await dialog.getByRole('button', { name: 'Devam et' }).click();
  await expect(dialog).toBeHidden();
  const keys = section.getByRole('list', { name: 'Passkey ve güvenlik anahtarları' }).getByRole('listitem');
  await expect(keys).toHaveCount(1);
  await expect(keys.first()).toContainText('Chrome');

  await keys.first().getByRole('button', { name: 'Yeniden adlandır' }).click();
  const rename = userPage.getByRole('dialog', { name: 'Anahtarı yeniden adlandır' });
  await rename.getByLabel('Ad').fill('Dizüstü');
  await rename.getByRole('button', { name: 'Kaydet' }).click();
  await expect(keys.first()).toContainText('Dizüstü');
  await shoot(userPage, 'passkeys');

  await userPage.request.post('/api/auth/logout');
  await userPage.goto('/login');
  await userPage.getByRole('button', { name: 'Passkey ile giriş yap' }).click();
  await expect(userPage).toHaveURL(/\/app$/);
  expect((await (await userPage.request.get('/api/users/me')).json()).user.id).toBe(userId);
  await expect.poll(async () => (await (await userPage.request.get('/api/users/me/passkeys')).json()).passkeys[0].lastUsedAt).not.toBeNull();

  const setup = await (await userPage.request.post('/api/users/me/two-factor/setup')).json();
  expect((await userPage.request.post('/api/users/me/two-factor', { data: { password: user.password, code: totp(setup.secret) } })).status()).toBe(201);
  await userPage.request.post('/api/auth/logout');
  await login(userPage, user.email, user.password);
  await userPage.getByRole('button', { name: 'Passkey veya güvenlik anahtarı kullan' }).click();
  await expect(userPage).toHaveURL(/\/app$/);

  await userPage.goto('/app/settings/account');
  await keys.first().getByRole('button', { name: 'Kaldır' }).click();
  await userPage.getByRole('dialog', { name: 'Anahtar kaldırılsın mı?' }).getByRole('button', { name: 'Kaldır' }).click();
  await expect(keys).toHaveCount(0);
  await cdp.detach();
});
