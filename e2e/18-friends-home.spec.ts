import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, register, resetRateLimits, verifyEmail } from './helpers';

// Admin and member become friends and share a fresh server with a public and a private voice channel.
test.describe.configure({ mode: 'serial' });

const VIEW_CHANNEL = 1n;

let owner: Page;
let guest: Page;
let ownerId = '';
let guestId = '';
let serverId = '';
let voiceId = '';
let secretVoiceId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, user);
  return page;
}

const friendRow = (page: Page, name: string) => page.getByRole('tabpanel').getByRole('listitem', { name });
const activeNow = (page: Page) => page.getByRole('complementary', { name: 'Şimdi aktif' });
const voicePanel = (page: Page) => page.getByRole('region', { name: 'Ses bağlantısı' });

async function joinVoice(page: Page, channelId: string) {
  await page.goto(`/app/servers/${serverId}/${channelId}`);
  await page.getByRole('button', { name: 'Katıl' }).click();
  await expect(voicePanel(page).getByRole('status')).toHaveText('Ses bağlantısı kuruldu', { timeout: 15_000 });
}

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  const me = async (page: Page) => (await (await page.request.get('/api/users/me')).json()).user.id as string;
  ownerId = await me(owner);
  guestId = await me(guest);
  await owner.request.delete(`/api/blocks/${guestId}`);
  await guest.request.delete(`/api/blocks/${ownerId}`);
  await owner.request.delete(`/api/relationships/${guestId}`);
  await guest.request.post('/api/relationships', { data: { username: admin.username } });
  expect((await owner.request.put(`/api/relationships/${guestId}/accept`)).ok()).toBe(true);

  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Aktif Oda' } })).json();
  serverId = server.id;
  voiceId = server.channels.find((c: { type: string }) => c.type === 'VOICE').id;
  const everyoneId = server.roles.find((r: { isDefault: boolean }) => r.isDefault).id;
  const created = await owner.request.post(`/api/servers/${serverId}/channels`, {
    data: { name: 'gizli-ses', type: 'VOICE', categoryId: null },
  });
  secretVoiceId = (await created.json()).channel.id;
  const hidden = await owner.request.put(`/api/channels/${secretVoiceId}/overwrites`, {
    data: { roleId: everyoneId, allow: '0', deny: VIEW_CHANNEL.toString() },
  });
  expect(hidden.ok()).toBe(true);
  const { invite } = await (
    await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })
  ).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
});

test('clicking anywhere on a friend row opens the DM', async () => {
  await guest.goto('/app/friends');
  await guest.getByRole('tab', { name: 'Tümü' }).click();
  await expect(guest.getByRole('heading', { name: /^Tümü — \d+$/ })).toBeVisible();
  await friendRow(guest, admin.username).getByText(admin.username, { exact: true }).click();
  await expect(guest).toHaveURL(/\/dm\/[0-9a-f-]{36}$/);
});

test('the friends search filters the list', async () => {
  await guest.goto('/app/friends');
  await guest.getByRole('tab', { name: 'Tümü' }).click();
  const search = guest.getByRole('searchbox', { name: 'Ara' });
  await search.fill('kimse-boyle-degil');
  await expect(guest.getByText('Bu adla eşleşen kimse yok.')).toBeVisible();
  await search.fill(admin.username.slice(0, 3));
  await expect(friendRow(guest, admin.username)).toBeVisible();
});

test('right-clicking a DM or a friend row opens their menu', async () => {
  await guest.goto('/app/friends');
  // Earlier files leave a group DM that also carries the admin's name.
  const dmLink = guest
    .getByRole('list', { name: 'Direkt mesajlar' })
    .getByRole('link')
    .filter({ hasText: admin.username })
    .filter({ hasNotText: ',' });
  await dmLink.click({ button: 'right' });
  const dmMenu = guest.getByRole('menu', { name: 'Konuşma menüsü' });
  for (const item of [
    'Bildirim ayarları',
    'Profil',
    'Sesli arama başlat',
    'Sunucuya davet et',
    'Arkadaşlıktan çıkar',
    'Engelle',
    'Kullanıcı kimliğini kopyala',
    'Kanal kimliğini kopyala',
    'Konuşmayı kapat',
  ]) {
    await expect(dmMenu.getByRole('menuitem', { name: item, exact: true })).toBeVisible();
  }
  // Nothing in the chat area may paint over the menu: the topmost element at an item is the item.
  const last = dmMenu.getByRole('menuitem', { name: 'Konuşmayı kapat', exact: true });
  const box = await last.boundingBox();
  const onTop = await guest.evaluate(
    ([x, y]) => document.elementFromPoint(x!, y!)?.closest('[role=menuitem]')?.textContent ?? null,
    [box!.x + box!.width - 4, box!.y + box!.height / 2],
  );
  expect(onTop).toBe('Konuşmayı kapat');
  await guest.keyboard.press('Escape');
  await expect(dmMenu).toHaveCount(0);

  // The row's "…" button opens the same menu and it stays open.
  await dmLink.hover();
  await guest
    .getByRole('list', { name: 'Direkt mesajlar' })
    .getByRole('listitem')
    .filter({ hasText: admin.username })
    .filter({ hasNotText: ',' })
    .getByRole('button', { name: 'Konuşma menüsü' })
    .click();
  await expect(dmMenu.getByRole('menuitem', { name: 'Profil', exact: true })).toBeVisible();
  await guest.waitForTimeout(300);
  await expect(dmMenu).toBeVisible();
  await guest.keyboard.press('Escape');

  await guest.getByRole('tab', { name: 'Tümü' }).click();
  await friendRow(guest, admin.username).click({ button: 'right' });
  const personMenu = guest.getByRole('menu', { name: 'Kişi menüsü' });
  await expect(personMenu.getByRole('menuitem', { name: 'Mesaj gönder' })).toBeVisible();
  await personMenu.getByRole('menuitem', { name: 'Profil' }).click();
  await expect(guest.getByRole('dialog', { name: admin.username })).toBeVisible();
  await guest.keyboard.press('Escape');
});

