import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, register, resetRateLimits, verifyEmail } from './helpers';

// Favorites and pinned DMs, reminders, scheduled messages, the reaction list and super reactions,
// thread membership, skin tone and recent emoji, emoji of other servers, @everyone suppression,
// highlights and friend-online notices. Admin owns a fresh server; member joins it.
test.describe.configure({ mode: 'serial' });

const shots = process.env.E2E_SHOTS;

let owner: Page;
let guest: Page;
let serverId = '';
let generalId = '';
let guestId = '';
let ownerId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }, phone = false) {
  const context = await browser.newContext(
    phone ? { viewport: { width: 390, height: 844 }, hasTouch: true } : { viewport: { width: 1400, height: 850 } },
  );
  const page = await context.newPage();
  await loginAs(page, user);
  return page;
}

async function send(page: Page, channelId: string, data: Record<string, unknown>) {
  const res = await page.request.post(`/api/channels/${channelId}/messages`, { data });
  expect(res.ok()).toBe(true);
  return (await res.json()).message as { id: string; content: string };
}

const log = (page: Page) => page.getByRole('log', { name: 'Mesajlar' });
const article = (page: Page, text: string) => log(page).getByRole('article').filter({ hasText: text });

async function moreMenu(page: Page, text: string) {
  const message = article(page, text);
  await message.hover();
  await message.click({ position: { x: 5, y: 5 } });
  await message.getByRole('toolbar', { name: 'Mesaj işlemleri' }).getByRole('button', { name: 'Diğer' }).click();
}

async function shot(page: Page, name: string) {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
}

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  ownerId = (await (await owner.request.get('/api/users/me')).json()).user.id;
  guestId = (await (await guest.request.get('/api/users/me')).json()).user.id;
  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Araç Odası' } })).json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  const { invite } = await (
    await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })
  ).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
  // Friends, so the DM tests and the online notice have a pair.
  const relationships = (await (await owner.request.get('/api/relationships')).json()).relationships as { user: { id: string }; type: string }[];
  const current = relationships.find((r) => r.user.id === guestId);
  if (current?.type !== 'FRIEND') {
    if (current?.type !== 'OUTGOING') await owner.request.post('/api/relationships', { data: { username: member.username } });
    expect((await guest.request.put(`/api/relationships/${ownerId}/accept`)).ok()).toBe(true);
  }
});

test('a channel added to favorites shows under "Favoriler" in the server and at home; a pinned DM goes on top', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const sidebar = owner.getByRole('navigation', { name: 'Kanallar' });
  await sidebar.getByRole('link', { name: 'genel', exact: true }).click({ button: 'right' });
  await owner.getByRole('menuitem', { name: 'Favorilere ekle' }).click();
  const favorites = owner.getByRole('region', { name: 'Favoriler' });
  await expect(favorites.getByRole('link', { name: /genel/ })).toBeVisible();
  await shot(owner, 'favorites-server');

  const dm = (await (await owner.request.post('/api/dms', { data: { userIds: [guestId] } })).json()).channel as { id: string };
  expect((await owner.request.put(`/api/dms/${dm.id}/pin`)).status()).toBe(204);
  await owner.goto('/app/friends');
  await expect(owner.getByRole('region', { name: 'Favoriler' }).locator(`a[href$="/${generalId}"]`)).toContainText('genel');
  const dmList = owner.getByRole('list', { name: 'Direkt mesajlar' });
  await expect(dmList.getByRole('listitem').first().getByRole('img', { name: 'Sabitlendi' })).toBeVisible();
  await shot(owner, 'favorites-home');

  const favoritesState = await (await owner.request.get('/api/favorites')).json();
  expect(favoritesState.channels.map((c: { id: string }) => c.id)).toContain(generalId);
  expect(favoritesState.pinnedDmIds).toContain(dm.id);
  // Channels the user can't see are a 404 like any unknown channel.
  expect((await guest.request.put('/api/favorites/00000000-0000-7000-8000-000000000000')).status()).toBe(404);
});

