import { expect, test, type Browser, type Page } from '@playwright/test';
import { io, type Socket } from 'socket.io-client';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Appearance sync, accessibility, keybinds, activity, connections and the profile extras.
// Admin owns a fresh server that member joins; outsider (created in 05) completes a group DM.
test.describe.configure({ mode: 'serial' });

const outsider = { email: 'yabanci@ornek.test', username: 'yabanci', password: 'yabanci-sifre-1' };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

let owner: Page;
let guest: Page;
let third: Page;
let ids: Record<'owner' | 'guest' | 'third', string>;
let serverId = '';
let textChannelId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, user);
  return page;
}

async function socketOf(page: Page) {
  const cookies = await page.context().cookies();
  const socket: Socket = io('https://localhost:8443', {
    path: '/socket.io',
    transports: ['websocket'],
    rejectUnauthorized: false,
    extraHeaders: { cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; ') },
  });
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('connect_error', reject);
  });
  return socket;
}

const patchAppearance = (page: Page, appearance: Record<string, unknown>) =>
  page.request.patch('/api/users/me/preferences', { data: { appearance } });
const members = (page: Page) => page.getByRole('complementary', { name: 'Üyeler' });

test.beforeEach(() => resetRateLimits());

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  third = await signedIn(browser, outsider);
  const me = async (page: Page) => (await (await page.request.get('/api/users/me')).json()).user.id as string;
  ids = { owner: await me(owner), guest: await me(guest), third: await me(third) };
  for (const page of [owner, guest, third]) {
    await patchAppearance(page, { theme: 'dark', roleColors: true, clock: null, contrast: 0, highContrast: false, keybinds: {}, linkPreviews: true });
    await page.request.patch('/api/users/me/preferences', { data: { shareActivity: true } });
    // A custom status left by 03 would take the activity's line in the member list.
    await page.request.patch('/api/users/me', { data: { customStatus: null } });
  }
  // Everyone friends with everyone, so the group DM and nicknames work.
  for (const [a, b, bName, aId] of [
    [owner, guest, member.username, ids.owner],
    [owner, third, outsider.username, ids.owner],
    [guest, third, outsider.username, ids.guest],
  ] as const) {
    await b.request.delete(`/api/blocks/${aId}`);
    await a.request.post('/api/relationships', { data: { username: bName } });
    await b.request.put(`/api/relationships/${aId}/accept`);
  }
  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Görünüm Denemesi' } })).json();
  serverId = server.id;
  textChannelId = server.channels.find((c: { type: string }) => c.type === 'TEXT').id;
  const { invite } = await (await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
});

test.afterAll(async () => {
  await owner.request.delete(`/api/servers/${serverId}`, { data: {} });
  for (const page of [owner, guest, third]) await patchAppearance(page, { theme: 'dark', roleColors: true, clock: null, keybinds: {} });
});

test('appearance chosen on one device applies on another after sign-in', async ({ browser }) => {
  await owner.goto('/app/settings/appearance');
  await owner.getByRole('radio', { name: 'Orman' }).check();
  await expect(owner.locator('html')).toHaveAttribute('data-theme', 'forest');
  await expect(owner.locator('html')).toHaveAttribute('data-scheme', 'dark');

  const other = await signedIn(browser, admin);
  await expect(other.locator('html')).toHaveAttribute('data-theme', 'forest');
  await other.goto('/app/settings/appearance');
  await expect(other.getByRole('radio', { name: 'Orman' })).toBeChecked();

  // A light gradient theme marks both the scheme and the gradient layers.
  await other.getByRole('radio', { name: 'Şafak' }).check();
  await expect(other.locator('html')).toHaveAttribute('data-scheme', 'light');
  await expect(other.locator('html')).toHaveAttribute('data-gradient', '');
  // The first device follows over the socket without a reload.
  await expect(owner.locator('html')).toHaveAttribute('data-theme', 'dawn');
  await other.context().close();

  const stored = (await (await owner.request.get('/api/users/me')).json()).user.preferences.appearance;
  expect(stored.theme).toBe('dawn');
  expect((await patchAppearance(owner, { theme: 'neon' })).status()).toBe(400);
});

