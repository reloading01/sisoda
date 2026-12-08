import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Admin owns a fresh server with a category and a role; member joins it.
test.describe.configure({ mode: 'serial' });

let owner: Page;
let guest: Page;
let serverId = '';
let generalId = '';
let categoryId = '';
let sideId = '';
let guestId = '';
let roleId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, user);
  return page;
}

const channels = (page: Page) => page.getByRole('navigation', { name: 'Kanallar' });
const channelLink = (page: Page, name: string) => channels(page).getByRole('link', { name, exact: true });
const log = (page: Page) => page.getByRole('log', { name: 'Mesajlar' });

async function unread(page: Page, channelId: string) {
  const { channels: states } = await (await page.request.get('/api/unread')).json();
  return states.find((s: { channelId: string }) => s.channelId === channelId) as {
    lastMessageId: string | null;
    lastReadMessageId: string | null;
    categoryId: string | null;
  };
}

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  guestId = (await (await guest.request.get('/api/users/me')).json()).user.id;
  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Menü Odası' } })).json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  const { category } = await (await owner.request.post(`/api/servers/${serverId}/categories`, { data: { name: 'Sohbetler' } })).json();
  categoryId = category.id;
  const side = await owner.request.post(`/api/servers/${serverId}/channels`, { data: { name: 'yan-oda', type: 'TEXT', categoryId } });
  sideId = (await side.json()).channel.id;
  const { role } = await (await owner.request.post(`/api/servers/${serverId}/roles`, { data: { name: 'Gezgin' } })).json();
  roleId = role.id;
  const { invite } = await (
    await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })
  ).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
});

test('a channel is muted from its menu, and muted channels can be hidden from the list', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await channelLink(owner, 'yan-oda').click({ button: 'right' });
  const menu = owner.getByRole('menu', { name: 'Kanal menüsü' });
  for (const name of ['Kanala davet et', 'Bağlantıyı kopyala', 'Bildirim ayarları', 'Kanalı düzenle', 'Kanalı çoğalt', 'Kanal oluştur', 'Kanalı sil', 'Kanal kimliğini kopyala']) {
    await expect(menu.getByRole('menuitem', { name, exact: true })).toBeVisible();
  }
  await menu.getByRole('menuitem', { name: 'Kanalı sustur' }).hover();
  await owner.getByRole('menu', { name: 'Kanalı sustur' }).getByRole('menuitem', { name: '15 dakika' }).click();
  await expect(menu).toHaveCount(0);
  await expect
    .poll(async () => {
      const { settings } = await (await owner.request.get('/api/notification-settings')).json();
      return settings.find((s: { scopeId: string }) => s.scopeId === sideId)?.mutedUntil ?? null;
    })
    .not.toBeNull();

  // The list's empty space and the server menu share the "hide muted channels" switch.
  await channels(owner).locator('xpath=..').click({ button: 'right', position: { x: 40, y: 380 } });
  const listMenu = owner.getByRole('menu', { name: 'Sunucu menüsü' });
  await listMenu.getByRole('menuitemcheckbox', { name: 'Susturulan kanalları gizle' }).click();
  await expect(channelLink(owner, 'yan-oda')).toHaveCount(0);
  await owner.getByRole('button', { name: 'Sunucu menüsü' }).click();
  const hide = owner.getByRole('menuitemcheckbox', { name: 'Susturulan kanalları gizle' });
  await expect(hide).toHaveAttribute('aria-checked', 'true');
  await hide.click();
  await expect(channelLink(owner, 'yan-oda')).toBeVisible();
  // A checkbox item keeps its menu open, and this one covers the channel list.
  await owner.keyboard.press('Escape');
  await expect(listMenu).toHaveCount(0);

  await channelLink(owner, 'yan-oda').click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Kanalın susturmasını kaldır' }).click();
});

test('duplicating a channel copies it below the original; members without the permission are refused', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await channelLink(owner, 'yan-oda').click({ button: 'right' });
  await owner.getByRole('menu', { name: 'Kanal menüsü' }).getByRole('menuitem', { name: 'Kanalı çoğalt' }).click();
  await expect(channelLink(owner, 'yan-oda')).toHaveCount(2);

  const detail = (await (await owner.request.get(`/api/servers/${serverId}`)).json()).server;
  const copies = detail.channels.filter((c: { name: string }) => c.name === 'yan-oda');
  expect(copies.every((c: { categoryId: string | null }) => c.categoryId === categoryId)).toBe(true);
  expect((await guest.request.post(`/api/servers/${serverId}/channels/${generalId}/clone`)).status()).toBe(403);
});

test('deleting a channel from its menu confirms in place without opening its settings', async () => {
  const here = `/app/servers/${serverId}/${generalId}`;
  await owner.goto(here);
  await channelLink(owner, 'yan-oda').last().click({ button: 'right' });
  await owner.getByRole('menu', { name: 'Kanal menüsü' }).getByRole('menuitem', { name: 'Kanalı sil' }).click();
  const confirm = owner.getByRole('dialog', { name: 'Kanalı sil' });
  await expect(confirm).toContainText('#yan-oda kanalı silinsin mi?');
  await expect(owner).toHaveURL(here);
  await confirm.getByRole('button', { name: 'Sil', exact: true }).click();
  await expect(confirm).toHaveCount(0);
  await expect(channelLink(owner, 'yan-oda')).toHaveCount(1);
  await expect(owner).toHaveURL(here);
});

