import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Web polish: markdown-free previews, Turkish emoji search, riding out a 429, the voice pre-join
// card, the wiki and guide names, the unsaved-changes bar, the rail tooltip, forum posts among the
// unreads and the retry on a failed message load. Admin owns the server, member reads.
test.describe.configure({ mode: 'serial' });

const shots = process.env.E2E_SHOTS;

let owner: Page;
let guest: Page;
let serverId = '';
let generalId = '';
let voiceId = '';
let forumId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 850 } })).newPage();
  await loginAs(page, user);
  return page;
}

async function send(page: Page, channelId: string, data: Record<string, unknown>) {
  const res = await page.request.post(`/api/channels/${channelId}/messages`, { data });
  expect(res.ok(), `${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()).message as { id: string };
}

const composer = (page: Page) => page.getByRole('textbox', { name: 'Mesaj' });
const log = (page: Page) => page.getByRole('log', { name: 'Mesajlar' });

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Cila Odası' } })).json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  const create = async (name: string, type: string) => {
    const res = await owner.request.post(`/api/servers/${serverId}/channels`, { data: { name, type, categoryId: null } });
    expect(res.ok()).toBe(true);
    return (await res.json()).channel.id as string;
  };
  voiceId = await create('sohbet-odası', 'VOICE');
  forumId = await create('soru-cevap', 'FORUM');
  const { invite } = await (await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
});

test('reply lines and notifications show formatted text without markdown signs', async () => {
  const original = await send(owner, generalId, { content: 'Cuma akşamı **oyun gecesi** yapalım mı? ||sürpriz|| Saat *21:00*' });
  await send(guest, generalId, { content: 'Ben varım', replyToId: original.id });
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const reply = log(owner).getByRole('article').filter({ hasText: 'Ben varım' });
  const line = reply.getByRole('button').filter({ hasText: 'oyun gecesi' }).first();
  await expect(line).toBeVisible();
  await expect(line).not.toContainText('**');
  await expect(line).not.toContainText('sürpriz');
  await expect(line.locator('strong')).toHaveText('oyun gecesi');
  await expect(line.getByRole('img', { name: 'Spoiler' })).toBeVisible();
});

test('emoji search understands Turkish, with and without Turkish letters', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await composer(owner).fill(':gul');
  const suggestions = owner.getByRole('listbox', { name: /emoji/i });
  await expect(suggestions.getByRole('option').first()).toContainText('🌹');
  await composer(owner).fill('');

  await owner.getByRole('button', { name: 'Emoji ekle' }).click();
  const picker = owner.getByRole('dialog', { name: 'Emoji seç' });
  const search = picker.getByRole('searchbox', { name: 'Emoji ara' });
  await expect(search).toHaveAttribute('placeholder', 'Emoji ara: gül, kalp, ateş…');
  await search.fill('ateş');
  await expect(picker.getByRole('gridcell').first()).toHaveAccessibleName(/🔥|fire/i);
  await owner.keyboard.press('Escape');
});

test('a rate-limited load keeps the app on screen and retries by itself', async () => {
  let refused = 0;
  await owner.route('**/api/servers', async (route) => {
    if (route.request().method() === 'GET' && refused < 1) {
      refused += 1;
      await route.fulfill({ status: 429, headers: { 'retry-after': '2', 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: 'RATE_LIMITED', message: 'Çok fazla deneme.' } }) });
      return;
    }
    await route.fallback();
  });
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await expect(owner.getByRole('status').filter({ hasText: 'birazdan yeniden deneniyor' })).toBeVisible();
  await expect(owner.getByRole('navigation', { name: 'Sunucular' }).locator(`a[href="/app/servers/${serverId}"]`)).toBeVisible({ timeout: 10_000 });
  await expect(owner.getByText('Sisoda şu an açılamadı')).toHaveCount(0);
  await expect(owner.getByRole('status').filter({ hasText: 'birazdan yeniden deneniyor' })).toHaveCount(0);
  expect(refused).toBe(1);
  await owner.unroute('**/api/servers');
});

test('a failed message load offers a retry in place', async () => {
  let failing = true;
  await owner.route(`**/api/channels/${generalId}/messages`, async (route) => {
    if (failing && route.request().method() === 'GET') {
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL', message: 'Sunucu hatası' } }) });
      return;
    }
    await route.fallback();
  });
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const retry = log(owner).getByRole('button', { name: 'Tekrar dene' });
  await expect(retry).toBeVisible({ timeout: 15_000 });
  await expect(log(owner).getByText('Yüklenemedi')).toBeVisible();
  failing = false;
  await retry.click();
  await expect(log(owner).getByText('Ben varım')).toBeVisible();
  await owner.unroute(`**/api/channels/${generalId}/messages`);
});

test('the voice pre-join card has one way in and fits a phone', async () => {
  await owner.goto(`/app/servers/${serverId}/${voiceId}`);
  const joinButton = owner.getByRole('button', { name: 'Sese katıl' });
  await expect(joinButton).toBeVisible();
  await expect(owner.getByText('Şu an kanalda kimse yok.')).toBeVisible();
  if (shots) await owner.screenshot({ path: join(shots, '74-prejoin.png') });
  await owner.setViewportSize({ width: 390, height: 844 });
  await expect(joinButton).toBeVisible();
  expect(await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  if (shots) await owner.screenshot({ path: join(shots, '74-prejoin-phone.png') });
  await owner.setViewportSize({ width: 1400, height: 850 });
});

test('the rail offers the apps in a dialog', async () => {
  await owner.getByRole('navigation', { name: 'Sunucular' }).getByRole('button', { name: "Sisoda'yı indir" }).click();
  const dialog = owner.getByRole('dialog', { name: "Sisoda'yı indir" });
  await expect(dialog.getByRole('link', { name: 'APK dosyasını indir' })).toHaveAttribute('href', '/desktop/Sisoda.apk');
  await expect(dialog.getByRole('heading', { name: 'Windows' })).toBeVisible();
  if (shots) await owner.screenshot({ path: join(shots, '74-download.png') });
  await owner.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('the wiki is called Wiki and an empty guide offers the owner to set it up', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const channels = owner.getByRole('navigation', { name: 'Kanallar' });
  await expect(channels.getByRole('link', { name: 'Sunucu rehberi' })).toHaveCount(0);
  await owner.goto(`/app/servers/${serverId}/guide`);
  await expect(owner.getByText('Bu sunucunun henüz bir rehberi yok.')).toBeVisible();
  await expect(owner.getByRole('link', { name: 'Rehberi hazırla' })).toBeVisible();
  await guest.goto(`/app/servers/${serverId}/guide`);
  await expect(guest.getByText('Bu sunucunun henüz bir rehberi yok.')).toBeVisible();
  await expect(guest.getByRole('link', { name: 'Rehberi hazırla' })).toHaveCount(0);
});

test('channel settings show the unsaved bar and keep the page until saved or reset', async () => {
  await owner.goto(`/app/servers/${serverId}/channels/${generalId}/settings`);
  const name = owner.getByLabel('Kanal adı');
  const bar = owner.getByRole('region', { name: 'Kaydedilmemiş değişiklikler' });
  await expect(bar).toHaveCount(0);
  await name.fill('genel-sohbet');
  await expect(bar).toContainText('Dikkat, kaydedilmemiş değişikliklerin var!');
  await owner.getByRole('link', { name: 'Kapat' }).click();
  await expect(bar).toContainText('Çıkmadan önce değişiklikleri kaydet ya da sıfırla.');
  await expect(owner).toHaveURL(/\/settings$/);
  if (shots) await owner.screenshot({ path: join(shots, '74-savebar.png') });
  await bar.getByRole('button', { name: 'Sıfırla' }).click();
  await expect(name).toHaveValue('genel');
  await expect(bar).toHaveCount(0);
  await name.fill('genel-sohbet');
  await bar.getByRole('button', { name: 'Değişiklikleri kaydet' }).click();
  await expect(bar).toHaveCount(0);
  await expect(owner.getByRole('status').filter({ hasText: 'Kaydedildi.' })).toBeVisible();
  const { server } = await (await owner.request.get(`/api/servers/${serverId}`)).json();
  expect(server.channels.find((c: { id: string }) => c.id === generalId).name).toBe('genel-sohbet');
});

test('hovering a server in the rail shows its name at once', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await owner.getByRole('navigation', { name: 'Sunucular' }).locator(`a[href="/app/servers/${serverId}"]`).hover();
  await expect(owner.getByText('Cila Odası', { exact: true }).last()).toBeVisible();
  if (shots) await owner.screenshot({ path: join(shots, '74-rail-tip.png') });
});

test('a new forum post shows up on the Unreads page', async () => {
  const before = await (await guest.request.get('/api/unreads')).json();
  if (before.all.length > 0) {
    const cleared = await guest.request.post('/api/unreads/read', {
      data: { channels: before.all.map((c: { channelId: string; lastMessageId: string }) => ({ channelId: c.channelId, messageId: c.lastMessageId })) },
    });
    expect(cleared.status()).toBe(204);
  }
  const res = await owner.request.post(`/api/channels/${forumId}/posts`, { data: { title: 'Vize tarihleri', content: 'Bilen var mı?' } });
  expect(res.ok(), await res.text()).toBe(true);
  const post = (await res.json()).post as { id: string };
  const unreads = await (await guest.request.get('/api/unreads')).json();
  expect(unreads.all.map((c: { channelId: string }) => c.channelId)).toContain(post.id);

  await guest.goto('/app/unreads');
  const block = guest.getByRole('region', { name: /Vize tarihleri/ });
  await expect(block).toContainText('soru-cevap');
  await expect(block.getByText('Bilen var mı?')).toBeVisible();
  await guest.setViewportSize({ width: 390, height: 844 });
  expect(await guest.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  if (shots) await guest.screenshot({ path: join(shots, '74-unreads-forum-phone.png') });
  await guest.setViewportSize({ width: 1400, height: 850 });
});