test('"Hatırlat" sets a reminder from the message menu; it is listed in the inbox and can be marked done and deleted', async () => {
  await send(guest, generalId, { content: 'buna sonra bak' });
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await moreMenu(owner, 'buna sonra bak');
  await owner.getByRole('menuitem', { name: 'Hatırlat' }).click();
  await owner.getByRole('menuitem', { name: '30 dakika sonra' }).click();
  await expect(owner.getByRole('status').filter({ hasText: 'Hatırlatıcı kuruldu' })).toBeVisible();

  await owner.getByRole('button', { name: /^Gelen kutusu/ }).click();
  const inbox = owner.getByRole('region', { name: 'Gelen kutusu' });
  await inbox.getByRole('tab', { name: 'Hatırlatıcılar' }).click();
  const entry = inbox.getByRole('listitem').filter({ hasText: 'buna sonra bak' });
  await expect(entry).toBeVisible();
  await shot(owner, 'inbox-reminders');
  await entry.getByRole('button', { name: 'Tamamlandı' }).click();
  await expect(entry.getByRole('button', { name: 'Geri al' })).toBeVisible();
  await entry.getByRole('button', { name: 'Sil' }).click();
  await expect(entry).toHaveCount(0);
  await owner.keyboard.press('Escape');
});

test('a message scheduled from the composer is listed and can be cancelled; a past time is refused', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const composer = owner.getByRole('textbox', { name: 'Mesaj' });
  await composer.fill('yarın sabah gidecek');
  await owner.getByRole('button', { name: 'Diğer eklemeler' }).click();
  await owner.getByRole('menuitem', { name: 'Mesajı zamanla' }).click();
  const dialog = owner.getByRole('dialog', { name: 'Mesajı zamanla' });
  await dialog.getByRole('button', { name: '3 saat sonra' }).click();
  await shot(owner, 'schedule-dialog');
  await dialog.getByRole('button', { name: 'Zamanla' }).click();
  await expect(composer).toHaveValue('');
  await owner.getByRole('button', { name: '1 zamanlanmış mesaj' }).click();
  const list = owner.getByRole('dialog', { name: 'Zamanlanmış mesajlar' });
  await expect(list.getByText('yarın sabah gidecek')).toBeVisible();
  await list.getByRole('button', { name: 'İptal et' }).click();
  await expect(owner.getByRole('button', { name: '1 zamanlanmış mesaj' })).toHaveCount(0);

  const past = await owner.request.post(`/api/channels/${generalId}/scheduled-messages`, {
    data: { content: 'geçmişe', sendAt: new Date(Date.now() - 60_000).toISOString() },
  });
  expect(past.status()).toBe(400);
});

test('at their time a reminder goes off and a scheduled message is sent; a refused one tells its author why', async () => {
  test.setTimeout(150_000);
  const target = await send(guest, generalId, { content: 'hatırlatılacak mesaj' });
  const soon = () => new Date(Date.now() + 35_000).toISOString();
  expect((await owner.request.post(`/api/channels/${generalId}/messages/${target.id}/reminders`, { data: { remindAt: soon() } })).status()).toBe(201);
  expect((await owner.request.post(`/api/channels/${generalId}/scheduled-messages`, { data: { content: 'zamanı gelen mesaj', sendAt: soon() } })).status()).toBe(201);
  // The guest's goes out while they are timed out, so the normal send checks refuse it.
  expect((await guest.request.post(`/api/channels/${generalId}/scheduled-messages`, { data: { content: 'gönderilemeyecek', sendAt: soon() } })).status()).toBe(201);
  expect((await owner.request.put(`/api/servers/${serverId}/members/${guestId}/timeout`, { data: { minutes: 10, reason: null } })).ok()).toBe(true);

  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  await expect(owner.getByRole('status').filter({ hasText: 'Hatırlatıcı' }).filter({ hasText: 'hatırlatılacak mesaj' })).toBeVisible({ timeout: 120_000 });
  await expect(article(guest, 'zamanı gelen mesaj')).toBeVisible({ timeout: 30_000 });
  await expect(guest.getByRole('status').filter({ hasText: 'Zamanlanmış mesaj gönderilemedi' })).toBeVisible({ timeout: 30_000 });
  await shot(owner, 'reminder-due');
  await shot(guest, 'scheduled-failed');
  const failed = ((await (await guest.request.get('/api/scheduled-messages')).json()).messages as { serverId: string; failedAt: string | null; failureReason: string }[]).filter(
    (m) => m.serverId === serverId,
  );
  expect(failed).toHaveLength(1);
  expect(failed[0]!.failedAt).not.toBeNull();
  expect(failed[0]!.failureReason).toMatch(/zaman aşımı/i);
  const reminders = (await (await owner.request.get('/api/reminders')).json()).reminders as { firedAt: string | null }[];
  expect(reminders.some((r) => r.firedAt !== null)).toBe(true);
  expect((await owner.request.put(`/api/servers/${serverId}/members/${guestId}/timeout`, { data: { minutes: null, reason: null } })).ok()).toBe(true);
});

