import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

test.describe.configure({ mode: 'serial' });

let host: Page;
let guest: Page;
let serverId = '';
let voiceId = '';
let guestId = '';

// Stands in for YouTube's embed: answers the postMessage API, runs a clock and keeps the commands it got.
const playerMock = `<!doctype html><body style="margin:0;background:#123"><script>
window.loadId = Math.random();
window.commands = [];
var time = 0, playing = false, last = Date.now();
function tick() { var now = Date.now(); if (playing) time += (now - last) / 1000; last = now; }
addEventListener('message', function (e) {
  var m = JSON.parse(e.data);
  if (m.event === 'listening') {
    parent.postMessage(JSON.stringify({ event: 'onReady' }), '*');
    setInterval(function () {
      tick();
      parent.postMessage(JSON.stringify({ event: 'infoDelivery', info: { currentTime: time, duration: 600, playerState: playing ? 1 : 2 } }), '*');
    }, 250);
  }
  if (m.event === 'command') {
    tick();
    window.commands.push(m);
    if (m.func === 'playVideo') playing = true;
    if (m.func === 'pauseVideo') playing = false;
    if (m.func === 'seekTo') time = m.args[0];
  }
});
</script></body>`;

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const context = await browser.newContext();
  await context.route('https://www.youtube-nocookie.com/**', (route) => route.fulfill({ body: playerMock, contentType: 'text/html' }));
  const page = await context.newPage();
  await loginAs(page, user);
  return page;
}

const panel = (page: Page) => page.getByRole('region', { name: 'Ses bağlantısı' });
const channels = (page: Page) => page.getByRole('navigation', { name: 'Kanallar' });

async function joinVoice(page: Page) {
  await page.goto(`/app/servers/${serverId}/${voiceId}`);
  await page.getByRole('button', { name: 'Katıl' }).click();
  await expect(panel(page).getByRole('status')).toHaveText('Ses bağlantısı kuruldu', { timeout: 20_000 });
}

const player = (page: Page) => {
  const frame = page.frames().find((f) => f.url().startsWith('https://www.youtube-nocookie.com/embed/'));
  if (!frame) throw new Error('No watch together player on the page');
  return frame;
};
const loadId = (page: Page) => player(page).evaluate(() => (window as unknown as { loadId: number }).loadId);
const commands = (page: Page) => player(page).evaluate(() => (window as unknown as { commands: { func: string; args: unknown[] }[] }).commands);
const playingNow = async () => (await (await host.request.get(`/api/voice/${voiceId}/activity`)).json()).activity.playing as boolean;

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  host = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  const { server } = await (await host.request.post('/api/servers', { data: { name: 'Kişi ve Video' } })).json();
  serverId = server.id;
  voiceId = server.channels.find((c: { type: string }) => c.type === 'VOICE').id;
  expect((await host.request.post(`/api/servers/${serverId}/channels`, { data: { name: 'Oda 2', type: 'VOICE', categoryId: null } })).ok()).toBe(true);
  const { invite } = await (await host.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
  guestId = (await (await guest.request.get('/api/users/me')).json()).user.id;
  await joinVoice(host);
  await joinVoice(guest);
});

test.afterAll(async () => {
  await host.request.delete(`/api/servers/${serverId}`);
  await host.context().close();
  await guest.context().close();
});

test('a person in the room has their menu on the channel list row and the stage tile', async () => {
  const row = channels(host).getByRole('list', { name: 'Katılımcılar' }).getByRole('listitem').filter({ hasText: member.username });
  await row.hover();
  await row.getByRole('button', { name: 'Kişi menüsü' }).click();
  const menu = host.getByRole('menu', { name: 'Kişi menüsü' });
  await expect(menu.getByRole('slider', { name: 'Ses seviyesi' })).toBeVisible();
  await expect(menu.getByRole('menuitemcheckbox', { name: 'Benim için sustur' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Başka kanala taşı' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Bağlantısını kes' })).toBeVisible();
  await menu.getByRole('menuitemcheckbox', { name: 'Sunucuda sustur' }).click();
  await expect(row.getByRole('img', { name: 'Sunucuda susturuldu' })).toBeVisible();

  // The same menu opens with a right click on the row, and from the button on the person's tile.
  await row.click({ button: 'right' });
  await host.getByRole('menu', { name: 'Kişi menüsü' }).getByRole('menuitemcheckbox', { name: 'Sunucuda sustur' }).click();
  await expect(row.getByRole('img', { name: 'Sunucuda susturuldu' })).toHaveCount(0);

  const tile = host.getByRole('region', { name: 'Katılımcılar' }).getByRole('listitem', { name: member.username });
  await tile.hover();
  await tile.getByRole('button', { name: 'Kişi menüsü' }).click();
  await host.getByRole('menu', { name: 'Kişi menüsü' }).getByRole('menuitemcheckbox', { name: 'Benim için sustur' }).click();
  expect(await host.evaluate(() => JSON.parse(localStorage.getItem('sisoda-voice-local-mutes') ?? '[]'))).toContain(guestId);
  // A toggle keeps the menu open, so close it before opening it again from the tile.
  await host.keyboard.press('Escape');
  await expect(host.getByRole('menu', { name: 'Kişi menüsü' })).toHaveCount(0);
  await tile.hover();
  await tile.getByRole('button', { name: 'Kişi menüsü' }).click();
  await host.getByRole('menu', { name: 'Kişi menüsü' }).getByRole('menuitemcheckbox', { name: 'Benim için sustur' }).click();
  expect(await host.evaluate(() => JSON.parse(localStorage.getItem('sisoda-voice-local-mutes') ?? '[]'))).not.toContain(guestId);
});

