import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Timestamps, subtext and underline, the masked-link warning, playable embeds, text file previews,
// alt text, the new search filters and jump to date, media channels and /tts. Admin owns a fresh
// server (in Istanbul time); member joins it (in New York time).
test.describe.configure({ mode: 'serial' });

let owner: Page;
let guest: Page;
let serverId = '';
let generalId = '';
let guestId = '';

const png = readFileSync('apps/web/public/apple-touch-icon.png');
const SEND_TTS = 1n << 27n;

async function signedIn(browser: Browser, user: { email: string; password: string }, timezoneId: string, phone = false) {
  const context = await browser.newContext({
    timezoneId,
    ...(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true } : { viewport: { width: 1400, height: 850 } }),
  });
  const page = await context.newPage();
  await loginAs(page, user);
  return page;
}

async function send(page: Page, channelId: string, data: Record<string, unknown>) {
  const res = await page.request.post(`/api/channels/${channelId}/messages`, { data });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()).message as { id: string; tts: boolean; attachments: { id: string; description: string | null }[] };
}

async function uploadFile(page: Page, channelId: string, name: string, mimeType: string, buffer: Buffer) {
  const res = await page.request.post(`/api/channels/${channelId}/attachments`, { multipart: { file: { name, mimeType, buffer } } });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()).attachment as { id: string; url: string; description: string | null };
}

async function newChannel(name: string, type = 'TEXT') {
  const res = await owner.request.post(`/api/servers/${serverId}/channels`, { data: { name, type, categoryId: null } });
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()).channel.id as string;
}

// A stored preview, so the API shows it without fetching the (unreachable) page.
function storePreview(url: string, title: string) {
  const hash = createHash('sha256').update(url).digest('hex');
  const sql = `INSERT INTO link_previews (url_hash, url, title, site_name, fetched_at) VALUES ('${hash}', '${url}', '${title}', 'YouTube', now())
    ON CONFLICT (url_hash) DO UPDATE SET fetched_at = now(), failed = false`;
  execFileSync('docker', [
    'compose', '-p', 'sisoda-e2e', '-f', 'docker-compose.yml', '-f', 'e2e/compose.e2e.yml',
    'exec', '-T', 'postgres', 'psql', '-U', 'sisoda', '-d', 'sisoda', '-c', sql,
  ]);
}

const log = (page: Page) => page.getByRole('log', { name: 'Mesajlar' });
const composer = (page: Page) => page.getByRole('textbox', { name: 'Mesaj' });
const article = (page: Page, id: string) => log(page).locator(`article[data-message-id="${id}"]`);

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin, 'Europe/Istanbul');
  guest = await signedIn(browser, member, 'America/New_York');
  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'İçerik Odası' } })).json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  const { invite } = await (
    await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })
  ).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
  guestId = (await (await guest.request.get('/api/users/me')).json()).user.id;
});

test('timestamps show in each viewer\'s own time zone, with the full date on hover, and the composer inserts them', async () => {
  // 14 Nov 2023 22:13:20 UTC: 01:13 on the 15th in Istanbul, 17:13 on the 14th in New York.
  const message = await send(owner, generalId, { content: 'saat <t:1700000000:t> gün <t:1700000000:D> şimdi <t:1700000000:R> bozuk <t:99999999999999:t>' });
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  const mine = article(owner, message.id).locator('time[tabindex]');
  const theirs = article(guest, message.id).locator('time[tabindex]');
  await expect(mine).toHaveCount(3);
  await expect(mine.nth(0)).toHaveText('01:13');
  await expect(mine.nth(1)).toHaveText('15 Kasım 2023');
  await expect(mine.nth(2)).toHaveText(/yıl önce$/);
  await expect(theirs.nth(0)).toHaveText('17:13');
  await expect(theirs.nth(1)).toHaveText('14 Kasım 2023');
  // Out of the Date range: shown as typed.
  await expect(article(owner, message.id)).toContainText('<t:99999999999999:t>');

  await mine.nth(0).hover();
  await expect(article(owner, message.id).getByText('15 Kasım 2023 Çarşamba 01:13').first()).toBeVisible();

  await owner.getByRole('button', { name: 'Diğer eklemeler' }).click();
  await owner.getByRole('menuitem', { name: 'Zaman damgası ekle' }).click();
  const dialog = owner.getByRole('dialog', { name: 'Zaman damgası' });
  await dialog.getByLabel('Tarih ve saat', { exact: true }).fill('2030-01-02T09:30');
  await dialog.getByRole('radio').nth(6).check();
  await expect(dialog.getByText('göreli')).toBeVisible();
  await dialog.getByRole('button', { name: 'Ekle' }).click();
  const seconds = Math.floor(new Date('2030-01-02T09:30:00+03:00').getTime() / 1000);
  await expect(composer(owner)).toHaveValue(`<t:${seconds}:R> `);
  await composer(owner).press('Enter');
  await expect(log(owner).locator('article:not([data-message-id^="local:"]) time[tabindex]').last()).toHaveText(/yıl sonra$/);
});

