import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits, sql } from './helpers';

// Discord message history: a DiscordChatExporter JSON export (e2e/fixtures/discord-export.json) is
// uploaded into a text channel. The admin manages the server, the member is a plain member.
test.describe.configure({ mode: 'serial' });

const fixture = join(process.cwd(), 'e2e/fixtures/discord-export.json');
const exportFile = { name: 'genel-sohbet.json', mimeType: 'application/json', buffer: readFileSync(fixture) };
const avatarPath = '/api/discord-avatars/avatars/200000000000000001/0123456789abcdef0123456789abcdef.png';

let owner: Page;
let guest: Page;
let serverId = '';
let channelId = '';
let voiceId = '';

interface ImportRow {
  id: string;
  status: string;
  imported: number;
  duplicates: number;
  skipped: number;
  sourceChannel: string | null;
  error: string | null;
}

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 850 } })).newPage();
  await loginAs(page, user);
  return page;
}

async function createChannel(name: string, type: 'TEXT' | 'VOICE') {
  const res = await owner.request.post(`/api/servers/${serverId}/channels`, { data: { name, type, categoryId: null } });
  expect(res.ok()).toBe(true);
  return (await res.json()).channel.id as string;
}

const upload = (page: Page, target: string, file = exportFile) =>
  page.request.post(`/api/servers/${serverId}/discord-imports`, { multipart: { channelId: target, file } });

async function finished(importId: string) {
  let row: ImportRow | undefined;
  await expect
    .poll(
      async () => {
        const { imports } = await (await owner.request.get(`/api/servers/${serverId}/discord-imports`)).json();
        row = (imports as ImportRow[]).find((r) => r.id === importId);
        return row?.status;
      },
      { timeout: 20_000 },
    )
    .toBe('DONE');
  return row!;
}

const imported = async () =>
  (await (await owner.request.get(`/api/channels/${channelId}/messages`)).json()).messages.filter((m: { imported?: unknown }) => m.imported);

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Göç Odası' } })).json();
  serverId = server.id;
  channelId = await createChannel('eski-genel', 'TEXT');
  voiceId = await createChannel('Eski Ses', 'VOICE');
  const { invite } = await (await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
});

test('only server managers can import, and only DiscordChatExporter JSON into a text channel', async () => {
  expect((await guest.request.get(`/api/servers/${serverId}/discord-imports`)).status()).toBe(403);
  expect((await upload(guest, channelId)).status()).toBe(403);

  const wrong = await upload(owner, channelId, { name: 'notlar.json', mimeType: 'application/json', buffer: Buffer.from('{"messages": []}') });
  expect(wrong.status()).toBe(400);
  expect((await wrong.json()).error.fields.file).toBe("Bu dosya DiscordChatExporter'ın JSON dışa aktarımı değil.");
  expect((await upload(owner, voiceId)).status()).toBe(400);
  expect((await upload(owner, '00000000-0000-7000-8000-000000000000')).status()).toBe(404);
  expect(sql(`SELECT count(*) FROM discord_imports WHERE server_id = '${serverId}'`)).toBe('0');
});

test('a manager uploads an export in server settings and follows it to the end', async () => {
  await owner.goto(`/app/servers/${serverId}/settings`);
  await owner.getByRole('link', { name: 'Discord geçmişi' }).click();
  await expect(owner.getByRole('heading', { name: 'Discord mesaj geçmişi' })).toBeVisible();
  const channel = owner.getByLabel('Hedef kanal');
  await expect(channel.locator('option')).toHaveCount(2);
  await channel.selectOption({ label: '#eski-genel' });
  const start = owner.getByRole('button', { name: 'Yükle ve aktar' });
  await expect(start).toBeDisabled();
  await owner.getByLabel('Dışa aktarım dosyası').setInputFiles(fixture);
  await expect(owner.getByText('discord-export.json ·')).toBeVisible();
  await start.click();

  const recent = owner.getByRole('region', { name: 'Son aktarımlar' });
  const row = recent.getByRole('listitem').first();
  await expect(row).toContainText('discord-export.json → #eski-genel');
  await expect(row).toContainText('3 mesaj aktarıldı', { timeout: 20_000 });
  await expect(row).toContainText("Discord'da #genel-sohbet");
  await expect(row).toContainText('2 kayıt boştu ya da okunamadı');

  expect(sql(`SELECT count(*) FROM audit_log WHERE server_id = '${serverId}' AND action = 'DISCORD_IMPORT' AND target_id = '${channelId}'`)).toBe('1');
  expect(sql(`SELECT count(*) FROM discord_imports WHERE server_id = '${serverId}' AND file_key IS NOT NULL`)).toBe('0');
});