test('a category menu collapses, mutes and copies its id', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const header = channels(owner).getByRole('button', { name: 'Sohbetler', exact: true });
  await header.click({ button: 'right' });
  const menu = owner.getByRole('menu', { name: 'Kategori menüsü' });
  await expect(menu.getByRole('menuitem', { name: 'Kategori kimliğini kopyala' })).toBeVisible();
  await menu.getByRole('menuitemcheckbox', { name: 'Kategoriyi daralt' }).click();
  await expect(channelLink(owner, 'yan-oda')).toHaveCount(0);
  await header.click({ button: 'right' });
  await menu.getByRole('menuitemcheckbox', { name: 'Kategoriyi daralt' }).click();
  await expect(channelLink(owner, 'yan-oda').first()).toBeVisible();

  // Categories are notification scopes of their own, for members of their server only.
  const body = { level: null, muted: true, muteMinutes: 15 };
  expect((await owner.request.put(`/api/notification-settings/${categoryId}`, { data: body })).ok()).toBe(true);
  expect((await unread(owner, sideId)).categoryId).toBe(categoryId);
  const other = (await (await owner.request.post('/api/servers', { data: { name: 'Kapalı Oda' } })).json()).server;
  const { category } = await (await owner.request.post(`/api/servers/${other.id}/categories`, { data: { name: 'Gizli' } })).json();
  expect((await guest.request.put(`/api/notification-settings/${category.id}`, { data: body })).ok()).toBe(false);
  await owner.request.delete(`/api/servers/${other.id}`);
  expect((await owner.request.put(`/api/notification-settings/${categoryId}`, { data: { level: null, muted: false } })).ok()).toBe(true);
});

test('"mark unread" moves the read marker back to just before the message', async () => {
  const send = async (content: string) =>
    (await (await guest.request.post(`/api/channels/${generalId}/messages`, { data: { content } })).json()).message as { id: string };
  const first = await send('okunmamış ilk');
  await send('okunmamış ikinci');
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await expect(log(owner).getByText('okunmamış ikinci')).toBeVisible();
  await log(owner).getByText('okunmamış ilk').click({ button: 'right' });
  await owner.getByRole('menu', { name: 'Mesaj menüsü' }).getByRole('menuitem', { name: 'Okunmadı olarak işaretle' }).click();
  await expect
    .poll(async () => {
      const { lastReadMessageId } = await unread(owner, generalId);
      return lastReadMessageId === null || lastReadMessageId < first.id;
    })
    .toBe(true);
  await expect(owner.getByRole('separator', { name: 'Yeni mesajlar' })).toBeVisible();
});

test('a person has one menu: mention from a message, roles from the member list', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const authorName = log(owner).getByRole('button', { name: member.username, exact: true }).first();
  await authorName.click({ button: 'right' });
  const menu = owner.getByRole('menu', { name: 'Kişi menüsü' });
  for (const name of ['Profil', 'Bahset', 'Mesaj gönder', 'Not ekle', 'Kullanıcı kimliğini kopyala', 'At', 'Yasakla']) {
    await expect(menu.getByRole('menuitem', { name, exact: true })).toBeVisible();
  }
  await menu.getByRole('menuitem', { name: 'Bahset' }).click();
  const composer = owner.getByRole('textbox', { name: 'Mesaj', exact: true });
  await expect(composer).toHaveValue(`@${member.username} `);
  await composer.fill('');

  await owner.getByRole('complementary', { name: 'Üyeler' }).getByText(member.username, { exact: true }).click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Roller' }).click();
  await owner.getByRole('menu', { name: 'Roller' }).getByRole('menuitemcheckbox', { name: 'Gezgin' }).click();
  await expect
    .poll(async () => {
      const { members } = await (await owner.request.get(`/api/servers/${serverId}/members`)).json();
      return members.find((m: { user: { id: string } }) => m.user.id === guestId)?.roleIds ?? [];
    })
    .toContain(roleId);
});

test('menus open from the keyboard, and the browser menu stays only in text fields', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await channelLink(owner, 'genel').focus();
  await owner.keyboard.press('Shift+F10');
  const menu = owner.getByRole('menu', { name: 'Kanal menüsü' });
  await expect(menu.getByRole('menuitem').first()).toBeFocused();
  await owner.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(channelLink(owner, 'genel')).toBeFocused();

  const prevented = (selector: string) =>
    owner.evaluate((sel) => {
      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      document.querySelector(sel)!.dispatchEvent(event);
      return event.defaultPrevented;
    }, selector);
  expect(await prevented('main')).toBe(true);
  expect(await prevented('textarea')).toBe(false);
});

test('the own user panel opens the status menu on right click and the own card on click', async () => {
  const panelButton = owner.getByRole('region', { name: 'Kullanıcı paneli' }).getByRole('button', { name: admin.username });
  await panelButton.click({ button: 'right' });
  const menu = owner.getByRole('menu', { name: 'Durumunu değiştir' });
  await expect(menu.getByRole('menuitemradio', { name: 'Çevrimiçi' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Geri bildirim gönder' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Kullanıcı kimliğini kopyala' })).toBeVisible();
  await owner.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  await panelButton.click();
  const card = owner.getByRole('dialog', { name: admin.username });
  await expect(card.getByRole('button', { name: 'Profili düzenle' })).toBeVisible();
  await expect(card.getByRole('button', { name: 'Kullanıcı kimliğini kopyala' })).toBeVisible();
  await card.getByRole('button', { name: 'Durumunu değiştir' }).click();
  await expect(owner.getByRole('menu', { name: 'Durumunu değiştir' }).getByRole('menuitemradio', { name: 'Çevrimiçi' })).toBeVisible();
  await owner.keyboard.press('Escape');
});

test.afterAll(async () => {
  await owner.request.delete(`/api/servers/${serverId}`);
});