test('"-# " lines are subtext and __text__ underlines while **text** stays bold', async () => {
  const message = await send(owner, generalId, { content: 'üst satır\n-# küçük not\n__altı çizili__ ve **kalın**' });
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const body = article(owner, message.id);
  await expect(body.locator('span.text-xs', { hasText: 'küçük not' })).toBeVisible();
  await expect(body).not.toContainText('-#');
  await expect(body.locator('u')).toHaveText('altı çizili');
  await expect(body.locator('strong')).toHaveText('kalın');
});

test('a masked link warns before leaving, and a trusted domain stops asking', async ({ browser }) => {
  await owner.context().route('https://example.com/**', (route) => route.fulfill({ body: '<title>example</title>', contentType: 'text/html' }));
  const message = await send(owner, generalId, {
    content: '[hediye](https://example.com/yol?a=1) ve https://example.com/acik ve [example.com](https://example.com/) ve [burası](https://localhost:8443/app)',
  });
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const links = article(owner, message.id).getByRole('link');

  await links.filter({ hasText: 'hediye' }).click();
  const dialog = owner.getByRole('dialog', { name: "Sisoda'dan ayrılıyorsun" });
  await expect(dialog).toContainText('https://example.com/yol?a=1');
  await dialog.getByRole('button', { name: 'Geri dön' }).click();
  await expect(dialog).toHaveCount(0);

  // Bare links, links labelled with their own domain and our own site open straight away.
  for (const text of ['https://example.com/acik', 'example.com', 'burası']) {
    const popup = owner.waitForEvent('popup');
    await article(owner, message.id).getByRole('link', { name: text, exact: true }).click();
    await (await popup).close();
    await expect(dialog).toHaveCount(0);
  }

  await links.filter({ hasText: 'hediye' }).click();
  await dialog.getByLabel('example.com alan adına güven, bir daha sorma').check();
  const popup = owner.waitForEvent('popup');
  await dialog.getByRole('button', { name: 'Siteyi aç' }).click();
  await (await popup).close();
  expect((await (await owner.request.get('/api/users/me')).json()).user.trustedDomains).toEqual(['example.com']);
  const again = owner.waitForEvent('popup');
  await links.filter({ hasText: 'hediye' }).click();
  await (await again).close();
  await expect(dialog).toHaveCount(0);

  expect((await owner.request.post('/api/users/me/trusted-domains', { data: { domain: 'yerel ağ' } })).status()).toBe(400);

  // On a phone the warning fits the screen.
  const phone = await signedIn(browser, member, 'Europe/Istanbul', true);
  await phone.goto(`/app/servers/${serverId}/${generalId}`);
  await phone.screenshot({ path: 'test-results/39-chat-phone.png' });
  await article(phone, message.id).getByRole('link', { name: 'hediye' }).click();
  await expect(phone.getByRole('dialog', { name: "Sisoda'dan ayrılıyorsun" })).toBeInViewport();
  await phone.screenshot({ path: 'test-results/39-leaving-phone.png' });
  await phone.context().close();
});

