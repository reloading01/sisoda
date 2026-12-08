import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, discordMockCalls, loginAs, member, resetRateLimits, sql } from './helpers';

// One-click Discord import through the Sisoda bot, against e2e/discord-mock.mjs: the admin links the
// mock's "Sisli Discord" guild to a server, imports two channels and unlinks. The member is a plain member.
test.describe.configure({ mode: 'serial' });

const GUILD = '100000000000000001';
const callback = 'https://localhost:8443/api/discord-bot/callback';

let owner: Page;
let guest: Page;
let serverId = '';
let otherServerId = '';
let generalId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 850 } });
  // Discord's own pages are never loaded; the tests play Discord's redirect themselves.
  await context.route('https://discord.com/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<title>Discord</title>' }));
  const page = await context.newPage();
  await loginAs(page, user);
  return page;
}

async function createServer(name: string) {
  const { server } = await (await owner.request.post('/api/servers', { data: { name } })).json();
  return server as { id: string; channels: { id: string; name: string }[] };
}

const authorize = async (page: Page, id = serverId) =>
  new URL((await (await page.request.post(`/api/servers/${id}/discord-link/authorize`)).json()).url as string).searchParams.get('state')!;

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  const server = await createServer('Bot Odası');
  serverId = server.id;
  generalId = server.channels.find((c) => c.name === 'genel')!.id;
  otherServerId = (await createServer('Başka Oda')).id;
  const { invite } = await (await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
});

test('only managers reach the bot, and a state works once, for its own server and person', async () => {
  expect(await (await owner.request.get(`/api/servers/${serverId}/discord-link`)).json()).toEqual({ enabled: true, link: null });
  expect((await guest.request.get(`/api/servers/${serverId}/discord-link`)).status()).toBe(403);
  expect((await guest.request.post(`/api/servers/${serverId}/discord-link/authorize`)).status()).toBe(403);
  expect((await guest.request.get(`/api/servers/${serverId}/discord-link/channels`)).status()).toBe(403);
  const imports = { data: { channels: [{ discordChannelId: '100000000000000021', target: 'new' }] } };
  expect((await guest.request.post(`/api/servers/${serverId}/discord-link/imports`, imports)).status()).toBe(403);
  expect((await owner.request.get(`/api/servers/${serverId}/discord-link/channels`)).status()).toBe(404);

  // A state made for one server can't link another, and is gone after one try.
  const state = await authorize(owner);
  const elsewhere = await owner.request.post(`/api/servers/${otherServerId}/discord-link`, { data: { code: 'gecerli-kod', state } });
  expect(elsewhere.status()).toBe(400);
  expect((await owner.request.post(`/api/servers/${serverId}/discord-link`, { data: { code: 'gecerli-kod', state } })).status()).toBe(400);

  // A code Discord doesn't know is refused, and unknown states send the browser home.
  const fresh = await authorize(owner);
  expect((await owner.request.post(`/api/servers/${serverId}/discord-link`, { data: { code: 'sahte-kod', state: fresh } })).status()).toBe(400);
  const lost = await owner.request.get(`/api/discord-bot/callback?code=gecerli-kod&state=${'0'.repeat(64)}&guild_id=${GUILD}`, { maxRedirects: 0 });
  expect(lost.headers().location).toBe('/app?discordLink=expired');
  expect(sql(`SELECT count(*) FROM discord_guild_links`)).toBe('0');
});

