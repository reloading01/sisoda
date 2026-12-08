import { expect, test, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Admin owns the source server with the announcement channel; member is a plain member there and
// owns the follower server, so it may manage webhooks only on its own side.
test.describe.configure({ mode: 'serial' });

const VIEW_CHANNEL = 1n << 0n;

interface CopyMessage {
  id: string;
  channelId: string;
  content: string;
  author: { id: string } | null;
  mentionIds: string[];
  everyoneMention: string | null;
  editedAt: string | null;
  publishedAt: string | null;
  webhook: { name: string } | null;
  crosspost: { serverName: string; channelId: string; channelName: string; messageId: string } | null;
}

let owner: Page;
let guest: Page;
let guestId = '';
let guestName = '';
let sourceServerId = '';
let sourceGeneralId = '';
let announcementsId = '';
let hiddenAnnouncementsId = '';
let followerServerId = '';
let followerChannelId = '';
let followId = '';

const SOURCE = 'Duyuru Merkezi';
const log = (page: Page) => page.getByRole('log', { name: 'Mesajlar' });

async function createServer(page: Page, name: string) {
  const res = await page.request.post('/api/servers', { data: { name } });
  expect(res.ok()).toBe(true);
  return (await res.json()).server as { id: string; channels: { id: string; name: string }[] };
}

async function createChannel(page: Page, serverId: string, name: string, type: 'TEXT' | 'ANNOUNCEMENT') {
  const res = await page.request.post(`/api/servers/${serverId}/channels`, { data: { name, type, categoryId: null } });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()).channel as { id: string; type: string; permissions: string };
}

async function send(page: Page, channelId: string, content: string) {
  const res = await page.request.post(`/api/channels/${channelId}/messages`, { data: { content } });
  expect(res.ok(), `${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()).message as CopyMessage;
}

const publish = (page: Page, channelId: string, messageId: string) =>
  page.request.post(`/api/channels/${channelId}/messages/${messageId}/crosspost`);

const follow = (page: Page, sourceId: string, targetId: string) =>
  page.request.post(`/api/channels/${sourceId}/followers`, { data: { channelId: targetId } });

async function copiesOf(messageId: string, channelId = followerChannelId) {
  const { messages } = await (await guest.request.get(`/api/channels/${channelId}/messages?limit=100`)).json();
  return (messages as CopyMessage[]).filter((m) => m.crosspost?.messageId === messageId);
}

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await (await browser.newContext()).newPage();
  await loginAs(owner, admin);
  guest = await (await browser.newContext()).newPage();
  await loginAs(guest, member);
  const { user } = await (await guest.request.get('/api/users/me')).json();
  guestId = user.id;
  guestName = user.displayName ?? user.username;

  const source = await createServer(owner, SOURCE);
  sourceServerId = source.id;
  sourceGeneralId = source.channels.find((c) => c.name === 'genel')!.id;
  const { invite } = await (
    await owner.request.post(`/api/servers/${sourceServerId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })
  ).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);

  const followerServer = await createServer(guest, 'Takipçi Kulübü');
  followerServerId = followerServer.id;
  followerChannelId = followerServer.channels.find((c) => c.name === 'genel')!.id;
});

test.beforeEach(() => resetRateLimits());

test('an announcement channel is read-only for plain members', async () => {
  const channel = await createChannel(owner, sourceServerId, 'Duyurular', 'ANNOUNCEMENT');
  announcementsId = channel.id;
  expect(channel.type).toBe('ANNOUNCEMENT');

  const res = await guest.request.post(`/api/channels/${announcementsId}/messages`, { data: { content: 'ben de yazayım' } });
  expect(res.status()).toBe(403);
  // Reading still works.
  await send(owner, announcementsId, 'ilk duyuru');
  const { messages } = await (await guest.request.get(`/api/channels/${announcementsId}/messages`)).json();
  expect(messages.map((m: CopyMessage) => m.content)).toContain('ilk duyuru');

  await guest.goto(`/app/servers/${sourceServerId}/${announcementsId}`);
  await expect(guest.getByText('Bu kanala mesaj gönderme iznin yok.')).toBeVisible();
});

test('following needs MANAGE_WEBHOOKS in the target and sight of the source', async () => {
  // The guest can't manage webhooks in the owner's server.
  expect((await follow(guest, announcementsId, sourceGeneralId)).status()).toBe(403);
  // A text channel is not followable.
  expect((await follow(guest, sourceGeneralId, followerChannelId)).status()).toBe(400);

  const hidden = await createChannel(owner, sourceServerId, 'gizli-duyurular', 'ANNOUNCEMENT');
  hiddenAnnouncementsId = hidden.id;
  const deny = await owner.request.put(`/api/channels/${hiddenAnnouncementsId}/overwrites`, {
    data: { userId: guestId, allow: '0', deny: VIEW_CHANNEL.toString() },
  });
  expect(deny.ok()).toBe(true);
  expect((await follow(guest, hiddenAnnouncementsId, followerChannelId)).status()).toBe(404);

  // Listing and removing follows of a channel needs MANAGE_WEBHOOKS there too.
  expect((await owner.request.get(`/api/channels/${followerChannelId}/follows`)).status()).toBe(404);
  expect((await guest.request.get(`/api/channels/${sourceGeneralId}/follows`)).status()).toBe(403);
});

