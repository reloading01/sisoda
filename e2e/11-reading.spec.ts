import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Runs after 01-10. Admin owns a fresh server and member joins it; 05 left them friends.
test.describe.configure({ mode: 'serial' });

const outsider = { email: 'yabanci@ornek.test', username: 'yabanci', password: 'yabanci-sifre-1' };
const VIEW_CHANNEL = 1n;
const CREATE_INVITE = 1n << 12n;
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

let owner: Page;
let guest: Page;
let stranger: Page;
let serverId = '';
let generalId = '';
let sideId = '';
let hiddenId = '';
let ownerId = '';
let guestId = '';
let strangerId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, user);
  return page;
}

async function send(page: Page, channelId: string, content: string, extra: Record<string, unknown> = {}) {
  const res = await page.request.post(`/api/channels/${channelId}/messages`, { data: { content, ...extra } });
  expect(res.ok(), `${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()).message as { id: string; content: string };
}

async function sendFile(page: Page, channelId: string, content: string, file: { name: string; mimeType: string; buffer: Buffer }) {
  const uploaded = await page.request.post(`/api/channels/${channelId}/attachments`, { multipart: { file } });
  expect(uploaded.ok()).toBe(true);
  return send(page, channelId, content, { attachmentIds: [(await uploaded.json()).attachment.id] });
}

const userId = async (page: Page) => (await (await page.request.get('/api/users/me')).json()).user.id as string;

async function search(page: Page, params: Record<string, string>) {
  const res = await page.request.get(`/api/servers/${serverId}/search?${new URLSearchParams(params)}`);
  expect(res.ok(), `${res.status()} ${await res.text()}`).toBe(true);
  return ((await res.json()).messages as { id: string; content: string }[]).map((m) => m.content);
}

async function inbox(page: Page, unread = false) {
  const res = await page.request.get(`/api/inbox${unread ? '?unread=true' : ''}`);
  expect(res.ok()).toBe(true);
  return (await res.json()) as { items: { message: { id: string }; reason: string }[]; unreadCount: number };
}

async function hideFrom(channelId: string, targetId: string) {
  const res = await owner.request.put(`/api/channels/${channelId}/overwrites`, {
    data: { userId: targetId, allow: '0', deny: VIEW_CHANNEL.toString() },
  });
  expect(res.ok()).toBe(true);
}

const inboxButton = (page: Page) => page.getByRole('button', { name: /^Gelen kutusu/ });
const panel = (page: Page) => page.getByRole('region', { name: 'Gelen kutusu' });

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  stranger = await signedIn(browser, outsider);
  [ownerId, guestId, strangerId] = await Promise.all([userId(owner), userId(guest), userId(stranger)]);
  const created = await owner.request.post('/api/servers', { data: { name: 'Okuma Odası' } });
  const { server } = await created.json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  for (const [name, set] of [
    ['yan', (id: string) => (sideId = id)],
    ['saklı', (id: string) => (hiddenId = id)],
  ] as const) {
    const res = await owner.request.post(`/api/servers/${serverId}/channels`, { data: { name, type: 'TEXT', categoryId: null } });
    expect(res.ok()).toBe(true);
    set((await res.json()).channel.id);
  }
  const inviteRes = await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } });
  expect((await guest.request.post(`/api/invites/${(await inviteRes.json()).invite.code}/accept`)).ok()).toBe(true);
  // Earlier files mention the member too; start from an empty unread list.
  expect((await guest.request.post('/api/inbox/read', { data: {} })).ok()).toBe(true);
});

test('a mention and a reply land in the inbox live and can be marked read', async () => {
  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  await expect(inboxButton(guest)).toHaveAccessibleName('Gelen kutusu');

  await send(owner, generalId, `<@${guestId}> akşam toplantısına bakar mısın`);
  await expect(inboxButton(guest)).toHaveAccessibleName('Gelen kutusu, 1 okunmamış');
  const own = await send(guest, generalId, 'Bakarım, saat kaçta?');
  await send(owner, generalId, 'Saat sekizde', { replyToId: own.id });
  await expect(inboxButton(guest)).toHaveAccessibleName('Gelen kutusu, 2 okunmamış');
  // Replying to yourself or mentioning yourself never lands in your own inbox.
  await send(guest, generalId, `<@${guestId}> not: unutma`, { replyToId: own.id });
  const reasons = (await inbox(guest, true)).items.map((i) => i.reason);
  expect(reasons).toEqual(['REPLY', 'MENTION']);

  await inboxButton(guest).click();
  await expect(panel(guest).getByRole('tab', { name: 'Okunmamış' })).toHaveAttribute('aria-selected', 'true');
  await expect(panel(guest)).toContainText('@uye akşam toplantısına bakar mısın');
  await expect(panel(guest)).toContainText('Saat sekizde');
  await expect(panel(guest)).toContainText('Okuma Odası · #genel');

  await panel(guest).getByRole('button', { name: /Saat sekizde/ }).click();
  await expect(panel(guest)).toHaveCount(0);
  await expect(inboxButton(guest)).toHaveAccessibleName('Gelen kutusu, 1 okunmamış');

  await inboxButton(guest).click();
  await panel(guest).getByRole('button', { name: 'Tümünü okundu say' }).click();
  await expect(panel(guest).getByText('Okunmamış bahsetme yok.')).toBeVisible();
  await expect(inboxButton(guest)).toHaveAccessibleName('Gelen kutusu');
  await panel(guest).getByRole('tab', { name: 'Tümü' }).click();
  await expect(panel(guest)).toContainText('Saat sekizde');
  await guest.keyboard.press('Escape');
  expect((await inbox(guest)).unreadCount).toBe(0);
});

test('an inbox item from a channel the user lost access to disappears', async () => {
  const message = await send(owner, hiddenId, `<@${guestId}> gizli kanaldan selam`);
  await expect.poll(async () => (await inbox(guest, true)).items.map((i) => i.message.id)).toContain(message.id);
  await hideFrom(hiddenId, guestId);
  const after = await inbox(guest);
  expect(after.items.map((i) => i.message.id)).not.toContain(message.id);
  expect(after.unreadCount).toBe(0);

  // Mentioning someone in a channel they can't see creates no item at all.
  const unseen = await send(owner, hiddenId, `<@${guestId}> bunu göremezsin`);
  await owner.waitForTimeout(500);
  const rows = await (await guest.request.get('/api/inbox')).json();
  expect(rows.items.map((i: { message: { id: string } }) => i.message.id)).not.toContain(unseen.id);
});

test('saving and unsaving messages, and the saved list', async () => {
  const message = await send(owner, generalId, 'Kaydetmeye değer bir not');
  const hidden = await send(owner, hiddenId, 'Gizli not');
  expect((await guest.request.put(`/api/saved/${message.id}`)).status()).toBe(204);
  expect((await guest.request.put(`/api/saved/${hidden.id}`)).status()).toBe(404);
  const ids = (await (await guest.request.get('/api/saved/ids')).json()).messageIds;
  expect(ids).toContain(message.id);
  expect(ids).not.toContain(hidden.id);
  const list = await (await guest.request.get('/api/saved')).json();
  expect(list.items[0]).toMatchObject({ message: { id: message.id }, serverId, channelName: 'genel', threadParentId: null });

  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  await guest.getByRole('button', { name: 'Kaydedilenler' }).click();
  await expect(panel(guest).getByRole('tab', { name: 'Kaydedilenler' })).toHaveAttribute('aria-selected', 'true');
  await expect(panel(guest)).toContainText('Kaydetmeye değer bir not');
  await panel(guest).getByRole('button', { name: 'Kaydedilenlerden çıkar' }).first().click();
  await expect(panel(guest).getByText('Kaydettiğin mesaj yok.')).toBeVisible();
  expect((await (await guest.request.get('/api/saved/ids')).json()).messageIds).not.toContain(message.id);
  await guest.keyboard.press('Escape');
});

test('search filters from, in, has and dates each narrow the results', async () => {
  // Six sends in a row would hit the message rate limit after the earlier tests.
  resetRateLimits();
  await send(guest, generalId, 'filtreli uye yazısı');
  await send(owner, generalId, 'filtreli yonetici yazısı https://ornek.invalid/sayfa');
  await send(owner, sideId, 'filtreli yan kanal yazısı');
  await sendFile(owner, sideId, 'filtreli resim', { name: 'nokta.png', mimeType: 'image/png', buffer: PNG });
  await sendFile(owner, sideId, 'filtreli belge', { name: 'not.txt', mimeType: 'text/plain', buffer: Buffer.from('merhaba') });
  await send(owner, hiddenId, 'filtreli gizli https://ornek.invalid/gizli');

  const q = 'filtreli';
  expect(await search(guest, { q, authorId: guestId })).toEqual(['filtreli uye yazısı']);
  expect((await search(guest, { q, channelId: sideId })).sort()).toEqual(['filtreli belge', 'filtreli resim', 'filtreli yan kanal yazısı']);
  expect(await search(guest, { q, has: 'link' })).toEqual(['filtreli yonetici yazısı https://ornek.invalid/sayfa']);
  expect(await search(guest, { q, has: 'image' })).toEqual(['filtreli resim']);
  expect((await search(guest, { q, has: 'file' })).sort()).toEqual(['filtreli belge', 'filtreli resim']);
  expect(await search(guest, { q, has: 'link,file' })).toEqual([]);
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
  const yesterday = new Date(Date.now() - 86_400_000).toISOString();
  expect(await search(guest, { q, since: tomorrow })).toEqual([]);
  expect(await search(guest, { q, until: yesterday })).toEqual([]);
  expect(await search(guest, { q, since: yesterday, until: tomorrow })).toHaveLength(5);
  // Filters alone are enough; with nothing at all the query is refused.
  expect(await search(guest, { has: 'image' })).toEqual(['filtreli resim']);
  expect((await guest.request.get(`/api/servers/${serverId}/search?q=`)).status()).toBe(400);

  // The hidden channel never shows up, whatever the filter.
  expect(await search(owner, { has: 'link', q })).toHaveLength(2);
  expect(await search(guest, { has: 'link' })).not.toContain('filtreli gizli https://ornek.invalid/gizli');
  expect(await search(guest, { authorId: ownerId, q })).not.toContain('filtreli gizli https://ornek.invalid/gizli');
  expect((await guest.request.get(`/api/servers/${serverId}/search?channelId=${hiddenId}`)).status()).toBe(404);
});

test('typing a filter in the search box suggests values and makes a removable chip', async () => {
  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  const box = guest.getByRole('searchbox', { name: 'Mesajlarda ara' });
  await box.fill('from:uy');
  await expect(guest.getByRole('listbox', { name: 'Öneriler' }).getByRole('option', { name: 'uye' })).toBeVisible();
  await box.press('Enter');
  const results = guest.getByRole('region', { name: 'Arama sonuçları' });
  const chips = results.getByRole('list', { name: 'Arama filtreleri' });
  await expect(chips.getByText('Kimden: uye')).toBeVisible();
  await expect(results).toContainText('filtreli uye yazısı');
  await expect(results).not.toContainText('filtreli yonetici yazısı');

  await box.fill('has:li');
  await box.press('Enter');
  await expect(chips.getByText('İçerik: link')).toBeVisible();
  await expect(results).toContainText('Sonuç yok.');
  await chips.getByRole('button', { name: 'Kimden: uye filtresini kaldır' }).click();
  await expect(results).toContainText('filtreli yonetici yazısı');
  await guest.keyboard.press('Escape');

  await guest.setViewportSize({ width: 390, height: 844 });
  await guest.getByRole('button', { name: 'Mesajlarda ara' }).click();
  const mobileBox = results.getByRole('searchbox', { name: 'Mesajlarda ara' });
  await mobileBox.fill('in:ya');
  await guest.getByRole('option', { name: '#yan' }).click();
  await expect(chips.getByText('Kanal: #yan')).toBeVisible();
  await expect(results).not.toContainText('filtreli yonetici yazısı');
  await guest.setViewportSize({ width: 1280, height: 720 });
});

test('a direct invite posts the link into the friend’s DM; non-friends and members without CREATE_INVITE are refused', async () => {
  const ownServer = await (await guest.request.post('/api/servers', { data: { name: 'Davet Odası' } })).json();
  const ownServerId = ownServer.server.id as string;
  // Make sure the outsider is no friend of the member, whatever earlier files left.
  await guest.request.delete(`/api/relationships/${strangerId}`);

  await guest.goto(`/app/servers/${ownServerId}`);
  await guest.getByRole('button', { name: 'Sunucu menüsü' }).click();
  await guest.getByRole('menuitem', { name: 'Davet et' }).click();
  const dialog = guest.getByRole('dialog', { name: /sunucusuna davet et$/ });
  const row = dialog.getByRole('listitem', { name: admin.username });
  await row.getByRole('button', { name: 'Davet et' }).click();
  await expect(row.getByText('Gönderildi')).toBeVisible();
  await guest.keyboard.press('Escape');

  const dms = (await (await owner.request.get('/api/dms')).json()).channels as { id: string; type: string; recipients: { id: string }[] }[];
  const dm = dms.find((c) => c.type === 'DM' && c.recipients.some((u) => u.id === guestId));
  expect(dm).toBeDefined();
  const { messages } = await (await owner.request.get(`/api/channels/${dm!.id}/messages`)).json();
  const link = (messages.at(-1).content as string).match(/\/invite\/([a-z0-9]+)$/);
  expect(link).not.toBeNull();
  const preview = await owner.request.get(`/api/invites/${link![1]}`);
  expect((await preview.json()).invite.server.name).toBe('Davet Odası');
  // A channel's invite lands there, so it is a different link from the plain server one.
  const { server } = await (await guest.request.get(`/api/servers/${ownServerId}`)).json();
  const landing = server.channels.find((c: { type: string }) => c.type === 'TEXT');
  const toChannel = await guest.request.post(`/api/servers/${ownServerId}/invites/send`, { data: { userId: ownerId, channelId: landing.id } });
  expect(toChannel.status()).toBe(204);
  const after = (await (await owner.request.get(`/api/channels/${dm!.id}/messages`)).json()).messages;
  const channelCode = (after.at(-1).content as string).match(/\/invite\/([a-z0-9]+)$/)![1];
  expect(channelCode).not.toBe(link![1]);
  expect((await (await owner.request.get(`/api/invites/${channelCode}`)).json()).invite.channel.id).toBe(landing.id);

  const toStranger = await guest.request.post(`/api/servers/${ownServerId}/invites/send`, { data: { userId: strangerId } });
  expect(toStranger.status()).toBe(400);
  const toMember = await owner.request.post(`/api/servers/${serverId}/invites/send`, { data: { userId: guestId } });
  expect(toMember.status()).toBe(409);
  // A channel invite calls a member into that channel, so it goes through.
  const voiceRoom = (await (await owner.request.get(`/api/servers/${serverId}`)).json()).server.channels.find((c: { type: string }) => c.type === 'VOICE');
  const memberToChannel = await owner.request.post(`/api/servers/${serverId}/invites/send`, { data: { userId: guestId, channelId: voiceRoom.id } });
  expect(memberToChannel.status()).toBe(204);

  const roles = (await (await owner.request.get(`/api/servers/${serverId}/roles`)).json()).roles as {
    id: string;
    isDefault: boolean;
    permissions: string;
  }[];
  const everyone = roles.find((r) => r.isDefault)!;
  const stripped = (BigInt(everyone.permissions) & ~CREATE_INVITE).toString();
  expect((await owner.request.patch(`/api/servers/${serverId}/roles/${everyone.id}`, { data: { permissions: stripped } })).ok()).toBe(true);
  const noRight = await guest.request.post(`/api/servers/${serverId}/invites/send`, { data: { userId: ownerId } });
  expect(noRight.status()).toBe(403);
  await owner.request.patch(`/api/servers/${serverId}/roles/${everyone.id}`, { data: { permissions: everyone.permissions } });
});

test('deleting the last read message does not leave the server marked unread', async () => {
  const created = await owner.request.post('/api/servers', { data: { name: 'Silinen Mesaj' } });
  const server = (await created.json()).server as { id: string; channels: { id: string; type: string }[] };
  const channelId = server.channels.find((c) => c.type === 'TEXT')!.id;
  const invite = await owner.request.post(`/api/servers/${server.id}/invites`, { data: { maxUses: null, expiresInMinutes: null } });
  expect((await guest.request.post(`/api/invites/${(await invite.json()).invite.code}/accept`)).ok()).toBe(true);
  await send(owner, channelId, 'kalan mesaj');
  const last = await send(owner, channelId, 'silinecek mesaj');
  expect((await guest.request.post(`/api/channels/${channelId}/read`, { data: { messageId: last.id } })).ok()).toBe(true);
  expect((await owner.request.delete(`/api/channels/${channelId}/messages/${last.id}`)).ok()).toBe(true);

  await guest.goto('/app');
  await expect(guest.getByRole('link', { name: 'Silinen Mesaj', exact: true })).toBeVisible();
  await owner.request.delete(`/api/servers/${server.id}`);
});

test('a thread makes its channel unread only for people who joined it', async () => {
  const { thread } = await (await owner.request.post(`/api/channels/${generalId}/threads`, { data: { name: 'Ayrı konu' } })).json();
  expect((await owner.request.post(`/api/channels/${thread.id}/messages`, { data: { content: 'konu içi' } })).status()).toBe(201);
  const stateOf = async () =>
    ((await (await guest.request.get('/api/unread')).json()).channels as { channelId: string; lastMessageId: string | null; lastReadMessageId: string | null }[]).find(
      (c) => c.channelId === thread.id,
    );
  expect(await stateOf()).toBeUndefined();
  expect((await guest.request.put(`/api/threads/${thread.id}/members/@me`)).ok()).toBe(true);
  const joined = await stateOf();
  expect(joined?.lastMessageId).not.toBeNull();
  expect(joined?.lastReadMessageId).toBeNull();
});
