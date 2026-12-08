import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// The Okunmamışlar page: unreads from every server and DM grouped, what it leaves out, marking
// one channel or everything read, the keyboard and live updates. Admin writes, member reads.
test.describe.configure({ mode: 'serial' });

const shots = process.env.E2E_SHOTS;
const VIEW_CHANNEL = 1n;

let owner: Page;
let guest: Page;
let guestId = '';
let firstId = '';
let firstGeneral = '';
let hiddenId = '';
let mutedId = '';
let secondId = '';
let secondGeneral = '';
let secondOther = '';
let dmId = '';

interface Unreads {
  groups: { serverId: string | null; channels: { channelId: string; unreadCount: number; mentionCount: number; messages: { content: string }[] }[] }[];
  all: { channelId: string; lastMessageId: string }[];
  hasMore: boolean;
}

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 850 } })).newPage();
  await loginAs(page, user);
  return page;
}

async function send(page: Page, channelId: string, content: string) {
  const res = await page.request.post(`/api/channels/${channelId}/messages`, { data: { content } });
  expect(res.ok(), `${res.status()} ${await res.text()}`).toBe(true);
}

async function unreads(page: Page) {
  const res = await page.request.get('/api/unreads');
  expect(res.ok()).toBe(true);
  return (await res.json()) as Unreads;
}