test('active now shows a friend in a voice channel the viewer can see, and never a hidden one', async () => {
  await guest.goto('/app/friends');
  await expect(activeNow(guest)).toBeVisible();

  await joinVoice(owner, secretVoiceId);
  // Wait until the API itself records the join, so the check below can't pass just by being early.
  await expect
    .poll(async () => {
      const { channels } = await (await owner.request.get(`/api/servers/${serverId}/voice`)).json();
      return channels.some((c: { channelId: string; participants: unknown[] }) => c.channelId === secretVoiceId && c.participants.length > 0);
    })
    .toBe(true);
  const { activities } = await (await guest.request.get('/api/friends/activity')).json();
  expect(activities.filter((a: { userId: string }) => a.userId === ownerId)).toEqual([]);
  await expect(activeNow(guest)).not.toContainText('gizli-ses');

  await owner.goto(`/app/servers/${serverId}/${voiceId}`);
  await owner.getByRole('button', { name: 'Katıl' }).click();
  const entry = activeNow(guest).getByRole('listitem').filter({ hasText: admin.username });
  const joinCard = entry.getByRole('button', { name: `${admin.username} ile Genel kanalına katıl` });
  await expect(joinCard).toBeVisible({ timeout: 15_000 });
  await expect(joinCard).toContainText('Aktif Oda');

  await voicePanel(owner).getByRole('button', { name: 'Bağlantıyı kes' }).click();
  await expect(joinCard).toHaveCount(0);
});

test('on a phone the active column is hidden and rows still open the DM', async () => {
  await guest.setViewportSize({ width: 390, height: 844 });
  await guest.goto('/app/friends');
  await guest.getByRole('tab', { name: 'Tümü' }).click();
  await expect(activeNow(guest)).toBeHidden();
  await friendRow(guest, admin.username).getByText(admin.username, { exact: true }).click();
  await expect(guest).toHaveURL(/\/dm\/[0-9a-f-]{36}$/);
  await guest.setViewportSize({ width: 1280, height: 720 });
});

test('a conversation with a deleted account can be deleted for good, others cannot', async ({ browser }) => {
  const temp = { email: 'gecici@ornek.test', username: 'gecici', password: 'gecici-sifre-789' };
  resetRateLimits();
  const created = await owner.request.post('/api/admin/registration-codes', { data: { maxUses: 1, expiresInHours: 1 } });
  expect(created.status(), await created.text()).toBe(201);
  const { code } = await created.json();
  const page = await (await browser.newContext()).newPage();
  await register(page, temp, code.code);
  await expect(page).toHaveURL(/\/app/);
  await verifyEmail(page, temp.email);
  const tempId = (await (await page.request.get('/api/users/me')).json()).user.id;
  await page.request.post('/api/relationships', { data: { username: admin.username } });
  await owner.request.put(`/api/relationships/${tempId}/accept`);
  const dm = (await (await owner.request.post('/api/dms', { data: { userIds: [tempId] } })).json()).channel;
  await owner.request.post(`/api/channels/${dm.id}/messages`, { data: { content: 'görüşürüz' } });
  const live = (await (await owner.request.post('/api/dms', { data: { userIds: [guestId] } })).json()).channel;
  expect((await owner.request.delete(`/api/dms/${live.id}`)).status()).toBe(409);

  expect((await page.request.delete('/api/users/me', { data: { password: temp.password } })).status()).toBe(204);
  await page.context().close();

  await owner.goto('/app/friends');
  const row = owner.getByRole('list', { name: 'Direkt mesajlar' }).getByRole('link').filter({ hasText: 'Silinmiş kullanıcı' });
  await expect(row).toHaveCount(1);
  await row.click({ button: 'right' });
  await owner.getByRole('menu', { name: 'Konuşma menüsü' }).getByRole('menuitem', { name: 'Konuşmayı sil' }).click();
  await owner.getByRole('dialog', { name: 'Konuşmayı sil' }).getByRole('button', { name: 'Sil' }).click();
  await expect(row).toHaveCount(0);
  const { channels } = await (await owner.request.get('/api/dms')).json();
  expect(channels.some((c: { id: string }) => c.id === dm.id)).toBe(false);
  expect((await owner.request.get(`/api/channels/${dm.id}/messages`)).status()).toBe(404);
});

test('an unread DM is counted on its own rail avatar, not again on the home button', async () => {
  const dm = (await (await guest.request.post('/api/dms', { data: { userIds: [ownerId] } })).json()).channel;
  await owner.goto(`/app/servers/${serverId}`);
  expect((await guest.request.post(`/api/channels/${dm.id}/messages`, { data: { content: 'rozet denemesi' } })).status()).toBe(201);
  const rail = owner.getByRole('navigation', { name: 'Sunucular' });
  await expect(rail.getByRole('link', { name: `${member.username}, 1 bahsetme` })).toBeVisible();
  await expect(rail.getByRole('link', { name: /^Direkt Mesajlar/ })).not.toHaveAccessibleName(/bahsetme/);
});