test('YouTube links play inline from the privacy-enhanced host only after a click', async () => {
  const url = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42';
  storePreview(url, 'Deneme videosu');
  await owner.context().route('https://www.youtube-nocookie.com/**', (route) => route.fulfill({ body: '<p>oynatıcı</p>', contentType: 'text/html' }));
  const message = await send(owner, generalId, { content: `izle ${url}` });
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const card = article(owner, message.id);
  await expect(card.locator('iframe')).toHaveCount(0);
  await card.getByRole('button', { name: 'Deneme videosu oynat' }).click();
  await expect(card.locator('iframe')).toHaveAttribute('src', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&start=42');
  const csp = (await owner.request.get('/app')).headers()['content-security-policy'] ?? '';
  expect(csp).toContain('https://www.youtube-nocookie.com');
  expect(csp).not.toContain('https://www.youtube.com');
  await owner.screenshot({ path: 'test-results/39-player-desktop.png' });
});

test('text and code files preview their first lines with highlighting; binaries stay plain downloads', async () => {
  const code = Array.from({ length: 20 }, (_, i) => `const satir${i + 1} = ${i + 1}; // yorum`).join('\n');
  const file = await uploadFile(owner, generalId, 'ornek.ts', 'text/plain', Buffer.from(code));
  const binary = await uploadFile(owner, generalId, 'gizli.txt', 'text/plain', Buffer.from([0x61, 0x00, 0x62]));
  const message = await send(owner, generalId, { content: '', attachmentIds: [file.id, binary.id] });
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const body = article(owner, message.id);
  // Both files show a preview frame while they load; the binary one turns into a plain card.
  await expect(body.getByRole('link', { name: 'gizli.txt' })).toBeVisible();
  const preview = body.locator('pre');
  await expect(preview).toContainText('const satir8 = 8;');
  await expect(preview).not.toContainText('satir9');
  await expect(preview.locator('span[class*="code-keyword"]').first()).toHaveText('const');
  await body.getByRole('button', { name: 'Tümünü göster (20 satır)' }).click();
  await expect(preview).toContainText('const satir20 = 20;');
  await owner.screenshot({ path: 'test-results/39-file-desktop.png' });
  await body.getByRole('button', { name: 'Daralt' }).click();
  await expect(body.getByRole('link', { name: 'İndir' })).toHaveAttribute('download', 'ornek.ts');
  await expect(body.getByRole('link', { name: 'gizli.txt' })).toBeVisible();
  await expect(body.locator('pre')).toHaveCount(1);
});

test('alt text is set while uploading or later by the uploader, read by screen readers and shown as "ALT"', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await owner.locator('input[type=file]').first().setInputFiles({ name: 'kedi.png', mimeType: 'image/png', buffer: png });
  await owner.getByRole('button', { name: 'kedi.png için alt metin' }).click();
  const dialog = owner.getByRole('dialog', { name: 'Alt metin' });
  await dialog.getByLabel('Açıklama').fill('Pencerede uyuyan turuncu kedi');
  await dialog.getByRole('button', { name: 'Kaydet' }).click();
  await expect(dialog).toHaveCount(0);
  await composer(owner).press('Enter');
  const image = log(owner).getByRole('img', { name: 'Pencerede uyuyan turuncu kedi' });
  await expect(image).toBeVisible();
  const sent = log(owner).locator('article:not([data-message-id^="local:"])').filter({ has: owner.getByRole('img', { name: 'Pencerede uyuyan turuncu kedi' }) });
  await expect(sent.getByRole('button', { name: 'Alt metni göster' })).toHaveText('ALT');
  await sent.getByRole('button', { name: 'Alt metni göster' }).hover();
  await expect(sent.getByRole('tooltip')).toHaveText('Pencerede uyuyan turuncu kedi');

  // Later, from the message menu; others see the change live, and nobody else may change it.
  const id = await sent.getAttribute('data-message-id');
  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  await sent.click({ button: 'right' });
  await owner.getByRole('menuitem', { name: 'Alt metni düzenle' }).click();
  await dialog.getByLabel('Açıklama').fill('Uyuyan kedi');
  await dialog.getByRole('button', { name: 'Kaydet' }).click();
  await expect(article(guest, id!).getByRole('img', { name: 'Uyuyan kedi' })).toBeVisible();
  const { message } = await (await owner.request.get(`/api/channels/${generalId}/messages/${id}`)).json();
  const attachmentId = message.attachments[0].id;
  expect((await guest.request.patch(`/api/channels/${generalId}/attachments/${attachmentId}`, { data: { description: 'x' } })).status()).toBe(404);
  const tooLong = await owner.request.patch(`/api/channels/${generalId}/attachments/${attachmentId}`, { data: { description: 'a'.repeat(1025) } });
  expect(tooLong.status()).toBe(400);
});

