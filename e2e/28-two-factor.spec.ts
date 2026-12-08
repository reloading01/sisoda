import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { admin, login, loginAs, register, resetRateLimits, verifyEmail } from './helpers';

// Runs after 01, which creates the admin. TOTP codes are computed here from the secret the API returns.
test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);

const baseURL = 'https://localhost:8443';
const user = { email: 'iki-adim@ornek.test', username: 'ikiadim', password: 'iki-adim-sifre-1' };

let adminPage: Page;
let userPage: Page;
let anon: APIRequestContext;
let secret: Buffer;
let backupCodes: string[] = [];
let lastStep = 0;

function base32Decode(text: string) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let value = 0;
  let bits = 0;
  const out: number[] = [];
  for (const char of text) {
    value = (value << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
      value &= (1 << bits) - 1;
    }
  }
  return Buffer.from(out);
}

function totp(key: Buffer, step: number) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', key).update(counter).digest();
  const offset = mac.readUInt8(mac.length - 1) & 0xf;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

const stepNow = () => Math.floor(Date.now() / 30_000);

// The API refuses a step it already accepted, so each use takes the next one, waiting when it isn't valid yet.
async function nextCode() {
  const step = Math.max(stepNow(), lastStep + 1);
  if (step > stepNow() + 1) await new Promise((resolve) => setTimeout(resolve, (step - 1) * 30_000 - Date.now() + 500));
  lastStep = step;
  return totp(secret, step);
}

function wrongCode() {
  const now = stepNow();
  const valid = new Set([-1, 0, 1, 2].map((offset) => totp(secret, now + offset)));
  let code = 0;
  while (valid.has(String(code).padStart(6, '0'))) code++;
  return String(code).padStart(6, '0');
}

async function ticket() {
  const res = await anon.post('/api/auth/login', { data: { email: user.email, password: user.password } });
  expect(res.ok()).toBe(true);
  const body = await res.json();
  expect(body.twoFactorRequired).toBe(true);
  expect(res.headers()['set-cookie'] ?? '').not.toContain('sisoda_at');
  return body.ticket as string;
}

// The innermost match: the account page's own section contains this one.
const twoFactorSection = (page: Page) =>
  page.locator('section').filter({ has: page.getByRole('heading', { name: /^İki adımlı doğrulama/ }) }).last();

const userRow = (page: Page) =>
  page.getByRole('list', { name: 'Kullanıcılar' }).getByRole('listitem').filter({ has: page.getByText(user.username, { exact: true }) });

async function freshPage(browser: Browser) {
  return (await browser.newContext()).newPage();
}

test.beforeAll(async ({ browser, playwright }) => {
  resetRateLimits();
  adminPage = await freshPage(browser);
  await loginAs(adminPage, admin);
  anon = await playwright.request.newContext({ baseURL, ignoreHTTPSErrors: true });
  const { code } = await (await adminPage.request.post('/api/admin/registration-codes', { data: { maxUses: 1, expiresInHours: 1 } })).json();
  userPage = await freshPage(browser);
  await register(userPage, user, code.code);
  await verifyEmail(userPage, user.email);
});

