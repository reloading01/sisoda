import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import { admin, member, loginAs, resetRateLimits } from './helpers';

test.beforeAll(() => resetRateLimits());

test('the app is installable: manifest, icons and service worker are served', async ({ request }) => {
  const manifest = await request.get('/manifest.webmanifest');
  expect(manifest.ok()).toBe(true);
  const body = await manifest.json();
  expect(body.name).toBe('Sisoda');
  expect(body.display).toBe('standalone');
  for (const icon of body.icons) expect((await request.get(icon.src)).ok()).toBe(true);
  const sw = await request.get('/sw.js');
  expect(sw.ok()).toBe(true);
  expect(sw.headers()['cache-control']).toContain('no-cache');
});

test('switching to English changes the interface and API messages', async ({ page }) => {
  await loginAs(page, member);
  await page.goto('/app/settings/appearance');
  await page.getByRole('group', { name: 'Dil' }).getByRole('radio', { name: 'English' }).check();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('heading', { name: 'Appearance' })).toBeVisible();

  const res = await page.request.post('/api/auth/login', {
    headers: { 'accept-language': 'en' },
    data: { email: member.email, password: 'yanlis-sifre' },
  });
  expect((await res.json()).error.message).toBe('Wrong email, username or password.');

  await page.getByRole('group', { name: 'Language' }).getByRole('radio', { name: 'Türkçe' }).check();
  await expect(page.locator('html')).toHaveAttribute('lang', 'tr');
});

test('the English privacy policy is public', async ({ browser }) => {
  const context = await browser.newContext({ locale: 'en-US' });
  const page = await context.newPage();
  await page.goto('/privacy');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Privacy');
});

test('the user panel stays at the bottom while a server is still loading', async ({ page }) => {
  await loginAs(page, member);
  const { servers } = await (await page.request.get('/api/servers')).json();
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(`**/api/servers/${servers[0].id}`, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(`/app/servers/${servers[0].id}`);
  await expect(page.getByText('Yükleniyor')).toBeVisible();
  const panel = await page.getByRole('region', { name: 'Kullanıcı paneli' }).boundingBox();
  expect(panel!.y + panel!.height).toBeGreaterThan(page.viewportSize()!.height - 80);
  release();
});

test('moving between user settings, server settings and the app keeps working', async ({ page }) => {
  await loginAs(page, member);
  const { servers } = await (await page.request.get('/api/servers')).json();
  await page.goto('/app/settings/profile');
  await expect(page.getByRole('heading', { name: 'Profil', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Kapat' }).click();
  await page.goto(`/app/servers/${servers[0].id}`);
  await page.getByRole('link', { name: 'Ayarlar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Profil', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Kapat' }).click();
  await expect(page.getByRole('region', { name: 'Kullanıcı paneli' }).getByRole('button', { name: member.username })).toBeVisible();
  await expect(page.getByText('Unexpected Application Error')).toHaveCount(0);
});

test('clients reconnect by themselves after the API restarts', async ({ browser }) => {
  const owner = await (await browser.newContext()).newPage();
  const guest = await (await browser.newContext()).newPage();
  await loginAs(owner, admin);
  await loginAs(guest, member);
  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Yeniden Bağlanma' } })).json();
  const general = server.channels.find((c: { type: string }) => c.type === 'TEXT');
  const { invite } = await (
    await owner.request.post(`/api/servers/${server.id}/invites`, { data: { maxUses: null, expiresInMinutes: null } })
  ).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
  await guest.goto(`/app/servers/${server.id}/${general.id}`);
  await owner.goto(`/app/servers/${server.id}/${general.id}`);
  const members = owner.getByRole('complementary', { name: 'Üyeler' });
  await expect(members.getByRole('img', { name: 'Çevrimiçi' })).toHaveCount(2);

  // A graceful stop runs the API's shutdown hooks, like a deploy does.
  execFileSync('docker', ['restart', 'sisoda-e2e-api-1']);
  await expect.poll(async () => (await owner.request.get('/api/health').catch(() => null))?.ok() ?? false, { timeout: 60_000 }).toBe(true);

  await expect(members.getByRole('img', { name: 'Çevrimiçi' })).toHaveCount(2, { timeout: 20_000 });
  await owner.request.post(`/api/channels/${general.id}/messages`, { data: { content: 'yeniden başlatmadan sonra' } });
  await expect(guest.getByRole('log', { name: 'Mesajlar' }).getByText('yeniden başlatmadan sonra')).toBeVisible({ timeout: 20_000 });
});
