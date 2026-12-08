import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Role mentions: the mentionable flag and MENTION_EVERYONE, unread count, inbox, suppression,
// the composer suggestions, the pill and its member card. Admin owns a fresh server; member joins it.
test.describe.configure({ mode: 'serial' });

const shots = process.env.E2E_SHOTS;

let owner: Page;
let guest: Page;
let serverId = '';
let generalId = '';
let guestId = '';
let roleId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }, phone = false) {
  const context = await browser.newContext(
    phone ? { viewport: { width: 390, height: 844 }, hasTouch: true } : { viewport: { width: 1400, height: 850 } },
  );
  const page = await context.newPage();
  await loginAs(page, user);
  return page;
}

async function send(page: Page, content: string) {
  const res = await page.request.post(`/api/channels/${generalId}/messages`, { data: { content } });
  expect(res.ok()).toBe(true);
  return (await res.json()).message as { id: string; mentionRoleIds: string[] };
}

const mentionCount = async () =>
  ((await (await guest.request.get('/api/unread')).json()).channels as { channelId: string; mentionCount: number }[]).find(
    (c) => c.channelId === generalId,
  )?.mentionCount ?? 0;

const roleInbox = async () =>
  ((await (await guest.request.get('/api/inbox')).json()).items as { reason: string; message: { id: string } }[]).filter((i) => i.reason === 'ROLE');

const markRead = async (messageId: string) =>
  expect((await guest.request.post(`/api/channels/${generalId}/read`, { data: { messageId } })).ok()).toBe(true);

const composer = (page: Page) => page.getByRole('textbox', { name: 'Mesaj' });
const log = (page: Page) => page.getByRole('log', { name: 'Mesajlar' });

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  guestId = (await (await guest.request.get('/api/users/me')).json()).user.id;
  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Rol Odası' } })).json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  const { invite } = await (
    await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })
  ).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
  const created = await owner.request.post(`/api/servers/${serverId}/roles`, { data: { name: 'Oyuncular', color: '#5b9bd9' } });
  expect(created.status()).toBe(201);
  const { role } = await created.json();
  expect(role.mentionable).toBe(false);
  roleId = role.id;
  expect((await owner.request.put(`/api/servers/${serverId}/members/${guestId}/roles/${roleId}`)).ok()).toBe(true);
});

test('only mentionable roles ping for members without "Mention @everyone, @here and all roles"', async () => {
  const quiet = await send(guest, `<@&${roleId}> kapalı rol`);
  expect(quiet.mentionRoleIds).toEqual([]);

  expect((await owner.request.patch(`/api/servers/${serverId}/roles/${roleId}`, { data: { mentionable: true } })).ok()).toBe(true);
  const pinged = await send(guest, `<@&${roleId}> açık rol`);
  expect(pinged.mentionRoleIds).toEqual([roleId]);

  // The default role is never a mention target, and the owner can ping a closed role.
  const everyoneRole = ((await (await owner.request.get(`/api/servers/${serverId}/roles`)).json()).roles as { id: string; isDefault: boolean }[]).find(
    (r) => r.isDefault,
  )!;
  expect((await owner.request.patch(`/api/servers/${serverId}/roles/${roleId}`, { data: { mentionable: false } })).ok()).toBe(true);
  const owned = await send(owner, `<@&${roleId}> <@&${everyoneRole.id}> yönetici`);
  expect(owned.mentionRoleIds).toEqual([roleId]);
});

test('a role mention counts as a mention, lands in the inbox, and the server setting suppresses both', async () => {
  const last = await send(owner, 'okundu noktası');
  await markRead(last.id);
  expect(await mentionCount()).toBe(0);

  const message = await send(owner, `<@&${roleId}> toplanın`);
  expect(await mentionCount()).toBe(1);
  await expect.poll(async () => (await roleInbox()).some((i) => i.message.id === message.id)).toBe(true);
  await markRead(message.id);

  const setting = await guest.request.put(`/api/notification-settings/${serverId}`, { data: { level: null, muted: false, suppressRoles: true } });
  expect((await setting.json()).setting).toMatchObject({ suppressRoles: true, suppressEveryone: false });
  const before = (await roleInbox()).length;
  const muted = await send(owner, `<@&${roleId}> sessiz çağrı`);
  expect(muted.mentionRoleIds).toEqual([roleId]);
  expect(await mentionCount()).toBe(0);
  await expect.poll(async () => (await roleInbox()).length).toBe(before);

  // Leaving suppressRoles out keeps it; false turns it back on.
  const kept = await guest.request.put(`/api/notification-settings/${serverId}`, { data: { level: null, muted: false } });
  expect((await kept.json()).setting.suppressRoles).toBe(true);
  await guest.request.put(`/api/notification-settings/${serverId}`, { data: { level: null, muted: false, suppressRoles: false } });
  await markRead(muted.id);
});

test('the composer suggests roles, the pill opens the role card and the message is highlighted for its members', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  await composer(owner).fill('Akşam maçı var @Oyun');
  const suggestions = owner.getByRole('listbox', { name: 'Bahsedilecek kişiler' });
  const option = suggestions.getByRole('option', { name: /@Oyuncular/ });
  await expect(option).toBeVisible();
  if (shots) await owner.screenshot({ path: join(shots, 'role-mention-suggest.png') });
  await option.dispatchEvent('pointerdown');
  await expect(composer(owner)).toHaveValue('Akşam maçı var @Oyuncular ');
  await composer(owner).press('Enter');

  const article = log(guest).getByRole('article').filter({ hasText: 'Akşam maçı var' });
  const pill = article.getByRole('button', { name: '@Oyuncular' });
  await expect(pill).toBeVisible();
  await expect(article).toHaveClass(/bg-accent-soft/);
  await pill.click();
  const card = guest.getByRole('dialog', { name: 'Oyuncular' });
  await expect(card).toContainText('1 üye');
  await expect(card).toContainText(member.username);
  if (shots) await guest.screenshot({ path: join(shots, 'role-mention-card.png') });
  await guest.keyboard.press('Escape');
  await expect(card).toHaveCount(0);

  // Editing keeps the mention: the box shows @Oyuncular and saving stores the token again.
  const own = log(owner).getByRole('article').filter({ hasText: 'Akşam maçı var' });
  await own.hover();
  await own.click({ position: { x: 5, y: 5 } });
  await own.getByRole('toolbar', { name: 'Mesaj işlemleri' }).getByRole('button', { name: 'Düzenle' }).click();
  const editor = owner.getByRole('textbox', { name: 'Mesajı düzenle' });
  await expect(editor).toHaveValue('Akşam maçı var @Oyuncular');
  await editor.fill('Akşam maçı saat 9 @Oyuncular');
  await editor.press('Enter');
  await expect(log(guest).getByRole('article').filter({ hasText: 'saat 9' }).getByRole('button', { name: '@Oyuncular' })).toBeVisible();
});

test('phone: the pill and its card fit the screen', async ({ browser }) => {
  const phone = await signedIn(browser, member, true);
  await phone.goto(`/app/servers/${serverId}/${generalId}`);
  const pill = log(phone).getByRole('article').filter({ hasText: 'saat 9' }).getByRole('button', { name: '@Oyuncular' });
  await expect(pill).toBeVisible();
  await pill.click();
  const card = phone.getByRole('dialog', { name: 'Oyuncular' });
  await expect(card).toBeVisible();
  const box = (await card.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  if (shots) await phone.screenshot({ path: join(shots, 'role-mention-phone.png') });
  await phone.context().close();
});