test('a manager links the Discord server from settings through Discord’s redirect', async () => {
  await owner.goto(`/app/servers/${serverId}/settings/discord-import`);
  const popupOpened = owner.waitForEvent('popup');
  await owner.getByRole('button', { name: 'Discord sunucunu bağla' }).click();
  const popup = await popupOpened;
  await popup.waitForURL(/^https:\/\/discord\.com\/oauth2\/authorize/);
  const asked = new URL(popup.url()).searchParams;
  expect(Object.fromEntries([...asked].filter(([key]) => key !== 'state'))).toEqual({
    client_id: 'e2e-discord-client',
    scope: 'bot',
    permissions: '66560',
    response_type: 'code',
    redirect_uri: callback,
  });
  await expect(owner.getByText('Discord yeni sekmede açıldı.', { exact: false })).toBeVisible();

  // Discord sends the browser back with code and state (guild_id is only a hint and is ignored).
  await popup.goto(`/api/discord-bot/callback?code=gecerli-kod&state=${asked.get('state')}&guild_id=999&permissions=66560`);
  await expect(popup.getByText('Sisli Discord')).toBeVisible();
  await expect(popup).toHaveURL(new RegExp(`/app/servers/${serverId}/settings/discord-import$`));
  await popup.close();

  // The first tab notices the link by itself.
  await expect(owner.getByText('Sisli Discord')).toBeVisible({ timeout: 10_000 });
  expect(sql(`SELECT guild_id || '|' || guild_name FROM discord_guild_links WHERE server_id = '${serverId}'`)).toBe(`${GUILD}|Sisli Discord`);
  expect(sql(`SELECT count(*) FROM audit_log WHERE server_id = '${serverId}' AND action = 'DISCORD_LINK'`)).toBe('1');
  const icon = owner.locator('img[src="/api/discord-avatars/icons/100000000000000001/abcdefabcdefabcdefabcdefabcdefab.png"]');
  await expect(icon).toHaveJSProperty('naturalWidth', 1);
});

test('the readable channels are imported with "Tümünü aktar", through a 429 and two pages', async () => {
  const list = owner.getByRole('list', { name: 'Discord kanalları' });
  // #yonetim is hidden from the bot; voice and forum channels are not text history.
  await expect(list.getByRole('listitem')).toHaveCount(3);
  await expect(list.getByRole('listitem').locator('p.font-medium')).toHaveText(['#kurallar', '#genel-sohbet', '#duyurular']);
  await owner.getByLabel('#kurallar nereye aktarılsın').selectOption({ label: 'Atla' });
  // Nothing here is named like it, so it gets a new channel inside its Discord category.
  await expect(owner.getByLabel('#genel-sohbet nereye aktarılsın')).toHaveValue('new');
  await expect(owner.getByLabel('#genel-sohbet nereye aktarılsın').locator('option:checked')).toHaveText('Yeni kanal: Genel Alan / #genel-sohbet');
  await owner.getByLabel('#duyurular nereye aktarılsın').selectOption({ label: 'Metin kanalları / #genel' });
  await owner.getByRole('button', { name: 'Tümünü aktar' }).click();

  const recent = owner.getByRole('region', { name: 'Son aktarımlar' });
  const big = recent.getByRole('listitem').filter({ hasText: '#genel-sohbet → #genel-sohbet' });
  await expect(big).toContainText('149 mesaj aktarıldı', { timeout: 30_000 });
  await expect(big).toContainText('1 kayıt boştu ya da okunamadı');
  await expect(recent.getByRole('listitem').filter({ hasText: '#duyurular → #genel' })).toContainText('2 mesaj aktarıldı', { timeout: 30_000 });

  const calls = discordMockCalls();
  expect(calls.throttled).toBe(1);
  // 100 + 50 for #genel-sohbet (the second page is short, so no third request), 2 for #duyurular.
  expect(calls.pages).toBe(3);
  expect(sql(`SELECT count(*) FROM audit_log WHERE server_id = '${serverId}' AND action = 'DISCORD_IMPORT'`)).toBe('2');
  expect(sql(`SELECT count(*) FROM audit_log WHERE server_id = '${serverId}' AND action = 'CHANNEL_CREATE'`)).toBe('1');
  expect(sql(`SELECT cat.name FROM channels c JOIN categories cat ON cat.id = c.category_id WHERE c.server_id = '${serverId}' AND c.name = 'genel-sohbet'`)).toBe(
    'Genel Alan',
  );
});

