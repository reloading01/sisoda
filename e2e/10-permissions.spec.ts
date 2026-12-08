import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, gotoLive, loginAs, member, resetRateLimits } from './helpers';

// Runs after 01-09. Admin owns a fresh server; member joins it as a plain member.
test.describe.configure({ mode: 'serial' });

// Permission bits from packages/shared/src/permissions.ts, as the API's decimal strings.
const VIEW_CHANNEL = 1n;
const SEND_MESSAGES = 1n << 1n;
const MANAGE_MESSAGES = 1n << 5n;
const MANAGE_CHANNELS = 1n << 13n;
const MANAGE_ROLES = 1n << 14n;

let owner: Page;
let guest: Page;
let serverId = '';
let generalId = '';
let guestId = '';
let everyoneId = '';
let textCategoryId = '';
let privateCategoryId = '';
let planId = '';
let meetingId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, user);
  return page;
}

async function createChannel(name: string, type: 'TEXT' | 'VOICE', categoryId: string | null) {
  const res = await owner.request.post(`/api/servers/${serverId}/channels`, { data: { name, type, categoryId } });
  expect(res.ok()).toBe(true);
  return (await res.json()).channel.id as string;
}

async function serverAs(page: Page) {
  const res = await page.request.get(`/api/servers/${serverId}`);
  expect(res.ok()).toBe(true);
  return (await res.json()).server as {
    categories: { id: string; position: number }[];
    channels: { id: string; categoryId: string | null; position: number }[];
  };
}

const channelList = (page: Page) => page.getByRole('navigation', { name: 'Kanallar' });

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  guestId = (await (await guest.request.get('/api/users/me')).json()).user.id;
  const created = await owner.request.post('/api/servers', { data: { name: 'İzin Odası' } });
  const { server } = await created.json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  textCategoryId = server.categories.find((c: { name: string }) => c.name === 'Metin kanalları').id;
  everyoneId = server.roles.find((r: { isDefault: boolean }) => r.isDefault).id;
  const inviteRes = await owner.request.post(`/api/servers/${serverId}/invites`, {
    data: { maxUses: null, expiresInMinutes: null },
  });
  const { invite } = await inviteRes.json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);

  const category = await owner.request.post(`/api/servers/${serverId}/categories`, { data: { name: 'Gizli Bölüm' } });
  privateCategoryId = (await category.json()).category.id;
  planId = await createChannel('plan', 'TEXT', privateCategoryId);
  meetingId = await createChannel('toplanti', 'VOICE', privateCategoryId);
  const sent = await owner.request.post(`/api/channels/${planId}/messages`, { data: { content: 'gizliyakut planı' } });
  expect(sent.ok()).toBe(true);
});

test('a private category hides its channels from a member, live and in every API', async () => {
  await gotoLive(guest, `/app/servers/${serverId}/${generalId}`);
  await expect(channelList(guest).getByRole('link', { name: 'plan', exact: true })).toBeVisible();

  const put = await owner.request.put(`/api/categories/${privateCategoryId}/overwrites`, {
    data: { roleId: everyoneId, allow: '0', deny: VIEW_CHANNEL.toString() },
  });
  expect(put.ok()).toBe(true);

  await expect(channelList(guest).getByRole('link', { name: 'plan', exact: true })).toHaveCount(0);
  await expect(channelList(guest).getByRole('link', { name: 'toplanti', exact: true })).toHaveCount(0);
  await expect(channelList(guest).getByText('Gizli Bölüm')).toHaveCount(0);

  const asGuest = await serverAs(guest);
  expect(asGuest.channels.map((c) => c.id)).not.toContain(planId);
  expect(asGuest.channels.map((c) => c.id)).not.toContain(meetingId);
  expect(asGuest.categories.map((c) => c.id)).not.toContain(privateCategoryId);
  expect((await guest.request.get(`/api/channels/${planId}/messages`)).status()).toBe(404);
  expect((await guest.request.post(`/api/channels/${planId}/messages`, { data: { content: 'merhaba' } })).status()).toBe(404);
  expect((await guest.request.post(`/api/voice/${meetingId}/token`, { data: { e2ee: true } })).status()).toBe(404);
  const search = await (await guest.request.get(`/api/servers/${serverId}/search?q=gizliyakut`)).json();
  expect(search.messages).toEqual([]);

  // The owner still sees everything.
  expect((await serverAs(owner)).channels.map((c) => c.id)).toEqual(expect.arrayContaining([planId, meetingId]));
  const asOwner = await (await owner.request.get(`/api/servers/${serverId}/search?q=gizliyakut`)).json();
  expect(asOwner.messages).toHaveLength(1);
});

test('a channel-level allow for the member re-opens one channel of the private category', async () => {
  const put = await owner.request.put(`/api/channels/${planId}/overwrites`, {
    data: { userId: guestId, allow: VIEW_CHANNEL.toString(), deny: '0' },
  });
  expect(put.ok()).toBe(true);

  await expect(channelList(guest).getByRole('link', { name: 'plan', exact: true })).toBeVisible();
  await expect(channelList(guest).getByText('Gizli Bölüm')).toBeVisible();
  await expect(channelList(guest).getByRole('link', { name: 'toplanti', exact: true })).toHaveCount(0);
  expect((await guest.request.get(`/api/channels/${planId}/messages`)).status()).toBe(200);
  expect((await guest.request.post(`/api/voice/${meetingId}/token`, { data: { e2ee: true } })).status()).toBe(404);
});