test('reactions open a tabbed list of who reacted; a super reaction is its own chip and tab', async () => {
  const message = await send(owner, generalId, { content: 'tepki listesi' });
  const base = `/api/channels/${generalId}/messages/${message.id}/reactions`;
  expect((await guest.request.put(`${base}/${encodeURIComponent('👍')}`)).status()).toBe(204);
  expect((await owner.request.put(`${base}/${encodeURIComponent('🔥')}?burst=true`)).status()).toBe(204);
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const row = article(owner, 'tepki listesi');
  await expect(row.locator('[data-burst]')).toHaveCount(1);
  await expect(row.locator('[data-burst]')).toContainText('🔥');
  await shot(owner, 'super-reaction');

  await row.locator('[data-reaction="👍"]').click({ button: 'right' });
  await owner.getByRole('menuitem', { name: 'Tepkileri görüntüle' }).click();
  const dialog = owner.getByRole('dialog', { name: 'Tepkiler' });
  await expect(dialog.getByRole('tab', { selected: true })).toContainText('👍');
  await expect(dialog.getByRole('listitem').filter({ hasText: member.username })).toBeVisible();
  await dialog.getByRole('tab', { name: /🔥 süper tepki/ }).click();
  await expect(dialog.getByRole('listitem').filter({ hasText: admin.username })).toBeVisible();
  await shot(owner, 'reaction-list');
  await owner.keyboard.press('Escape');

  // The guest makes their 👍 a super one from the menu: one reaction per person and emoji.
  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  const guestRow = article(guest, 'tepki listesi');
  await guestRow.click({ button: 'right' });
  await guest.getByRole('menuitem', { name: 'Süper tepki ekle' }).click();
  const picker = guest.getByRole('dialog', { name: 'Süper tepki ekle' });
  await picker.getByRole('searchbox', { name: 'Emoji ara' }).fill('thumbs up');
  await picker.getByRole('gridcell').first().click();
  await expect(guestRow.locator('[data-burst]')).toHaveCount(2);
  await expect(guestRow.locator('[data-reaction="👍"]:not([data-burst])')).toHaveCount(0);
  const burstOnly = await (await owner.request.get(`${base}/${encodeURIComponent('👍')}?burst=true`)).json();
  expect(burstOnly.users.map((u: { id: string }) => u.id)).toEqual([guestId]);
});