async function createServer(name: string, channels: string[]) {
  const { server } = await (await owner.request.post('/api/servers', { data: { name } })).json();
  const ids: string[] = [];
  for (const channel of channels) {
    const res = await owner.request.post(`/api/servers/${server.id}/channels`, { data: { name: channel, type: 'TEXT', categoryId: null } });
    expect(res.ok()).toBe(true);
    ids.push((await res.json()).channel.id);
  }
  const { invite } = await (await owner.request.post(`/api/servers/${server.id}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
  return { id: server.id as string, general: server.channels.find((c: { name: string }) => c.name === 'genel').id as string, ids };
}

const unreadsLink = (page: Page) => page.getByRole('link', { name: /^Okunmamışlar/ });
const group = (page: Page, name: string) => page.getByRole('region', { name, exact: true });

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  guestId = (await (await guest.request.get('/api/users/me')).json()).user.id;
  const ownerId = (await (await owner.request.get('/api/users/me')).json()).user.id;

  const friends = (await (await owner.request.get('/api/relationships')).json()).relationships as { user: { id: string }; type: string }[];
  if (!friends.some((r) => r.user.id === guestId && r.type === 'FRIEND')) {
    expect((await owner.request.post('/api/relationships', { data: { username: member.username } })).ok()).toBe(true);
    expect((await guest.request.put(`/api/relationships/${ownerId}/accept`)).ok()).toBe(true);
  }
  const dm = await owner.request.post('/api/dms', { data: { userIds: [guestId] } });
  expect(dm.ok()).toBe(true);
  dmId = (await dm.json()).channel.id;

  const first = await createServer('Okunmamış Bir', ['saklı', 'sessiz']);
  [firstId, firstGeneral] = [first.id, first.general];
  [hiddenId, mutedId] = first.ids as [string, string];
  const second = await createServer('Okunmamış İki', ['diğer']);
  [secondId, secondGeneral] = [second.id, second.general];
  [secondOther] = second.ids as [string];

  const hide = await owner.request.put(`/api/channels/${hiddenId}/overwrites`, {
    data: { userId: guestId, allow: '0', deny: VIEW_CHANNEL.toString() },
  });
  expect(hide.ok()).toBe(true);
  expect((await guest.request.put(`/api/notification-settings/${mutedId}`, { data: { level: null, muted: true } })).ok()).toBe(true);

  // Earlier files leave unreads behind; the batch endpoint clears them.
  const before = await unreads(guest);
  if (before.all.length > 0) {
    const res = await guest.request.post('/api/unreads/read', {
      data: { channels: before.all.map((c) => ({ channelId: c.channelId, messageId: c.lastMessageId })) },
    });
    expect(res.status()).toBe(204);
  }
  expect((await unreads(guest)).all).toEqual([]);
});

test('unreads from two servers and a DM appear grouped, newest group first', async () => {
  await send(owner, hiddenId, 'saklı kanalda gizli yazı');
  await send(owner, mutedId, 'sessiz kanalda sıradan yazı');
  await send(owner, firstGeneral, 'birinci sunucuda ilk yazı');
  await send(owner, firstGeneral, 'birinci sunucuda ikinci yazı');
  await send(owner, secondGeneral, `<@${guestId}> ikinci sunucuda bahsetme`);
  await send(owner, dmId, 'direkt mesajda selam');

  const data = await unreads(guest);
  expect(data.groups.map((g) => g.serverId)).toEqual([null, secondId, firstId]);
  expect(data.all.map((c) => c.channelId)).toEqual([dmId, secondGeneral, firstGeneral]);
  const first = data.groups[2]!.channels[0]!;
  expect(first.unreadCount).toBe(2);
  expect(first.messages.map((m) => m.content)).toEqual(['birinci sunucuda ilk yazı', 'birinci sunucuda ikinci yazı']);
  expect(data.groups[1]!.channels[0]!.mentionCount).toBe(1);

  await guest.goto('/app');
  await expect(unreadsLink(guest)).toHaveAccessibleName('Okunmamışlar, 3 kanal');
  await unreadsLink(guest).click();
  await expect(guest).toHaveURL(/\/app\/unreads$/);
  await expect(guest.getByRole('heading', { level: 1, name: 'Okunmamışlar' })).toBeVisible();

  const firstBlock = group(guest, 'Okunmamış Bir').getByRole('region', { name: '#genel, 2 okunmamış' });
  await expect(firstBlock.getByText('birinci sunucuda ilk yazı')).toBeVisible();
  await expect(firstBlock.getByText('birinci sunucuda ikinci yazı')).toBeVisible();
  await expect(firstBlock.getByRole('link', { name: 'genel' })).toHaveAttribute('href', `/app/servers/${firstId}/${firstGeneral}`);
  await expect(group(guest, 'Okunmamış İki').getByRole('region', { name: '#genel, 1 okunmamış' }).getByText('1 bahsetme')).toBeVisible();
  await expect(group(guest, 'Direkt mesajlar').getByRole('region', { name: `${admin.username}, 1 okunmamış` }).getByText('direkt mesajda selam')).toBeVisible();
  // Read-only: no message toolbar.
  await firstBlock.getByText('birinci sunucuda ilk yazı').hover();
  await expect(firstBlock.getByRole('toolbar')).toHaveCount(0);
  if (shots) await guest.screenshot({ path: join(shots, '52-unreads-desktop.png') });
});

test('a hidden channel and a muted channel without mentions stay out', async () => {
  await expect(guest.getByText('saklı kanalda gizli yazı')).toHaveCount(0);
  await expect(guest.getByText('sessiz kanalda sıradan yazı')).toHaveCount(0);
  const ids = (await unreads(guest)).all.map((c) => c.channelId);
  expect(ids).not.toContain(hiddenId);
  expect(ids).not.toContain(mutedId);
  // A mention gets through the mute.
  await send(owner, mutedId, `<@${guestId}> sessizde bile bahsetme`);
  const { all } = await unreads(guest);
  const muted = all.find((c) => c.channelId === mutedId);
  expect(muted).toBeDefined();
  const res = await guest.request.post('/api/unreads/read', { data: { channels: [{ channelId: mutedId, messageId: muted!.lastMessageId }] } });
  expect(res.status()).toBe(204);
  // A channel the reader can't see, or a message from another channel, is refused.
  const wrong = await guest.request.post('/api/unreads/read', {
    data: { channels: [{ channelId: hiddenId, messageId: all[0]!.lastMessageId }] },
  });
  expect(wrong.ok()).toBe(false);
});

test('marking one channel read removes it and clears the channel list badge', async () => {
  const tab = await guest.context().newPage();
  await tab.goto(`/app/servers/${secondId}/${secondOther}`);
  const badge = tab.getByRole('navigation', { name: 'Kanallar' }).getByRole('img', { name: '1 bahsetme' });
  await expect(badge).toBeVisible();

  await guest.reload();
  const block = group(guest, 'Okunmamış İki').getByRole('region', { name: '#genel, 1 okunmamış' });
  await block.getByRole('button', { name: 'Okundu olarak işaretle' }).click();
  await expect(group(guest, 'Okunmamış İki')).toHaveCount(0);
  await expect(unreadsLink(guest)).toHaveAccessibleName('Okunmamışlar, 2 kanal');
  await expect(badge).toHaveCount(0);
  await tab.close();
  expect((await unreads(guest)).all.map((c) => c.channelId)).toEqual([dmId, firstGeneral]);
});

test('J and K move between channel blocks and E marks the focused one read', async () => {
  await guest.reload();
  const dmBlock = group(guest, 'Direkt mesajlar').getByRole('region', { name: `${admin.username}, 1 okunmamış` });
  const firstBlock = group(guest, 'Okunmamış Bir').getByRole('region', { name: '#genel, 2 okunmamış' });
  await expect(dmBlock).toBeVisible();
  await guest.keyboard.press('j');
  await expect(dmBlock).toBeFocused();
  await guest.keyboard.press('j');
  await expect(firstBlock).toBeFocused();
  await guest.keyboard.press('k');
  await expect(dmBlock).toBeFocused();
  await guest.keyboard.press('j');
  await guest.keyboard.press('e');
  await expect(firstBlock).toHaveCount(0);
  await expect(unreadsLink(guest)).toHaveAccessibleName('Okunmamışlar, 1 kanal');
  await expect(dmBlock).toBeFocused();
  expect((await unreads(guest)).all.map((c) => c.channelId)).toEqual([dmId]);
});

test('new messages show a refresh bar, and "Tümünü okundu say" clears everything', async () => {
  await send(owner, firstGeneral, 'birinci sunucuda yeni yazı');
  await send(owner, secondGeneral, 'ikinci sunucuda yeni yazı');
  const bar = guest.getByRole('status').filter({ hasText: 'Yeni mesajlar var.' });
  await expect(bar).toBeVisible();
  await bar.getByRole('button', { name: 'Yenile' }).click();
  await expect(bar).toHaveCount(0);
  await expect(guest.getByText('ikinci sunucuda yeni yazı')).toBeVisible();
  await expect(unreadsLink(guest)).toHaveAccessibleName('Okunmamışlar, 3 kanal');

  await guest.getByRole('button', { name: 'Tümünü okundu say' }).click();
  await expect(guest.getByText('Okunmamış mesaj yok.')).toBeVisible();
  await expect(unreadsLink(guest)).toHaveAccessibleName('Okunmamışlar');
  await expect.poll(async () => (await unreads(guest)).all, { timeout: 15000 }).toEqual([]);
  const states = (await (await guest.request.get('/api/unread')).json()).channels as {
    channelId: string;
    lastMessageId: string | null;
    lastReadMessageId: string | null;
  }[];
  for (const id of [dmId, firstGeneral, secondGeneral]) {
    const state = states.find((s) => s.channelId === id)!;
    expect(state.lastReadMessageId).toBe(state.lastMessageId);
  }
});

test('the page fits a phone screen', async () => {
  resetRateLimits();
  await send(owner, firstGeneral, 'telefonda okunacak yazı');
  await guest.setViewportSize({ width: 390, height: 844 });
  await guest.reload();
  const block = group(guest, 'Okunmamış Bir').getByRole('region', { name: '#genel, 1 okunmamış' });
  await expect(block.getByRole('button', { name: 'Okundu olarak işaretle' })).toBeVisible();
  await expect(block.getByRole('link', { name: 'Kanala git' })).toBeVisible();
  expect(await guest.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  if (shots) await guest.screenshot({ path: join(shots, '52-unreads-phone.png') });
  await block.getByRole('button', { name: 'Okundu olarak işaretle' }).click();
  await expect(guest.getByText('Okunmamış mesaj yok.')).toBeVisible();
  await guest.setViewportSize({ width: 1400, height: 850 });
});

test.afterAll(async () => {
  await owner.request.delete(`/api/servers/${firstId}`);
  await owner.request.delete(`/api/servers/${secondId}`);
});