test('accessibility settings change contrast, saturation and role colors', async () => {
  const { role } = await (await owner.request.post(`/api/servers/${serverId}/roles`, { data: { name: 'Renkli', color: '#c0506a' } })).json();
  expect((await owner.request.put(`/api/servers/${serverId}/members/${ids.guest}/roles/${role.id}`)).ok()).toBe(true);

  await owner.goto(`/app/servers/${serverId}/${textChannelId}`);
  const name = members(owner).getByText(member.username, { exact: true });
  await expect(name).toHaveAttribute('style', /color/);

  await owner.goto('/app/settings/accessibility');
  await owner.getByRole('switch', { name: 'Rol renklerini göster' }).uncheck();
  await owner.getByRole('switch', { name: 'Yüksek kontrast' }).check();
  await expect(owner.locator('html')).toHaveAttribute('data-high-contrast', '');
  const saturation = owner.getByRole('slider', { name: 'Doygunluk' });
  await saturation.focus();
  await owner.keyboard.press('Home');
  await expect(owner.locator('html')).toHaveAttribute('data-saturation', '');

  await owner.goto(`/app/servers/${serverId}/${textChannelId}`);
  await expect(members(owner).getByText(member.username, { exact: true })).not.toHaveAttribute('style', /color/);
  await patchAppearance(owner, { roleColors: true, highContrast: false, saturation: 1 });
  await owner.reload();
  await expect(owner.locator('html')).not.toHaveAttribute('data-high-contrast');
  await expect(owner.locator('html')).not.toHaveAttribute('data-saturation');
});

test('the 12-hour clock changes message times', async () => {
  const { message } = await (await owner.request.post(`/api/channels/${textChannelId}/messages`, { data: { content: 'saat denemesi' } })).json();
  await patchAppearance(owner, { clock: '12' });
  await owner.goto(`/app/servers/${serverId}/${textChannelId}`);
  const time = owner.locator(`article[data-message-id="${message.id}"] time`).first();
  await expect(time).toHaveText(/ÖÖ|ÖS|AM|PM/);
  await patchAppearance(owner, { clock: '24' });
  await owner.reload();
  await expect(owner.locator(`article[data-message-id="${message.id}"] time`).first()).not.toHaveText(/ÖÖ|ÖS|AM|PM/);
});

