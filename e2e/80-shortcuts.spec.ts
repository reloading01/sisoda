import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Keyboard shortcuts beyond the quick switcher: unread walking, panels, pickers, read marks, pages and voice.
test.describe.configure({ mode: 'serial' });

let owner: Page;
let guest: Page;
let serverId = '';
let generalId = '';
let secondId = '';
let thirdId = '';
let ownerId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 850 } })).newPage();
  await loginAs(page, user);
  return page;
}

async function send(page: Page, channelId: string, content: string) {
  const res = await page.request.post(`/api/channels/${channelId}/messages`, { data: { content } });
  expect(res.ok(), `${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()).message as { id: string };
}

const unreadOf = async (page: Page, channelId: string) => {
  const { channels } = await (await page.request.get('/api/unread')).json();
  const state = channels.find((c: { channelId: string }) => c.channelId === channelId);
  return !!state?.lastMessageId && state.lastMessageId > (state.lastReadMessageId ?? '');
};

test.beforeEach(() => resetRateLimits());

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  ownerId = (await (await owner.request.get('/api/users/me')).json()).user.id;
  await owner.request.patch('/api/users/me/preferences', { data: { appearance: { keybinds: {} } } });
  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Kısayol Odası' } })).json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  for (const name of ['ikinci', 'ucuncu']) {
    const res = await owner.request.post(`/api/servers/${serverId}/channels`, { data: { name, type: 'TEXT', categoryId: null } });
    expect(res.ok(), await res.text()).toBe(true);
    const id = (await res.json()).channel.id as string;
    if (name === 'ikinci') secondId = id;
    else thirdId = id;
  }
  const { invite } = await (await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
});

test('the shortcut list and the settings page cover the new shortcuts', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await owner.locator('body').press('Control+/');
  const dialog = owner.getByRole('dialog', { name: 'Klavye kısayolları' });
  await expect(dialog).toBeVisible();
  for (const text of ['Sonraki okunmamış', 'Mesajlarda ara', 'Emoji seçici', 'Sunucuyu okundu say', 'Sesten ayrıl', 'Aramayı yanıtla']) {
    await expect(dialog.getByText(text, { exact: true })).toBeVisible();
  }
  await dialog.getByRole('link', { name: 'Kısayolları düzenle' }).click();
  await expect(owner.getByRole('button', { name: 'Mesajlarda ara: Değiştir' })).toBeVisible();
  await expect(owner.getByRole('button', { name: 'Kamerayı aç/kapat: Değiştir' })).toBeVisible();
});

test('Alt+Shift+Arrow walks unread channels and Ctrl+Alt+Shift+Arrow those with mentions', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await send(guest, secondId, 'ikinci kanalda yeni mesaj');
  await expect.poll(async () => {
    await owner.keyboard.press('Alt+Shift+ArrowDown');
    return owner.url();
  }).toContain(`/${secondId}`);
  await send(guest, thirdId, `<@${ownerId}> bir bak`);
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await expect.poll(async () => {
    await owner.keyboard.press('Control+Alt+Shift+ArrowDown');
    return owner.url();
  }).toContain(`/${thirdId}`);
});

test('Ctrl+Alt+Shift+R marks every channel of the server as read', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await send(guest, secondId, 'bir mesaj daha');
  await send(guest, thirdId, 've bir tane daha');
  await expect.poll(() => unreadOf(owner, secondId)).toBe(true);
  // The shortcut acts on the unread state the page holds, which the new messages reach live a moment later.
  await expect(async () => {
    await owner.locator('body').press('Control+Alt+Shift+r');
    await expect.poll(async () => [await unreadOf(owner, secondId), await unreadOf(owner, thirdId)], { timeout: 1_000 }).toEqual([false, false]);
  }).toPass();
});

test('Alt+PageUp jumps back to the first unread message', async () => {
  await owner.goto('/app/friends');
  const lines = Array.from({ length: 30 }, (_, i) => `satır ${i + 1}`).join('\n');
  await send(guest, generalId, `ilk okunmamış\n${lines}`);
  await send(guest, generalId, lines);
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const log = owner.getByRole('main').getByRole('log', { name: 'Mesajlar' }).first();
  const divider = owner.getByRole('separator', { name: 'Yeni mesajlar' });
  await expect(divider).toBeVisible();
  await log.evaluate((el) => void (el.scrollTop = el.scrollHeight));
  await expect(divider).not.toBeInViewport();
  await owner.locator('body').press('Alt+PageUp');
  await expect(divider).toBeInViewport();
});

test('Ctrl+U, Ctrl+P and Ctrl+F open the member list, pins and search', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const members = owner.getByRole('main').getByRole('button', { name: 'Üye listesi' });
  await expect(members).toHaveAttribute('aria-expanded', 'true');
  await owner.locator('body').press('Control+u');
  await expect(members).toHaveAttribute('aria-expanded', 'false');
  await owner.locator('body').press('Control+u');
  await expect(members).toHaveAttribute('aria-expanded', 'true');

  await owner.locator('body').press('Control+f');
  await expect(owner.getByRole('search').getByRole('searchbox', { name: 'Mesajlarda ara' })).toBeFocused();

  const pins = owner.getByRole('button', { name: 'Sabitlenen mesajlar' });
  await owner.locator('body').press('Control+p');
  await expect(pins).toHaveAttribute('aria-expanded', 'true');
  await owner.locator('body').press('Control+p');
  await expect(pins).toHaveAttribute('aria-expanded', 'false');
});

test('Ctrl+E opens the emoji picker, Alt+T focuses the message box and Ctrl+Shift+U asks for a file', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const box = owner.getByRole('main').locator('textarea');
  await owner.locator('body').click({ position: { x: 5, y: 5 } });
  await owner.keyboard.press('Alt+t');
  await expect(box).toBeFocused();

  const emoji = owner.getByRole('button', { name: 'Emoji ekle' });
  await owner.keyboard.press('Control+e');
  await expect(emoji).toHaveAttribute('aria-expanded', 'true');
  await owner.keyboard.press('Control+e');
  await expect(emoji).toHaveAttribute('aria-expanded', 'false');

  const chooser = owner.waitForEvent('filechooser');
  await owner.keyboard.press('Control+Shift+u');
  await chooser;
});

test('page shortcuts open home, friends, unreads, saved messages and the group DM dialog', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await owner.locator('body').press('Control+Alt+f');
  await expect(owner).toHaveURL(/\/app\/friends$/);
  await owner.locator('body').press('Control+Alt+u');
  await expect(owner).toHaveURL(/\/app\/unreads$/);
  await owner.locator('body').press('Control+[');
  await expect(owner).toHaveURL(/\/app\/friends$/);
  await owner.locator('body').press('Control+Alt+h');
  await expect(owner).toHaveURL(/\/app$/);
  await owner.locator('body').press('Control+Alt+n');
  await expect(owner.getByRole('dialog')).toBeVisible();
  await owner.keyboard.press('Escape');
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await owner.locator('body').press('Control+Alt+s');
  await expect(owner.getByRole('tab', { name: /Kaydedilen/ })).toHaveAttribute('aria-selected', 'true');
});

test('Ctrl+Shift+L leaves the voice channel', async () => {
  const { channels } = await (await owner.request.get(`/api/servers/${serverId}`)).json().then((r) => r.server);
  const voiceId = channels.find((c: { type: string }) => c.type === 'VOICE').id;
  await owner.goto(`/app/servers/${serverId}/${voiceId}`);
  await owner.getByRole('button', { name: 'Katıl' }).click();
  const panel = owner.getByRole('region', { name: 'Ses bağlantısı' });
  await expect(panel.getByRole('status')).toHaveText('Ses bağlantısı kuruldu', { timeout: 15_000 });
  await owner.keyboard.press('Alt+v');
  await expect(panel.getByRole('button', { name: 'Kamerayı kapat' }).first()).toBeVisible({ timeout: 15_000 });
  await owner.keyboard.press('Control+Shift+l');
  await expect(panel).toHaveCount(0);
});
