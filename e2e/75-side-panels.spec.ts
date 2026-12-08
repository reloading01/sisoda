import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Search, the inbox, threads, pins and forum posts open in one right-hand panel beside the channel
// (a full-screen sheet with Back on phones); DMs show the other person's profile there.
test.describe.configure({ mode: 'serial' });

const shots = process.env.E2E_SHOTS;

let owner: Page;
let guest: Page;
let serverId = '';
let generalId = '';
let forumId = '';
let threadId = '';
let postId = '';
let ownerId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }, phone = false) {
  const context = await browser.newContext(
    phone ? { viewport: { width: 390, height: 844 }, hasTouch: true } : { viewport: { width: 1400, height: 850 } },
  );
  const page = await context.newPage();
  await loginAs(page, user);
  return page;
}

async function send(page: Page, channelId: string, content: string) {
  const res = await page.request.post(`/api/channels/${channelId}/messages`, { data: { content } });
  expect(res.ok(), `${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()).message as { id: string };
}

const appearance = (theme: 'dark' | 'light') => ({ theme, roleColors: true, clock: null, contrast: 0, highContrast: false, keybinds: {}, linkPreviews: true });

// Desktop and phone pictures in both themes, for a look by eye.
async function shotBoth(page: Page, name: string) {
  if (!shots) return;
  for (const theme of ['dark', 'light'] as const) {
    await page.request.patch('/api/users/me/preferences', { data: { appearance: appearance(theme) } });
    await expect(page.locator('html')).toHaveAttribute('data-scheme', theme);
    await page.screenshot({ path: join(shots, `73-${name}-${theme}.png`) });
  }
  await page.request.patch('/api/users/me/preferences', { data: { appearance: appearance('dark') } });
}

const panel = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const channelLog = (page: Page) => page.getByRole('main').getByRole('log', { name: 'Mesajlar' }).first();

test.beforeEach(() => resetRateLimits());

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  ownerId = (await (await owner.request.get('/api/users/me')).json()).user.id;
  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Panel Odası' } })).json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  const { invite } = await (await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
  const forum = await owner.request.post(`/api/servers/${serverId}/channels`, { data: { name: 'soru-cevap', type: 'FORUM', categoryId: null } });
  forumId = (await forum.json()).channel.id;
  const post = await guest.request.post(`/api/channels/${forumId}/posts`, { data: { title: 'Sınav takvimi', content: 'Vizeler hangi hafta?' } });
  expect(post.status(), await post.text()).toBe(201);
  postId = (await post.json()).post.id;
  const starter = await send(owner, generalId, 'Cuma akşamı oyun gecesi yapalım mı?');
  const { thread } = await (
    await owner.request.post(`/api/channels/${generalId}/messages/${starter.id}/threads`, { data: { name: 'Oyun gecesi planı' } })
  ).json();
  threadId = thread.id;
  await send(guest, threadId, 'Among Us mu, CS mi?');
  for (let i = 1; i <= 3; i++) await send(guest, generalId, `panel arama ${i}`);
  // A DM needs friends.
  await owner.request.post('/api/relationships', { data: { username: member.username } });
  await guest.request.put(`/api/relationships/${ownerId}/accept`);
});

test('search results open in the side panel beside the channel and stay while jumping', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const box = owner.getByRole('searchbox', { name: 'Mesajlarda ara' });
  await box.fill('panel arama');
  await box.press('Enter');
  const results = panel(owner, 'Arama sonuçları');
  await expect(results.getByRole('region', { name: '#genel' }).getByRole('listitem')).toHaveCount(3);
  // The channel stays in view next to the results, which run the full height on the right.
  await expect(channelLog(owner)).toBeVisible();
  const resultsBox = (await results.boundingBox())!;
  const logBox = (await channelLog(owner).boundingBox())!;
  expect(resultsBox.x).toBeGreaterThanOrEqual(logBox.x + logBox.width - 1);
  expect(resultsBox.height).toBeGreaterThan(600);
  await expect(owner.getByRole('complementary', { name: 'Üyeler' })).toHaveCount(0);
  await shotBoth(owner, 'search-desktop');

  await results.getByRole('button', { name: /panel arama 1/ }).click();
  await expect(channelLog(owner).getByRole('article').filter({ hasText: 'panel arama 1' })).toBeFocused();
  await expect(results).toBeVisible();

  // A quick filter chip starts "from:" in the box.
  await results.getByRole('button', { name: 'Kimden' }).click();
  await expect(box).toHaveValue('panel arama from:');
  await expect(box).toBeFocused();
  await box.press('Escape');
  await box.press('Escape');
  await expect(results).toHaveCount(0);
  await expect(owner.getByRole('complementary', { name: 'Üyeler' })).toBeVisible();
});

test('the inbox opens in the side panel with every tab in sight', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await owner.getByRole('button', { name: /^Gelen kutusu/ }).click();
  const inbox = panel(owner, 'Gelen kutusu');
  await expect(inbox).toBeVisible();
  const box = (await inbox.boundingBox())!;
  for (const tab of await inbox.getByRole('tab').all()) {
    const tabBox = (await tab.boundingBox())!;
    expect(tabBox.x).toBeGreaterThanOrEqual(box.x);
    expect(tabBox.x + tabBox.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
  }
  await expect(inbox.getByRole('tab')).toHaveCount(7);
  // Saved messages open the same panel on their tab; the member list button brings the list back.
  await owner.getByRole('button', { name: 'Kaydedilenler' }).click();
  await expect(inbox.getByRole('tab', { name: 'Kaydedilenler' })).toHaveAttribute('aria-selected', 'true');
  await owner.getByRole('button', { name: 'Üye listesi' }).click();
  await expect(inbox).toHaveCount(0);
  await expect(owner.getByRole('complementary', { name: 'Üyeler' })).toBeVisible();
});

test('a thread opens beside its channel, updates live, expands and closes back to the channel', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await owner.getByRole('button', { name: 'Konular' }).click();
  const list = panel(owner, 'Konular');
  await list.getByRole('link', { name: /Oyun gecesi planı/ }).click();
  await expect(owner).toHaveURL(new RegExp(`/${generalId}/threads/${threadId}$`));
  const thread = panel(owner, 'Oyun gecesi planı');
  await expect(thread.getByRole('log').getByText('Among Us mu, CS mi?')).toBeVisible();
  await expect(channelLog(owner).getByText('Cuma akşamı oyun gecesi yapalım mı?')).toBeVisible();
  // The starter message keeps its author's role color like the rest of the thread.
  await expect(thread.getByRole('figure', { name: 'Konunun başladığı mesaj' })).toBeVisible();
  await expect(thread.getByRole('textbox', { name: 'Mesaj' })).toBeFocused();

  await send(guest, threadId, 'Önce Among Us, sonra bakarız.');
  await expect(thread.getByRole('log').getByText('Önce Among Us, sonra bakarız.')).toBeVisible();
  await thread.getByRole('textbox', { name: 'Mesaj' }).fill('Bence de');
  await owner.keyboard.press('Enter');
  await guest.goto(`/app/servers/${serverId}/${generalId}/threads/${threadId}`);
  await expect(panel(guest, 'Oyun gecesi planı').getByRole('log').getByText('Bence de')).toBeVisible();
  await shotBoth(owner, 'thread-desktop');

  // Back returns to the thread list it was picked from.
  await thread.getByRole('button', { name: 'Geri' }).click();
  await expect(list).toBeVisible();
  await expect(owner).toHaveURL(new RegExp(`/${generalId}$`));
  await list.getByRole('link', { name: /Oyun gecesi planı/ }).click();

  await thread.getByRole('button', { name: 'Tam görünümde aç' }).click();
  // Hidden logs are not counted: only the thread's is left.
  await expect(owner.getByRole('main').getByRole('log')).toHaveCount(1);
  await thread.getByRole('button', { name: 'Yan panelde göster' }).click();
  await expect(owner.getByRole('main').getByRole('log')).toHaveCount(2);

  await thread.getByRole('button', { name: 'Paneli kapat' }).click();
  await expect(owner).toHaveURL(new RegExp(`/${generalId}$`));
  await expect(thread).toHaveCount(0);
  await expect(owner.getByRole('button', { name: 'Konular' })).toBeFocused();
});

test('a forum post opens beside the forum list, its post on top', async () => {
  await owner.goto(`/app/servers/${serverId}/${forumId}`);
  await owner.getByRole('main').getByRole('link', { name: /Sınav takvimi/ }).click();
  await expect(owner).toHaveURL(new RegExp(`/${forumId}/threads/${postId}$`));
  const post = panel(owner, 'Sınav takvimi');
  await expect(post.getByRole('log').getByRole('heading', { name: 'Sınav takvimi', level: 2 })).toBeVisible();
  await expect(owner.getByRole('main').getByRole('link', { name: /Sınav takvimi/ })).toBeVisible();
  const heading = (await post.getByRole('log').getByRole('heading', { name: 'Sınav takvimi' }).boundingBox())!;
  const panelBox = (await post.boundingBox())!;
  expect(heading.y - panelBox.y).toBeLessThan(200);
  await shotBoth(owner, 'forum-post-desktop');
  await owner.keyboard.press('Escape');
  await expect(owner).toHaveURL(new RegExp(`/${forumId}$`));
});

test('the side panel can be resized from the keyboard and keeps its width', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}/threads/${threadId}`);
  const thread = panel(owner, 'Oyun gecesi planı');
  const before = (await thread.boundingBox())!.width;
  const handle = owner.getByRole('separator', { name: 'Panel genişliği' });
  await handle.focus();
  for (let i = 0; i < 4; i++) await handle.press('ArrowLeft');
  await expect.poll(async () => (await thread.boundingBox())!.width).toBeGreaterThan(before + 50);
  const wider = (await thread.boundingBox())!.width;
  await owner.reload();
  await expect.poll(async () => Math.round((await panel(owner, 'Oyun gecesi planı').boundingBox())!.width)).toBe(Math.round(wider));
  await handle.focus();
  for (let i = 0; i < 4; i++) await handle.press('ArrowRight');
});