test('turning on two-factor shows the QR, the manual key and the backup codes once', async () => {
  await userPage.goto('/app/settings/account');
  const section = twoFactorSection(userPage);
  await expect(section).toContainText('Kapalı');
  const setupResponse = userPage.waitForResponse((res) => res.url().endsWith('/api/users/me/two-factor/setup'));
  await section.getByRole('button', { name: 'Aç', exact: true }).click();
  const setup = await (await setupResponse).json();
  expect(setup.uri).toContain(`otpauth://totp/Sisoda:${user.username}?`);
  expect(setup.uri).toContain('issuer=Sisoda');
  expect(setup.qr).toMatch(/^data:image\/svg\+xml;base64,/);
  secret = base32Decode(setup.secret);
  expect(secret.length).toBe(20);

  const dialog = userPage.getByRole('dialog', { name: 'İki adımlı doğrulamayı aç' });
  await expect(dialog.getByRole('img', { name: 'Doğrulama uygulaması için QR kod' })).toBeVisible();
  await expect(dialog).toContainText(setup.secret.slice(0, 4));
  await dialog.getByLabel('Doğrulama kodu').fill(wrongCode());
  await dialog.getByLabel('Şifre').fill(user.password);
  await dialog.getByRole('button', { name: 'Doğrula ve aç' }).click();
  await expect(dialog.getByText('Kod hatalı.')).toBeVisible();

  await dialog.getByLabel('Doğrulama kodu').fill(await nextCode());
  await dialog.getByRole('button', { name: 'Doğrula ve aç' }).click();
  const codesDialog = userPage.getByRole('dialog', { name: 'Yedek kodlar' });
  const items = codesDialog.getByRole('list', { name: 'Yedek kodlar' }).getByRole('listitem');
  await expect(items).toHaveCount(10);
  backupCodes = await items.allTextContents();

  const download = userPage.waitForEvent('download');
  await codesDialog.getByRole('button', { name: 'İndir (.txt)' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('sisoda-yedek-kodlar.txt');
  expect(readFileSync(await file.path(), 'utf8')).toContain(backupCodes[0]);

  await expect(codesDialog.getByRole('button', { name: 'Bitti' })).toBeDisabled();
  await codesDialog.getByLabel('Kodları kaydettim').check();
  await codesDialog.getByRole('button', { name: 'Bitti' }).click();
  await expect(codesDialog).toBeHidden();
  await expect(section).toContainText('Açık');

  expect((await (await userPage.request.get('/api/users/me')).json()).user.twoFactorEnabled).toBe(true);
  const exported = await (await userPage.request.get('/api/users/me/export')).text();
  expect(JSON.parse(exported).profile.twoFactorEnabled).toBe(true);
  expect(exported).not.toContain(setup.secret);
});

test('login by username asks for the code before any session exists and keeps the next redirect', async ({ browser }) => {
  const page = await freshPage(browser);
  await page.goto('/login?next=/app/settings/account');
  await page.getByLabel('E-posta veya kullanıcı adı').fill(user.username);
  await page.getByLabel('Şifre').fill(user.password);
  await page.getByRole('button', { name: 'Giriş yap', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'İki adımlı doğrulama' })).toBeVisible();
  expect((await page.request.get('/api/users/me')).status()).toBe(401);

  await page.getByLabel('Doğrulama kodu', { exact: true }).fill(wrongCode());
  await page.getByRole('button', { name: 'Doğrula', exact: true }).click();
  await expect(page.getByText('Kod hatalı.')).toBeVisible();
  await page.getByLabel('Doğrulama kodu', { exact: true }).fill(await nextCode());
  await page.getByRole('button', { name: 'Doğrula', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Ayarlar' }).getByRole('link', { name: 'Hesap', exact: true })).toHaveAttribute('aria-current', 'page');
  await page.context().close();
});

test('five wrong codes use up the ticket', async () => {
  const id = await ticket();
  for (let attempt = 1; attempt < 5; attempt++) {
    const res = await anon.post('/api/auth/login/2fa', { data: { ticket: id, code: wrongCode() } });
    expect(res.status()).toBe(400);
    expect((await res.json()).error.fields.code).toBe('Kod hatalı.');
  }
  const fifth = await anon.post('/api/auth/login/2fa', { data: { ticket: id, code: wrongCode() } });
  expect(fifth.status()).toBe(401);
  // A right code no longer helps; the ticket is checked before the code, so this one stays unused.
  const late = await anon.post('/api/auth/login/2fa', { data: { ticket: id, code: totp(secret, Math.max(stepNow(), lastStep + 1)) } });
  expect(late.status()).toBe(401);
  expect((await anon.get('/api/users/me')).status()).toBe(401);
});

test('a backup code signs in once, and account changes ask for a code', async ({ browser }) => {
  const page = await freshPage(browser);
  await login(page, user.email, user.password);
  await page.getByRole('button', { name: 'Yedek kod kullan' }).click();
  await page.getByLabel('Yedek kod').fill(backupCodes[0]!);
  await page.getByRole('button', { name: 'Doğrula', exact: true }).click();
  await expect(page).toHaveURL(/\/app$/);

  const reused = await anon.post('/api/auth/login/2fa', { data: { ticket: await ticket(), code: backupCodes[0] } });
  expect(reused.status()).toBe(400);

  const password = await page.request.patch('/api/users/me/password', {
    data: { currentPassword: user.password, newPassword: 'baska-sifre-123' },
  });
  expect(password.status()).toBe(400);
  expect((await password.json()).error.fields.code).toBe('Doğrulama kodunu gir.');
  const deletion = await page.request.delete('/api/users/me', { data: { password: user.password } });
  expect(deletion.status()).toBe(400);
  expect((await deletion.json()).error.fields.code).toBe('Doğrulama kodunu gir.');

  const regenerated = await page.request.post('/api/users/me/two-factor/backup-codes', {
    data: { password: user.password, code: backupCodes[1] },
  });
  expect(regenerated.ok()).toBe(true);
  const fresh: string[] = (await regenerated.json()).backupCodes;
  expect(fresh).toHaveLength(10);
  const old = await anon.post('/api/auth/login/2fa', { data: { ticket: await ticket(), code: backupCodes[2] } });
  expect(old.status()).toBe(400);
  backupCodes = fresh;
  await page.context().close();
});

test('turning it off needs the password and a code', async ({ browser }) => {
  await userPage.goto('/app/settings/account');
  const section = twoFactorSection(userPage);
  await section.getByRole('button', { name: 'Kapat', exact: true }).click();
  const dialog = userPage.getByRole('dialog', { name: 'İki adımlı doğrulamayı kapat' });
  await dialog.getByLabel('Şifre').fill(user.password);
  await dialog.getByLabel('Doğrulama kodu veya yedek kod').fill(wrongCode());
  await dialog.getByRole('button', { name: 'Doğrulamayı kapat' }).click();
  await expect(dialog.getByText('Kod hatalı.')).toBeVisible();
  await dialog.getByLabel('Doğrulama kodu veya yedek kod').fill(backupCodes[0]!);
  await dialog.getByRole('button', { name: 'Doğrulamayı kapat' }).click();
  await expect(dialog).toBeHidden();
  await expect(section).toContainText('Kapalı');

  const page = await freshPage(browser);
  await loginAs(page, user);
  await page.context().close();
});

test('an instance admin sees who has 2FA and can reset it', async ({ browser }) => {
  const setup = await (await userPage.request.post('/api/users/me/two-factor/setup')).json();
  const enabled = await userPage.request.post('/api/users/me/two-factor', {
    data: { password: user.password, code: totp(base32Decode(setup.secret), stepNow()) },
  });
  expect(enabled.status()).toBe(201);

  const me = await (await adminPage.request.get('/api/users/me')).json();
  expect((await adminPage.request.delete(`/api/admin/users/${me.user.id}/two-factor`)).status()).toBe(400);
  expect((await userPage.request.delete(`/api/admin/users/${me.user.id}/two-factor`)).status()).toBe(403);

  await adminPage.goto('/app/settings/users');
  await adminPage.getByRole('dialog').getByRole('searchbox', { name: 'Ara' }).fill(user.username);
  await expect(userRow(adminPage).getByText('2FA', { exact: true })).toBeVisible();
  await userRow(adminPage).getByRole('button', { name: 'İşlemler' }).click();
  await adminPage.getByRole('menuitem', { name: "2FA'yı sıfırla" }).click();
  const dialog = adminPage.getByRole('dialog', { name: 'İki adımlı doğrulama sıfırlansın mı?' });
  await dialog.getByRole('button', { name: "2FA'yı sıfırla" }).click();
  await expect(dialog).toBeHidden();
  await expect(userRow(adminPage).getByText('2FA', { exact: true })).toHaveCount(0);

  const page = await freshPage(browser);
  await loginAs(page, user);
  await page.context().close();
});
