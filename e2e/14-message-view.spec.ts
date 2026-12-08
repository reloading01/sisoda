import { readFileSync } from 'node:fs';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Admin owns a fresh server; member joins it. A second server of the admin is the invite target.
test.describe.configure({ mode: 'serial' });

let owner: Page;
let guest: Page;
let serverId = '';
let generalId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  await loginAs(page, user);
  return page;
}

async function send(page: Page, channelId: string, content: string) {
  const res = await page.request.post(`/api/channels/${channelId}/messages`, { data: { content } });
  expect(res.ok()).toBe(true);
  return (await res.json()).message as { id: string };
}

const log = (page: Page) => page.getByRole('log', { name: 'Mesajlar' });
const messageById = (page: Page, id: string) => log(page).locator(`article[data-message-id="${id}"]`);

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Görünüm Odası' } })).json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  const { invite } = await (
    await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })
  ).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
});

test('fenced code is highlighted, labelled, copyable and never parsed as HTML', async () => {
  let alerted = false;
  owner.on('dialog', (dialog) => {
    alerted = true;
    void dialog.dismiss();
  });
  const ts = await send(owner, generalId, '```ts\nconst sayi: number = 42; // yanıt\n```');
  const html = await send(owner, generalId, '```html\n<img src=x onerror=alert(1)>\n```\n<img src=x onerror=alert(2)>');
  await owner.goto(`/app/servers/${serverId}/${generalId}`);

  const block = messageById(owner, ts.id);
  await expect(block.locator('pre code')).toContainText('const sayi: number = 42;');
  await expect(block.getByText('ts', { exact: true })).toBeVisible();
  const keyword = block.locator('pre code span', { hasText: /^const$/ });
  await expect(keyword).toHaveClass(/sis-code-keyword/);
  await expect(block.locator('pre code span', { hasText: '// yanıt' })).toHaveClass(/sis-code-comment/);

  await block.getByRole('button', { name: 'Kopyala', exact: true }).click();
  await expect(block.getByRole('button', { name: 'Kopyalandı' })).toBeVisible();
  expect(await owner.evaluate(() => navigator.clipboard.readText())).toBe('const sayi: number = 42; // yanıt');

  const unsafe = messageById(owner, html.id);
  await expect(unsafe.locator('pre code')).toContainText('<img src=x onerror=alert(1)>');
  await expect(unsafe).toContainText('<img src=x onerror=alert(2)>');
  await expect(unsafe.locator('img[src="x"]')).toHaveCount(0);
  expect(alerted).toBe(false);
});

test('a blank line between paragraphs shows as an empty line, a single newline does not', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const message = await send(owner, generalId, 'Başlık\n\nİlk satır\nAlt satır\n\n1. Bir\n2. İki');
  const body = messageById(owner, message.id);
  await expect(body.locator('li')).toHaveCount(2);
  const [title, lines] = [await body.locator('p').nth(0).boundingBox(), await body.locator('p').nth(1).boundingBox()];
  const [one, two] = [await body.locator('li').nth(0).boundingBox(), await body.locator('li').nth(1).boundingBox()];
  const line = title!.height;
  expect(lines!.y - (title!.y + title!.height)).toBeGreaterThan(line * 0.8);
  // The single newline stays a line break inside the paragraph, not a gap.
  expect(lines!.height).toBeLessThan(line * 2.3);
  expect(one!.y - (lines!.y + lines!.height)).toBeGreaterThan(line * 0.8);
  expect(two!.y - (one!.y + one!.height)).toBeLessThan(line * 0.5);
  // The last message keeps clear of the composer.
  const composer = (await owner.getByRole('textbox').last().boundingBox())!;
  const last = (await body.boundingBox())!;
  expect(composer.y - (last.y + last.height)).toBeGreaterThanOrEqual(20);
});

test('a video attachment plays in Sisoda\'s own Turkish controls', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const file = { name: 'klip.webm', mimeType: 'video/webm', buffer: readFileSync('e2e/fixtures/clip.webm') };
  const uploaded = await owner.request.post(`/api/channels/${generalId}/attachments`, { multipart: { file } });
  expect(uploaded.ok()).toBe(true);
  const res = await owner.request.post(`/api/channels/${generalId}/messages`, { data: { content: '', attachmentIds: [(await uploaded.json()).attachment.id] } });
  const { message } = await res.json();
  const player = messageById(owner, message.id).getByRole('group', { name: 'klip.webm' });
  const video = player.locator('video');
  await expect(video).not.toHaveAttribute('controls');
  await expect(player.getByRole('button', { name: 'Tam ekran' })).toBeVisible();
  await expect(player.getByRole('link', { name: 'İndir' })).toHaveAttribute('download', 'klip.webm');
  await player.getByRole('button', { name: 'Oynat' }).first().click();
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0)).toBe(true);
  await player.hover();
  await player.getByRole('button', { name: 'Duraklat' }).click();
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
  await player.getByRole('button', { name: 'Oynatma hızı' }).click();
  await player.getByRole('menuitemradio', { name: '1.5x' }).click();
  expect(await video.evaluate((v: HTMLVideoElement) => v.playbackRate)).toBe(1.5);
  await player.getByRole('button', { name: 'Sesi kapat' }).click();
  expect(await video.evaluate((v: HTMLVideoElement) => v.muted)).toBe(true);
});