test('Ctrl+/ lists the shortcuts and a rebound shortcut works', async () => {
  await owner.goto(`/app/servers/${serverId}/${textChannelId}`);
  await owner.locator('body').press('Control+/');
  const dialog = owner.getByRole('dialog', { name: 'Klavye kısayolları' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Hızlı geçiş')).toBeVisible();
  await dialog.getByRole('link', { name: 'Kısayolları düzenle' }).click();

  await owner.getByRole('button', { name: 'Hızlı geçiş: Değiştir' }).click();
  await owner.keyboard.press('Control+Shift+J');
  await expect.poll(async () => (await (await owner.request.get('/api/users/me')).json()).user.preferences.appearance.keybinds.quickSwitcher).toBe('Mod+Shift+J');

  await owner.goto(`/app/servers/${serverId}/${textChannelId}`);
  await owner.locator('body').press('Control+k');
  await expect(owner.getByRole('combobox', { name: 'Nereye gitmek istiyorsun?' })).toHaveCount(0);
  await owner.locator('body').press('Control+Shift+J');
  await expect(owner.getByRole('combobox', { name: 'Nereye gitmek istiyorsun?' })).toBeVisible();
  await owner.keyboard.press('Escape');
  expect((await patchAppearance(owner, { keybinds: { quickSwitcher: 'J' } })).status()).toBe(400);
  await patchAppearance(owner, { keybinds: {} });
});

test('a game reported by the desktop app shows as activity until it is hidden', async () => {
  const socket = await socketOf(guest);
  try {
    socket.emit('activity:set', { name: 'Factorio' });
    await owner.goto(`/app/servers/${serverId}/${textChannelId}`);
    await expect(members(owner).getByText('Factorio oynuyor')).toBeVisible();
    await members(owner).getByText(member.username, { exact: true }).click();
    const card = owner.getByRole('dialog', { name: member.username });
    await expect(card.getByRole('heading', { name: 'Oynuyor' })).toBeVisible();
    await expect(card.getByText('Factorio', { exact: true })).toBeVisible();
    await owner.keyboard.press('Escape');

    await guest.goto('/app/settings/activity');
    await guest.getByRole('switch', { name: 'Etkinliğimi göster' }).uncheck();
    await expect(members(owner).getByText('Factorio oynuyor')).toHaveCount(0);
    await guest.getByRole('switch', { name: 'Etkinliğimi göster' }).check();
    socket.emit('activity:set', null);
  } finally {
    socket.disconnect();
  }
});

test('Steam links over OpenID and keyless providers stay hidden', async () => {
  const list = await (await owner.request.get('/api/connections')).json();
  expect(list.available).toEqual(['STEAM', 'LASTFM']);
  expect((await owner.request.post('/api/connections/lastfm/start')).status()).toBe(404);
  const start = await owner.request.post('/api/connections/steam/start');
  const { url } = await start.json();
  const target = new URL(url);
  expect(target.origin).toBe('https://steamcommunity.com');
  expect(target.searchParams.get('openid.return_to')).toMatch(/\/app\/settings\/connections\/callback\/steam\?state=/);
  expect((await owner.request.post('/api/connections/spotify/start')).status()).toBe(404);

  // A state is bound to the account that started it.
  const state = new URL(target.searchParams.get('openid.return_to')!).searchParams.get('state');
  const stolen = await guest.request.post('/api/connections/steam/finish', { data: { params: { state, 'openid.mode': 'id_res' } } });
  expect(stolen.status()).toBe(400);
  const forged = await owner.request.post('/api/connections/steam/finish', {
    data: { params: { state, 'openid.mode': 'id_res', 'openid.op_endpoint': 'https://evil.example/openid', 'openid.claimed_id': 'https://steamcommunity.com/openid/id/76561197960287930' } },
  });
  expect(forged.status()).toBe(400);
  expect((await (await owner.request.get('/api/connections')).json()).connections).toEqual([]);

  await owner.goto('/app/settings/connections');
  await expect(owner.getByRole('button', { name: 'Steam' })).toBeVisible();
  await expect(owner.getByText('Henüz bağlı hesap yok.')).toBeVisible();
});

// The e2e stack answers Last.fm from e2e/lastfm-mock.mjs: "Sisler" is playing Gülpembe.
test('Last.fm links by name and its now playing shows as listening, the fresher source first', async () => {
  await guest.request.delete('/api/connections/lastfm');
  expect((await guest.request.post('/api/connections/lastfm', { data: { username: '1sisler' } })).status()).toBe(400);
  expect((await guest.request.post('/api/connections/lastfm', { data: { username: 'yokboyle' } })).status()).toBe(404);

  await guest.goto('/app/settings/connections');
  await guest.getByRole('button', { name: 'Last.fm', exact: true }).click();
  const form = guest.getByRole('form', { name: 'Last.fm bağla' });
  await expect(form.getByText('Spotify Scrobbling')).toBeVisible();
  await form.getByLabel('Last.fm kullanıcı adın').fill('sisler');
  await form.getByRole('button', { name: 'Bağla' }).click();
  await expect(guest.getByText('Sisler', { exact: true })).toBeVisible();
  await expect(guest.getByRole('switch', { name: 'Dinlediğimi durum olarak göster' })).toBeChecked();

  await owner.goto(`/app/servers/${serverId}/${textChannelId}`);
  await expect(members(owner).getByText('Gülpembe dinliyor')).toBeVisible();
  await members(owner).getByText(member.username, { exact: true }).click();
  const card = owner.getByRole('dialog', { name: member.username });
  await expect(card.getByRole('heading', { name: 'Dinliyor' })).toBeVisible();
  await expect(card.getByRole('link', { name: 'Gülpembe' })).toHaveAttribute('href', /^https:\/\/www\.last\.fm\/music\//);
  await expect(card.getByText('Barış Manço')).toBeVisible();
  await expect(card.getByRole('link', { name: /Sisler/ })).toHaveAttribute('href', 'https://www.last.fm/user/Sisler');
  await owner.keyboard.press('Escape');

  // The desktop app's Spotify track started later, so it wins until playback stops.
  const socket = await socketOf(guest);
  try {
    socket.emit('activity:listening', {
      track: 'Şımarık',
      artists: 'Tarkan',
      album: null,
      spotifyTrackId: '4uLU6hMCjMI75M1A2tKUQC',
      positionMs: 1000,
      durationMs: 200000,
    });
    await expect(members(owner).getByText('Şımarık dinliyor')).toBeVisible();
    await members(owner).getByText(member.username, { exact: true }).click();
    await expect(card.getByRole('link', { name: 'Şımarık' })).toHaveAttribute('href', 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC');
    await owner.keyboard.press('Escape');
    socket.emit('activity:listening', null);
    await expect(members(owner).getByText('Gülpembe dinliyor')).toBeVisible();
  } finally {
    socket.disconnect();
  }

  await guest.getByRole('switch', { name: 'Dinlediğimi durum olarak göster' }).uncheck();
  await expect(members(owner).getByText('Gülpembe dinliyor')).toHaveCount(0);
  await guest.getByRole('button', { name: 'Last.fm: Bağlantıyı kaldır' }).click();
  await guest.getByRole('button', { name: 'Bağlantıyı kaldır', exact: true }).click();
  await expect(guest.getByText('Henüz bağlı hesap yok.')).toBeVisible();
});

test('profiles show badges, the server profile and a friend nickname only to its owner', async () => {
  const profile = await (await guest.request.get(`/api/users/${ids.owner}/profile?serverId=${serverId}`)).json();
  expect(profile.badges).toEqual(expect.arrayContaining(['STAFF', 'EARLY_MEMBER', 'SERVER_OWNER']));

  const avatar = await guest.request.put(`/api/servers/${serverId}/members/me/avatar`, {
    multipart: { avatar: { name: 'a.png', mimeType: 'image/png', buffer: png } },
  });
  expect(avatar.status()).toBe(204);
  expect((await guest.request.patch(`/api/servers/${serverId}/members/me/profile`, { data: { about: 'Bu sunucuda haritacıyım.' } })).status()).toBe(204);
  const seen = await (await owner.request.get(`/api/users/${ids.guest}/profile?serverId=${serverId}`)).json();
  expect(seen.member.about).toBe('Bu sunucuda haritacıyım.');
  expect(seen.member.avatarUrl).toMatch(/^\/files\/avatars\//);

  await owner.goto(`/app/servers/${serverId}/${textChannelId}`);
  await members(owner).getByText(member.username, { exact: true }).click();
  const card = owner.getByRole('dialog', { name: member.username });
  await expect(card.getByText('Bu sunucuda haritacıyım.')).toBeVisible();
  await expect(card.locator(`img[src="${seen.member.avatarUrl}"]`)).toHaveCount(1);
  await owner.keyboard.press('Escape');

  const nick = await owner.request.put(`/api/relationships/${ids.guest}/nickname`, { data: { nickname: 'Haritacı' } });
  expect((await nick.json()).relationship.nickname).toBe('Haritacı');
  const theirs = (await (await guest.request.get('/api/relationships')).json()).relationships.find((r: { user: { id: string } }) => r.user.id === ids.owner);
  expect(theirs.nickname).toBeNull();
  const { channel } = await (await owner.request.post('/api/dms', { data: { userIds: [ids.guest] } })).json();
  await owner.goto(`/app/dm/${channel.id}`);
  await expect(owner.getByRole('link', { name: /Haritacı/ }).first()).toBeVisible();
  await owner.request.put(`/api/relationships/${ids.guest}/nickname`, { data: { nickname: null } });
  await guest.request.delete(`/api/servers/${serverId}/members/me/avatar`);
});

test('a friend request carries its note and a group DM takes an icon', async () => {
  await third.request.delete(`/api/relationships/${ids.guest}`);
  const sent = await third.request.post('/api/relationships', { data: { username: member.username, note: 'Kütüphaneden tanışıyoruz' } });
  expect(sent.status()).toBe(201);
  await guest.goto('/app/friends');
  await guest.getByRole('tab', { name: /Bekleyen/ }).click();
  await expect(guest.getByText('Not: Kütüphaneden tanışıyoruz')).toBeVisible();
  const accepted = await (await guest.request.put(`/api/relationships/${ids.third}/accept`)).json();
  expect(accepted.relationship.note).toBeNull();

  const { channel } = await (await owner.request.post('/api/dms', { data: { userIds: [ids.guest, ids.third] } })).json();
  const icon = await third.request.put(`/api/dms/${channel.id}/icon`, { multipart: { icon: { name: 'g.png', mimeType: 'image/png', buffer: png } } });
  const updated = (await icon.json()).channel;
  expect(updated.iconUrl).toMatch(/^\/files\/dm-icons\//);
  await owner.goto(`/app/dm/${channel.id}`);
  await expect(owner.locator(`nav img[src="${updated.iconUrl}"], aside img[src="${updated.iconUrl}"]`).first()).toBeVisible();
  expect((await guest.request.put(`/api/dms/${channel.id}/icon`, { multipart: { icon: { name: 'x.txt', mimeType: 'text/plain', buffer: Buffer.from('x') } } })).ok()).toBe(false);
  const removed = await (await owner.request.delete(`/api/dms/${channel.id}/icon`)).json();
  expect(removed.channel.iconUrl).toBeNull();
  await owner.request.delete(`/api/dms/${channel.id}/recipients/${ids.owner}`);
});

test('the theme list fits a phone screen', async ({ browser }) => {
  const context = await browser.newContext({ storageState: await owner.context().storageState(), viewport: { width: 390, height: 844 } });
  const phone = await context.newPage();
  await phone.goto('/app/settings/appearance');
  await expect(phone.getByRole('radio', { name: 'Kor' })).toBeVisible();
  const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await context.close();
});