test('the header "Takip et" dialog follows into a channel of another server', async () => {
  await guest.goto(`/app/servers/${sourceServerId}/${announcementsId}`);
  await guest.getByRole('button', { name: 'Takip et' }).click();
  const dialog = guest.getByRole('dialog', { name: '#duyurular kanalını takip et' });
  await dialog.getByRole('combobox', { name: 'Sunucu' }).selectOption({ label: 'Takipçi Kulübü' });
  await dialog.getByRole('radio', { name: 'genel' }).check();
  await dialog.getByRole('button', { name: 'Takip et' }).click();
  await expect(dialog.getByRole('status')).toHaveText('Duyurular artık #genel kanalına gelecek.');
  await dialog.getByRole('button', { name: 'Kapat' }).first().click();

  const { follows } = await (await guest.request.get(`/api/channels/${followerChannelId}/follows`)).json();
  expect(follows).toHaveLength(1);
  expect(follows[0].source).toMatchObject({ serverName: SOURCE, channelName: 'duyurular', channelId: announcementsId });
  followId = follows[0].id;
  expect((await follow(guest, announcementsId, followerChannelId)).status()).toBe(409);

  // The source sees a count, nothing about who follows.
  const count = await owner.request.get(`/api/channels/${announcementsId}/followers`);
  expect(await count.json()).toEqual({ servers: 1 });
  expect((await guest.request.get(`/api/channels/${announcementsId}/followers`)).status()).toBe(403);
});

test('a published message reaches the follower channel live and pings nobody', async () => {
  await guest.goto(`/app/servers/${followerServerId}/${followerChannelId}`);
  await expect(log(guest)).toBeVisible();

  const original = await send(owner, announcementsId, `@everyone yeni sürüm çıktı, <@${guestId}> sen de bak`);
  expect(original.mentionIds).toEqual([guestId]);
  // Only moderators publish someone else's message.
  expect((await publish(guest, announcementsId, original.id)).status()).toBe(403);
  const res = await publish(owner, announcementsId, original.id);
  expect(res.status(), await res.text()).toBe(200);
  expect((await res.json()).message.publishedAt).not.toBeNull();
  expect((await publish(owner, announcementsId, original.id)).status()).toBe(409);

  const copy = log(guest).getByRole('article').filter({ hasText: 'yeni sürüm çıktı' });
  await expect(copy).toBeVisible();
  await expect(copy).toContainText(`${SOURCE} #duyurular`);
  await expect(copy.getByRole('link', { name: `#duyurular · ${SOURCE}` })).toBeVisible();

  const [stored] = await copiesOf(original.id);
  expect(stored).toBeDefined();
  expect(stored!.author).toBeNull();
  expect(stored!.webhook?.name).toBe(`${SOURCE} #duyurular`);
  expect(stored!.mentionIds).toEqual([]);
  expect(stored!.everyoneMention).toBeNull();
  expect(stored!.content).toContain(`@${guestName}`);
  expect(stored!.content).not.toContain('<@');
  expect(stored!.crosspost).toMatchObject({ serverName: SOURCE, channelName: 'duyurular', channelId: announcementsId });

  const { channels } = await (await guest.request.get('/api/unread')).json();
  const unread = channels.find((c: { channelId: string }) => c.channelId === followerChannelId);
  expect(unread?.mentionCount ?? 0).toBe(0);
});

test('edits and deletes of the original reach the copies', async () => {
  const original = await send(owner, announcementsId, 'sürüm notu v1');
  expect((await publish(owner, announcementsId, original.id)).ok()).toBe(true);
  await expect.poll(async () => (await copiesOf(original.id)).length).toBe(1);

  await guest.goto(`/app/servers/${followerServerId}/${followerChannelId}`);
  const edit = await owner.request.patch(`/api/channels/${announcementsId}/messages/${original.id}`, { data: { content: 'sürüm notu v2' } });
  expect(edit.ok()).toBe(true);
  await expect(log(guest).getByRole('article').filter({ hasText: 'sürüm notu v2' })).toBeVisible();
  const [edited] = await copiesOf(original.id);
  expect(edited!.content).toBe('sürüm notu v2');
  expect(edited!.editedAt).not.toBeNull();

  expect((await owner.request.delete(`/api/channels/${announcementsId}/messages/${original.id}`)).status()).toBe(204);
  await expect(log(guest).getByRole('article').filter({ hasText: 'sürüm notu v2' })).toHaveCount(0);
  expect(await copiesOf(original.id)).toHaveLength(0);
});

