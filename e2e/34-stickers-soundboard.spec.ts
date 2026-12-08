import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits, sql } from './helpers';

// Runs after 01/02, which create the admin, member and outsider accounts. Chromium uses fake media devices.
test.describe.configure({ mode: 'serial' });

const outsider = { email: 'yabanci@ornek.test', password: 'yabanci-sifre-1' };
const gif = readFileSync(join(process.cwd(), 'e2e/fixtures/animated.gif'));

let adminPage: Page;
let memberPage: Page;
let serverId = '';
let textId = '';
let voiceId = '';
let otherServerId = '';
let stickerId = '';
let otherStickerId = '';
let soundId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  // Records the length of every sound sample the page starts playing.
  await page.addInitScript(() => {
    const played: number[] = [];
    Object.assign(window, { played });
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      played.push(this.buffer?.duration ?? 0);
      return start.apply(this, args);
    };
  });
  await loginAs(page, user);
  return page;
}

// Two-second clips are told apart from the UI's own sound cues by their length.
const clipsPlayed = (page: Page) =>
  page.evaluate(() => (window as unknown as { played: number[] }).played.filter((d) => d > 1.9 && d < 2.1).length);

// 8 kHz mono 16-bit PCM sine.
function wav(seconds: number) {
  const rate = 8000;
  const samples = rate * seconds;
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write('RIFF', 0, 'latin1');
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write('WAVEfmt ', 8, 'latin1');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'latin1');
  buffer.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) buffer.writeInt16LE(Math.round(Math.sin((i / rate) * 2 * Math.PI * 440) * 8000), 44 + i * 2);
  return buffer;
}

const uploadSticker = (page: Page, server: string, fields: Record<string, string>, file = { name: 'a.gif', mimeType: 'image/gif', buffer: gif }) =>
  page.request.post(`/api/servers/${server}/stickers`, { multipart: { ...fields, sticker: file } });

const uploadSound = (page: Page, fields: Record<string, string>, file = { name: 'a.wav', mimeType: 'audio/wav', buffer: wav(2) }) =>
  page.request.post(`/api/servers/${serverId}/soundboard`, { multipart: { ...fields, sound: file } });

function voicePanel(page: Page) {
  return page.getByRole('region', { name: 'Ses bağlantısı' });
}

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  adminPage = await signedIn(browser, admin);
  memberPage = await signedIn(browser, member);
  const { server } = await (await adminPage.request.post('/api/servers', { data: { name: 'Çıkartma Odası' } })).json();
  serverId = server.id;
  textId = server.channels.find((c: { type: string }) => c.type === 'TEXT').id;
  voiceId = server.channels.find((c: { type: string }) => c.type === 'VOICE').id;
  const { invite } = await (
    await adminPage.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })
  ).json();
  expect((await memberPage.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
  otherServerId = (await (await adminPage.request.post('/api/servers', { data: { name: 'Komşu Oda' } })).json()).server.id;
});

test('sticker uploads check type, size and permission', async () => {
  const jpeg = await uploadSticker(adminPage, serverId, { name: 'foto', emoji: '📷', description: '' }, {
    name: 'a.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64'),
  });
  expect(jpeg.status()).toBe(415);
  const big = await uploadSticker(adminPage, serverId, { name: 'kocaman', emoji: '🐘', description: '' }, {
    name: 'a.gif',
    mimeType: 'image/gif',
    buffer: Buffer.concat([gif, Buffer.alloc(600 * 1024)]),
  });
  expect(big.status()).toBe(413);
  expect((await uploadSticker(memberPage, serverId, { name: 'izinsiz', emoji: '🙈', description: '' })).status()).toBe(403);
  const noEmoji = await uploadSticker(adminPage, serverId, { name: 'emojisiz', emoji: 'abc', description: '' });
  expect(noEmoji.status()).toBe(400);

  const other = await uploadSticker(adminPage, otherServerId, { name: 'komşu', emoji: '🏠', description: '' });
  expect(other.status()).toBe(201);
  otherStickerId = (await other.json()).sticker.id;
});

