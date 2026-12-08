import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, register, resetRateLimits, verifyEmail } from './helpers';

// Runs after 01-auth.spec.ts, which creates the admin and member accounts.
test.describe.configure({ mode: 'serial' });

const outsider = { email: 'yabanci@ornek.test', username: 'yabanci', password: 'yabanci-sifre-1' };
const serverName = 'Sis Kulübü';

let adminPage: Page;
let memberPage: Page;
let serverId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, user);
  return page;
}

function channelList(page: Page) {
  return page.getByRole('navigation', { name: 'Kanallar' });
}

function memberList(page: Page) {
  return page.getByRole('complementary', { name: 'Üyeler' });
}

async function openServerMenu(page: Page, item: string) {
  await page.getByRole('button', { name: 'Sunucu menüsü' }).click();
  await page.getByRole('menuitem', { name: item }).click();
}

async function createInvite(page: Page, maxUses: string) {
  await openServerMenu(page, 'Davet et');
  const dialog = page.getByRole('dialog', { name: /sunucusuna davet et$/ });
  // The dialog makes a 7-day link on its own; a use limit means making a new one.
  await dialog.getByRole('button', { name: 'Davet bağlantısını düzenle' }).click();
  await dialog.getByLabel('Maks. kullanım').selectOption({ label: maxUses });
  await dialog.getByRole('button', { name: 'Yeni bağlantı oluştur' }).click();
  await expect(dialog.getByRole('button', { name: 'Davet bağlantısını düzenle' })).toBeVisible();
  const link = await dialog.getByRole('textbox', { name: 'Davet linki' }).inputValue();
  await page.keyboard.press('Escape');
  expect(link).toMatch(/\/invite\/[a-z0-9]{8}$/);
  return new URL(link).pathname;
}

// Walks the creation wizard; the invite dialog it hands over to is closed at the end.
async function createServer(
  page: Page,
  name: string,
  options: { template?: RegExp; description?: string; rules?: string } = {},
) {
  await page.getByRole('button', { name: 'Sunucu ekle' }).click();
  const wizard = page.getByRole('dialog');
  await expect(wizard).toHaveAccessibleName('Sunucu oluştur');
  await wizard.getByRole('button', { name: options.template ?? /Kendim oluşturayım/ }).click();
  await expect(wizard).toHaveAccessibleName('Sunucuna kimlik ver');
  await wizard.getByLabel('Sunucu adı').fill(name);
  await wizard.getByRole('button', { name: 'İleri' }).click();
  await expect(wizard).toHaveAccessibleName('Sunucunu anlat');
  if (options.description) await wizard.getByLabel('Hakkında').fill(options.description);
  if (options.rules) await wizard.getByLabel('Kurallar (isteğe bağlı)').fill(options.rules);
  await wizard.getByRole('button', { name: 'Oluştur', exact: true }).click();
  await expect(page.getByRole('dialog', { name: /sunucusuna davet et$/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/app\/servers\/[0-9a-f-]{36}\/[0-9a-f-]{36}$/);
  return page.url().split('/').at(-2)!;
}

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  adminPage = await signedIn(browser, admin);
  memberPage = await signedIn(browser, member);
});

test('creating a server seeds a text and a voice channel', async () => {
  serverId = await createServer(adminPage, serverName);
  await expect(adminPage.getByRole('link', { name: serverName })).toBeVisible();
  await expect(channelList(adminPage).getByRole('link', { name: 'genel', exact: true })).toBeVisible();
  await expect(channelList(adminPage).getByText('Ses kanalları')).toBeVisible();
  await expect(channelList(adminPage).getByText('Genel', { exact: true })).toBeVisible();
  await expect(adminPage.getByText('genel kanalının başlangıcı')).toBeVisible();
});

