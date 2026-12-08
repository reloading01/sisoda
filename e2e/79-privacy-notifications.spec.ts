import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, register, resetRateLimits, verifyEmail } from './helpers';

// Admin and member are friends; a third account joins for the group DM checks.
test.describe.configure({ mode: 'serial' });
test.setTimeout(60_000);

const stamp = Date.now().toString(36);
const third = { email: `ucuncu-${stamp}@ornek.test`, username: `ucuncu${stamp}`, password: 'ucuncu-sifre-789' };

let owner: Page;
let guest: Page;
let other: Page;
let ownerId = '';
let guestId = '';
let otherId = '';
let serverId = '';
let channelId = '';

const meOf = async (page: Page) => (await (await page.request.get('/api/users/me')).json()).user;
const setPreference = (page: Page, data: Record<string, boolean>) => page.request.patch('/api/users/me/preferences', { data });

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, user);
  return page;
}

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  ownerId = (await meOf(owner)).id;
  guestId = (await meOf(guest)).id;

  const { code } = await (await owner.request.post('/api/admin/registration-codes', { data: { maxUses: 1, expiresInHours: 1 } })).json();
  const fresh = await (await browser.newContext()).newPage();
  await register(fresh, third, code.code);
  await verifyEmail(fresh, third.email);
  other = fresh;
  otherId = (await meOf(other)).id;

  await owner.request.delete(`/api/blocks/${guestId}`);
  await guest.request.delete(`/api/blocks/${ownerId}`);
  await owner.request.delete(`/api/relationships/${guestId}`);
  await guest.request.post('/api/relationships', { data: { username: admin.username } });
  expect((await owner.request.put(`/api/relationships/${guestId}/accept`)).ok()).toBe(true);
  await other.request.post('/api/relationships', { data: { username: admin.username } });
  expect((await owner.request.put(`/api/relationships/${otherId}/accept`)).ok()).toBe(true);
  await guest.request.post('/api/relationships', { data: { username: third.username } });
  expect((await other.request.put(`/api/relationships/${guestId}/accept`)).ok()).toBe(true);

  const { server } = await (await owner.request.post('/api/servers', { data: { name: `Gizlilik ${stamp}` } })).json();
  serverId = server.id;
  channelId = server.channels.find((c: { type: string }) => c.type === 'TEXT').id;
  const { invite } = await (await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
  expect((await other.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
});

test.afterAll(async () => {
  await setPreference(guest, { allowGroupDms: true, allowCalls: true, allowServerInvites: true, suppressEveryone: false, suppressRoles: false });
});

test('the privacy page saves a switch and the choice survives a reload', async () => {
  await guest.goto('/app/settings/privacy');
  const calls = guest.getByRole('switch', { name: 'Arkadaşlarım beni arayabilsin' });
  await expect(calls).toBeChecked();
  await calls.click();
  await expect(calls).not.toBeChecked();
  await expect.poll(async () => (await meOf(guest)).preferences.allowCalls).toBe(false);
  await guest.goto('/app/settings/privacy');
  await expect(guest.getByRole('switch', { name: 'Arkadaşlarım beni arayabilsin' })).not.toBeChecked();
  await expect(guest.getByRole('heading', { name: 'Engellenen kişiler' })).toBeVisible();
});

test('a friend who turned calls off is not rung', async () => {
  const dm = await (await owner.request.post('/api/dms', { data: { userIds: [guestId] } })).json();
  const refused = await owner.request.post(`/api/dms/${dm.channel.id}/call`, { data: { video: false } });
  expect(refused.status()).toBe(403);
  expect((await refused.json()).error.message).toBe('Bu kişi aramaları kabul etmiyor.');
  await setPreference(guest, { allowCalls: true });
  expect((await owner.request.post(`/api/dms/${dm.channel.id}/call`, { data: { video: false } })).status()).toBe(204);
  await guest.request.post(`/api/dms/${dm.channel.id}/call/decline`);
});

test('nobody can add someone to a group chat after they turned it off', async () => {
  await setPreference(guest, { allowGroupDms: false });
  const refused = await other.request.post('/api/dms', { data: { userIds: [guestId, ownerId] } });
  expect(refused.status()).toBe(403);
  expect((await refused.json()).error.message).toBe('Bu kişi grup sohbetlerine eklenmek istemiyor.');
  await setPreference(guest, { allowGroupDms: true });
  expect((await other.request.post('/api/dms', { data: { userIds: [guestId, ownerId] } })).status()).toBe(201);
});

test('server invites in direct messages stop when the friend turned them off', async () => {
  // The friend is already in the server, so a second server is the invite's target.
  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Davet Odası' } })).json();
  await setPreference(guest, { allowServerInvites: false });
  const refused = await owner.request.post(`/api/servers/${server.id}/invites/send`, { data: { userId: guestId } });
  expect(refused.status()).toBe(403);
  await setPreference(guest, { allowServerInvites: true });
  expect((await owner.request.post(`/api/servers/${server.id}/invites/send`, { data: { userId: guestId } })).status()).toBe(204);
});

test('@everyone skips the inbox of someone who suppresses it everywhere', async () => {
  const inboxCount = async (page: Page) => (await (await page.request.get('/api/inbox')).json()).items.length as number;
  const before = { guest: await inboxCount(guest), other: await inboxCount(other) };
  await setPreference(guest, { suppressEveryone: true });
  const sent = await owner.request.post(`/api/channels/${channelId}/messages`, { data: { content: '@everyone toplanıyoruz' } });
  expect(sent.ok()).toBe(true);
  await expect.poll(() => inboxCount(other)).toBe(before.other + 1);
  expect(await inboxCount(guest)).toBe(before.guest);
  await setPreference(guest, { suppressEveryone: false });
  await owner.request.post(`/api/channels/${channelId}/messages`, { data: { content: '@everyone yine toplanıyoruz' } });
  await expect.poll(() => inboxCount(guest)).toBe(before.guest + 1);
});

test('the notification page lists the mention switches and saves them', async () => {
  await guest.goto('/app/settings/notifications');
  const roles = guest.getByRole('switch', { name: 'Rol bahsetmeleri bildirmesin' });
  await expect(guest.getByRole('heading', { name: 'Bahsetmeler' })).toBeVisible();
  await roles.click();
  await expect.poll(async () => (await meOf(guest)).preferences.suppressRoles).toBe(true);
  await roles.click();
  await expect.poll(async () => (await meOf(guest)).preferences.suppressRoles).toBe(false);
});

test('the account page groups its sections', async () => {
  await guest.goto('/app/settings/account');
  for (const name of ['Hesap bilgileri', 'Giriş ve güvenlik', 'Veriler ve uygulamalar', 'Hesabı kaldır']) {
    await expect(guest.getByRole('heading', { name })).toBeVisible();
  }
  await expect(guest.getByRole('switch', { name: 'Yeni cihazdan girişte e-posta gönder' })).toBeChecked();
});

test('server profiles tab sets a nickname that the API returns', async () => {
  await guest.goto('/app/settings/profile');
  await guest.getByRole('tab', { name: 'Sunucu profilleri' }).click();
  await guest.getByRole('button', { name: `Gizlilik ${stamp} için takma adı düzenle` }).click();
  const dialog = guest.getByRole('dialog');
  await dialog.getByLabel('Takma ad', { exact: true }).fill('Sisli Misafir');
  await dialog.getByRole('button', { name: 'Kaydet' }).click();
  await expect(guest.getByText('Takma ad: Sisli Misafir')).toBeVisible();
  const { profiles } = await (await guest.request.get('/api/users/me/server-profiles')).json();
  expect(profiles.find((p: { serverId: string }) => p.serverId === serverId)).toMatchObject({ nickname: 'Sisli Misafir', canChangeNickname: true });
  await guest.request.patch(`/api/servers/${serverId}/members/me/nickname`, { data: { nickname: null } });
});
