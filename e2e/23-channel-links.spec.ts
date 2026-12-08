import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

test.describe.configure({ mode: 'serial' });

let owner: Page;
let serverId = '';
let generalId = '';
let voiceId = '';

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await (await browser.newContext()).newPage();
  await loginAs(owner, admin);
  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Link Odası' } })).json();
  serverId = server.id;
  generalId = server.channels.find((c: { type: string }) => c.type === 'TEXT').id;
  voiceId = server.channels.find((c: { type: string }) => c.type === 'VOICE').id;
});

test('an invite made from a voice channel brings the new member into that channel', async ({ browser }) => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const voiceLink = owner.getByRole('navigation', { name: 'Kanallar' }).getByRole('link', { name: 'Genel', exact: true });
  await voiceLink.click({ button: 'right' });
  await owner.getByRole('menu', { name: 'Kanal menüsü' }).getByRole('menuitem', { name: 'Kanala davet et' }).click();
  const dialog = owner.getByRole('dialog', { name: /sunucusuna davet et$/ });
  await expect(dialog.getByRole('textbox', { name: 'Davet linki' })).toHaveValue(/\/invite\//);
  const link = await dialog.getByRole('textbox', { name: 'Davet linki' }).inputValue();

  const guest = await (await browser.newContext()).newPage();
  await loginAs(guest, member);
  await guest.goto(new URL(link).pathname);
  await expect(guest.getByRole('main').getByText('Genel', { exact: true })).toBeVisible();
  await guest.getByRole('button', { name: 'Sunucuya katıl' }).click();
  await expect(guest).toHaveURL(new RegExp(`/app/servers/${serverId}/${voiceId}$`));
  await guest.context().close();
});

test('links to a channel or a message here show as the channel name and open in place', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const { message } = await (
    await owner.request.post(`/api/channels/${generalId}/messages`, { data: { content: 'hedef mesaj' } })
  ).json();
  const origin = new URL(owner.url()).origin;
  await owner.request.post(`/api/channels/${generalId}/messages`, {
    data: { content: `kanal ${origin}/app/servers/${serverId}/${voiceId} ve mesaj ${origin}/app/servers/${serverId}/${generalId}?message=${message.id}` },
  });
  const log = owner.getByRole('log', { name: 'Mesajlar' });
  await expect(log.getByRole('link', { name: 'Genel', exact: true })).toBeVisible();
  const messageLink = log.getByRole('link', { name: '#genel › mesaj' });
  await expect(messageLink).toBeVisible();
  await expect(log.getByText(`${origin}/app/servers`)).toHaveCount(0);
  await messageLink.click();
  await expect(log.locator(`article[data-message-id="${message.id}"]`)).toBeFocused();
});

test('settings open over the page without changing the address, and back closes them', async () => {
  const page = new RegExp(`/app/servers/${serverId}/${generalId}$`);
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await owner.getByRole('region', { name: 'Kullanıcı paneli' }).getByRole('link', { name: 'Ayarlar' }).click();
  const settings = owner.getByRole('dialog', { name: 'Ayarlar' });
  await expect(settings).toBeVisible();
  await expect(owner).toHaveURL(page);
  // Switching tabs keeps the same window instead of closing and reopening it.
  await settings.evaluate((el) => el.setAttribute('data-test-kept', ''));
  await settings.getByRole('link', { name: 'Ses ve görüntü' }).click();
  await expect(settings.getByRole('link', { name: 'Ses ve görüntü' })).toHaveAttribute('aria-current', 'page');
  await expect(settings).toHaveAttribute('data-test-kept', '');
  await owner.goBack();
  await expect(settings).toBeHidden();
  await expect(owner).toHaveURL(page);
  await owner.getByRole('region', { name: 'Kullanıcı paneli' }).getByRole('link', { name: 'Ayarlar' }).click();
  await expect(settings).toBeVisible();
  await owner.keyboard.press('Escape');
  await expect(settings).toBeHidden();
  await expect(owner).toHaveURL(page);
});

test('an animated GIF stays animated as an avatar and a server icon', async () => {
  const gif = readFileSync(join(process.cwd(), 'e2e/fixtures/animated.gif'));
  const isAnimatedWebp = async (url: string) => {
    const body = await (await owner.request.get(url)).body();
    return body.subarray(0, 4).toString() === 'RIFF' && body.includes(Buffer.from('ANIM'));
  };
  const { user } = await (
    await owner.request.put('/api/users/me/avatar', { multipart: { avatar: { name: 'a.gif', mimeType: 'image/gif', buffer: gif } } })
  ).json();
  expect(await isAnimatedWebp(user.avatarUrl)).toBe(true);
  const { server } = await (
    await owner.request.put(`/api/servers/${serverId}/icon`, { multipart: { icon: { name: 'i.gif', mimeType: 'image/gif', buffer: gif } } })
  ).json();
  expect(await isAnimatedWebp(server.iconUrl)).toBe(true);
  await owner.request.delete('/api/users/me/avatar');
});

test('a dark role color still shows in its hue instead of vanishing into the background', async () => {
  const { role } = await (
    await owner.request.post(`/api/servers/${serverId}/roles`, { data: { name: 'Koyu Mavi', color: '#2a50fd', hoist: true } })
  ).json();
  const { user } = await (await owner.request.get('/api/users/me')).json();
  expect((await owner.request.put(`/api/servers/${serverId}/members/${user.id}/roles/${role.id}`)).ok()).toBe(true);
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const name = owner.getByRole('complementary', { name: 'Üyeler' }).getByText(admin.username, { exact: true });
  await expect(name).toHaveCSS('color', 'rgb(52, 88, 252)');
});

test('Ctrl+K opens the quick switcher ready to type', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  // The shortcut is registered by the app shell, which mounts after the page load event.
  await expect(owner.getByRole('textbox', { name: 'Mesaj' })).toBeFocused();
  await owner.keyboard.press('Control+k');
  await owner.keyboard.type('genel');
  await expect(owner.getByRole('dialog').getByRole('combobox')).toHaveValue('genel');
});

test('an invite link opened signed out shows the server above the login form', async ({ browser }) => {
  const { invite } = await (await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(`/invite/${invite.code}`);
  await expect(visitor).toHaveURL(/\/login/);
  await expect(visitor.getByText('Link Odası')).toBeVisible();
  await expect(visitor.getByRole('button', { name: 'Giriş yap', exact: true })).toBeVisible();
  await visitor.context().close();
});