test('a portrait video keeps a usable width, a thin seek bar and the time on one line', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const file = { name: 'dikey.webm', mimeType: 'video/webm', buffer: readFileSync('e2e/fixtures/portrait.webm') };
  const uploaded = await owner.request.post(`/api/channels/${generalId}/attachments`, { multipart: { file } });
  const res = await owner.request.post(`/api/channels/${generalId}/messages`, { data: { content: '', attachmentIds: [(await uploaded.json()).attachment.id] } });
  const { message } = await res.json();
  const player = messageById(owner, message.id).getByRole('group', { name: 'dikey.webm' });
  await expect(player.locator('video')).toHaveJSProperty('readyState', 4, { timeout: 10_000 }).catch(() => {});
  expect((await player.boundingBox())!.width).toBeGreaterThanOrEqual(319);
  const seek = player.getByRole('slider', { name: 'Videoda ilerle' });
  expect((await seek.boundingBox())!.height).toBeLessThanOrEqual(14);
  const time = player.getByText(/^\d+:\d{2} \/ \d+:\d{2}$/);
  expect((await time.boundingBox())!.height).toBeLessThan(24);
  await player.screenshot({ path: 'test-results/portrait-video.png' });
});

test('@everyone shows as a mention when the author may ping everyone, and as text when not', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const pinged = await send(owner, generalId, '@everyone toplanın');
  await expect(messageById(owner, pinged.id).locator('span[class*="bg-accent-soft"]', { hasText: '@everyone' })).toBeVisible();
  const plain = await send(guest, generalId, '@everyone deneme');
  await expect(messageById(owner, plain.id)).toContainText('@everyone deneme');
  await expect(messageById(owner, plain.id).locator('span[class*="bg-accent-soft"]')).toHaveCount(0);
  // Close the guest's group so the next test's guest message starts a new one.
  await send(owner, generalId, 'tamam');
  // The video and @everyone tests add messages; later tests send more within the same minute.
  resetRateLimits();
});

test('compact density drops avatars and puts name and text on one line', async () => {
  // From the guest, so it starts a new group with avatar and name.
  const message = await send(guest, generalId, 'Sıkı düzende bir satır');
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const row = messageById(owner, message.id);
  await expect(row.locator('.size-10')).toBeVisible();

  await owner.evaluate(() => document.documentElement.setAttribute('data-density', 'compact'));
  await expect(row.locator('.size-10')).toBeHidden();
  await expect(row.locator('time').first()).toBeVisible();
  const name = await row.getByText(member.username, { exact: true }).boundingBox();
  const text = await row.getByText('Sıkı düzende bir satır').boundingBox();
  expect(Math.abs(name!.y + name!.height - (text!.y + text!.height))).toBeLessThan(6);

  await owner.setViewportSize({ width: 390, height: 844 });
  await expect(row.getByText('Sıkı düzende bir satır')).toBeVisible();
  await owner.setViewportSize({ width: 1280, height: 720 });
  await owner.evaluate(() => document.documentElement.removeAttribute('data-density'));
});