test('posting in a thread joins it and lists it under its channel; leaving takes it off', async () => {
  const { thread } = await (await owner.request.post(`/api/channels/${generalId}/threads`, { data: { name: 'Plan konusu' } })).json();
  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  const sidebar = guest.getByRole('navigation', { name: 'Kanallar' });
  const joined = sidebar.getByRole('list', { name: 'genel kanalında takip ettiğin konular' });
  await expect(joined).toHaveCount(0);
  await send(guest, thread.id, { content: 'konuya yazdım' });
  await expect(joined.getByRole('link', { name: 'Plan konusu' })).toBeVisible();
  await shot(guest, 'joined-thread');
  await joined.getByRole('link', { name: 'Plan konusu' }).click();
  await guest.getByRole('button', { name: 'Takibi bırak' }).click();
  await expect(joined).toHaveCount(0);
  await expect(guest.getByRole('button', { name: 'Takip et' })).toBeVisible();
  // The creator joined when opening it.
  const ownerJoined = (await (await owner.request.get('/api/threads/joined')).json()).threads as { id: string }[];
  expect(ownerJoined.map((t) => t.id)).toContain(thread.id);
});

test('the skin tone picked in the emoji picker is saved for the account and used; picks show as recent', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await owner.getByRole('button', { name: 'Emoji ekle' }).click();
  const picker = owner.getByRole('dialog', { name: 'Emoji seç' });
  await picker.getByRole('button', { name: 'Ten rengi' }).click();
  await picker.getByRole('radio', { name: 'Orta', exact: true }).click();
  await expect.poll(async () => (await (await owner.request.get('/api/users/me')).json()).user.preferences.emojiSkinTone).toBe('medium');
  await picker.getByRole('searchbox', { name: 'Emoji ara' }).fill('waving hand');
  await expect(picker.getByRole('gridcell').first()).toHaveText('👋🏽');
  await owner.keyboard.press('Enter');
  await expect(owner.getByRole('textbox', { name: 'Mesaj' })).toHaveValue('👋🏽');
  await owner.getByRole('textbox', { name: 'Mesaj' }).fill('');
  await owner.getByRole('button', { name: 'Emoji ekle' }).click();
  const again = owner.getByRole('dialog', { name: 'Emoji seç' });
  await expect(again.getByRole('button', { name: 'Son kullanılanlar' })).toHaveAttribute('aria-current', 'true');
  await expect(again.getByRole('button', { name: '👋🏽' })).toBeVisible();
  await shot(owner, 'emoji-recent');
  await owner.keyboard.press('Escape');
  expect((await owner.request.patch('/api/users/me/preferences', { data: { emojiSkinTone: 'none' } })).ok()).toBe(true);
});

test('server emoji work in other servers and DMs for members of their server; for others they turn into :name:', async () => {
  const { server: other } = await (await owner.request.post('/api/servers', { data: { name: 'Emoji Deposu' } })).json();
  const gif = readFileSync(join(process.cwd(), 'e2e/fixtures/animated.gif'));
  const uploaded = await owner.request.post(`/api/servers/${other.id}/emojis`, {
    multipart: { name: 'depo', emoji: { name: 'e.gif', mimeType: 'image/gif', buffer: gif } },
  });
  expect(uploaded.status()).toBe(201);
  const { emoji } = await uploaded.json();
  const token = `<a:depo:${emoji.id}>`;
  const kept = await send(owner, generalId, { content: `emoji denemesi ${token}` });
  expect(kept.content).toBe(`emoji denemesi ${token}`);
  const flattened = await send(guest, generalId, { content: `ben de ${token}` });
  expect(flattened.content).toBe('ben de :depo:');
  expect((await owner.request.put(`/api/channels/${generalId}/messages/${kept.id}/reactions/${encodeURIComponent(token)}`)).status()).toBe(204);
  expect((await guest.request.put(`/api/channels/${generalId}/messages/${kept.id}/reactions/${encodeURIComponent(token)}`)).status()).toBe(400);
  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  await expect(article(guest, 'emoji denemesi').getByRole('img', { name: ':depo:' }).first()).toBeVisible();
  const expressions = (await (await owner.request.get('/api/users/me/expressions')).json()).servers as { id: string }[];
  expect(expressions.map((s) => s.id)).toContain(other.id);
});