test('a sticker is added from the settings page and stays animated', async () => {
  await adminPage.goto(`/app/servers/${serverId}/settings/stickers`);
  await adminPage.getByLabel('Çıkartma resmi seç').setInputFiles({ name: 'el-salla.gif', mimeType: 'image/gif', buffer: gif });
  await adminPage.getByLabel('Ad', { exact: true }).fill('el salla');
  await adminPage.getByLabel('Açıklama').fill('Merhaba demek için');
  await adminPage.getByRole('button', { name: 'İlgili emoji: Emoji seç' }).click();
  const picker = adminPage.getByRole('dialog', { name: 'Emoji seç' });
  await picker.getByRole('searchbox', { name: 'Emoji ara' }).fill('wave');
  await picker.getByRole('gridcell', { name: /^waving hand/i }).first().click();
  await adminPage.getByRole('button', { name: 'Ekle', exact: true }).click();
  const card = adminPage.getByRole('listitem').filter({ hasText: 'el salla' });
  await expect(card).toBeVisible();
  await expect(card.getByText('Merhaba demek için')).toBeVisible();

  const { stickers } = await (await adminPage.request.get(`/api/servers/${serverId}/stickers`)).json();
  const sticker = stickers.find((s: { name: string }) => s.name === 'el salla');
  expect(sticker).toMatchObject({ emoji: '👋', animated: true });
  stickerId = sticker.id;
  const stored = await adminPage.request.get(sticker.url);
  expect(stored.headers()['content-type']).toBe('image/webp');
  expect((await stored.body()).includes(Buffer.from('ANIM'))).toBe(true);

  const audit = await (await adminPage.request.get(`/api/servers/${serverId}/audit-log?action=STICKER_CREATE`)).json();
  expect(audit.entries[0].details).toMatchObject({ name: 'el salla' });
});

test('members send stickers from the picker, with and without text', async () => {
  await adminPage.goto(`/app/servers/${serverId}/${textId}`);
  await memberPage.goto(`/app/servers/${serverId}/${textId}`);
  const box = memberPage.getByRole('textbox', { name: 'Mesaj' });
  await box.fill('selam herkese');
  await memberPage.getByRole('button', { name: 'Çıkartma gönder' }).click();
  const picker = memberPage.getByRole('dialog', { name: 'Çıkartmalar' });
  await picker.getByRole('searchbox', { name: 'Çıkartma ara' }).fill('👋');
  await picker.getByRole('button', { name: 'el salla çıkartmasını gönder' }).click();
  await expect(picker).toHaveCount(0);
  await expect(box).toHaveValue('');

  const log = adminPage.getByRole('log', { name: 'Mesajlar' });
  await expect(log.getByText('selam herkese')).toBeVisible();
  await expect(log.getByRole('img', { name: 'el salla' })).toHaveCount(1);

  await memberPage.getByRole('button', { name: 'Çıkartma gönder' }).click();
  await picker.getByRole('button', { name: 'el salla çıkartmasını gönder' }).click();
  await expect(log.getByRole('img', { name: 'el salla' })).toHaveCount(2);

  const { messages } = await (await adminPage.request.get(`/api/channels/${textId}/messages`)).json();
  const [withText, alone] = messages.slice(-2);
  expect(withText).toMatchObject({ content: 'selam herkese', sticker: { id: stickerId, name: 'el salla' } });
  expect(alone).toMatchObject({ content: '', sticker: { id: stickerId } });
});

test("another server's stickers can be sent by its members, not by others", async () => {
  await adminPage.getByRole('button', { name: 'Çıkartma gönder' }).click();
  const picker = adminPage.getByRole('dialog', { name: 'Çıkartmalar' });
  const neighbour = picker.getByRole('region', { name: 'Komşu Oda' });
  await expect(neighbour.getByRole('button', { name: 'komşu çıkartmasını gönder' })).toBeEnabled();
  await adminPage.keyboard.press('Escape');

  const sent = await adminPage.request.post(`/api/channels/${textId}/messages`, { data: { stickerId: otherStickerId } });
  expect(sent.status()).toBe(201);
  const refused = await memberPage.request.post(`/api/channels/${textId}/messages`, { data: { stickerId: otherStickerId } });
  expect(refused.status()).toBe(400);
  expect((await refused.json()).error.fields.stickerId).toBe('Bu çıkartma burada kullanılamaz.');
});

