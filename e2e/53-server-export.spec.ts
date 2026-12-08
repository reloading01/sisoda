import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits, sql } from './helpers';

// Server export (a background zip for the owner) and read-only archived channels, with their
// optional public pages. The admin owns the server, the member is a plain member.
test.describe.configure({ mode: 'serial' });

const baseURL = 'https://localhost:8443';
const shots = process.env.E2E_SHOTS;

let owner: Page;
let guest: Page;
let anon: APIRequestContext;
let ownerId = '';
let guestId = '';
let guestName = '';
let serverId = '';
let generalId = '';
let archiveId = '';
let hiddenId = '';
let savedAge = '';
let unzipped = '';

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 850 } })).newPage();
  await loginAs(page, user);
  return page;
}

async function send(page: Page, channelId: string, content: string, extra: Record<string, unknown> = {}) {
  const res = await page.request.post(`/api/channels/${channelId}/messages`, { data: { content, ...extra } });
  expect(res.ok(), `${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()).message as { id: string };
}

const me = async (page: Page) => (await (await page.request.get('/api/users/me')).json()).user as { id: string; username: string; displayName: string | null };

async function createChannel(name: string) {
  const res = await owner.request.post(`/api/servers/${serverId}/channels`, { data: { name, type: 'TEXT', categoryId: null } });
  expect(res.ok()).toBe(true);
  return (await res.json()).channel.id as string;
}

const exportState = async (page: Page) => (await page.request.get(`/api/servers/${serverId}/exports`)).json();

test.beforeAll(async ({ browser, playwright }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  anon = await playwright.request.newContext({ baseURL, ignoreHTTPSErrors: true });
  ownerId = (await me(owner)).id;
  const guestUser = await me(guest);
  [guestId, guestName] = [guestUser.id, guestUser.displayName ?? guestUser.username];
  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Dışa Aktarım Odası' } })).json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  archiveId = await createChannel('eski-duyurular');
  hiddenId = await createChannel('yetiskin');
  const { invite } = await (await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);

  // The owner sees every channel, so the one left out is age-restricted with no 18+ confirmation.
  await send(owner, hiddenId, 'yetişkin kanalındaki mesaj');
  expect((await owner.request.patch(`/api/servers/${serverId}/channels/${hiddenId}`, { data: { nsfw: true } })).ok()).toBe(true);
  savedAge = sql(`SELECT coalesce(age_confirmed_at::text, '') FROM users WHERE id = '${ownerId}'`);
  sql(`UPDATE users SET age_confirmed_at = NULL WHERE id = '${ownerId}'`);
});

test.afterAll(() => {
  sql(`UPDATE users SET age_confirmed_at = ${savedAge ? `'${savedAge}'` : 'NULL'} WHERE id = '${ownerId}'`);
  if (unzipped) rmSync(unzipped, { recursive: true, force: true });
});

test('only the owner can request and download an export', async () => {
  const first = await send(owner, generalId, 'ilk mesaj, merhaba');
  await send(guest, generalId, 'buna yanıt', { replyToId: first.id });
  await send(owner, generalId, '<script>alert(1)</script> <@' + guestId + '>');
  const upload = await owner.request.post(`/api/channels/${generalId}/attachments`, {
    multipart: { file: { name: 'not.txt', mimeType: 'text/plain', buffer: Buffer.from('dosya içeriği') } },
  });
  expect(upload.ok()).toBe(true);
  const withFile = await send(owner, generalId, 'ek burada', { attachmentIds: [(await upload.json()).attachment.id] });
  expect((await guest.request.put(`/api/channels/${generalId}/messages/${withFile.id}/reactions/${encodeURIComponent('👍')}`)).ok()).toBe(true);
  const rules = await owner.request.post(`/api/servers/${serverId}/wiki`, { data: { title: 'Kurallar', body: 'Önce **selam** ver. <b>kalın değil</b>' } });
  expect(rules.ok(), await rules.text()).toBe(true);
  const sub = await owner.request.post(`/api/servers/${serverId}/wiki`, {
    data: { title: 'Ses kanalları', body: 'Bas-konuş kullan.', parentId: (await rules.json()).page.id },
  });
  expect(sub.ok(), await sub.text()).toBe(true);

  expect((await guest.request.get(`/api/servers/${serverId}/exports`)).status()).toBe(403);
  expect((await guest.request.post(`/api/servers/${serverId}/exports`)).status()).toBe(403);

  const requested = await owner.request.post(`/api/servers/${serverId}/exports`);
  expect(requested.status(), await requested.text()).toBe(202);
  await expect.poll(async () => (await exportState(owner)).export?.status, { timeout: 90_000 }).toBe('READY');
  const state = await exportState(owner);
  expect(state.export).toMatchObject({ requestedById: ownerId, includedFiles: 1, skippedFiles: 0 });
  expect(state.nextAllowedAt).not.toBeNull();

  // One a day per server.
  expect((await owner.request.post(`/api/servers/${serverId}/exports`)).status()).toBe(429);
  const audit = await (await owner.request.get(`/api/servers/${serverId}/audit-log?action=SERVER_EXPORT`)).json();
  expect(audit.entries).toHaveLength(1);

  const downloadUrl = `/api/servers/${serverId}/exports/${state.export.id}/download`;
  expect((await guest.request.get(downloadUrl)).status()).toBe(403);
  expect((await anon.get(downloadUrl)).status()).toBe(401);
  const download = await owner.request.get(downloadUrl);
  expect(download.status()).toBe(200);
  expect(download.headers()['content-type']).toBe('application/zip');

  unzipped = mkdtempSync(join(tmpdir(), 'sisoda-e2e-export-'));
  const zipPath = join(unzipped, 'export.zip');
  writeFileSync(zipPath, await download.body());
  const out = join(unzipped, 'out');
  execFileSync('unzip', ['-q', zipPath, '-d', out]);
});

test('the zip holds the server, its visible channels, messages and files', async () => {
  const out = join(unzipped, 'out');
  const root = readdirSync(out).sort();
  expect(root).toEqual(expect.arrayContaining(['README.txt', 'channels', 'index.html', 'server.json']));
  expect(readFileSync(join(out, 'README.txt'), 'utf8')).toContain('Sisoda sunucu dışa aktarımı');

  const server = JSON.parse(readFileSync(join(out, 'server.json'), 'utf8'));
  expect(server.server.name).toBe('Dışa Aktarım Odası');
  expect(server.roles.some((r: { isDefault: boolean }) => r.isDefault)).toBe(true);
  const names = server.channels.map((c: { name: string }) => c.name);
  expect(names).toEqual(expect.arrayContaining(['genel', 'eski-duyurular']));
  expect(names).not.toContain('yetiskin');
  expect(readdirSync(join(out, 'channels')).some((dir) => dir.includes('yetiskin'))).toBe(false);

  const general = server.channels.find((c: { name: string }) => c.name === 'genel');
  const dump = JSON.parse(readFileSync(join(out, general.directory, 'messages.json'), 'utf8'));
  expect(dump.channel.id).toBe(generalId);
  const byContent = new Map(dump.messages.map((m: { content: string }) => [m.content, m]));
  const first = byContent.get('ilk mesaj, merhaba') as { id: string; author: { id: string; username: string } };
  expect(first.author).toMatchObject({ id: ownerId, username: admin.username });
  expect(byContent.get('buna yanıt')).toMatchObject({ replyToId: first.id, author: { id: guestId } });
  const withFile = byContent.get('ek burada') as { attachments: { filename: string; file: string }[]; reactions: { emoji: string; userIds: string[] }[] };
  expect(withFile.reactions).toEqual([{ emoji: '👍', burst: false, userIds: [guestId] }]);
  expect(withFile.attachments[0]).toMatchObject({ filename: 'not.txt' });
  expect(readFileSync(join(out, general.directory, withFile.attachments[0]!.file), 'utf8')).toBe('dosya içeriği');

  // Escaped, scriptless, mentions shown by name.
  const html = readFileSync(join(out, general.directory, 'index.html'), 'utf8');
  expect(html).toContain('ilk mesaj, merhaba');
  expect(html).toContain(`&lt;script&gt;alert(1)&lt;/script&gt; @${guestName}`);
  expect(html).not.toMatch(/<script/i);
  expect(html).toContain("script-src 'none'");
  expect(JSON.stringify(dump)).not.toContain('yetişkin kanalındaki mesaj');

  // The guide: pages in order with their Markdown files, and one escaped HTML page.
  expect(server.wiki.map((p: { title: string }) => p.title)).toEqual(['Kurallar', 'Ses kanalları']);
  expect(readFileSync(join(out, server.wiki[0].file), 'utf8')).toBe('# Kurallar\n\nÖnce **selam** ver. <b>kalın değil</b>\n');
  const wikiHtml = readFileSync(join(out, 'wiki', 'index.html'), 'utf8');
  expect(wikiHtml).toContain('&lt;b&gt;kalın değil&lt;/b&gt;');
  expect(wikiHtml).toContain('Bas-konuş kullan.');
  expect(readFileSync(join(out, 'index.html'), 'utf8')).toContain('href="wiki/index.html"');
});

test('an archived channel is read-only, with a calm bar instead of the composer', async ({ browser }) => {
  const old = await send(owner, archiveId, `arşivdeki mesaj <@${guestId}>`);
  const guestMessage = await send(guest, archiveId, 'üyenin eski mesajı');

  expect((await guest.request.patch(`/api/servers/${serverId}/channels/${archiveId}`, { data: { archived: true } })).status()).toBe(403);
  const archived = await owner.request.patch(`/api/servers/${serverId}/channels/${archiveId}`, { data: { archived: true } });
  expect(archived.ok()).toBe(true);
  expect((await archived.json()).channel.archived).toBe(true);

  for (const page of [guest, owner]) {
    const res = await page.request.post(`/api/channels/${archiveId}/messages`, { data: { content: 'yeni' } });
    expect(res.status()).toBe(403);
    expect((await res.json()).error.message).toContain('arşivlendi');
  }
  expect((await guest.request.put(`/api/channels/${archiveId}/messages/${old.id}/reactions/${encodeURIComponent('👍')}`)).status()).toBe(403);
  expect((await guest.request.patch(`/api/channels/${archiveId}/messages/${guestMessage.id}`, { data: { content: 'düzelttim' } })).status()).toBe(403);
  expect((await guest.request.post(`/api/channels/${archiveId}/threads`, { data: { name: 'konu' } })).status()).toBe(403);
  expect((await guest.request.delete(`/api/channels/${archiveId}/messages/${guestMessage.id}`)).status()).toBe(403);
  // Moderators still clean up.
  expect((await owner.request.delete(`/api/channels/${archiveId}/messages/${guestMessage.id}`)).status()).toBe(204);

  await guest.goto(`/app/servers/${serverId}/${archiveId}`);
  await expect(guest.getByText('Bu kanal arşivlendi.')).toBeVisible();
  await expect(guest.getByText('arşivdeki mesaj')).toBeVisible();
  await expect(guest.getByRole('textbox', { name: 'Mesaj' })).toHaveCount(0);
  const section = guest.getByRole('button', { name: 'Arşiv', exact: true });
  await expect(section).toHaveAttribute('aria-expanded', 'true');
  await expect(guest.getByRole('navigation', { name: 'Kanallar' }).getByRole('link', { name: /eski-duyurular/ })).toBeVisible();
  if (shots) await guest.screenshot({ path: `${shots}/49-archive-desktop.png` });

  const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await guest.context().storageState() })).newPage();
  await phone.goto(`/app/servers/${serverId}/${archiveId}`);
  await expect(phone.getByText('Bu kanal arşivlendi.')).toBeVisible();
  if (shots) await phone.screenshot({ path: `${shots}/49-archive-phone.png` });
  await phone.context().close();
});

test('the public archive page shows messages only while it is turned on', async () => {
  const page = `/archive/${serverId}/${archiveId}`;
  expect((await anon.get(page)).status()).toBe(404);
  expect((await anon.get(`/archive/${serverId}`)).status()).toBe(404);

  expect((await guest.request.patch(`/api/servers/${serverId}`, { data: { publicArchive: true } })).status()).toBe(403);
  expect((await owner.request.patch(`/api/servers/${serverId}`, { data: { publicArchive: true } })).ok()).toBe(true);

  const res = await anon.get(page);
  expect(res.status()).toBe(200);
  expect(res.headers()['x-robots-tag']).toContain('noindex');
  const html = await res.text();
  expect(html).toContain('<meta name="robots" content="noindex,nofollow">');
  expect(html).toContain(`arşivdeki mesaj @${guestName}`);
  expect(html).not.toContain('üyenin eski mesajı');
  for (const secret of [ownerId, guestId, admin.email, member.email]) expect(html).not.toContain(secret);
  expect(html).not.toMatch(/<script/i);

  const index = await (await anon.get(`/archive/${serverId}`)).text();
  expect(index).toContain(`/archive/${serverId}/${archiveId}`);
  expect(index).not.toContain(generalId);
  // Channels that aren't archived stay private.
  expect((await anon.get(`/archive/${serverId}/${generalId}`)).status()).toBe(404);

  expect((await owner.request.patch(`/api/servers/${serverId}`, { data: { publicArchive: false } })).ok()).toBe(true);
  expect((await anon.get(page)).status()).toBe(404);
});

test('the export page lists the ready export and the archive switch, also on a phone', async ({ browser }) => {
  await owner.goto(`/app/servers/${serverId}/settings/export`);
  await expect(owner.getByRole('heading', { name: 'Sunucuyu dışa aktar' })).toBeVisible();
  await expect(owner.getByText('Hazır', { exact: true })).toBeVisible();
  await expect(owner.getByRole('button', { name: 'İndir' })).toBeVisible();
  await expect(owner.getByRole('button', { name: 'Dışa aktarımı başlat' })).toBeDisabled();
  await expect(owner.getByRole('switch', { name: 'Arşivlenmiş kanalları herkese aç' })).not.toBeChecked();
  if (shots) await owner.screenshot({ path: `${shots}/49-export-desktop.png` });

  const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await owner.context().storageState() })).newPage();
  await phone.goto(`/app/servers/${serverId}/settings/export`);
  await expect(phone.getByRole('button', { name: 'İndir' })).toBeVisible();
  const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  if (shots) await phone.screenshot({ path: `${shots}/49-export-phone.png` });
  await phone.context().close();

  await guest.goto(`/app/servers/${serverId}/settings/export`);
  await expect(guest).not.toHaveURL(/\/settings\/export$/);
});