test('watch together: own volume, click to pause, and the player survives other pages and settings', async () => {
  await host.getByRole('button', { name: 'Etkinlikler' }).click();
  const dialog = host.getByRole('dialog', { name: 'Etkinlik başlat' });
  await dialog.locator('label').filter({ hasText: /Birlikte izle/ }).click();
  await dialog.getByRole('textbox', { name: 'YouTube bağlantısı' }).fill('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  await dialog.getByRole('button', { name: 'Başlat' }).click();
  const label = `YouTube · ${admin.username}`;
  const hostWatch = host.getByRole('listitem', { name: label });
  const guestWatch = guest.getByRole('listitem', { name: label });
  await expect(guestWatch.locator('iframe')).toBeVisible();
  await expect.poll(async () => (await commands(guest)).some((c) => c.func === 'playVideo')).toBe(true);

  // Volume is the viewer's own: it reaches only this player and stays on this device.
  await guestWatch.hover();
  await guestWatch.getByRole('slider', { name: 'Video sesi' }).fill('40');
  await expect.poll(async () => (await commands(guest)).filter((c) => c.func === 'setVolume').at(-1)?.args).toEqual([40]);
  await guestWatch.getByRole('button', { name: 'Videonun sesini kapat' }).click();
  await expect.poll(async () => (await commands(guest)).at(-1)?.func).toBe('mute');
  expect(await guest.evaluate(() => JSON.parse(localStorage.getItem('sisoda-voice') ?? '{}'))).toMatchObject({ watchVolume: 0.4, watchMuted: true });
  expect((await commands(host)).some((c) => c.func === 'mute')).toBe(false);
  await guestWatch.getByRole('button', { name: 'Videonun sesini aç' }).click();
  await expect.poll(async () => (await commands(guest)).filter((c) => c.func === 'setVolume').at(-1)?.args).toEqual([40]);

  // A click on the picture pauses for the room; a double click goes full screen and leaves play alone.
  const picture = hostWatch.locator('[data-watch-picture]');
  await picture.click();
  await expect.poll(playingNow).toBe(false);
  await expect(guestWatch.getByRole('button', { name: 'Oynat' })).toBeAttached();
  await picture.dblclick();
  await expect.poll(() => host.evaluate(() => document.fullscreenElement?.getAttribute('aria-label') ?? null)).toBe(label);
  await host.waitForTimeout(500);
  expect(await playingNow()).toBe(false);
  await host.evaluate(() => document.exitFullscreen());
  await hostWatch.hover();
  await hostWatch.getByRole('button', { name: 'Oynat' }).click();
  await expect.poll(playingNow).toBe(true);

  // Another channel: the same player keeps going in the corner.
  const id = await loadId(guest);
  await channels(guest).getByRole('link', { name: 'genel', exact: true }).click();
  const mini = guest.getByRole('region', { name: label });
  await expect(mini).toBeVisible();
  await expect(mini.locator('iframe')).toBeVisible();
  expect(await loadId(guest)).toBe(id);
  const time = () => player(guest).evaluate(() => (window as unknown as { time: number }).time);
  const before = await time();
  await expect.poll(time).toBeGreaterThan(before);

  await guest.setViewportSize({ width: 390, height: 844 });
  const box = (await mini.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await guest.setViewportSize({ width: 1280, height: 720 });

  await mini.getByRole('link', { name: 'Kanala dön' }).click();
  await expect(guest).toHaveURL(new RegExp(`/app/servers/${serverId}/${voiceId}$`));
  await expect(guestWatch.locator('iframe')).toBeVisible();
  await expect(mini).toBeHidden();
  expect(await loadId(guest)).toBe(id);

  // Settings draw the room behind them from another place in the page; the video must not reload.
  await guest.getByRole('region', { name: 'Kullanıcı paneli' }).getByRole('link', { name: 'Ayarlar' }).click();
  await guest.getByRole('link', { name: 'Ses ve görüntü', exact: true }).click();
  expect(await loadId(guest)).toBe(id);
  await guest.keyboard.press('Escape');
  await expect(guestWatch.locator('iframe')).toBeVisible();
  expect(await loadId(guest)).toBe(id);
  const settled = await time();
  await expect.poll(time).toBeGreaterThan(settled);

  await hostWatch.hover();
  await hostWatch.getByRole('button', { name: 'Etkinliği bitir' }).click();
  await expect(guestWatch).toHaveCount(0);
  await expect.poll(() => guest.frames().filter((f) => f.url().includes('youtube-nocookie')).length).toBe(0);
});