test('the message menu publishes after a confirmation', async () => {
  await send(owner, announcementsId, 'menüden yayınlanacak');
  await owner.goto(`/app/servers/${sourceServerId}/${announcementsId}`);
  const message = log(owner).getByRole('article').filter({ hasText: 'menüden yayınlanacak' });
  await message.hover();
  await message.click({ position: { x: 5, y: 5 } });
  await message.getByRole('toolbar', { name: 'Mesaj işlemleri' }).getByRole('button', { name: 'Diğer' }).click();
  await owner.getByRole('menuitem', { name: 'Yayınla' }).click();
  const dialog = owner.getByRole('dialog', { name: 'Mesaj yayınlansın mı?' });
  await dialog.getByRole('button', { name: 'Yayınla' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(message).toContainText('Yayınlandı');

  // Published once: the action is gone from the menu.
  await message.hover();
  await message.getByRole('toolbar', { name: 'Mesaj işlemleri' }).getByRole('button', { name: 'Diğer' }).click();
  await expect(owner.getByRole('menuitem', { name: 'Yayınla' })).toHaveCount(0);
  await owner.keyboard.press('Escape');

  await guest.goto(`/app/servers/${followerServerId}/${followerChannelId}`);
  await expect(log(guest).getByRole('article').filter({ hasText: 'menüden yayınlanacak' })).toBeVisible();
});

test("the target server's AutoMod skips a blocked copy and logs it there", async () => {
  const rule = await guest.request.post(`/api/servers/${followerServerId}/automod/rules`, {
    data: {
      name: 'Reklam',
      type: 'KEYWORD',
      enabled: true,
      config: { keywords: ['indirim'] },
      exemptRoleIds: [],
      exemptChannelIds: [],
      actions: { block: true, notice: null, alertChannelId: null, timeoutMinutes: null },
    },
  });
  expect(rule.status(), await rule.text()).toBe(201);

  const blocked = await send(owner, announcementsId, 'büyük indirim başladı');
  // Not an error for the publisher: the rule belongs to the follower.
  expect((await publish(owner, announcementsId, blocked.id)).status()).toBe(200);
  const allowed = await send(owner, announcementsId, 'bakım bitti');
  expect((await publish(owner, announcementsId, allowed.id)).status()).toBe(200);
  await expect.poll(async () => (await copiesOf(allowed.id)).length).toBe(1);
  expect(await copiesOf(blocked.id)).toHaveLength(0);

  const { entries } = await (await guest.request.get(`/api/servers/${followerServerId}/audit-log`)).json();
  const entry = entries.find((e: { action: string; details: { webhookName?: string } }) => e.action === 'AUTOMOD_BLOCK');
  expect(entry?.details.webhookName).toBe(`${SOURCE} #duyurular`);
  const source = await (await owner.request.get(`/api/servers/${sourceServerId}/audit-log`)).json();
  expect(source.entries.some((e: { action: string }) => e.action === 'AUTOMOD_BLOCK')).toBe(false);
});

test('the follower manages its follows in channel settings, and unfollowing stops delivery', async () => {
  await guest.setViewportSize({ width: 390, height: 844 });
  await guest.goto(`/app/servers/${followerServerId}/channels/${followerChannelId}/settings/follows`);
  const row = guest.getByRole('listitem').filter({ hasText: SOURCE });
  await expect(row).toContainText('#duyurular');
  await row.getByRole('button', { name: 'Takibi bırak' }).click();
  await guest.getByRole('dialog', { name: 'Takip bırakılsın mı?' }).getByRole('button', { name: 'Takibi bırak' }).click();
  await expect(guest.getByText('Bu kanal henüz bir duyuru kanalını takip etmiyor.', { exact: false })).toBeVisible();
  expect(await guest.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await guest.setViewportSize({ width: 1280, height: 720 });
  expect((await guest.request.delete(`/api/channel-follows/${followId}`)).status()).toBe(404);

  expect(await (await owner.request.get(`/api/channels/${announcementsId}/followers`)).json()).toEqual({ servers: 0 });

  // Delivery runs after the response: once a still-followed channel has the copy, the unfollowed one would have it too.
  const other = await createChannel(guest, followerServerId, 'ikinci', 'TEXT');
  expect((await follow(guest, announcementsId, other.id)).status()).toBe(201);
  const after = await send(owner, announcementsId, 'takipten sonra');
  expect((await publish(owner, announcementsId, after.id)).ok()).toBe(true);
  await expect.poll(async () => (await copiesOf(after.id, other.id)).length).toBe(1);
  expect(await copiesOf(after.id)).toHaveLength(0);
});

test('the source can see the follower count in channel settings', async () => {
  await owner.goto(`/app/servers/${sourceServerId}/channels/${announcementsId}/settings`);
  await expect(owner.getByText('1 sunucu bu kanalı takip ediyor.')).toBeVisible();
  await expect(owner.getByText('Hangi sunucuların takip ettiği gösterilmez.')).toBeVisible();
});

test.afterAll(async () => {
  await owner.request.delete(`/api/servers/${sourceServerId}`);
});
