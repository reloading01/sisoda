import { expect, test, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

test.describe.configure({ mode: 'serial' });

let owner: Page;
let serverId = '';
let generalId = '';
let memberPage: Page;

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await (await browser.newContext()).newPage();
  await loginAs(owner, admin);
  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Komut Odası' } })).json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  const { invite } = await (
    await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })
  ).json();
  memberPage = await (await browser.newContext()).newPage();
  await loginAs(memberPage, member);
  expect((await memberPage.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
});

const box = () => owner.getByRole('textbox', { name: 'Mesaj' });
const log = () => owner.getByRole('log', { name: 'Mesajlar' });

test('the tab title names the channel and the server', async () => {
  await expect(owner).toHaveTitle(/#genel \| Komut Odası \| Sisoda$/);
});

test('typing a slash lists the built-in commands under their own heading', async () => {
  await box().fill('/');
  const list = owner.getByRole('listbox', { name: 'Komut önerileri' });
  await expect(list.getByText('Dahili')).toBeVisible();
  await expect(list.getByRole('option', { name: /\/shrug/ })).toBeVisible();
  await expect(list.getByRole('option', { name: /\/nick/ })).toBeVisible();
  await box().fill('/spo');
  await expect(list.getByRole('option')).toHaveCount(1);
  await box().press('Enter');
  await expect(box()).toHaveValue('/spoiler ');
  await box().fill('');
});

test('text commands turn into the message they describe', async () => {
  await box().fill('/shrug olur');
  await box().press('Enter');
  await expect(log().getByText('olur ¯\\_(ツ)_/¯')).toBeVisible();

  await box().fill('/me selam verir');
  await box().press('Enter');
  await expect(log().locator('em', { hasText: 'selam verir' })).toBeVisible();

  await box().fill('/spoiler katil uşak');
  await box().press('Enter');
  await expect(log().getByRole('button', { name: 'Spoiler' }).last()).toBeVisible();
});

test('a command that needs text says so and keeps the box', async () => {
  await box().fill('/me');
  await owner.keyboard.press('Escape');
  await box().press('Enter');
  await expect(owner.getByText('Bu komut bir metin bekliyor.')).toBeVisible();
  await expect(box()).toHaveValue('/me');
  await box().fill('');
});

test('/nick changes the nickname in this server', async () => {
  await box().fill('/nick Komutçu');
  await owner.keyboard.press('Escape');
  await box().press('Enter');
  await expect(box()).toHaveValue('');
  await expect
    .poll(async () => {
      const { members } = await (await owner.request.get(`/api/servers/${serverId}/members`)).json();
      return members.find((m: { user: { username: string } }) => m.user.username === admin.username).nickname;
    })
    .toBe('Komutçu');
});

test('/poll opens the poll form', async () => {
  await box().fill('/poll');
  await box().press('Enter');
  await expect(owner.getByRole('dialog', { name: 'Anket oluştur' })).toBeVisible();
  await owner.keyboard.press('Escape');
});

test('right-clicking a message opens its menu, and a message link scrolls to it', async () => {
  const { message } = await (
    await owner.request.post(`/api/channels/${generalId}/messages`, { data: { content: 'sağ tık denemesi' } })
  ).json();
  const article = log().locator(`article[data-message-id="${message.id}"]`);
  await article.getByText('sağ tık denemesi').click({ button: 'right' });
  const menu = owner.getByRole('menu', { name: 'Mesaj menüsü' });
  for (const name of ['Tepki ekle', 'Düzenle', 'Yanıtla', 'Metni kopyala', 'Mesaj bağlantısını kopyala', 'Mesaj kimliğini kopyala', 'Sil']) {
    await expect(menu.getByRole('menuitem', { name, exact: true })).toBeVisible();
  }
  // A click on the same message closes the menu.
  await article.getByText('sağ tık denemesi').click();
  await expect(menu).toHaveCount(0);
  await article.getByText('sağ tık denemesi').click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Yanıtla' }).click();
  await expect(owner.getByText(/kişisine yanıt veriyorsun/)).toBeVisible();
  await owner.keyboard.press('Escape');

  await owner.goto(`/app/servers/${serverId}/${generalId}?message=${message.id}`);
  await expect(article).toBeFocused();
  await expect(owner).toHaveURL(new RegExp(`/app/servers/${serverId}/${generalId}$`));
});

test('/clear deletes the latest messages after confirming', async () => {
  for (const content of ['silinecek bir', 'silinecek iki']) {
    expect((await owner.request.post(`/api/channels/${generalId}/messages`, { data: { content } })).ok()).toBe(true);
  }
  await expect(log().getByText('silinecek iki')).toBeVisible();
  await box().fill('/clear 2');
  await owner.keyboard.press('Escape');
  await box().press('Enter');
  const dialog = owner.getByRole('dialog', { name: 'Mesajları sil' });
  await dialog.getByRole('button', { name: 'Sil' }).click();
  await expect(log().getByText('silinecek iki')).toHaveCount(0);
  await expect(log().getByText('silinecek bir')).toHaveCount(0);
  const { entries } = await (await owner.request.get(`/api/servers/${serverId}/audit-log`)).json();
  expect(entries[0]).toMatchObject({ action: 'MESSAGE_BULK_DELETE', details: { count: 2 } });
});

test('/timeout and /slowmode act on the server', async () => {
  await box().fill(`/timeout @${member.username} 5`);
  await owner.keyboard.press('Escape');
  await box().press('Enter');
  await expect(box()).toHaveValue('');
  await expect
    .poll(async () => {
      const { members } = await (await owner.request.get(`/api/servers/${serverId}/members`)).json();
      return members.find((m: { user: { username: string } }) => m.user.username === member.username).timeoutUntil;
    })
    .not.toBeNull();

  await box().fill('/slowmode 30');
  await owner.keyboard.press('Escape');
  await box().press('Enter');
  await expect
    .poll(async () => {
      const { server } = await (await owner.request.get(`/api/servers/${serverId}`)).json();
      return server.channels.find((c: { id: string }) => c.id === generalId).slowModeSeconds;
    })
    .toBe(30);
});

test('/kick removes the member after confirming', async () => {
  await box().fill(`/kick @${member.username} spam`);
  await owner.keyboard.press('Escape');
  await box().press('Enter');
  await owner.getByRole('dialog', { name: 'Sunucudan at' }).getByRole('button', { name: 'At', exact: true }).click();
  await expect
    .poll(async () => (await memberPage.request.get(`/api/servers/${serverId}`)).status())
    .toBe(404);
});

test('moderation commands stay hidden without the permission', async () => {
  const { server } = await (await memberPage.request.post('/api/servers', { data: { name: 'Üye Odası' } })).json();
  const { invite } = await (
    await memberPage.request.post(`/api/servers/${server.id}/invites`, { data: { maxUses: null, expiresInMinutes: null } })
  ).json();
  expect((await owner.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
  const channelId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  await owner.goto(`/app/servers/${server.id}/${channelId}`);
  await box().fill('/');
  const list = owner.getByRole('listbox', { name: 'Komut önerileri' });
  await expect(list.getByRole('option', { name: /\/shrug/ })).toBeVisible();
  await expect(list.getByRole('option', { name: /\/clear/ })).toHaveCount(0);
  await expect(list.getByRole('option', { name: /\/ban/ })).toHaveCount(0);
  expect((await owner.request.post(`/api/channels/${channelId}/messages/bulk-delete`, { data: { count: 5 } })).status()).toBe(403);
});