test("Sisoda's own emoji and stickers work for everyone, in every server and in DMs", async () => {
  const sticker = (await (await uploadSticker(adminPage, otherServerId, { name: 'sisli', emoji: '🌫️', description: '' })).json()).sticker;
  const emoji = (await (await adminPage.request.post(`/api/servers/${otherServerId}/emojis`, {
    multipart: { name: 'sisli_yuz', emoji: { name: 'e.gif', mimeType: 'image/gif', buffer: gif } },
  })).json()).emoji;
  sql(`UPDATE stickers SET server_id = NULL WHERE id = '${sticker.id}'; UPDATE server_emojis SET server_id = NULL WHERE id = '${emoji.id}'`);

  // The member is not in Komşu Oda, where both were made.
  const { servers } = await (await memberPage.request.get('/api/users/me/expressions')).json();
  const builtIn = servers.at(-1);
  expect(builtIn).toMatchObject({ id: 'sisoda', name: 'Sisoda' });
  expect(builtIn.stickers.map((s: { id: string }) => s.id)).toContain(sticker.id);
  expect(builtIn.emojis.map((e: { id: string }) => e.id)).toContain(emoji.id);

  const token = `<a:sisli_yuz:${emoji.id}>`;
  const sent = await memberPage.request.post(`/api/channels/${textId}/messages`, { data: { content: `selam ${token}` } });
  expect((await sent.json()).message.content).toBe(`selam ${token}`);
  const messageId = (await sent.json()).message.id;
  expect((await memberPage.request.put(`/api/channels/${textId}/messages/${messageId}/reactions/${encodeURIComponent(token)}`)).status()).toBe(204);
  expect((await memberPage.request.post(`/api/channels/${textId}/messages`, { data: { stickerId: sticker.id } })).status()).toBe(201);

  const adminId = (await (await adminPage.request.get('/api/users/me')).json()).user.id;
  const memberId = (await (await memberPage.request.get('/api/users/me')).json()).user.id;
  await memberPage.request.post('/api/relationships', { data: { username: admin.username } });
  await adminPage.request.put(`/api/relationships/${memberId}/accept`);
  const dm = (await (await memberPage.request.post('/api/dms', { data: { userIds: [adminId] } })).json()).channel;
  expect((await memberPage.request.post(`/api/channels/${dm.id}/messages`, { data: { stickerId: sticker.id } })).status()).toBe(201);

  await memberPage.goto(`/app/servers/${serverId}/${textId}`);
  await memberPage.getByRole('button', { name: 'Çıkartma gönder' }).click();
  const picker = memberPage.getByRole('dialog', { name: 'Çıkartmalar' });
  await expect(picker.getByRole('region', { name: 'Sisoda' }).getByRole('button', { name: 'sisli çıkartmasını gönder' })).toBeEnabled();
  await memberPage.keyboard.press('Escape');
});

test('only sticker managers edit or delete, and non-members see nothing', async ({ browser }) => {
  const body = { name: 'el salla', emoji: '👋', description: '' };
  expect((await memberPage.request.patch(`/api/servers/${serverId}/stickers/${stickerId}`, { data: body })).status()).toBe(403);
  expect((await memberPage.request.delete(`/api/servers/${serverId}/stickers/${stickerId}`)).status()).toBe(403);
  // A sticker id from another server is unknown here.
  expect((await adminPage.request.delete(`/api/servers/${serverId}/stickers/${otherStickerId}`)).status()).toBe(404);
  const stranger = await signedIn(browser, outsider);
  expect((await stranger.request.get(`/api/servers/${serverId}/stickers`)).status()).toBe(404);
  expect((await stranger.request.get(`/api/servers/${serverId}/soundboard`)).status()).toBe(404);
  await stranger.context().close();
});