test('bot-imported messages read like file imports: names, avatars, replies, reactions, links, plain mentions', async () => {
  const channelId = sql(`SELECT id FROM channels WHERE server_id = '${serverId}' AND name = 'genel-sohbet'`);
  expect(sql(`SELECT count(*) FROM messages WHERE channel_id = '${channelId}' AND imported_id IS NOT NULL`)).toBe('149');
  const first = await (await guest.request.get(`/api/channels/${channelId}/messages?after=00000000-0000-0000-0000-000000000000&limit=2`)).json();
  const [hello, thanks] = first.messages as {
    id: string;
    content: string;
    createdAt: string;
    webhook: { name: string; avatarUrl: string | null };
    replyTo: { id: string } | null;
    imported: { reactions: { emoji: string; count: number }[] };
    mentionIds: string[];
  }[];
  expect(hello.content).toBe('Merhaba @can ve @Moderatörler, kurallar #kurallar kanalında');
  expect(hello.createdAt).toBe('2022-01-01T09:00:00.000Z');
  expect(hello.webhook).toEqual({ id: null, name: 'Zeynep', avatarUrl: '/api/discord-avatars/avatars/200000000000000011/0123456789abcdef0123456789abcdef.png' });
  expect(hello.mentionIds).toEqual([]);
  expect(thanks.replyTo?.id).toBe(hello.id);
  expect(thanks.webhook.name).toBe('can');
  expect(thanks.webhook.avatarUrl).toMatch(/^\/api\/discord-avatars\/embed\/avatars\/\d\.png$/);
  expect(thanks.imported.reactions).toEqual([{ emoji: '🎉', count: 2 }]);
  expect(thanks.content).toBe('Teşekkürler, haritayı ekliyorum\n[harita.png](https://cdn.discordapp.com/attachments/1/2/harita.png)');

  const { channels } = await (await guest.request.get('/api/unread')).json();
  expect(channels.find((c: { channelId: string }) => c.channelId === channelId)).toMatchObject({ lastMessageId: null, mentionCount: 0 });
  const search = await (await guest.request.get(`/api/servers/${serverId}/search?q=kapanış`)).json();
  expect(search.messages.map((m: { content: string }) => m.content)).toEqual(['Sisli kapanış: son mesaj']);
});

test('importing a channel again adds nothing', async () => {
  const channelId = sql(`SELECT id FROM channels WHERE server_id = '${serverId}' AND name = 'genel-sohbet'`);
  const res = await owner.request.post(`/api/servers/${serverId}/discord-link/imports`, {
    data: { channels: [{ discordChannelId: '100000000000000021', target: channelId }] },
  });
  expect(res.status()).toBe(202);
  const id = (await res.json()).imports[0].id as string;
  await expect.poll(() => sql(`SELECT status || '|' || imported || '|' || duplicates FROM discord_imports WHERE id = '${id}'`), { timeout: 20_000 }).toBe('DONE|0|149');
  // A channel the bot can't read is refused before anything is queued.
  const hidden = await owner.request.post(`/api/servers/${serverId}/discord-link/imports`, {
    data: { channels: [{ discordChannelId: '100000000000000023', target: 'new' }] },
  });
  expect(hidden.status()).toBe(400);
});

