import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, login, loginAs, resetRateLimits } from './helpers';

// Runs after 01/02, which create the admin (the instance admin) and the outsider account.
test.describe.configure({ mode: 'serial' });

const outsider = { email: 'yabanci@ornek.test', username: 'yabanci', password: 'yabanci-sifre-1' };

let adminPage: Page;

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, user);
  return page;
}

const userRow = (page: Page, username: string) =>
  page.getByRole('list', { name: 'Kullanıcılar' }).getByRole('listitem').filter({ has: page.getByText(username, { exact: true }) });

async function userAction(page: Page, username: string, action: string) {
  await page.goto('/app/settings/users');
  await page.getByRole('dialog').getByRole('searchbox', { name: 'Ara' }).fill(username);
  await userRow(page, username).getByRole('button', { name: 'İşlemler' }).click();
  await page.getByRole('menuitem', { name: action }).click();
}

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  adminPage = await signedIn(browser, admin);
});

test('the overview shows the real instance counts', async () => {
  const overview = await (await adminPage.request.get('/api/admin/overview')).json();
  expect(overview.users.total).toBeGreaterThanOrEqual(3);
  expect(overview.users.connectedNow).toBeGreaterThanOrEqual(1);
  expect(overview.servers).toBeGreaterThanOrEqual(1);

  await adminPage.goto('/app/settings/overview');
  await expect(adminPage.getByRole('heading', { name: 'Genel bakış' })).toBeVisible();
  const tile = (label: string) => adminPage.locator('dl > div').filter({ has: adminPage.getByText(label, { exact: true }) }).locator('dd');
  await expect(tile('Kullanıcı')).toHaveText(String(overview.users.total));
  await expect(tile('Sunucu')).toHaveText(String(overview.servers));
});

test('the overview counts the queues from the real data', async () => {
  const overview = await (await adminPage.request.get('/api/admin/overview')).json();
  const reports = await (await adminPage.request.get('/api/admin/reports?status=OPEN')).json();
  const codes = await (await adminPage.request.get('/api/admin/registration-codes')).json();
  const now = Date.now();
  const active = codes.codes.filter(
    (c: { revokedAt: string | null; expiresAt: string | null; maxUses: number | null; uses: number }) =>
      !c.revokedAt && (!c.expiresAt || Date.parse(c.expiresAt) > now) && (c.maxUses === null || c.uses < c.maxUses),
  );
  expect(overview.openReports).toBe(reports.reports.length);
  expect(overview.activeRegistrationCodes).toBe(active.length);

  await adminPage.goto('/app/settings/overview');
  const tile = (label: string) => adminPage.locator('dl > div').filter({ has: adminPage.getByText(label, { exact: true }) }).locator('dd');
  await expect(tile('Açık rapor')).toHaveText(String(overview.openReports));
  await expect(tile('Etkin kayıt kodu')).toHaveText(String(overview.activeRegistrationCodes));
});

test('the user list filters and sorts on the server', async () => {
  const names = async (query: string) =>
    (await (await adminPage.request.get(`/api/admin/users?${query}`)).json()).users.map((u: { username: string }) => u.username);
  const admins = (await (await adminPage.request.get('/api/admin/users?filter=admins')).json()).users;
  expect(admins.length).toBeGreaterThanOrEqual(1);
  expect(admins.every((u: { isAdmin: boolean }) => u.isAdmin)).toBe(true);
  const bots = (await (await adminPage.request.get('/api/admin/users?filter=bots')).json()).users;
  expect(bots.every((u: { bot: boolean }) => u.bot)).toBe(true);
  const sorted = await names('sort=name');
  expect(sorted).toEqual([...sorted].sort((a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)));
  const newest = await names('sort=newest');
  expect(await names('sort=oldest')).toEqual([...newest].reverse());
  expect((await adminPage.request.get('/api/admin/users?filter=nope')).status()).toBe(400);

  await adminPage.goto('/app/settings/users');
  const dialog = adminPage.getByRole('dialog');
  await dialog.getByLabel('Göster').selectOption('admins');
  await expect(adminPage.getByRole('list', { name: 'Kullanıcılar' }).getByRole('listitem')).toHaveCount(admins.length);
  await expect(dialog.getByText(`${admins.length} sonuç`)).toBeVisible();
  await dialog.getByLabel('Göster').selectOption('suspended');
  await expect(dialog.getByText('Eşleşen kullanıcı yok.')).toBeVisible();
});

