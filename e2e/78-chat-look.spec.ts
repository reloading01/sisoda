import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { admin, loginAs, resetRateLimits } from './helpers';

// Görünüm, erişilebilirlik and metin ve görseller settings that change how messages are shown.
test.describe.configure({ mode: 'serial' });

const gif = readFileSync(join(process.cwd(), 'e2e/fixtures/animated.gif'));
const defaults = {
  messageSpacing: 'normal',
  spoilers: 'click',
  showAltText: false,
  showReactions: true,
  showTyping: true,
  emoticons: false,
  highlightMentions: true,
  bigEmoji: true,
};

let page: Page;
let serverId = '';
let generalId = '';
const ids: Record<string, string> = {};

const article = (id: string) => page.locator(`article[data-message-id="${id}"]`);
const setting = (name: string) => page.getByRole('switch', { name });

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
  await loginAs(page, admin);
  await page.request.patch('/api/users/me/preferences', { data: { appearance: defaults } });
  const { server } = await (await page.request.post('/api/servers', { data: { name: 'Görünüm Ayarları' } })).json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  const send = async (key: string, data: object) => {
    const response = await page.request.post(`/api/channels/${generalId}/messages`, { data });
    expect(response.ok(), await response.text()).toBe(true);
    ids[key] = (await response.json()).message.id;
  };
  await send('text', { content: 'selam :) ||gizli metin||' });
  await send('emoji', { content: '😀😀' });
  const upload = await page.request.post(`/api/channels/${generalId}/attachments`, {
    multipart: { file: { name: 'kedi.gif', mimeType: 'image/gif', buffer: gif } },
  });
  const { attachment } = await upload.json();
  expect((await page.request.patch(`/api/channels/${generalId}/attachments/${attachment.id}`, { data: { description: 'mavi bir kedi' } })).ok()).toBe(true);
  await send('image', { content: 'resim', attachmentIds: [attachment.id] });
  expect((await page.request.put(`/api/channels/${generalId}/messages/${ids.text}/reactions/${encodeURIComponent('👍')}`)).ok()).toBe(true);
});

test.afterAll(async () => {
  await page.request.patch('/api/users/me/preferences', { data: { appearance: defaults } });
});

test('by default messages show as typed', async () => {
  await page.goto(`/app/servers/${serverId}/${generalId}`);
  await expect(article(ids.text)).toContainText('selam :)');
  await expect(article(ids.text).getByRole('button', { name: 'Spoiler' })).toBeVisible();
  await expect(article(ids.text).locator('[data-reaction]')).toBeVisible();
  await expect(article(ids.image).getByText('mavi bir kedi')).toBeHidden();
  await expect(page.locator('html')).toHaveAttribute('data-spacing', 'normal');
});

test('the settings pages change how messages show, and the account keeps them', async () => {
  await page.goto('/app/settings/media');
  await page.getByRole('radio', { name: 'Her zaman göster' }).check();
  await setting('Yazı ifadelerini emojiye çevir').check();
  await setting('Tepkileri göster').uncheck();
  await page.goto('/app/settings/accessibility');
  await setting('Resim açıklamalarını göster').check();
  await page.goto('/app/settings/appearance');
  await page.getByRole('radio', { name: 'Geniş' }).check();
  await setting('Yalnızca emojiden oluşan mesajları büyüt').uncheck();
  await expect.poll(async () => (await (await page.request.get('/api/users/me')).json()).user.preferences.appearance).toMatchObject({
    messageSpacing: 'wide',
    spoilers: 'always',
    showAltText: true,
    showReactions: false,
    emoticons: true,
    bigEmoji: false,
  });

  await page.goto(`/app/servers/${serverId}/${generalId}`);
  await expect(page.locator('html')).toHaveAttribute('data-spacing', 'wide');
  await expect(article(ids.text)).toContainText('selam 🙂');
  await expect(article(ids.text)).toContainText('gizli metin');
  await expect(article(ids.text).getByRole('button', { name: 'Spoiler' })).toHaveCount(0);
  await expect(article(ids.text).locator('[data-reaction]')).toHaveCount(0);
  await expect(article(ids.image).getByText('mavi bir kedi')).toBeVisible();
  const size = await article(ids.emoji).locator('p').first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(size).toBeLessThan(30);
});

test('the settings fit a phone screen', async ({ browser }) => {
  const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await loginAs(phone, admin);
  for (const path of ['appearance', 'accessibility', 'media']) {
    await phone.goto(`/app/settings/${path}`);
    await expect(phone.getByRole('heading', { level: 1 }).or(phone.getByRole('heading').first())).toBeVisible();
    expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  await phone.context().close();
});