test('search finds polls, embeds, mentions and pinned messages, and jump to date opens the channel there', async () => {
  resetRateLimits();
  const channelId = await newChannel('arama-ekleri');
  const poll = await owner.request.post(`/api/channels/${channelId}/polls`, {
    data: { question: 'Anket burada mı?', options: ['Evet', 'Hayır'], multiple: false, durationHours: 24 },
  });
  expect(poll.ok(), await poll.text()).toBe(true);
  storePreview('https://www.youtube.com/watch?v=aaaaaaaaaaa', 'Arama videosu');
  const embed = await send(owner, channelId, { content: 'video https://www.youtube.com/watch?v=aaaaaaaaaaa' });
  const mention = await send(owner, channelId, { content: `selam <@${guestId}>` });
  const pinned = await send(guest, channelId, { content: 'sabitlenecek mesaj' });
  expect((await owner.request.put(`/api/channels/${channelId}/messages/${pinned.id}/pin`)).ok()).toBe(true);
  const voice = await uploadFile(owner, channelId, 'ses.wav', 'audio/wav', readFileSync('e2e/fixtures/speech.wav'));
  const audio = await send(owner, channelId, { content: 'ses dosyası', attachmentIds: [voice.id] });

  const ids = async (query: string) =>
    ((await (await owner.request.get(`/api/servers/${serverId}/search?channelId=${channelId}&${query}`)).json()).messages as { id: string }[]).map(
      (m) => m.id,
    );
  expect(await ids('has=embed')).toEqual([embed.id]);
  expect(await ids(`mentionsId=${guestId}`)).toEqual([mention.id]);
  expect(await ids('pinned=true')).toEqual([pinned.id]);
  expect(await ids('has=audio')).toEqual([audio.id]);
  expect(await ids('has=video')).toEqual([]);
  expect((await ids('has=poll')).length).toBe(1);
  expect((await owner.request.get(`/api/servers/${serverId}/search?pinned=yes`)).status()).toBe(400);

  await owner.goto(`/app/servers/${serverId}/${channelId}`);
  const box = owner.getByRole('searchbox', { name: 'Mesajlarda ara' }).first();
  await box.fill('mentions:uy');
  await owner.getByRole('option', { name: /uye/ }).click();
  await box.press('Enter');
  const results = owner.getByRole('region', { name: 'Arama sonuçları' });
  await expect(results.getByText('selam')).toBeVisible();
  await expect(results.getByRole('listitem').filter({ hasText: 'Bahsedilen' })).toBeVisible();
  await owner.getByRole('button', { name: 'Aramayı kapat' }).click();

  // Jump to date: the API picks the first message of the day, else the newest one.
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const first = (await (await owner.request.get(`/api/channels/${channelId}/jump?date=${today.toISOString()}`)).json()).messageId;
  const future = (await (await owner.request.get(`/api/channels/${channelId}/jump?date=2099-01-01T00:00:00.000Z`)).json()).messageId;
  expect(future).toBe(audio.id);
  expect((await guest.request.get(`/api/channels/${generalId}/jump?date=nope`)).status()).toBe(400);
  await box.click();
  await owner.getByRole('option', { name: /Tarihe git/ }).click();
  const jump = owner.getByRole('region', { name: 'Arama sonuçları' });
  await jump.getByRole('button', { name: 'Git' }).click();
  await expect(article(owner, first)).toBeInViewport();
});