test('the server list filters by discovery state and sorts by member count', async () => {
  const servers = async (query: string) => (await (await adminPage.request.get(`/api/admin/servers?${query}`)).json()).servers;
  const byMembers = (await servers('sort=members')).map((s: { memberCount: number }) => s.memberCount);
  expect(byMembers).toEqual([...byMembers].sort((a: number, b: number) => b - a));
  const delisted = await servers('filter=delisted');
  expect(delisted.every((s: { discovery: { delisted: boolean } }) => s.discovery.delisted)).toBe(true);
  const listed = await servers('filter=listed');
  expect(listed.every((s: { discovery: { enabled: boolean; delisted: boolean } }) => s.discovery.enabled && !s.discovery.delisted)).toBe(true);

  await adminPage.goto('/app/settings/servers');
  await adminPage.getByRole('dialog').getByLabel('Sırala').selectOption('members');
  await expect(adminPage.getByRole('list', { name: 'Sunucular' }).getByRole('listitem').first()).toBeVisible();
});

test('the registration code list filters by status', async () => {
  const created = await adminPage.request.post('/api/admin/registration-codes', { data: { maxUses: 1, expiresInHours: 1 } });
  const { code } = await created.json();
  await adminPage.request.delete(`/api/admin/registration-codes/${code.id}`);

  await adminPage.goto('/app/settings/registration-codes');
  const dialog = adminPage.getByRole('dialog');
  await dialog.getByLabel('Göster').selectOption('ended');
  await expect(dialog.getByText(code.code, { exact: true })).toBeVisible();
  await dialog.getByLabel('Göster').selectOption('active');
  await expect(dialog.getByText(code.code, { exact: true })).toHaveCount(0);
});

test('admin endpoints refuse non-admins and the last admin cannot step down', async ({ browser }) => {
  const outsiderPage = await signedIn(browser, outsider);
  expect((await outsiderPage.request.get('/api/admin/overview')).status()).toBe(403);
  expect((await outsiderPage.request.get('/api/admin/users')).status()).toBe(403);
  await outsiderPage.context().close();

  const me = await (await adminPage.request.get('/api/users/me')).json();
  const res = await adminPage.request.put(`/api/admin/users/${me.user.id}/admin`, { data: { isAdmin: false } });
  expect(res.status()).toBe(409);
  expect((await res.json()).error.message).toBe('Son yönetici bu yetkiyi kaybedemez.');
});

test('a suspended user is kicked out, cannot log in, and their bot stops working', async ({ browser }) => {
  const outsiderPage = await signedIn(browser, outsider);
  // A failed earlier run may have left the bot behind.
  const { bots } = await (await outsiderPage.request.get('/api/bots')).json();
  for (const old of bots.filter((b: { user: { username: string } }) => b.user.username === 'askida_bot')) {
    await outsiderPage.request.delete(`/api/bots/${old.user.id}`);
  }
  const created = await outsiderPage.request.post('/api/bots', { data: { username: 'askida_bot' } });
  expect(created.ok()).toBe(true);
  const { bot, token } = await created.json();
  const asBot = { headers: { authorization: `Bot ${token}` } };
  expect((await outsiderPage.request.get('/api/users/me', asBot)).ok()).toBe(true);

  await userAction(adminPage, outsider.username, 'Askıya al');
  const dialog = adminPage.getByRole('dialog', { name: 'yabanci askıya alınsın mı?' });
  await dialog.getByLabel('Sebep').fill('e2e askı testi');
  await dialog.getByRole('button', { name: 'Askıya al' }).click();
  await expect(dialog).toBeHidden();
  await expect(userRow(adminPage, outsider.username)).toContainText('Askıda');
  await expect(userRow(adminPage, outsider.username)).toContainText('e2e askı testi');

  // The open tab loses its socket and session and ends up on the login page.
  await expect(outsiderPage).toHaveURL(/\/login/, { timeout: 15_000 });
  expect((await outsiderPage.request.get('/api/users/me')).status()).toBe(401);
  expect((await outsiderPage.request.get('/api/users/me', asBot)).status()).toBe(401);

  await login(outsiderPage, outsider.email, outsider.password);
  const notice = outsiderPage.getByRole('alert').filter({ hasText: 'Hesabın askıya alındı' });
  await expect(notice).toContainText('Sebep: e2e askı testi');
  await expect(notice).toContainText('Askı süresiz');

  await userAction(adminPage, outsider.username, 'Askıyı kaldır');
  await adminPage.getByRole('dialog', { name: 'Askı kaldırılsın mı?' }).getByRole('button', { name: 'Askıyı kaldır' }).click();
  await expect(userRow(adminPage, outsider.username)).not.toContainText('Askıda');

  await loginAs(outsiderPage, outsider);
  expect((await outsiderPage.request.get('/api/users/me', asBot)).ok()).toBe(true);
  expect((await outsiderPage.request.delete(`/api/bots/${bot.user.id}`)).ok()).toBe(true);
  await outsiderPage.context().close();
});

