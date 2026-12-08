import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Following a thread without writing in it: its messages count as unread, it shows under its
// channel and in the inbox's "Takip edilenler" tab. The admin writes, the member follows.
test.describe.configure({ mode: 'serial' });

const shots = process.env.E2E_SHOTS;

let owner: Page;
let guest: Page;
let serverId = '';
let generalId = '';
let threadId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 850 } })).newPage();
  await loginAs(page, user);
  return page;
}

async function send(page: Page, channelId: string, content: string) {
  const res = await page.request.post(`/api/channels/${channelId}/messages`, { data: { content } });
  expect(res.ok(), `${res.status()} ${await res.text()}`).toBe(true);
}

const unreadOf = async (page: Page, channelId: string) =>
  ((await (await page.request.get('/api/unread')).json()).channels as { channelId: string; lastMessageId: string | null; lastReadMessageId: string | null }[]).find(
    (c) => c.channelId === channelId,
  );

const followed = async (page: Page) => ((await (await page.request.get('/api/threads/joined')).json()).threads as { id: string; parentName: string }[]);

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Takip Odası' } })).json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  const { invite } = await (await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
  const { thread } = await (await owner.request.post(`/api/channels/${generalId}/threads`, { data: { name: 'Hafta sonu planı' } })).json();
  threadId = thread.id;
  await send(owner, threadId, 'ilk fikirler burada');
});

test('an unfollowed thread does not count; following it from its header makes it count', async () => {
  expect(await unreadOf(guest, threadId)).toBeUndefined();
  await guest.goto(`/app/servers/${serverId}/${generalId}/threads/${threadId}`);
  await guest.getByRole('button', { name: 'Takip et' }).click();
  await expect(guest.getByRole('button', { name: 'Takibi bırak' })).toBeVisible();
  expect((await followed(guest)).find((t) => t.id === threadId)).toMatchObject({ parentName: 'genel' });
  // The creator follows from the start.
  expect((await followed(owner)).map((t) => t.id)).toContain(threadId);

  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  const sidebar = guest.getByRole('navigation', { name: 'Kanallar' });
  await expect(sidebar.getByRole('list', { name: 'genel kanalında takip ettiğin konular' }).getByRole('link', { name: 'Hafta sonu planı' })).toBeVisible();
  await send(owner, threadId, 'cumartesi uyar mı?');
  await expect.poll(async () => {
    const state = await unreadOf(guest, threadId);
    return !!state?.lastMessageId && state.lastMessageId > (state.lastReadMessageId ?? '');
  }).toBe(true);
});

test('the inbox lists followed threads with a live unread dot, and unfollows from there', async () => {
  await guest.goto(`/app/servers/${serverId}/${generalId}/threads/${threadId}`);
  await expect(guest.getByText('cumartesi uyar mı?')).toBeVisible();
  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  await guest.getByRole('button', { name: /^Gelen kutusu/ }).click();
  const inbox = guest.getByRole('region', { name: 'Gelen kutusu' });
  await inbox.getByRole('tab', { name: 'Takip edilenler' }).click();
  const row = inbox.getByRole('listitem').filter({ hasText: 'Hafta sonu planı' });
  await expect(row).toContainText('Takip Odası · #genel');
  await expect(row.getByRole('img', { name: 'Okunmamış' })).toHaveCount(0);

  await send(owner, threadId, 'pazar da olur');
  await expect(row.getByRole('img', { name: 'Okunmamış' })).toBeVisible();
  if (shots) await guest.screenshot({ path: join(shots, 'following-tab.png') });

  await row.getByRole('button', { name: 'Hafta sonu planı' }).click();
  await expect(guest).toHaveURL(new RegExp(`/threads/${threadId}`));
  await expect(guest.getByText('pazar da olur')).toBeVisible();

  await guest.getByRole('button', { name: /^Gelen kutusu/ }).click();
  await inbox.getByRole('tab', { name: 'Takip edilenler' }).click();
  await row.getByRole('button', { name: 'Takibi bırak' }).click();
  // Earlier spec files leave the member following other threads, so the list need not be empty.
  await expect(row).toHaveCount(0);
  expect((await followed(guest)).map((t) => t.id)).not.toContain(threadId);
  await send(owner, threadId, 'artık sayılmaz');
  await expect.poll(async () => unreadOf(guest, threadId)).toBeUndefined();
});

test('the following tab fits a phone screen', async ({ browser }) => {
  expect((await guest.request.put(`/api/threads/${threadId}/members/@me`)).status()).toBe(204);
  const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await loginAs(phone, member);
  await phone.goto(`/app/servers/${serverId}/${generalId}`);
  // On a phone the inbox sits in the channel's info sheet, opened from its name.
  await phone.getByRole('heading', { level: 1 }).getByRole('button', { name: 'genel' }).click();
  await phone.getByRole('region', { name: 'Ayrıntılar' }).getByRole('button', { name: 'Gelen kutusu' }).click();
  const inbox = phone.getByRole('region', { name: 'Gelen kutusu' });
  await inbox.getByRole('tab', { name: 'Takip edilenler' }).click();
  await expect(inbox.getByRole('listitem').filter({ hasText: 'Hafta sonu planı' })).toBeVisible();
  expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  if (shots) await phone.screenshot({ path: join(shots, 'following-tab-phone.png') });
  await phone.context().close();
});