test('a deleted sticker leaves a placeholder in sent messages', async () => {
  await adminPage.goto(`/app/servers/${serverId}/settings/stickers`);
  await adminPage.getByRole('listitem').filter({ hasText: 'el salla' }).getByRole('button', { name: 'Sil' }).click();
  await adminPage.getByRole('dialog', { name: 'Çıkartmayı sil' }).getByRole('button', { name: 'Sil' }).click();
  await expect(adminPage.getByText('Henüz çıkartma yok.')).toBeVisible();

  const { messages } = await (await adminPage.request.get(`/api/channels/${textId}/messages`)).json();
  expect(messages.filter((m: { sticker: { name: string } | null }) => m.sticker?.name === 'el salla').at(-1).sticker).toEqual({ id: null, name: 'el salla', url: null });
  await memberPage.reload();
  await expect(memberPage.getByRole('log', { name: 'Mesajlar' }).getByText('Çıkartma silindi')).toHaveCount(2);
  const audit = await (await adminPage.request.get(`/api/servers/${serverId}/audit-log?action=STICKER_DELETE`)).json();
  expect(audit.entries).toHaveLength(1);
});

test('soundboard uploads check type, length and permission', async () => {
  const tooLong = await uploadSound(adminPage, { name: 'uzun', emoji: '', volume: '1' }, { name: 'uzun.wav', mimeType: 'audio/wav', buffer: wav(6) });
  expect(tooLong.status()).toBe(400);
  expect((await tooLong.json()).error.fields.sound).toBe('Ses en fazla 5 saniye olabilir.');
  const text = await uploadSound(adminPage, { name: 'yazı', emoji: '', volume: '1' }, { name: 'a.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('ses değil') });
  expect(text.status()).toBe(415);
  expect((await uploadSound(memberPage, { name: 'izinsiz', emoji: '', volume: '1' })).status()).toBe(403);

  await adminPage.goto(`/app/servers/${serverId}/settings/soundboard`);
  await adminPage.getByLabel('Ses dosyası seç').setInputFiles({ name: 'davul.wav', mimeType: 'audio/wav', buffer: wav(2) });
  await expect(adminPage.getByLabel('Ad', { exact: true })).toHaveValue('davul');
  await adminPage.getByRole('button', { name: 'Ekle', exact: true }).click();
  await expect(adminPage.getByRole('listitem').filter({ hasText: 'davul' })).toBeVisible();
  const { sounds } = await (await adminPage.request.get(`/api/servers/${serverId}/soundboard`)).json();
  expect(sounds).toHaveLength(1);
  expect(sounds[0]).toMatchObject({ name: 'davul', durationMs: 2000, volume: 1 });
  soundId = sounds[0].id;
  const audit = await (await adminPage.request.get(`/api/servers/${serverId}/audit-log?action=SOUND_CREATE`)).json();
  expect(audit.entries[0].details).toMatchObject({ name: 'davul' });
});

test('playing a sound reaches everyone in the voice channel, once every few seconds', async () => {
  // Not connected yet: nothing to play into.
  expect((await memberPage.request.post(`/api/voice/${voiceId}/soundboard`, { data: { soundId } })).status()).toBe(409);
  for (const page of [adminPage, memberPage]) {
    await page.goto(`/app/servers/${serverId}/${voiceId}`);
    await page.getByRole('button', { name: 'Katıl' }).click();
    await expect(voicePanel(page).getByRole('status')).toHaveText('Ses bağlantısı kuruldu', { timeout: 15_000 });
  }
  await adminPage.getByRole('region', { name: 'Ses bağlantısı' }).getByRole('button', { name: 'Ses paneli' }).click();
  await adminPage.getByRole('dialog', { name: 'Ses paneli' }).getByRole('button', { name: 'davul sesini çal', exact: true }).click();
  await expect(memberPage.getByText(/· davul$/)).toBeVisible();
  await expect.poll(() => clipsPlayed(memberPage)).toBe(1);
  await expect.poll(() => clipsPlayed(adminPage)).toBe(1);

  const again = await adminPage.request.post(`/api/voice/${voiceId}/soundboard`, { data: { soundId } });
  expect(again.status()).toBe(429);
  await adminPage.waitForTimeout(3200);
  expect((await adminPage.request.post(`/api/voice/${voiceId}/soundboard`, { data: { soundId } })).status()).toBe(204);
  await expect.poll(() => clipsPlayed(memberPage)).toBe(2);
});

test("Sisoda's own sounds are offered in every server and play like the server's", async () => {
  const { sounds } = await (await memberPage.request.get('/api/soundboard/defaults')).json();
  const horn = sounds.find((s: { name: string }) => s.name === 'Korna');
  expect(horn.serverId).toBeNull();
  const file = await memberPage.request.get(horn.url);
  expect(file.headers()['content-type']).toContain('audio/mpeg');

  const hornsPlayed = () =>
    memberPage.evaluate(() => (window as unknown as { played: number[] }).played.filter((d) => d > 1.5 && d < 1.7).length);
  await adminPage.waitForTimeout(3200);
  // Left open by the previous test.
  const panel = adminPage.getByRole('dialog', { name: 'Ses paneli' });
  await expect(panel.getByRole('button', { name: 'davul sesini çal', exact: true })).toBeVisible();
  await panel.getByRole('button', { name: 'Korna sesini çal' }).click();
  await expect(memberPage.getByText(/· Korna$/)).toBeVisible();
  await expect.poll(hornsPlayed).toBe(1);
  await adminPage.keyboard.press('Escape');
});

test('a listener can mute the soundboard', async () => {
  await memberPage.goto('/app/settings/voice');
  await memberPage.getByRole('switch', { name: 'Ses panelini sessize al' }).check();
  await memberPage.goto(`/app/servers/${serverId}/${voiceId}`);
  await expect(voicePanel(memberPage).getByRole('status')).toHaveText('Ses bağlantısı kuruldu', { timeout: 15_000 });
  const before = await clipsPlayed(memberPage);
  await adminPage.waitForTimeout(3200);
  expect((await adminPage.request.post(`/api/voice/${voiceId}/soundboard`, { data: { soundId } })).status()).toBe(204);
  await expect(memberPage.getByText(/· davul$/)).toBeVisible();
  await memberPage.waitForTimeout(1000);
  expect(await clipsPlayed(memberPage)).toBe(before);
});

test('server-muted members and sounds of other servers are refused', async () => {
  const other = await adminPage.request.post(`/api/servers/${otherServerId}/soundboard`, {
    multipart: { name: 'komşu', emoji: '', volume: '1', sound: { name: 'a.wav', mimeType: 'audio/wav', buffer: wav(1) } },
  });
  expect(other.status()).toBe(201);
  await adminPage.waitForTimeout(3200);
  const foreign = await adminPage.request.post(`/api/voice/${voiceId}/soundboard`, { data: { soundId: (await other.json()).sound.id } });
  expect(foreign.status()).toBe(404);

  const memberId = (await (await memberPage.request.get('/api/users/me')).json()).user.id;
  expect((await adminPage.request.post(`/api/voice/${voiceId}/participants/${memberId}`, { data: { muted: true } })).ok()).toBe(true);
  const muted = await memberPage.request.post(`/api/voice/${voiceId}/soundboard`, { data: { soundId } });
  expect(muted.status()).toBe(403);
  await expect(memberPage.getByRole('button', { name: 'Ses paneli' })).toHaveCount(0);
  expect((await adminPage.request.post(`/api/voice/${voiceId}/participants/${memberId}`, { data: { muted: false } })).ok()).toBe(true);

  // Only managers change the soundboard.
  const edit = { name: 'davul', emoji: '🥁', volume: 0.5 };
  expect((await memberPage.request.patch(`/api/servers/${serverId}/soundboard/${soundId}`, { data: edit })).status()).toBe(403);
  const saved = await adminPage.request.patch(`/api/servers/${serverId}/soundboard/${soundId}`, { data: edit });
  expect((await saved.json()).sound).toMatchObject({ emoji: '🥁', volume: 0.5 });

  for (const page of [adminPage, memberPage]) await voicePanel(page).getByRole('button', { name: 'Bağlantıyı kes' }).click();
});

test.afterAll(async () => {
  await adminPage.request.delete(`/api/servers/${serverId}`);
  await adminPage.request.delete(`/api/servers/${otherServerId}`);
});
