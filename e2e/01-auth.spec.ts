import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { admin, login, member, register, setupCodeFromLog, verifyEmail } from './helpers';

test.describe.configure({ mode: 'serial' });

// Registration and login are rate limited per IP, so tests reuse saved sessions where they can.
type State = Awaited<ReturnType<BrowserContext['storageState']>>;
let adminState: State;
let memberState: State;

async function newPage(browser: Browser, storageState?: State) {
  return (await browser.newContext({ storageState })).newPage();
}

async function createCode(page: Page, maxUses: string) {
  await page.goto('/app/settings/registration-codes');
  await page.getByLabel('Maks. kullanım').fill(maxUses);
  await page.getByRole('button', { name: 'Kod oluştur' }).click();
  const row = page.locator('tbody tr').first();
  await expect(row).toContainText('Aktif');
  return (await row.locator('td').first().innerText()).trim();
}

let code = '';

test('a guest is sent to the login page', async ({ page }) => {
  await page.goto('/app');
  await expect(page).toHaveURL(/\/login$/);
});

test('the first account needs the setup code from the log and becomes admin', async ({ page }) => {
  await register(page, admin, 'yanlis-kurulum-kodu');
  await expect(page.getByLabel('Kurulum kodu')).toBeVisible();
  await expect(page.getByText('Kurulum kodu hatalı.')).toBeVisible();

  await register(page, admin, setupCodeFromLog());
  // Until the address is confirmed the app shows only the verification screen.
  await expect(page.getByRole('heading', { name: 'E-postanı doğrula' })).toBeVisible();
  expect((await page.request.get('/api/servers')).status()).toBe(403);
  await verifyEmail(page, admin.email);
  await page.goto('/app');
  await expect(page.getByText(admin.username, { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Arkadaşlar', level: 1 })).toBeVisible();
  adminState = await page.context().storageState();
});

test('admin creates a single-use registration code', async ({ browser }) => {
  const page = await newPage(browser, adminState);
  code = await createCode(page, '1');
  expect(code).toMatch(/^[a-z0-9]{8,}$/);
});

test('registration without a valid code is rejected', async ({ browser }) => {
  const page = await newPage(browser);
  await register(page, member, 'olmayan-kod');
  await expect(page.getByText('Davet kodu geçersiz veya süresi dolmuş.')).toBeVisible();
  await expect(page).toHaveURL(/\/register/);
});

test('a second user registers with the code; the code is then used up', async ({ browser }) => {
  const page = await newPage(browser);
  await register(page, member, code);
  await expect(page.getByRole('heading', { name: 'E-postanı doğrula' })).toBeVisible();
  await verifyEmail(page, member.email);
  await page.goto('/app');
  await expect(page.getByText(member.username, { exact: true })).toBeVisible();
  memberState = await page.context().storageState();

  const adminPage = await newPage(browser, adminState);
  await adminPage.goto('/app/settings/registration-codes');
  await expect(adminPage.locator('tbody tr', { hasText: code })).toContainText('Kullanıldı');
});

test('duplicate username and email are reported on their fields', async ({ browser }) => {
  const adminPage = await newPage(browser, adminState);
  const fresh = await createCode(adminPage, '5');

  const page = await newPage(browser);
  await register(page, { ...member, email: 'baska@ornek.test' }, fresh);
  await expect(page.getByText('Bu kullanıcı adı alınmış.')).toBeVisible();
  await register(page, { ...member, username: 'baska' }, fresh);
  await expect(page.getByText('Bu e-posta adresiyle zaten bir hesap var.')).toBeVisible();
});

test('a member cannot see or call admin routes', async ({ browser }) => {
  const page = await newPage(browser, memberState);
  await page.goto('/app/settings/registration-codes');
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.getByRole('dialog', { name: 'Ayarlar' }).getByRole('link', { name: 'Profil', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('link', { name: 'Kayıt kodları' })).toHaveCount(0);
  const res = await page.request.get('/api/admin/registration-codes');
  expect(res.status()).toBe(403);
});

test('wrong password shows an error, logout ends the session', async ({ browser }) => {
  const page = await newPage(browser);
  await login(page, member.email, 'yanlis-sifre');
  await expect(page.getByText('E-posta, kullanıcı adı veya şifre hatalı.')).toBeVisible();

  await login(page, member.email, member.password);
  await expect(page).toHaveURL(/\/app$/);
  await page.getByRole('link', { name: 'Ayarlar' }).click();
  await page.getByRole('button', { name: 'Çıkış yap' }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect((await page.request.get('/api/users/me')).status()).toBe(401);
  await page.goto('/app');
  await expect(page).toHaveURL(/\/login$/);
});

test('login takes the username or the email, in any case and with spaces around it', async ({ browser }) => {
  const byUsername = await newPage(browser);
  await login(byUsername, `  ${member.username.toUpperCase()} `, member.password);
  await expect(byUsername).toHaveURL(/\/app$/);

  const byEmail = await newPage(browser);
  await login(byEmail, ` ${member.email.toUpperCase()}  `, member.password);
  await expect(byEmail).toHaveURL(/\/app$/);

  const page = await newPage(browser);
  await login(page, 'olmayan_kisi', member.password);
  await expect(page.getByText('E-posta, kullanıcı adı veya şifre hatalı.')).toBeVisible();

  const attempt = (email: string, password: string) =>
    page.request.post('/api/auth/login', { data: { email, password } }).then(async (res) => [res.status(), await res.json()]);
  const unknownUser = await attempt('olmayan_kisi', member.password);
  expect(await attempt(member.username, 'yanlis-sifre')).toEqual(unknownUser);
  expect(await attempt('olmayan@ornek.test', member.password)).toEqual(unknownUser);
  expect(unknownUser[0]).toBe(401);
});

test('an expired access token is renewed silently with the refresh token', async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await login(page, member.email, member.password);
  await expect(page).toHaveURL(/\/app$/);
  await context.clearCookies({ name: 'sisoda_at' });
  await page.reload();
  await expect(page.getByText(member.username, { exact: true })).toBeVisible();
  expect((await context.cookies()).some((c) => c.name === 'sisoda_at')).toBe(true);
});

test('two tabs renewing at the same time stay logged in', async ({ browser }) => {
  const context = await browser.newContext();
  const first = await context.newPage();
  await login(first, member.email, member.password);
  await expect(first).toHaveURL(/\/app$/);
  const second = await context.newPage();
  await second.goto('/app');
  await expect(second.getByText(member.username, { exact: true })).toBeVisible();

  await context.clearCookies({ name: 'sisoda_at' });
  await Promise.all([first.reload(), second.reload()]);
  await expect(first.getByText(member.username, { exact: true })).toBeVisible();
  await expect(second.getByText(member.username, { exact: true })).toBeVisible();
  expect((await first.request.get('/api/users/me')).status()).toBe(200);
});

test('theme choice persists across reloads', async ({ browser }) => {
  const page = await newPage(browser, memberState);
  await page.goto('/app/settings/appearance');
  await page.getByLabel('Açık').check();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('session cookies are httpOnly, secure and strict', async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await login(page, admin.email, admin.password);
  await expect(page).toHaveURL(/\/app$/);
  const cookies = await context.cookies();
  for (const name of ['sisoda_at', 'sisoda_rt']) {
    const c = cookies.find((x) => x.name === name);
    expect(c, name).toBeDefined();
    expect(c).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Strict' });
  }
  expect(await page.evaluate(() => document.cookie)).toBe('');
});

test('on a phone the channel column opens as a drawer', async ({ browser }) => {
  const context = await browser.newContext({ storageState: memberState, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.goto('/app');
  const sidebar = page.getByRole('button', { name: 'Sunucu ekle' });
  await expect(sidebar).toBeHidden();
  await page.getByRole('button', { name: 'Menüyü aç' }).click();
  await expect(sidebar).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sidebar).toBeHidden();

  await page.goto('/app/settings/appearance');
  const box = await page.getByRole('heading', { name: 'Görünüm' }).boundingBox();
  expect(box!.width).toBeGreaterThan(200);
});