test('a media channel takes only posts with an image or video and shows them as a gallery', async ({ browser }) => {
  const mediaId = await newChannel('galeri', 'MEDIA');
  const textOnly = await owner.request.post(`/api/channels/${mediaId}/posts`, { data: { title: 'Yazı', content: 'yalnızca yazı' } });
  expect(textOnly.status()).toBe(400);
  const image = await uploadFile(owner, mediaId, 'manzara.png', 'image/png', png);
  const created = await owner.request.post(`/api/channels/${mediaId}/posts`, { data: { title: 'Manzara', content: '', attachmentIds: [image.id] } });
  expect(created.status(), await created.text()).toBe(201);
  expect((await created.json()).post.thumbnail.url).toBe(image.url);
  const settings = (await (await owner.request.get(`/api/channels/${mediaId}/forum`)).json()).forum;
  expect(settings.defaultLayout).toBe('GALLERY');

  await owner.goto(`/app/servers/${serverId}/${mediaId}`);
  await expect(owner.getByRole('link', { name: /Manzara/ }).locator('img')).toBeVisible();
  await expect(owner.getByRole('radiogroup', { name: 'Görünüm' })).toHaveCount(0);
  await owner.getByRole('button', { name: 'Yeni gönderi' }).click();
  const dialog = owner.getByRole('dialog', { name: 'Yeni gönderi' });
  await dialog.getByLabel('Başlık').fill('Boş gönderi');
  await dialog.getByLabel('Gönderi').fill('resimsiz');
  await dialog.getByRole('button', { name: 'Gönder' }).click();
  await expect(dialog.getByText('En az bir resim ya da video ekle.')).toBeVisible();
  await owner.screenshot({ path: 'test-results/39-media-desktop.png' });

  const phone = await signedIn(browser, member, 'Europe/Istanbul', true);
  await phone.goto(`/app/servers/${serverId}/${mediaId}`);
  await expect(phone.getByRole('link', { name: /Manzara/ })).toBeVisible();
  await phone.screenshot({ path: 'test-results/39-media-phone.png' });
  await phone.context().close();
});

test('/tts needs SEND_TTS and is read aloud for people who turned it on', async () => {
  // The files above send many messages within the 10-second limit.
  resetRateLimits();
  // Members don't have it by default.
  expect((await guest.request.post(`/api/channels/${generalId}/messages`, { data: { content: 'oku', tts: true } })).status()).toBe(403);

  await guest.addInitScript(() => {
    const spoken: string[] = [];
    (window as unknown as { spoken: string[] }).spoken = spoken;
    window.speechSynthesis.speak = (utterance: SpeechSynthesisUtterance) => void spoken.push(utterance.text);
  });
  await guest.goto('/app/settings/appearance');
  await guest.getByRole('switch', { name: '/tts mesajlarını sesli oku' }).check();
  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  await expect(composer(guest)).toBeVisible();

  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await composer(owner).fill('/tts herkese merhaba');
  await composer(owner).press('Enter');
  await composer(owner).fill('sessiz mesaj');
  await composer(owner).press('Enter');
  await expect(log(guest).getByText('sessiz mesaj')).toBeVisible();
  expect(await guest.evaluate(() => (window as unknown as { spoken: string[] }).spoken)).toEqual(['yonetici: herkese merhaba']);
  const { messages } = await (await owner.request.get(`/api/channels/${generalId}/messages?limit=2`)).json();
  expect(messages.map((m: { tts: boolean }) => m.tts)).toEqual([true, false]);

  // Granting the permission to @everyone lets the member use it too.
  const { server } = await (await owner.request.get(`/api/servers/${serverId}`)).json();
  const everyone = server.roles.find((r: { isDefault: boolean }) => r.isDefault);
  const res = await owner.request.patch(`/api/servers/${serverId}/roles/${everyone.id}`, {
    data: { permissions: (BigInt(everyone.permissions) | SEND_TTS).toString() },
  });
  expect(res.ok(), await res.text()).toBe(true);
  expect((await send(guest, generalId, { content: 'artık okunur', tts: true })).tts).toBe(true);
});