test('a direct message shows the other person’s profile on the right', async () => {
  const { channel } = await (await owner.request.post('/api/dms', { data: { userIds: [(await (await guest.request.get('/api/users/me')).json()).user.id] } })).json();
  await owner.goto(`/app/dm/${channel.id}`);
  const profile = owner.getByRole('complementary', { name: 'uye profili' });
  await expect(profile).toBeVisible();
  await expect(profile).toContainText('Panel Odası');
  await expect(profile.getByLabel('Not (sadece sana görünür)')).toBeVisible();
  await shotBoth(owner, 'dm-profile-desktop');
  await owner.getByRole('button', { name: 'Kullanıcı profilini göster' }).click();
  await expect(profile).toHaveCount(0);
  await owner.getByRole('button', { name: 'Kullanıcı profilini göster' }).click();
  await expect(profile).toBeVisible();
});

test('on a phone the header keeps the full name and two buttons; the rest is in the info sheet', async ({ browser }) => {
  const phone = await signedIn(browser, admin, true);
  await phone.goto(`/app/servers/${serverId}/${generalId}`);
  const header = phone.getByRole('main').locator('header').first();
  const name = header.getByRole('heading', { level: 1 }).getByRole('button', { name: 'genel' });
  await expect(name).toBeVisible();
  // Menu, members and search; nothing else squeezes the name.
  await expect(header.getByRole('button').filter({ visible: true })).toHaveCount(4);
  await shotBoth(phone, 'header-phone');

  await name.click();
  const info = panel(phone, 'Ayrıntılar');
  await expect(info).toBeVisible();
  const box = (await info.boundingBox())!;
  expect(box.x).toBe(0);
  expect(box.width).toBe(390);
  await shotBoth(phone, 'info-phone');

  await info.getByRole('button', { name: 'Konular' }).click();
  const list = panel(phone, 'Konular');
  await expect(list).toBeVisible();
  await list.getByRole('button', { name: 'Geri' }).click();
  await expect(info).toBeVisible();
  await info.getByRole('button', { name: 'Sabitlenen mesajlar' }).click();
  await expect(panel(phone, 'Sabitlenen mesajlar')).toBeVisible();
  await panel(phone, 'Sabitlenen mesajlar').getByRole('button', { name: 'Geri' }).click();
  await info.getByRole('button', { name: 'Geri' }).click();
  await expect(info).toHaveCount(0);
  expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // Search fills the screen; a thread result opens over it and Back returns to the results.
  await phone.getByRole('button', { name: 'Mesajlarda ara' }).click();
  const results = panel(phone, 'Arama sonuçları');
  await results.getByRole('searchbox', { name: 'Mesajlarda ara' }).fill('Among');
  await results.getByRole('searchbox', { name: 'Mesajlarda ara' }).press('Enter');
  await shotBoth(phone, 'search-phone');
  await results.getByRole('button', { name: /Among Us mu/ }).click();
  const thread = panel(phone, 'Oyun gecesi planı');
  await expect(thread.getByRole('log').getByText('Among Us mu, CS mi?')).toBeVisible();
  expect((await thread.boundingBox())!.width).toBe(390);
  await shotBoth(phone, 'thread-phone');
  await thread.getByRole('button', { name: 'Geri' }).click();
  await expect(results).toBeVisible();
  await expect(phone).toHaveURL(new RegExp(`/${generalId}$`));
  await results.getByRole('button', { name: 'Geri' }).click();
  await expect(results).toHaveCount(0);

  // A thread link opens straight into the sheet; Back goes to its channel.
  await phone.goto(`/app/servers/${serverId}/${generalId}/threads/${threadId}`);
  await panel(phone, 'Oyun gecesi planı').getByRole('button', { name: 'Geri' }).click();
  await expect(phone).toHaveURL(new RegExp(`/${generalId}$`));
  await phone.context().close();
});

test('on a phone a DM name opens the profile with pins and the inbox', async ({ browser }) => {
  const phone = await signedIn(browser, admin, true);
  const { channel } = await (await phone.request.post('/api/dms', { data: { userIds: [(await (await guest.request.get('/api/users/me')).json()).user.id] } })).json();
  await phone.goto(`/app/dm/${channel.id}`);
  await phone.getByRole('heading', { level: 1 }).getByRole('button', { name: 'uye' }).click();
  const info = panel(phone, 'Ayrıntılar');
  await expect(info).toContainText('Panel Odası');
  await expect(info.getByRole('button', { name: 'Sabitlenen mesajlar' })).toBeVisible();
  await shotBoth(phone, 'dm-info-phone');
  await info.getByRole('button', { name: 'Gelen kutusu' }).click();
  await expect(panel(phone, 'Gelen kutusu')).toBeVisible();
  await phone.context().close();
});
