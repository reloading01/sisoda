import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Newcomer greeters: a role marked "Karşılama ekibi" sees members who joined in the last 7 days and
// never wrote, greets a friend in a DM and anyone else with a mention in the system channel.
test.describe.configure({ mode: 'serial' });

const shots = process.env.E2E_SHOTS;
const outsider = { email: 'yabanci@ornek.test', username: 'yabanci', password: 'yabanci-sifre-1' };

let owner: Page;
let guest: Page;
let friend: Page;
let ownerId = '';
let guestId = '';
let friendId = '';
let serverId = '';
let generalId = '';
let roleId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }, phone = false) {
  const context = await browser.newContext(
    phone ? { viewport: { width: 390, height: 844 }, hasTouch: true } : { viewport: { width: 1400, height: 850 } },
  );
  const page = await context.newPage();
  await loginAs(page, user);
  return page;
}

const myId = async (page: Page) => (await (await page.request.get('/api/users/me')).json()).user.id as string;
const log = (page: Page) => page.getByRole('log', { name: 'Mesajlar' });

async function openNewcomers(page: Page) {
  await page.goto(`/app/servers/${serverId}/${generalId}`);
  await page.getByRole('button', { name: 'Sunucu menüsü' }).click();
  await page.getByRole('menuitem', { name: 'Yeni gelenler' }).click();
  return page.getByRole('dialog', { name: 'Yeni gelenler' });
}

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  friend = await signedIn(browser, outsider);
  [ownerId, guestId, friendId] = await Promise.all([myId(owner), myId(guest), myId(friend)]);
  // The owner and the member are not friends; the owner and yabanci are.
  await owner.request.delete(`/api/relationships/${guestId}`);
  await owner.request.delete(`/api/relationships/${friendId}`);
  expect((await owner.request.post('/api/relationships', { data: { username: outsider.username } })).ok()).toBe(true);
  expect((await friend.request.put(`/api/relationships/${ownerId}/accept`)).ok()).toBe(true);

  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Hoş Geldin Evi' } })).json();
  serverId = server.id;
  generalId = server.channels.find((c: { type: string }) => c.type === 'TEXT').id;
  expect((await owner.request.patch(`/api/servers/${serverId}`, { data: { systemChannelId: generalId, joinMessages: false } })).ok()).toBe(true);
  const { invite } = await (await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  for (const page of [guest, friend]) expect((await page.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
  const { role } = await (await owner.request.post(`/api/servers/${serverId}/roles`, { data: { name: 'Karşılayıcılar' } })).json();
  roleId = role.id;
});

test.afterAll(async () => {
  await owner.request.delete(`/api/relationships/${friendId}`);
  await owner.request.delete(`/api/servers/${serverId}`);
  for (const page of [owner, guest, friend]) await page.context().close();
});

test('a role becomes the greeters in its settings', async () => {
  await owner.goto(`/app/servers/${serverId}/settings/roles`);
  await owner.getByRole('button', { name: 'Karşılayıcılar 0 üye' }).click();
  const toggle = owner.getByRole('switch', { name: 'Karşılama ekibi' });
  await toggle.check();
  await owner.getByRole('button', { name: 'Kaydet' }).click();
  await expect(owner.getByText('Kaydedildi')).toBeVisible();
  const roles = (await (await owner.request.get(`/api/servers/${serverId}/roles`)).json()).roles as { id: string; greeter: boolean; isDefault: boolean }[];
  expect(roles.find((r) => r.id === roleId)?.greeter).toBe(true);
  // The default role can't be one.
  const everyone = roles.find((r) => r.isDefault)!;
  expect((await owner.request.patch(`/api/servers/${serverId}/roles/${everyone.id}`, { data: { greeter: true } })).status()).toBe(400);
});

test('only greeters see the list and the menu item', async () => {
  expect((await guest.request.get(`/api/servers/${serverId}/newcomers`)).status()).toBe(403);
  expect((await owner.request.get(`/api/servers/${serverId}/newcomers`)).status()).toBe(403);
  expect((await guest.request.post(`/api/servers/${serverId}/newcomers/${friendId}/greet`)).status()).toBe(403);
  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  await guest.getByRole('button', { name: 'Sunucu menüsü' }).click();
  await expect(guest.getByRole('menuitem', { name: 'Bildirim ayarları' })).toBeVisible();
  await expect(guest.getByRole('menuitem', { name: 'Yeni gelenler' })).toHaveCount(0);
  await guest.keyboard.press('Escape');
  expect((await owner.request.put(`/api/servers/${serverId}/members/${ownerId}/roles/${roleId}`)).ok()).toBe(true);
});

test('newcomers who never wrote are listed; a greeting mentions them in the system channel', async () => {
  const dialog = await openNewcomers(owner);
  await expect(dialog.locator('[data-newcomer]')).toHaveCount(2);
  const newcomer = dialog.locator('[data-newcomer="uye"]');
  await expect(newcomer).toContainText('katıldı');

  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  await expect(log(guest)).toBeVisible();
  await newcomer.getByRole('button', { name: 'Selam ver' }).click();
  await expect(newcomer).toContainText('Selamın gönderildi.');
  const greeting = log(guest).getByRole('article').filter({ hasText: 'aramıza hoş geldin!' });
  await expect(greeting).toBeVisible();
  await expect(greeting.getByRole('button', { name: '@uye' })).toBeVisible();

  const { newcomers } = await (await owner.request.get(`/api/servers/${serverId}/newcomers`)).json();
  const listed = newcomers.find((n: { user: { id: string } }) => n.user.id === guestId);
  expect(listed).toMatchObject({ friend: false, greetedBy: { id: ownerId } });
  await dialog.getByRole('button', { name: 'Kapat' }).last().click();
});

test('a friend gets a DM instead, and writing takes a newcomer off the list', async () => {
  const dialog = await openNewcomers(owner);
  await dialog.locator('[data-newcomer="yabanci"]').getByRole('button', { name: 'Mesaj at' }).click();
  await expect(owner).toHaveURL(/\/app\/dm\/[0-9a-f-]{36}$/);

  expect((await guest.request.post(`/api/channels/${generalId}/messages`, { data: { content: 'Selam herkese!', attachmentIds: [] } })).ok()).toBe(true);
  const { newcomers } = await (await owner.request.get(`/api/servers/${serverId}/newcomers`)).json();
  expect(newcomers.map((n: { user: { id: string } }) => n.user.id)).toEqual([friendId]);
  expect((await owner.request.post(`/api/servers/${serverId}/newcomers/${guestId}/greet`)).status()).toBe(404);
});

test('phone: the newcomers list fits the screen', async ({ browser }) => {
  const phone = await signedIn(browser, admin, true);
  await phone.goto(`/app/servers/${serverId}/${generalId}`);
  await phone.getByRole('button', { name: 'Menüyü aç' }).click();
  await phone.getByRole('button', { name: 'Sunucu menüsü' }).click();
  await phone.getByRole('menuitem', { name: 'Yeni gelenler' }).click();
  const dialog = phone.getByRole('dialog', { name: 'Yeni gelenler' });
  await expect(dialog.locator('[data-newcomer="yabanci"]')).toBeVisible();
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  if (shots) await phone.screenshot({ path: join(shots, 'newcomers-phone.png') });
  await phone.context().close();
});