test('an invite link shows a card; a non-member joins from it and no generic preview is made', async () => {
  const { server: target } = await (await owner.request.post('/api/servers', { data: { name: 'Davetli Oda' } })).json();
  const { invite } = await (
    await owner.request.post(`/api/servers/${target.id}/invites`, { data: { maxUses: null, expiresInMinutes: null } })
  ).json();
  const origin = new URL(owner.url()).origin;
  const message = await send(owner, generalId, `Buraya da gelin: ${origin}/invite/${invite.code}`);

  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  const card = messageById(guest, message.id).getByRole('region', { name: 'Sunucu daveti: Davetli Oda' });
  await expect(card).toContainText(/\d+ çevrimiçi · 1 üye/);
  await card.getByRole('button', { name: 'Katıl' }).click();
  await expect(guest).toHaveURL(new RegExp(`/app/servers/${target.id}`));

  // Leaving takes the "already in" state off the card without a reload.
  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  await expect(card.getByRole('link', { name: 'Sunucuya git' })).toBeVisible();
  expect((await guest.request.post(`/api/servers/${target.id}/leave`)).ok()).toBe(true);
  await expect(card.getByRole('button', { name: 'Katıl' })).toBeVisible();
  await card.getByRole('button', { name: 'Katıl' }).click();
  await expect(guest).toHaveURL(new RegExp(`/app/servers/${target.id}`));

  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const ownerCard = messageById(owner, message.id).getByRole('region', { name: 'Sunucu daveti: Davetli Oda' });
  await expect(ownerCard).toContainText('Katıldın');
  await expect(ownerCard.getByRole('link', { name: 'Sunucuya git' })).toHaveAttribute('href', `/app/servers/${target.id}`);

  // A channel's invite names the channel and leads straight to it.
  const { server: detail } = await (await owner.request.get(`/api/servers/${target.id}`)).json();
  const landing = detail.channels.find((c: { type: string }) => c.type === 'TEXT');
  const { invite: channelInvite } = await (
    await owner.request.post(`/api/servers/${target.id}/invites`, { data: { channelId: landing.id, maxUses: null, expiresInMinutes: null } })
  ).json();
  const channelMessage = await send(owner, generalId, `${origin}/invite/${channelInvite.code}`);
  const channelCard = messageById(owner, channelMessage.id).getByRole('region', { name: 'Sunucu daveti: Davetli Oda' });
  await expect(channelCard).toContainText(`#${landing.name} kanalına davet`);
  await expect(channelCard.getByRole('link', { name: 'Kanala git' })).toHaveAttribute('href', `/app/servers/${target.id}/${landing.id}`);

  await owner.waitForTimeout(3000);
  const { messages } = await (await owner.request.get(`/api/channels/${generalId}/messages`)).json();
  expect(messages.find((m: { id: string }) => m.id === message.id).embeds).toEqual([]);

  const legacy = await send(owner, generalId, `${origin}/davet/${invite.code}`);
  await expect(messageById(owner, legacy.id).getByRole('region', { name: 'Sunucu daveti: Davetli Oda' })).toContainText('Katıldın');

  const broken = await send(owner, generalId, `${origin}/invite/yokboyledavet`);
  await expect(messageById(owner, broken.id).getByRole('region', { name: 'Sunucu daveti' })).toContainText(
    'Davet geçersiz veya süresi dolmuş.',
  );
});

test('saving a message from the toolbar toggles and is remembered', async () => {
  const message = await send(guest, generalId, 'Bunu sonra okuyacağım');
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const row = messageById(owner, message.id);
  await row.hover();
  const toolbar = row.getByRole('toolbar');
  await toolbar.getByRole('button', { name: 'Kaydet', exact: true }).click();
  await expect(toolbar.getByRole('button', { name: 'Kaydetmeyi kaldır' })).toBeVisible();
  const { messageIds } = await (await owner.request.get('/api/saved/ids')).json();
  expect(messageIds).toContain(message.id);

  await owner.reload();
  await messageById(owner, message.id).hover();
  await messageById(owner, message.id).getByRole('button', { name: 'Diğer' }).click();
  await owner.getByRole('menuitem', { name: 'Kaydetmeyi kaldır' }).click();
  await messageById(owner, message.id).hover();
  await expect(messageById(owner, message.id).getByRole('toolbar').getByRole('button', { name: 'Kaydet', exact: true })).toBeVisible();
  const after = await (await owner.request.get('/api/saved/ids')).json();
  expect(after.messageIds).not.toContain(message.id);
});

test("clicking the author's name in chat opens their profile card", async () => {
  // Someone else posts first, so the guest's message starts a new group with the name shown.
  await send(owner, generalId, 'araya giren mesaj');
  const message = await send(guest, generalId, 'profil kartı denemesi');
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const row = messageById(owner, message.id);
  await row.getByRole('button', { name: member.username, exact: true }).click();
  const card = owner.getByRole('dialog', { name: member.username });
  await expect(card).toBeVisible();
  await owner.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
});

test('right-clicking a channel opens its menu', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await owner
    .getByRole('navigation', { name: 'Kanallar' })
    .getByRole('link', { name: 'genel', exact: true })
    .click({ button: 'right' });
  const menu = owner.getByRole('menu', { name: 'Kanal menüsü' });
  for (const item of ['Bildirim ayarları', 'Bağlantıyı kopyala', 'Kanalı düzenle', 'Kanalı sil', 'Kanal kimliğini kopyala']) {
    await expect(menu.getByRole('menuitem', { name: item })).toBeVisible();
  }
  await owner.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
});

test('on a phone the channel drawer fits the screen', async () => {
  await owner.setViewportSize({ width: 375, height: 812 });
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await owner.getByRole('button', { name: 'Menüyü aç' }).click();
  const column = owner.getByRole('navigation', { name: 'Kanallar' });
  await expect(column).toBeVisible();
  // The drawer is at most 85% of the screen; the channel column must not spill past it.
  // The drawer slides in; measure once its left edge has settled at the screen edge.
  const edges = () =>
    column.evaluate((nav) => {
      const drawer = nav.closest('aside')!.parentElement!.parentElement!.getBoundingClientRect();
      return { left: drawer.left, aside: nav.closest('aside')!.getBoundingClientRect().right, drawer: drawer.right };
    });
  await expect.poll(async () => (await edges()).left).toBe(0);
  const { aside, drawer } = await edges();
  expect(aside).toBeLessThanOrEqual(drawer + 1);
  await owner.setViewportSize({ width: 1280, height: 720 });
});

test.afterAll(async () => {
  await owner.request.delete(`/api/servers/${serverId}`);
});