test('imported messages keep their author, time, reply, reactions and links, without pinging anyone', async () => {
  const [first, reply, everyone] = await imported();
  expect(first.author).toBeNull();
  expect(first.webhook).toEqual({ id: null, name: 'Ayşe K.', avatarUrl: avatarPath });
  expect(first.createdAt).toBe('2023-03-01T10:00:00.123Z');
  expect(first.content).toBe('Lavanta tarlası fotoğraflarını buraya koyalım mı? **kesinlikle**');
  expect(first.imported.reactions).toEqual([
    { emoji: '👍', count: 3 },
    { emoji: ':sisli:', count: 1 },
  ]);
  expect(first.reactions).toEqual([]);

  expect(reply.replyTo).toMatchObject({ id: first.id, webhookName: 'Ayşe K.' });
  expect(reply.editedAt).toBe('2023-03-01T10:06:00.000Z');
  expect(reply.webhook.avatarUrl).toBe('/api/discord-avatars/embed/avatars/1.png');
  expect(reply.content).toBe(
    [
      '@Ayşe K. olur, plan #genel-sohbet kanalında',
      '[gezi-plani.pdf](https://cdn.discordapp.com/attachments/100000000000000010/400000000000000001/gezi-plani.pdf)',
      'https://ornek.test/lavanta-rehberi',
    ].join('\n'),
  );
  expect(reply.mentionIds).toEqual([]);
  expect(reply.embeds).toEqual([]);

  // A local avatar path (an export made with --media) can't be shown, and @everyone stays text.
  expect(everyone.webhook).toEqual({ id: null, name: 'sisbot', avatarUrl: null });
  expect(everyone.everyoneMention).toBeNull();

  // Nothing makes the channel unread or lands in an inbox.
  const { channels } = await (await guest.request.get('/api/unread')).json();
  expect(channels.find((c: { channelId: string }) => c.channelId === channelId)).toMatchObject({ lastMessageId: null, mentionCount: 0 });
  expect(sql(`SELECT count(*) FROM inbox_items i JOIN messages m ON m.id = i.message_id WHERE m.channel_id = '${channelId}'`)).toBe('0');

  // The avatar proxy serves Discord avatars to signed-in people only.
  const avatar = await guest.request.get(avatarPath);
  expect(avatar.status()).toBe(200);
  expect(avatar.headers()['content-type']).toBe('image/png');
  expect((await guest.request.get('/api/discord-avatars/attachments/1/2/dosya.png')).status()).toBe(404);
});

test('a member reads the imported history like webhook messages and finds it in search', async () => {
  await guest.goto(`/app/servers/${serverId}/${channelId}`);
  const log = guest.getByRole('log');
  const first = log.getByRole('article').filter({ hasText: 'Lavanta tarlası', hasNotText: 'olur, plan' });
  await expect(first.getByText('Ayşe K.', { exact: true })).toBeVisible();
  await expect(first.getByText('İÇE AKTARILDI')).toBeVisible();
  await expect(first.getByRole('img', { name: "👍 tepkisi, Discord'da 3 kişi" })).toBeVisible();
  await expect(first.locator(`img[src="${avatarPath}"]`)).toHaveJSProperty('naturalWidth', 1);
  const reply = log.getByRole('article').filter({ hasText: 'olur, plan' });
  await expect(reply.getByText('@Ayşe K. olur, plan #genel-sohbet kanalında')).toBeVisible();
  await expect(reply.getByRole('link', { name: 'gezi-plani.pdf' })).toBeVisible();

  const search = await (await guest.request.get(`/api/servers/${serverId}/search?q=tarla`)).json();
  expect(search.messages.map((m: { content: string }) => m.content)).toEqual(['Lavanta tarlası fotoğraflarını buraya koyalım mı? **kesinlikle**']);
  const byFile = await (await guest.request.get(`/api/servers/${serverId}/search?q=${encodeURIComponent('plan kanalında')}`)).json();
  expect(byFile.messages.map((m: { webhook: { name: string } }) => m.webhook.name)).toEqual(['mehmet']);
});

test('uploading the same export again adds nothing', async () => {
  const res = await upload(owner, channelId);
  expect(res.status()).toBe(202);
  const row = await finished((await res.json()).import.id);
  expect(row).toMatchObject({ imported: 0, duplicates: 3, skipped: 2, error: null });
  expect(sql(`SELECT count(*) FROM messages WHERE channel_id = '${channelId}' AND imported_id IS NOT NULL`)).toBe('3');
});

test('the settings page fits a phone', async ({ browser }) => {
  const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })).newPage();
  await loginAs(phone, admin);
  await phone.goto(`/app/servers/${serverId}/settings/discord-import`);
  await expect(phone.getByRole('heading', { name: 'Discord mesaj geçmişi' })).toBeVisible();
  const start = phone.getByRole('button', { name: 'Yükle ve aktar' });
  await start.scrollIntoViewIfNeeded();
  await expect(start).toBeInViewport();
  await expect(phone.getByRole('region', { name: 'Son aktarımlar' }).getByRole('listitem')).toHaveCount(2);
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await phone.context().close();
});

test('the Discord template flow points to the history import', async () => {
  await owner.goto('/app');
  await owner.getByRole('button', { name: 'Sunucu ekle' }).click();
  const wizard = owner.getByRole('dialog');
  await wizard.getByRole('button', { name: "Discord'dan taşı" }).click();
  await wizard.getByLabel('Discord şablon bağlantısı').fill('https://discord.new/sisliOda1');
  await wizard.getByRole('button', { name: 'Önizle' }).click();
  await expect(wizard.getByRole('region', { name: 'Şablon önizlemesi' })).toBeVisible();
  await wizard.getByRole('button', { name: 'İleri' }).click();
  await wizard.getByRole('button', { name: 'İleri' }).click();
  await expect(wizard.getByText('Sunucu Ayarları → Discord geçmişi')).toBeVisible();
});