test('moving a channel out of the private category shows it; a new channel inside stays hidden', async () => {
  const layout = await serverAs(owner);
  const categoryIds = [...layout.categories].sort((a, b) => a.position - b.position).map((c) => c.id);
  const channels = [...layout.channels]
    .sort((a, b) => a.position - b.position)
    .map((c) => ({ id: c.id, categoryId: c.id === meetingId ? null : c.categoryId }));
  const moved = await owner.request.put(`/api/servers/${serverId}/layout`, { data: { categoryIds, channels } });
  expect(moved.status()).toBe(204);

  await expect(channelList(guest).getByRole('link', { name: 'toplanti', exact: true })).toBeVisible();
  expect((await serverAs(guest)).channels.map((c) => c.id)).toContain(meetingId);
  expect((await guest.request.post(`/api/voice/${meetingId}/token`, { data: { e2ee: true } })).ok()).toBe(true);

  const fresh = await createChannel('yeni-gizli', 'TEXT', privateCategoryId);
  expect((await serverAs(owner)).channels.map((c) => c.id)).toContain(fresh);
  expect((await serverAs(guest)).channels.map((c) => c.id)).not.toContain(fresh);
  expect((await guest.request.get(`/api/channels/${fresh}/messages`)).status()).toBe(404);
  await expect(channelList(guest).getByRole('link', { name: 'yeni-gizli', exact: true })).toHaveCount(0);
});

test('category overwrites need MANAGE_ROLES, and nobody can grant a bit they do not hold', async () => {
  const path = `/api/categories/${textCategoryId}/overwrites`;
  const change = { roleId: everyoneId, allow: '0', deny: SEND_MESSAGES.toString() };
  expect((await guest.request.get(path)).status()).toBe(403);
  expect((await guest.request.put(path, { data: change })).status()).toBe(403);

  // A role that manages channels and roles but not messages.
  const created = await owner.request.post(`/api/servers/${serverId}/roles`, { data: { name: 'Kanal sorumlusu' } });
  const roleId = (await created.json()).role.id;
  const patched = await owner.request.patch(`/api/servers/${serverId}/roles/${roleId}`, {
    data: { permissions: (MANAGE_CHANNELS | MANAGE_ROLES).toString() },
  });
  expect(patched.ok()).toBe(true);
  expect((await owner.request.put(`/api/servers/${serverId}/members/${guestId}/roles/${roleId}`)).ok()).toBe(true);

  const read = await guest.request.get(path);
  expect(read.ok()).toBe(true);
  expect(BigInt((await read.json()).permissions) & MANAGE_MESSAGES).toBe(0n);
  const grant = await guest.request.put(path, { data: { roleId: everyoneId, allow: MANAGE_MESSAGES.toString(), deny: '0' } });
  expect(grant.status()).toBe(403);
  // Roles at or above the actor's own stay out of reach.
  const ownRole = await guest.request.put(path, { data: { roleId, allow: '0', deny: SEND_MESSAGES.toString() } });
  expect(ownRole.status()).toBe(403);

  // An explicit allow of a bit the actor holds goes through, and they can take it back.
  const allowed = await guest.request.put(path, { data: { roleId: everyoneId, allow: SEND_MESSAGES.toString(), deny: '0' } });
  expect(allowed.ok()).toBe(true);
  const { overwrite } = await allowed.json();
  expect((await guest.request.delete(`${path}/${overwrite.id}`)).status()).toBe(204);
  expect((await owner.request.delete(`/api/servers/${serverId}/members/${guestId}/roles/${roleId}`)).ok()).toBe(true);
});

test('the İzinler page makes a category private through the unsaved-changes bar', async () => {
  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  await expect(channelList(guest).getByRole('link', { name: 'genel', exact: true })).toBeVisible();
  await owner.goto(`/app/servers/${serverId}/${generalId}`);

  await channelList(owner).getByRole('button', { name: 'Metin kanalları kategorisini düzenle' }).click();
  const panel = owner.getByRole('dialog', { name: 'Kategori ayarları' });
  await panel.getByRole('link', { name: 'İzinler' }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/servers/${serverId}/categories/${textCategoryId}/settings/permissions$`));

  const privateSwitch = panel.getByRole('switch', { name: 'Özel kategori' });
  await expect(privateSwitch).not.toBeChecked();
  const bar = panel.getByRole('region', { name: 'Kaydedilmemiş değişiklikler' });
  await expect(bar).toHaveCount(0);
  await privateSwitch.check();
  await expect(bar).toContainText('Dikkat, kaydedilmemiş değişikliklerin var!');
  await bar.getByRole('button', { name: 'Değişiklikleri kaydet' }).click();
  await expect(bar).toHaveCount(0);

  await expect(channelList(guest).getByRole('link', { name: 'genel', exact: true })).toHaveCount(0);
  const { overwrites } = await (await owner.request.get(`/api/categories/${textCategoryId}/overwrites`)).json();
  expect(overwrites).toEqual([expect.objectContaining({ roleId: everyoneId, allow: '0', deny: VIEW_CHANNEL.toString() })]);

  // The page survives a reload; switching back off and resetting leaves nothing to save.
  await owner.reload();
  await expect(privateSwitch).toBeChecked();
  await privateSwitch.uncheck();
  await bar.getByRole('button', { name: 'Sıfırla' }).click();
  await expect(privateSwitch).toBeChecked();
  await expect(bar).toHaveCount(0);
});