test('a server made from the Discord template gets its channels matched by name and category', async () => {
  const created = await owner.request.post('/api/servers', { data: { name: 'Şablondan Oda', discordTemplate: 'sisliOda1' } });
  const templated = (await created.json()).server as { id: string };
  const id = templated.id;
  const channelIn = (name: string, category: string | null) =>
    sql(
      `SELECT c.id FROM channels c LEFT JOIN categories cat ON cat.id = c.category_id WHERE c.server_id = '${id}' AND c.name = '${name}' AND ${category ? `cat.name = '${category}'` : 'c.category_id IS NULL'}`,
    );
  const templateGeneral = channelIn('genel-sohbet', 'Genel Alan');
  const templateRules = channelIn('kurallar', null);
  // #duyurular went missing here, and an uncategorized #genel-sohbet must not win over the one in "Genel Alan".
  expect((await owner.request.delete(`/api/servers/${id}/channels/${channelIn('duyurular', 'Genel Alan')}`)).ok()).toBe(true);
  const decoy = await owner.request.post(`/api/servers/${id}/channels`, { data: { name: 'genel-sohbet', type: 'TEXT', categoryId: null } });
  const decoyId = (await decoy.json()).channel.id as string;
  const state = await authorize(owner, id);
  expect((await owner.request.post(`/api/servers/${id}/discord-link`, { data: { code: 'gecerli-kod', state } })).ok()).toBe(true);

  await owner.goto(`/app/servers/${id}/settings/discord-import`);
  const general = owner.getByLabel('#genel-sohbet nereye aktarılsın');
  await expect(general).toHaveValue(templateGeneral);
  await expect(owner.getByText('Aynı adlı kanala aktarılacak: Genel Alan / #genel-sohbet')).toBeVisible();
  await expect(owner.getByLabel('#kurallar nereye aktarılsın')).toHaveValue(templateRules);
  const announcements = owner.getByLabel('#duyurular nereye aktarılsın');
  await expect(announcements).toHaveValue('new');
  await expect(announcements.locator('option:checked')).toHaveText('Yeni kanal: Genel Alan / #duyurular');
  await owner.getByRole('button', { name: 'Tümünü aktar' }).click();

  const recent = owner.getByRole('region', { name: 'Son aktarımlar' });
  await expect(recent.getByRole('listitem').filter({ hasText: '#genel-sohbet → #genel-sohbet' })).toContainText('149 mesaj aktarıldı', { timeout: 30_000 });
  await expect(recent.getByRole('listitem').filter({ hasText: '#duyurular → #duyurular' })).toContainText('2 mesaj aktarıldı', { timeout: 30_000 });
  const importedIn = (channelId: string) => sql(`SELECT count(*) FROM messages WHERE channel_id = '${channelId}' AND imported_id IS NOT NULL`);
  expect(importedIn(templateGeneral)).toBe('149');
  expect(importedIn(decoyId)).toBe('0');
  // The missing one was made inside its Discord category; nothing else was created.
  expect(importedIn(channelIn('duyurular', 'Genel Alan'))).toBe('2');
  expect(sql(`SELECT count(*) FROM channels WHERE server_id = '${id}' AND name IN ('genel-sohbet', 'kurallar', 'duyurular')`)).toBe('4');
  expect(sql(`SELECT count(*) FROM categories WHERE server_id = '${id}' AND name = 'Genel Alan'`)).toBe('1');

  // The first server still links this Discord server, so the bot stays.
  expect((await owner.request.delete(`/api/servers/${id}/discord-link`)).status()).toBe(204);
  expect(discordMockCalls().leaves).toBe(0);
});

test('the linked settings page fits a phone', async ({ browser }) => {
  const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })).newPage();
  await loginAs(phone, admin);
  await phone.goto(`/app/servers/${serverId}/settings/discord-import`);
  await expect(phone.getByText('Sisli Discord')).toBeVisible();
  const importAll = phone.getByRole('button', { name: 'Tümünü aktar' });
  await importAll.scrollIntoViewIfNeeded();
  await expect(importAll).toBeInViewport();
  await expect(phone.getByLabel('#duyurular nereye aktarılsın')).toBeVisible();
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await phone.context().close();
});

test('unlinking makes the bot leave the Discord server', async () => {
  await owner.goto(`/app/servers/${serverId}/settings/discord-import`);
  await owner.getByRole('button', { name: 'Bağlantıyı kaldır' }).click();
  const dialog = owner.getByRole('dialog', { name: 'Bağlantı kaldırılsın mı?' });
  await dialog.getByRole('button', { name: 'Bağlantıyı kaldır' }).click();
  await expect(owner.getByRole('button', { name: 'Discord sunucunu bağla' })).toBeVisible();
  expect(discordMockCalls().leaves).toBe(1);
  expect(sql(`SELECT count(*) FROM discord_guild_links WHERE server_id = '${serverId}'`)).toBe('0');
  expect(sql(`SELECT count(*) FROM audit_log WHERE server_id = '${serverId}' AND action = 'DISCORD_UNLINK'`)).toBe('1');
  // Imported history stays.
  expect(sql(`SELECT count(*) FROM messages m JOIN channels c ON c.id = m.channel_id WHERE c.server_id = '${serverId}' AND m.imported_id IS NOT NULL`)).toBe('151');
});

test.afterAll(async () => {
  await owner.request.delete(`/api/servers/${serverId}`);
  await owner.request.delete(`/api/servers/${otherServerId}`);
});