test('the server list shows every server and an admin can delete one', async () => {
  const created = await adminPage.request.post('/api/servers', { data: { name: 'Yönetim denemesi' } });
  const { server } = await created.json();

  await adminPage.goto('/app/settings/servers');
  await adminPage.getByRole('dialog').getByRole('searchbox', { name: 'Ara' }).fill('yönetim deneme');
  const row = adminPage.getByRole('list', { name: 'Sunucular' }).getByRole('listitem').filter({ hasText: 'Yönetim denemesi' });
  await expect(row).toContainText('Sahibi: yonetici');
  await expect(row).toContainText('1 üye');

  await row.getByRole('button', { name: 'İşlemler' }).click();
  await adminPage.getByRole('menuitem', { name: 'Sil' }).click();
  await adminPage.getByRole('dialog', { name: 'Yönetim denemesi silinsin mi?' }).getByRole('button', { name: 'Sil' }).click();
  await expect(adminPage.getByText('Eşleşen sunucu yok.')).toBeVisible();
  expect((await adminPage.request.get(`/api/servers/${server.id}`)).status()).toBe(404);
});

test('the admin lists stay usable on a phone', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  await loginAs(page, admin);
  await page.goto('/app/settings/users');
  const row = userRow(page, outsider.username);
  await expect(row).toBeVisible();
  const box = await row.boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(375);
  await expect(row.getByRole('button', { name: 'İşlemler' })).toBeInViewport();
  await context.close();
});

test('open registration lets people sign up without a code', async ({ browser }) => {
  const toggle = () => adminPage.getByRole('switch', { name: 'Herkese açık kayıt' });
  await adminPage.goto('/app/settings/registration-codes');
  await toggle().click();
  await expect(toggle()).toBeChecked();

  const page = await (await browser.newContext()).newPage();
  await page.goto('/register');
  await expect(page.getByLabel('Kayıt kodu')).toHaveCount(0);
  await page.getByLabel('E-posta').fill('acik-kayit@ornek.test');
  await page.getByLabel('Kullanıcı adı').fill('acik_kayit');
  await page.getByLabel('Şifre').fill('acik-kayit-123');
  await page.getByLabel('Doğum yılı').fill(String(new Date().getUTCFullYear() - 30));
  await page.getByRole('checkbox', { name: /kabul ediyorum/ }).check();
  await page.getByRole('button', { name: 'Hesap oluştur' }).click();
  await expect(page).not.toHaveURL(/\/register/);
  await page.context().close();

  await toggle().click();
  await expect(toggle()).not.toBeChecked();
  const closed = await (await browser.newContext()).newPage();
  await closed.goto('/register');
  await expect(closed.getByLabel('Kayıt kodu')).toBeVisible();
  await closed.context().close();
});

test('a first visit follows the browser language', async ({ browser }) => {
  const context = await browser.newContext({ locale: 'en-US' });
  const page = await context.newPage();
  await page.goto('/login');
  await expect(page.getByRole('button', { name: 'Log in' })).toBeVisible();
  await context.close();
});

test('search engine crawlers see the Turkish pages whatever their browser language', async ({ browser }) => {
  const context = await browser.newContext({
    locale: 'en-US',
    userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  });
  const page = await context.newPage();
  await page.goto('/login');
  await expect(page.getByRole('button', { name: 'Giriş yap', exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'tr');
  await context.close();
});
