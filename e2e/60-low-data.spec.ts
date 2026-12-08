import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Zayıf bağlantı modu is automatic: a browser that reports a slow connection or data saver holds images back
// until clicked and keeps animations still. The admin's browser reports one; the member's does not.
test.describe.configure({ mode: 'serial' });

const shots = process.env.E2E_SHOTS;
const gif = readFileSync(join(process.cwd(), 'e2e/fixtures/animated.gif'));

let owner: Page;
let guest: Page;
let serverId = '';
let generalId = '';
let imageUrl = '';

async function signedIn(browser: Browser, user: { email: string; password: string }, { width = 1400, slow = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 850 } });
  if (slow) {
    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'connection', { value: Object.assign(new EventTarget(), { saveData: false, effectiveType: '3g' }) });
    });
  }
  const page = await context.newPage();
  await loginAs(page, user);
  return page;
}

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin, { slow: true });
  guest = await signedIn(browser, member);
  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Zayıf Bağlantı' } })).json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  const { invite } = await (await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
  const upload = await owner.request.post(`/api/channels/${generalId}/attachments`, {
    multipart: { file: { name: 'kedi.gif', mimeType: 'image/gif', buffer: gif } },
  });
  expect(upload.ok(), await upload.text()).toBe(true);
  const { attachment } = await upload.json();
  imageUrl = attachment.url;
  const sent = await owner.request.post(`/api/channels/${generalId}/messages`, { data: { content: 'bak bu kedi', attachmentIds: [attachment.id] } });
  expect(sent.ok()).toBe(true);
});

test('the setting is gone and the note follows the connection', async () => {
  await owner.goto('/app/settings/media');
  await expect(owner.getByRole('group', { name: 'Zayıf bağlantı modu' })).toHaveCount(0);
  await expect(owner.getByText('Bağlantın yavaş göründüğü için')).toBeVisible();
  await guest.goto('/app/settings/media');
  await expect(guest.getByText('Bağlantın yavaşsa ya da veri tasarrufu açıksa')).toBeVisible();
  // Accounts that stored the old mode keep working: the field is ignored.
  const stored = await owner.request.patch('/api/users/me/preferences', { data: { appearance: { lowData: 'on' } } });
  expect(stored.ok()).toBe(true);
  expect((await (await owner.request.get('/api/users/me')).json()).user.preferences.appearance.lowData).toBeUndefined();
});

test('an image waits for a click while the mode is on; others see it as usual', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const load = owner.getByRole('button', { name: /^Resmi yükle: kedi\.gif/ });
  await expect(load).toBeVisible();
  await expect(owner.locator(`img[src="${imageUrl}"]`)).toHaveCount(0);
  if (shots) await owner.screenshot({ path: join(shots, 'low-data-image.png') });
  await load.click();
  await expect(owner.locator(`img[src="${imageUrl}"]`)).toHaveCount(1);
  await expect(owner.getByRole('button', { name: 'kedi.gif görselini büyüt' })).toBeVisible();

  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  await expect(guest.locator(`img[src="${imageUrl}"]`)).toHaveCount(1);
  await expect(guest.getByRole('button', { name: /^Resmi yükle/ })).toHaveCount(0);
});

test('the settings fit a phone screen', async ({ browser }) => {
  const phone = await signedIn(browser, admin, { width: 390, slow: true });
  await phone.setViewportSize({ width: 390, height: 844 });
  await phone.goto('/app/settings/media');
  await expect(phone.getByText('Bağlantın yavaş göründüğü için')).toBeVisible();
  expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  if (shots) await phone.screenshot({ path: join(shots, 'low-data-settings-phone.png'), fullPage: true });
  await phone.context().close();
});
