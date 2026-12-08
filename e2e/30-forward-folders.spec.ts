import { expect, test, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Admin owns a server the member joined; they are friends and share a DM.
test.describe.configure({ mode: 'serial' });

const VIEW_CHANNEL = 1n << 0n;
const SEND_MESSAGES = 1n << 1n;

let owner: Page;
let guest: Page;
let ownerId = '';
let guestId = '';
let guestName = '';
let serverId = '';
let generalId = '';
let chatId = '';
let hiddenId = '';
let readOnlyId = '';
let dmId = '';

interface ForwardedMessage {
  id: string;
  channelId: string;
  content: string;
  mentionIds: string[];
  attachments: { url: string }[];
  forward: {
    content: string;
    author: { id: string } | null;
    sourceChannelName: string | null;
    sourceServerName: string | null;
    source: { channelId: string; messageId: string } | null;
    attachments: { url: string; filename: string }[];
  } | null;
}

const log = (page: Page) => page.getByRole('log', { name: 'Mesajlar' });
const userId = async (page: Page) => (await (await page.request.get('/api/users/me')).json()).user.id as string;

async function send(page: Page, channelId: string, content: string, extra: Record<string, unknown> = {}) {
  const res = await page.request.post(`/api/channels/${channelId}/messages`, { data: { content, ...extra } });
  expect(res.ok(), `${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()).message as ForwardedMessage;
}

const forward = (page: Page, channelId: string, messageId: string, data: Record<string, unknown>) =>
  page.request.post(`/api/channels/${channelId}/messages/${messageId}/forward`, { data });

async function createChannel(name: string) {
  const res = await owner.request.post(`/api/servers/${serverId}/channels`, { data: { name, type: 'TEXT', categoryId: null } });
  expect(res.ok()).toBe(true);
  return (await res.json()).channel.id as string;
}

async function deny(channelId: string, bits: bigint) {
  const res = await owner.request.put(`/api/channels/${channelId}/overwrites`, {
    data: { userId: guestId, allow: '0', deny: bits.toString() },
  });
  expect(res.ok()).toBe(true);
}

async function createServer(page: Page, name: string) {
  const res = await page.request.post('/api/servers', { data: { name } });
  expect(res.ok()).toBe(true);
  return (await res.json()).server as { id: string; channels: { id: string; name: string }[] };
}

async function invite(serverIdToJoin: string) {
  const { invite: created } = await (
    await owner.request.post(`/api/servers/${serverIdToJoin}/invites`, { data: { maxUses: null, expiresInMinutes: null } })
  ).json();
  expect((await guest.request.post(`/api/invites/${created.code}/accept`)).ok()).toBe(true);
}

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await (await browser.newContext()).newPage();
  await loginAs(owner, admin);
  guest = await (await browser.newContext()).newPage();
  await loginAs(guest, member);
  ownerId = await userId(owner);
  guestId = await userId(guest);
  const { user: guestUser } = await (await guest.request.get('/api/users/me')).json();
  guestName = guestUser.displayName ?? guestUser.username;

  const server = await createServer(owner, 'İletim Odası');
  serverId = server.id;
  generalId = server.channels.find((c) => c.name === 'genel')!.id;
  await invite(serverId);
  chatId = await createChannel('sohbet');
  hiddenId = await createChannel('gizli');
  readOnlyId = await createChannel('duyuru');
  await deny(hiddenId, VIEW_CHANNEL);
  await deny(readOnlyId, SEND_MESSAGES);

  await owner.request.delete(`/api/relationships/${guestId}`);
  await guest.request.post('/api/relationships', { data: { username: admin.username } });
  expect((await owner.request.put(`/api/relationships/${guestId}/accept`)).ok()).toBe(true);
  dmId = (await (await owner.request.post('/api/dms', { data: { userIds: [guestId] } })).json()).channel.id;
});

test('forwarding to a channel and a DM copies the message, and its mention pings nobody', async () => {
  const original = await send(owner, generalId, `selam <@${guestId}>, ||sürpriz|| var`);
  expect(original.mentionIds).toEqual([guestId]);
  const res = await forward(owner, generalId, original.id, { channelIds: [chatId, dmId], comment: 'buna bakın' });
  expect(res.status(), await res.text()).toBe(201);
  const { messages } = (await res.json()) as { messages: ForwardedMessage[] };
  expect(messages.map((m) => m.channelId)).toEqual([chatId, dmId]);
  for (const message of messages) {
    expect(message.content).toBe('buna bakın');
    expect(message.mentionIds).toEqual([]);
    expect(message.forward?.content).toBe(`selam @${guestName}, ||sürpriz|| var`);
    expect(message.forward?.author?.id).toBe(ownerId);
    expect(message.forward?.sourceChannelName).toBe('genel');
    expect(message.forward?.sourceServerName).toBe('İletim Odası');
    expect(message.forward?.source).toEqual(expect.objectContaining({ channelId: generalId, messageId: original.id }));
  }

  const unread = (await (await guest.request.get('/api/unread')).json()).channels as { channelId: string; mentionCount: number }[];
  expect(unread.find((s) => s.channelId === chatId)?.mentionCount).toBe(0);
  const inbox = (await (await guest.request.get('/api/inbox')).json()).items as { message: { id: string } }[];
  expect(inbox.map((i) => i.message.id)).not.toContain(messages[0]!.id);
  expect(inbox.map((i) => i.message.id)).toContain(original.id);

  // Search finds the forwarded text in the copy.
  const found = (await (await guest.request.get(`/api/servers/${serverId}/search?q=sürpriz&channelId=${chatId}`)).json()).messages as { id: string }[];
  expect(found.map((m) => m.id)).toEqual([messages[0]!.id]);

  await guest.goto(`/app/dm/${dmId}`);
  const block = log(guest).locator(`article[data-message-id="${messages[1]!.id}"]`);
  await expect(block).toContainText('buna bakın');
  await expect(block).toContainText(`selam @${guestName}`);
  await block.getByRole('link', { name: '#genel · İletim Odası' }).click();
  await expect(guest).toHaveURL(new RegExp(`/app/servers/${serverId}/${generalId}`));
});

test('the message menu forwards through the dialog', async () => {
  await send(owner, generalId, 'menüden iletilecek');
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const message = log(owner).getByRole('article').filter({ hasText: 'menüden iletilecek' });
  await message.hover();
  await message.click({ position: { x: 5, y: 5 } });
  await message.getByRole('toolbar', { name: 'Mesaj işlemleri' }).getByRole('button', { name: 'Diğer' }).click();
  await owner.getByRole('menuitem', { name: 'İlet' }).click();
  const dialog = owner.getByRole('dialog', { name: 'Mesajı ilet' });
  await dialog.getByRole('searchbox', { name: 'Kanal veya kişi ara' }).fill('sohbet');
  await dialog.getByRole('listitem').filter({ hasText: 'İletim Odası' }).getByRole('checkbox').check();
  await dialog.getByRole('textbox', { name: 'Not (isteğe bağlı)' }).fill('menü notu');
  await dialog.getByRole('button', { name: 'İlet' }).click();
  await expect(dialog).toHaveCount(0);

  await owner.goto(`/app/servers/${serverId}/${chatId}`);
  const copy = log(owner).getByRole('article').filter({ hasText: 'menü notu' });
  await expect(copy).toContainText('İletildi');
  await expect(copy).toContainText('menüden iletilecek');
});

test('forwarding needs read access to the source and write access to every target', async () => {
  const secret = await send(owner, hiddenId, 'gizli plan');
  expect((await forward(guest, hiddenId, secret.id, { channelIds: [chatId] })).status()).toBe(404);

  const open = await send(owner, generalId, 'herkese açık');
  const before = (await (await owner.request.get(`/api/channels/${chatId}/messages`)).json()).messages.length;
  const refused = await forward(guest, generalId, open.id, { channelIds: [chatId, readOnlyId] });
  expect(refused.status()).toBe(403);
  expect((await forward(guest, generalId, open.id, { channelIds: [hiddenId] })).status()).toBe(404);
  // A refused target sends nothing, not even to the allowed one.
  expect((await (await owner.request.get(`/api/channels/${chatId}/messages`)).json()).messages.length).toBe(before);

  const tooMany = await forward(owner, generalId, open.id, { channelIds: [chatId, dmId, readOnlyId, hiddenId, generalId, chatId] });
  expect(tooMany.status()).toBe(400);
});

test('forwarded attachments are copies: they outlive the original and go with the forward', async () => {
  const uploaded = await owner.request.post(`/api/channels/${generalId}/attachments`, {
    multipart: { file: { name: 'notlar.txt', mimeType: 'text/plain', buffer: Buffer.from('ilet beni') } },
  });
  expect(uploaded.ok()).toBe(true);
  const original = await send(owner, generalId, 'ekli mesaj', { attachmentIds: [(await uploaded.json()).attachment.id] });
  const originalUrl = original.attachments[0]!.url;

  const res = await forward(owner, generalId, original.id, { channelIds: [chatId] });
  expect(res.status()).toBe(201);
  const [copy] = ((await res.json()) as { messages: ForwardedMessage[] }).messages;
  expect(copy!.attachments).toEqual([]);
  const copyUrl = copy!.forward!.attachments[0]!.url;
  expect(copy!.forward!.attachments[0]!.filename).toBe('notlar.txt');
  expect(copyUrl).not.toBe(originalUrl);

  expect((await owner.request.delete(`/api/channels/${generalId}/messages/${original.id}`)).status()).toBe(204);
  await expect.poll(async () => (await owner.request.get(originalUrl)).status()).toBe(404);
  const kept = await owner.request.get(copyUrl);
  expect(kept.status()).toBe(200);
  expect(await kept.text()).toBe('ilet beni');

  expect((await owner.request.delete(`/api/channels/${chatId}/messages/${copy!.id}`)).status()).toBe(204);
  await expect.poll(async () => (await owner.request.get(copyUrl)).status()).toBe(404);
});

type RailEntry =
  | { type: 'server'; id: string }
  | { type: 'folder'; id: string; name: string | null; color: string | null; serverIds: string[] };

const rail = (page: Page) => page.getByRole('navigation', { name: 'Sunucular' });
const folderButton = (page: Page, name: string | RegExp) => rail(page).getByRole('button', { name });

async function layoutOf(page: Page) {
  const res = await page.request.get('/api/users/me/server-layout');
  expect(res.ok()).toBe(true);
  return (await res.json()).entries as RailEntry[];
}

async function putLayout(page: Page, entries: RailEntry[]) {
  const res = await page.request.put('/api/users/me/server-layout', { data: { entries } });
  expect(res.ok(), `${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()).entries as RailEntry[];
}

// Puts the given servers last, outside any folder, in this order.
async function lastInOrder(page: Page, ids: string[]) {
  const others = (await layoutOf(page)).flatMap((e): RailEntry[] => {
    if (e.type === 'server') return ids.includes(e.id) ? [] : [e];
    const serverIds = e.serverIds.filter((id) => !ids.includes(id));
    return serverIds.length ? [{ ...e, serverIds }] : [];
  });
  return putLayout(page, [...others, ...ids.map((id) => ({ type: 'server' as const, id }))]);
}

let firstId = '';
let secondId = '';

test('a folder saved through the API shows in the rail and reaches the other tab', async () => {
  firstId = (await createServer(guest, 'Klasör Bir')).id;
  secondId = (await createServer(guest, 'Klasör İki')).id;
  const otherTab = await guest.context().newPage();
  await otherTab.goto('/app');
  await expect(rail(otherTab).getByRole('link', { name: 'Klasör İki' })).toBeVisible();

  const entries = await layoutOf(guest);
  expect(entries.slice(-2)).toEqual([
    { type: 'server', id: firstId },
    { type: 'server', id: secondId },
  ]);
  const folderId = crypto.randomUUID();
  const saved = await putLayout(guest, [
    { type: 'folder', id: folderId, name: 'Oyunlar', color: '#3a9372', serverIds: [secondId, firstId] },
    ...entries.filter((e) => e.type !== 'server' || (e.id !== firstId && e.id !== secondId)),
  ]);
  expect(saved[0]).toEqual({ type: 'folder', id: folderId, name: 'Oyunlar', color: '#3a9372', serverIds: [secondId, firstId] });

  const folder = folderButton(otherTab, /^Oyunlar: Klasör İki, Klasör Bir/);
  await expect(folder).toHaveAttribute('aria-expanded', 'false');
  await expect(rail(otherTab).getByRole('link', { name: 'Klasör Bir' })).toHaveCount(0);
  await folder.click();
  await expect(folder).toHaveAttribute('aria-expanded', 'true');
  await expect(rail(otherTab).getByRole('link', { name: 'Klasör Bir' })).toBeVisible();
  await otherTab.close();

  const notMine = await guest.request.put('/api/users/me/server-layout', {
    data: { entries: [{ type: 'server', id: crypto.randomUUID() }] },
  });
  expect(notMine.status()).toBe(400);
  const twice = await guest.request.put('/api/users/me/server-layout', {
    data: { entries: [{ type: 'server', id: firstId }, { type: 'folder', id: folderId, name: null, color: null, serverIds: [firstId] }] },
  });
  expect(twice.status()).toBe(400);
});

test('on a phone the folder opens inline in the drawer and arranging is a mode', async ({ browser }) => {
  const entries = await lastInOrder(guest, [firstId, secondId]);
  await putLayout(guest, [
    ...entries.slice(0, -2),
    { type: 'folder', id: crypto.randomUUID(), name: 'Telefon', color: null, serverIds: [firstId, secondId] },
  ]);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const phone = await context.newPage();
  await loginAs(phone, member);
  await phone.getByRole('button', { name: 'Menüyü aç' }).click();
  const folder = folderButton(phone, /^Telefon: /);
  await folder.scrollIntoViewIfNeeded();
  await folder.click();
  await expect(rail(phone).getByRole('link', { name: 'Klasör İki' })).toBeVisible();
  const arrange = rail(phone).getByRole('button', { name: 'Sunucuları düzenle' });
  await arrange.scrollIntoViewIfNeeded();
  await arrange.click();
  await expect(rail(phone).getByRole('button', { name: 'Düzenlemeyi bitir' })).toHaveAttribute('aria-pressed', 'true');
  await context.close();
});

test('leaving a server takes it out of its folder for good', async () => {
  const entries = await lastInOrder(guest, [firstId, serverId]);
  const folderId = crypto.randomUUID();
  await putLayout(guest, [...entries.slice(0, -2), { type: 'folder', id: folderId, name: null, color: null, serverIds: [serverId, firstId] }]);

  expect((await guest.request.post(`/api/servers/${serverId}/leave`)).ok()).toBe(true);
  const left = await layoutOf(guest);
  expect(left.find((e) => e.id === folderId)).toEqual(expect.objectContaining({ serverIds: [firstId] }));
  expect(left.some((e) => e.type === 'server' && e.id === serverId)).toBe(false);

  // Rejoining puts the server at the end, not back into the folder.
  await invite(serverId);
  const rejoined = await layoutOf(guest);
  expect(rejoined.at(-1)).toEqual({ type: 'server', id: serverId });
  expect(rejoined.find((e) => e.id === folderId)).toEqual(expect.objectContaining({ serverIds: [firstId] }));
});

test.afterAll(async () => {
  await owner.request.delete(`/api/servers/${serverId}`);
});