test('a server made from a template gets its channels, about text and rules', async () => {
  const id = await createServer(adminPage, 'Oyun Gecesi', {
    template: /Oyun/,
    description: 'Hafta sonu birlikte oynuyoruz.',
    rules: 'Küfür yok.',
  });
  for (const name of ['duyurular', 'genel', 'klipler', 'takım-arama']) {
    await expect(channelList(adminPage).getByRole('link', { name, exact: true })).toBeVisible();
  }
  await expect(channelList(adminPage).getByText('Lobi', { exact: true })).toBeVisible();
  const { server } = await (await adminPage.request.get(`/api/servers/${id}`)).json();
  expect(server.description).toBe('Hafta sonu birlikte oynuyoruz.');
  expect(server.rulesText).toBe('Küfür yok.');
  expect(server.rulesAccepted).toBe(true);
  // Announcements are read-only for everyone but managers.
  const announcements = server.channels.find((c: { name: string }) => c.name === 'duyurular');
  const { invite } = await (
    await adminPage.request.post(`/api/servers/${id}/invites`, { data: { maxUses: null, expiresInMinutes: null } })
  ).json();
  expect((await memberPage.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
  expect((await memberPage.request.post(`/api/servers/${id}/accept-rules`)).ok()).toBe(true);
  const post = await memberPage.request.post(`/api/channels/${announcements.id}/messages`, { data: { content: 'selam' } });
  expect(post.status()).toBe(403);
  const preview = await (await memberPage.request.get(`/api/invites/${invite.code}`)).json();
  expect(preview.invite.server.description).toBe('Hafta sonu birlikte oynuyoruz.');
  expect((await memberPage.request.post(`/api/servers/${id}/leave`)).ok()).toBe(true);
  // The tests after this one work in the first server.
  await adminPage.goto(`/app/servers/${serverId}`);
});

test('a member joins with an invite link and shows up live in the member list', async () => {
  const invitePath = await createInvite(adminPage, '1');
  await expect(memberList(adminPage).getByText(member.username)).toHaveCount(0);

  await memberPage.goto(invitePath);
  await expect(memberPage.getByRole('heading', { name: serverName })).toBeVisible();
  await memberPage.getByRole('button', { name: 'Sunucuya katıl' }).click();
  await expect(memberPage).toHaveURL(new RegExp(`/app/servers/${serverId}/`));
  await expect(channelList(memberPage).getByRole('link', { name: 'genel', exact: true })).toBeVisible();

  await expect(memberList(adminPage).getByText(member.username)).toBeVisible();
  await expect(memberList(memberPage).getByText('Sahip')).toBeVisible();

  // Single-use link is now used up.
  await memberPage.goto(invitePath);
  await expect(memberPage.getByText('Davet linki geçersiz veya süresi dolmuş.')).toBeVisible();
  await memberPage.goto(`/app/servers/${serverId}`);
});

test('channel create, rename and delete reach the member live', async () => {
  await openServerMenu(adminPage, 'Kanal oluştur');
  let dialog = adminPage.getByRole('dialog', { name: 'Kanal oluştur' });
  await dialog.getByLabel('Kanal adı').fill('Duyuru Panosu');
  await dialog.getByRole('button', { name: 'Oluştur', exact: true }).click();
  await expect(channelList(memberPage).getByRole('link', { name: 'duyuru-panosu' })).toBeVisible();

  await channelList(adminPage).getByRole('button', { name: 'duyuru-panosu kanalını düzenle' }).click();
  dialog = adminPage.getByRole('dialog', { name: 'Kanal ayarları' });
  await expect(adminPage).toHaveURL(/\/channels\/[0-9a-f-]{36}\/settings$/);
  await dialog.getByLabel('Kanal adı').fill('duyurular');
  await dialog.getByLabel('Konu').fill('Önemli haberler burada.');
  await dialog.getByRole('button', { name: 'Kaydet' }).click();
  await expect(channelList(memberPage).getByRole('link', { name: 'duyurular' })).toBeVisible();
  await expect(channelList(memberPage).getByRole('link', { name: 'duyuru-panosu' })).toHaveCount(0);

  // The settings panel stays open after saving, like server settings; deleting closes it.
  await dialog.getByRole('button', { name: 'Kanalı sil' }).click();
  await adminPage.getByRole('dialog', { name: 'Kanalı sil' }).getByRole('button', { name: 'Sil', exact: true }).click();
  await expect(adminPage.getByRole('dialog', { name: 'Kanal ayarları' })).toHaveCount(0);
  await expect(channelList(memberPage).getByRole('link', { name: 'duyurular' })).toHaveCount(0);
});

test('categories can be created and channels reordered with the keyboard', async () => {
  await openServerMenu(adminPage, 'Kategori oluştur');
  const dialog = adminPage.getByRole('dialog', { name: 'Kategori oluştur' });
  await dialog.getByLabel('Kategori adı').fill('Oyun');
  await dialog.getByRole('button', { name: 'Oluştur', exact: true }).click();
  await expect(channelList(memberPage).getByText('Oyun', { exact: true })).toBeVisible();

  await channelList(adminPage).getByRole('button', { name: 'Oyun kategorisine kanal ekle' }).click();
  const channelDialog = adminPage.getByRole('dialog', { name: 'Kanal oluştur' });
  await channelDialog.getByLabel('Kanal adı').fill('taktik');
  await channelDialog.getByRole('button', { name: 'Oluştur', exact: true }).click();
  await expect(channelList(memberPage).getByRole('link', { name: 'taktik' })).toBeVisible();

  const textLinks = channelList(adminPage).getByRole('link');
  const before = await textLinks.allInnerTexts();
  expect(before.indexOf('genel')).toBeLessThan(before.indexOf('taktik'));

  // "genel" is alone in its category, so move it down into another one: Space lifts, arrows move.
  await channelList(adminPage).getByRole('button', { name: 'genel kanalını taşı', exact: true }).focus();
  await adminPage.keyboard.press('Space');
  await adminPage.keyboard.press('ArrowDown');
  await adminPage.keyboard.press('ArrowDown');
  await adminPage.keyboard.press('ArrowDown');
  await adminPage.keyboard.press('Space');

  await expect
    .poll(async () => {
      const res = await adminPage.request.get(`/api/servers/${serverId}`);
      const { server } = await res.json();
      return server.channels.find((c: { name: string }) => c.name === 'genel').categoryId;
    })
    .not.toBe(null);
});

test('a member gets no management controls and the API refuses management actions', async () => {
  await expect(memberPage.getByRole('button', { name: /kanalını düzenle$/ })).toHaveCount(0);
  await memberPage.getByRole('button', { name: 'Sunucu menüsü' }).click();
  await expect(memberPage.getByRole('menuitem', { name: 'Kanal oluştur' })).toHaveCount(0);
  await expect(memberPage.getByRole('menuitem', { name: 'Sunucudan ayrıl' })).toBeVisible();
  await memberPage.keyboard.press('Escape');

  const patch = await memberPage.request.patch(`/api/servers/${serverId}`, { data: { name: 'Ele geçirildi' } });
  expect(patch.status()).toBe(403);
  const channel = await memberPage.request.post(`/api/servers/${serverId}/channels`, {
    data: { name: 'izinsiz', type: 'TEXT', categoryId: null },
  });
  expect(channel.status()).toBe(403);
  // Members may create invites by default, like on Discord.
  const invite = await memberPage.request.post(`/api/servers/${serverId}/invites`, {
    data: { maxUses: null, expiresInMinutes: null },
  });
  expect(invite.status()).toBe(201);
});

test('a non-member can neither read the server nor receive its updates', async ({ browser }) => {
  const codeRes = await adminPage.request.post('/api/admin/registration-codes', {
    data: { maxUses: 1, expiresInHours: 1 },
  });
  const { code } = await codeRes.json();
  const page = await (await browser.newContext()).newPage();
  await register(page, outsider, code.code);
  await verifyEmail(page, outsider.email);
  await page.goto('/app');
  await expect(page.getByRole('button', { name: 'Sunucu ekle' })).toBeVisible();

  expect((await page.request.get(`/api/servers/${serverId}`)).status()).toBe(404);
  expect((await page.request.get(`/api/servers/${serverId}/members`)).status()).toBe(404);
  await page.goto(`/app/servers/${serverId}`);
  await expect(page).not.toHaveURL(new RegExp(serverId));
  await expect(page.getByText(serverName)).toHaveCount(0);
});

test('the owner uploads a server icon that is served from /files', async () => {
  await openServerMenu(adminPage, 'Sunucu ayarları');
  await expect(adminPage).toHaveURL(new RegExp(`/app/servers/${serverId}/settings`));
  await adminPage.getByLabel('İkon yükle').setInputFiles('apps/web/public/apple-touch-icon.png');
  await adminPage.getByRole('dialog', { name: 'Resmi kırp' }).getByRole('button', { name: 'Uygula' }).click();
  const preview = adminPage.getByRole('main').locator('img');
  await expect(preview).toHaveAttribute('src', /^\/files\/icons\/[0-9a-f-]+\.webp$/);
  const src = (await preview.getAttribute('src'))!;
  const res = await adminPage.request.get(src);
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toBe('image/webp');
  expect((await adminPage.request.put(src, { data: 'x' })).status()).toBe(405);
  await expect(memberPage.getByRole('link', { name: serverName }).locator('img')).toHaveAttribute('src', src);

  const fake = await adminPage.request.put(`/api/servers/${serverId}/icon`, {
    multipart: { icon: { name: 'kotu.png', mimeType: 'image/png', buffer: Buffer.from('<script>alert(1)</script>') } },
  });
  expect(fake.status()).toBe(415);
  await adminPage.getByRole('link', { name: 'Kapat' }).click();
  await expect(adminPage.getByRole('link', { name: serverName }).locator('img')).toHaveAttribute('src', src);
});

test('leaving removes the server for the member and updates the owner live', async () => {
  await memberPage.goto(`/app/servers/${serverId}`);
  await openServerMenu(memberPage, 'Sunucudan ayrıl');
  await memberPage.getByRole('dialog').getByRole('button', { name: 'Ayrıl' }).click();
  await expect(memberPage).toHaveURL(/\/app$/);
  await expect(memberPage.getByRole('link', { name: serverName })).toHaveCount(0);
  await expect(memberList(adminPage).getByText(member.username)).toHaveCount(0);
});

test('deleting the server sends members who are viewing it home', async () => {
  await adminPage.goto(`/app/servers/${serverId}`);
  const invitePath = await createInvite(adminPage, 'Sınırsız');
  await memberPage.goto(invitePath);
  await memberPage.getByRole('button', { name: 'Sunucuya katıl' }).click();
  await expect(memberPage).toHaveURL(new RegExp(`/app/servers/${serverId}/`));

  await adminPage.goto(`/app/servers/${serverId}/settings`);
  await adminPage.getByRole('button', { name: 'Sunucuyu sil' }).click();
  const confirm = adminPage.getByRole('dialog', { name: 'Sunucuyu sil' });
  await confirm.getByLabel('Sunucu adı').fill(serverName);
  await confirm.getByRole('button', { name: 'Sunucuyu sil' }).click();

  await expect(adminPage).toHaveURL(/\/app$/);
  await expect(memberPage).toHaveURL(/\/app$/);
  await expect(memberPage.getByRole('link', { name: serverName })).toHaveCount(0);
  expect((await memberPage.request.get(invitePath.replace('/invite/', '/api/invites/'))).status()).toBe(404);
});

test('a guest opening an invite is sent back to it after logging in', async ({ browser }) => {
  await createServer(adminPage, 'İkinci Oda');
  const invitePath = await createInvite(adminPage, 'Sınırsız');

  const guest = await (await browser.newContext()).newPage();
  await guest.goto(invitePath);
  await expect(guest).toHaveURL(/\/login\?next=/);
  await guest.getByLabel('E-posta veya kullanıcı adı').fill(member.email);
  await guest.getByLabel('Şifre').fill(member.password);
  await guest.getByRole('button', { name: 'Giriş yap', exact: true }).click();
  await expect(guest).toHaveURL(new RegExp(`${invitePath}$`));
  await expect(guest.getByRole('button', { name: 'Sunucuya katıl' })).toBeVisible();

  await guest.goto('/login?next=//kotu.ornek.test');
  await expect(guest).toHaveURL(/localhost:8443\//);
});

test('on a phone the channel list and member list open as drawers', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await loginAs(page, admin);
  await page.getByRole('button', { name: 'Menüyü aç' }).click();
  await page.getByRole('link', { name: 'İkinci Oda' }).click();
  // Switching servers keeps the drawer open so a channel can be picked right away.
  await expect(channelList(page).getByRole('link', { name: 'genel', exact: true })).toBeVisible();
  await channelList(page).getByRole('link', { name: 'genel', exact: true }).click();
  await expect(channelList(page)).toBeHidden();
  await page.getByRole('button', { name: 'Üye listesi' }).click();
  await expect(memberList(page).getByText(admin.username)).toBeVisible();
});
