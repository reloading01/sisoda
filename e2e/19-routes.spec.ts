import { expect, test, type Page } from '@playwright/test';
import { admin, loginAs, resetRateLimits } from './helpers';

// The Turkish addresses from before the move to English paths still lead to the same pages.
test.describe.configure({ mode: 'serial' });

let owner: Page;
let serverId = '';
let generalId = '';
let inviteCode = '';

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await (await browser.newContext()).newPage();
  await loginAs(owner, admin);
  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Eski Adresler' } })).json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  const { invite } = await (
    await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })
  ).json();
  inviteCode = invite.code;
});

test('the landing page offers sign-up and login to visitors', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Sisin içinde sıcak bir oda.' })).toBeVisible();
  const hero = page.getByRole('main');
  // The hero and the closing band both carry the two buttons.
  await expect(hero.getByRole('link', { name: 'Kayıt ol' }).first()).toHaveAttribute('href', '/register');
  await hero.getByRole('link', { name: 'Giriş yap', exact: true }).first().click();
  await expect(page).toHaveURL(/\/login$/);
});

test('the landing page opens the app for a signed-in user', async () => {
  await owner.goto('/');
  await expect(owner.getByRole('navigation', { name: 'Site menüsü' }).getByRole('link', { name: 'Uygulamayı aç' })).toBeVisible();
  await owner.getByRole('main').getByRole('link', { name: "Sisoda'yı aç" }).first().click();
  await expect(owner).toHaveURL(/\/app$/);
});

test('old sign-in and registration links keep their query', async ({ page }) => {
  await page.goto('/giris?next=%2Fapp%2Ffriends');
  await expect(page).toHaveURL(/\/login\?next=%2Fapp%2Ffriends$/);
  await page.goto('/kayit?kod=eskikod123');
  await expect(page).toHaveURL(/\/register\?code=eskikod123$/);
  await expect(page.getByLabel('Kayıt kodu')).toHaveValue('eskikod123');
});

test('old app addresses open the same pages under /app', async () => {
  await owner.goto(`/sunucu/${serverId}/${generalId}`);
  await expect(owner).toHaveURL(new RegExp(`/app/servers/${serverId}/${generalId}$`));
  await expect(owner.getByRole('log', { name: 'Mesajlar' })).toBeVisible();

  await owner.goto(`/sunucu/${serverId}/kanal/${generalId}/ayarlar/izinler`);
  await expect(owner).toHaveURL(new RegExp(`/app/servers/${serverId}/channels/${generalId}/settings/permissions$`));

  await owner.goto('/ayarlar/profil');
  await expect(owner).toHaveURL(/\/app$/);
  await expect(owner.getByRole('dialog', { name: 'Ayarlar' }).getByRole('link', { name: 'Profil', exact: true })).toHaveAttribute('aria-current', 'page');

  await owner.goto('/arkadaslar');
  await expect(owner).toHaveURL(/\/app\/friends$/);

  await owner.goto(`/davet/${inviteCode}`);
  await expect(owner).toHaveURL(new RegExp(`/invite/${inviteCode}$`));
  await expect(owner.getByRole('link', { name: 'Sunucuya git' })).toBeVisible();
});