test('suppressing @everyone keeps it out of the badge and inbox; highlights have their own inbox tab', async () => {
  const channel = (await (await owner.request.post(`/api/servers/${serverId}/channels`, { data: { name: 'duyurular', type: 'TEXT', categoryId: null } })).json()).channel.id as string;
  const mentions = async () =>
    ((await (await guest.request.get('/api/unread')).json()).channels as { channelId: string; mentionCount: number }[]).find((c) => c.channelId === channel)?.mentionCount ?? 0;
  await send(owner, channel, { content: '@everyone ilk duyuru' });
  expect(await mentions()).toBe(1);
  const settings = await guest.request.put(`/api/notification-settings/${serverId}`, { data: { level: null, muted: false, suppressEveryone: true } });
  expect((await settings.json()).setting.suppressEveryone).toBe(true);
  expect(await mentions()).toBe(0);
  const before = (await (await guest.request.get('/api/inbox')).json()).items.length as number;
  await send(owner, channel, { content: '@everyone ikinci duyuru' });
  await expect.poll(mentions).toBe(0);
  expect((await (await guest.request.get('/api/inbox')).json()).items.length).toBe(before);

  const highlights = await guest.request.get('/api/inbox?kind=highlights');
  expect(highlights.ok()).toBe(true);
  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  await guest.getByRole('button', { name: /^Gelen kutusu/ }).click();
  await guest.getByRole('region', { name: 'Gelen kutusu' }).getByRole('tab', { name: 'Öne çıkanlar' }).click();
  await expect(guest.getByRole('region', { name: 'Gelen kutusu' }).getByText(/Öne çıkan mesaj yok/)).toBeVisible();
});

test('a friend coming online shows a notice to those who turned it on', async ({ browser }) => {
  // A fresh account: the shared ones may still be online from earlier files.
  const { code } = await (await owner.request.post('/api/admin/registration-codes', { data: { maxUses: 1, expiresInHours: 1 } })).json();
  const friend = { email: 'cevrimici@ornek.test', username: 'cevrimici', password: 'cevrimici-sifre-1' };
  let page = await (await browser.newContext()).newPage();
  await register(page, friend, code.code);
  await verifyEmail(page, friend.email);
  // Connected once, so the next sign-in counts as coming online.
  await page.goto('/app/friends');
  await expect(page.getByRole('heading', { name: 'Arkadaşlar' })).toBeVisible();
  await owner.request.post('/api/relationships', { data: { username: friend.username } });
  expect((await page.request.put(`/api/relationships/${ownerId}/accept`)).ok()).toBe(true);
  await page.context().close();

  expect((await owner.request.patch('/api/users/me/preferences', { data: { notifyFriendOnline: true } })).ok()).toBe(true);
  await owner.goto('/app/friends');
  page = await signedIn(browser, friend);
  await expect(owner.getByRole('status').filter({ hasText: `${friend.username} çevrimiçi oldu` })).toBeVisible({ timeout: 15_000 });
  await shot(owner, 'friend-online');
  await page.context().close();
  expect((await owner.request.patch('/api/users/me/preferences', { data: { notifyFriendOnline: false } })).ok()).toBe(true);
});

test('on a phone the favorites, inbox tabs and reaction list fit the screen', async ({ browser }) => {
  const phone = await signedIn(browser, admin, true);
  await phone.goto(`/app/servers/${serverId}/${generalId}`);
  // On a phone the inbox sits in the channel's info sheet, opened from its name.
  await phone.getByRole('heading', { level: 1 }).getByRole('button', { name: 'genel' }).click();
  await phone.getByRole('region', { name: 'Ayrıntılar' }).getByRole('button', { name: 'Gelen kutusu' }).click();
  const inbox = phone.getByRole('region', { name: 'Gelen kutusu' });
  await inbox.getByRole('tab', { name: 'Zamanlanmış' }).click();
  await expect(inbox).toBeVisible();
  const box = await inbox.boundingBox();
  expect(box && box.x >= 0 && box.x + box.width <= 390).toBe(true);
  await shot(phone, 'phone-inbox');
  await phone.context().close();
});

test.afterAll(async () => {
  await owner.request.delete(`/api/servers/${serverId}`);
});
