import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, latestMailLink, login, loginAs, member, register, resetRateLimits, verifyEmail } from './helpers';

// Runs after 01-04, which create the admin, member and outsider accounts.
test.describe.configure({ mode: 'serial' });

const outsider = { email: 'yabanci@ornek.test', username: 'yabanci', password: 'yabanci-sifre-1' };

let adminPage: Page;
let memberPage: Page;
let outsiderPage: Page;

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, user);
  return page;
}

function psql(sql: string) {
  execFileSync(
    'docker',
    [
      'compose',
      '-p',
      'sisoda-e2e',
      '-f',
      'docker-compose.yml',
      '-f',
      'e2e/compose.e2e.yml',
      'exec',
      '-T',
      'postgres',
      'psql',
      '-U',
      'sisoda',
      '-d',
      'sisoda',
      '-c',
      sql,
    ],
    { encoding: 'utf8' },
  );
}

async function sendFriendRequest(page: Page, username: string) {
  await page.goto('/app/friends');
  await page.getByRole('tab', { name: 'Arkadaş ekle' }).click();
  await page.getByLabel('Kullanıcı adı').fill(username);
  await page.getByRole('button', { name: 'İstek gönder' }).click();
  // The server rail's drag-and-drop announcer is a status region too.
  await expect(page.getByRole('status').filter({ hasText: `${username} kişisine istek gönderildi.` })).toBeVisible();
}

async function acceptRequest(page: Page, username: string) {
  await page.goto('/app/friends');
  await page.getByRole('tab', { name: /Bekleyen/ }).click();
  await page.getByRole('listitem', { name: username }).getByRole('button', { name: 'Kabul et' }).click();
  await page.getByRole('tab', { name: 'Tümü' }).click();
  await expect(page.getByRole('listitem', { name: username })).toBeVisible();
}

const composer = (page: Page) => page.getByRole('textbox', { name: 'Mesaj' });
const log = (page: Page) => page.getByRole('log', { name: 'Mesajlar' });

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  adminPage = await signedIn(browser, admin);
  memberPage = await signedIn(browser, member);
  outsiderPage = await signedIn(browser, outsider);
});

test('legal pages are public', async ({ browser }) => {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/privacy');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Gizlilik');
  await expect(page.getByText('KVKK').first()).toBeVisible();
  await page.goto('/terms');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Kullanım');
});

test('a friend request arrives live and can be accepted', async () => {
  await adminPage.goto('/app/friends');
  await sendFriendRequest(memberPage, admin.username);
  await expect(adminPage.getByRole('img', { name: '1 bekleyen istek' })).toBeVisible();
  await acceptRequest(adminPage, member.username);
  await memberPage.getByRole('tab', { name: 'Tümü' }).click();
  await expect(memberPage.getByRole('listitem', { name: admin.username })).toBeVisible();

  const unknown = await memberPage.request.post('/api/relationships', { data: { username: 'kimseyok' } });
  expect(unknown.status()).toBe(404);
});

test('friends can message each other directly, live', async () => {
  await memberPage
    .getByRole('listitem', { name: admin.username })
    .getByRole('button', { name: 'Mesaj gönder' })
    .click();
  await expect(memberPage).toHaveURL(/\/dm\/[0-9a-f-]{36}$/);
  await composer(memberPage).fill('Merhaba, özelden yazıyorum');
  await composer(memberPage).press('Enter');

  const dmLink = adminPage.getByRole('list', { name: 'Direkt mesajlar' }).getByRole('link', { name: member.username });
  await expect(dmLink).toBeVisible();
  await dmLink.click();
  await expect(log(adminPage).getByText('Merhaba, özelden yazıyorum')).toBeVisible();
  await composer(adminPage).fill('Selam!');
  await composer(adminPage).press('Enter');
  await expect(log(memberPage).getByText('Selam!')).toBeVisible();

  // Someone outside the conversation can't read it.
  const dmId = memberPage.url().split('/').at(-1)!;
  expect((await outsiderPage.request.get(`/api/channels/${dmId}/messages`)).status()).toBe(404);
});

test('a group DM brings three friends together', async () => {
  await sendFriendRequest(outsiderPage, admin.username);
  await acceptRequest(adminPage, outsider.username);

  await adminPage.getByRole('button', { name: 'Grup DM oluştur' }).click();
  const dialog = adminPage.getByRole('dialog', { name: 'Grup DM oluştur' });
  await dialog.getByRole('checkbox', { name: member.username }).check();
  await dialog.getByRole('checkbox', { name: outsider.username }).check();
  await dialog.getByRole('button', { name: 'Oluştur' }).click();
  await expect(adminPage).toHaveURL(/\/dm\//);
  await composer(adminPage).fill('Hepinize selam');
  await composer(adminPage).press('Enter');

  for (const page of [memberPage, outsiderPage]) {
    const link = page
      .getByRole('list', { name: 'Direkt mesajlar' })
      .getByRole('link')
      .filter({ hasText: admin.username })
      .filter({ hasText: ',' });
    await link.first().click();
    await expect(log(page).getByText('Hepinize selam')).toBeVisible();
  }
});

test('blocking stops direct messages without telling the blocked user', async () => {
  await adminPage.goto('/app/friends');
  await adminPage.getByRole('tab', { name: 'Tümü' }).click();
  await adminPage.getByRole('listitem', { name: outsider.username }).getByRole('button', { name: 'Diğer' }).click();
  await adminPage.getByRole('menuitem', { name: 'Engelle' }).click();
  await adminPage.getByRole('dialog', { name: 'Engelle' }).getByRole('button', { name: 'Engelle' }).click();
  await adminPage.getByRole('tab', { name: 'Engellenen' }).click();
  await expect(adminPage.getByRole('listitem', { name: outsider.username })).toBeVisible();

  const dms = await (await outsiderPage.request.get('/api/dms')).json();
  const oneToOne = await outsiderPage.request.post('/api/dms', {
    data: { userIds: [(await (await adminPage.request.get('/api/users/me')).json()).user.id] },
  });
  expect(oneToOne.status()).toBe(400);
  expect(dms.channels.length).toBeGreaterThan(0);
  // A friend request to the blocker looks exactly like an unknown username.
  const retry = await outsiderPage.request.post('/api/relationships', { data: { username: admin.username } });
  expect(retry.status()).toBe(404);

  await adminPage
    .getByRole('listitem', { name: outsider.username })
    .getByRole('button', { name: 'Engeli kaldır' })
    .click();
  await expect(adminPage.getByRole('listitem', { name: outsider.username })).toHaveCount(0);
});

test('forgot password sends a working reset link', async ({ browser }) => {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/login');
  await page.getByRole('link', { name: 'Şifremi unuttum' }).click();
  await expect(page.getByRole('heading', { name: 'Şifreni sıfırla' })).toBeVisible();
  await page.getByLabel('E-posta').fill(outsider.email);
  await page.getByRole('button', { name: 'Bağlantı gönder' }).click();
  await expect(page.getByText('Bu adrese kayıtlı bir hesap varsa bir bağlantı gönderdik.')).toBeVisible();

  await page.goto(await latestMailLink(outsider.email, '/reset-password'));
  await expect(page.getByLabel('Yeni şifre')).toBeVisible();
  await page.getByLabel('Yeni şifre').fill(outsider.password);
  await page.getByRole('button', { name: 'Şifreyi değiştir' }).click();
  await login(page, outsider.email, outsider.password);
  await expect(page).toHaveURL(/\/app$/);
});

test('changed terms must be accepted again', async ({ browser }) => {
  psql(`UPDATE users SET terms_version = NULL WHERE email = '${member.email}'`);
  const page = await signedInLoose(browser, member);
  await expect(page.getByRole('checkbox', { name: /kabul ediyorum/ })).toBeVisible();
  expect((await page.request.get('/api/servers')).status()).toBe(403);
  await page.getByRole('checkbox', { name: /kabul ediyorum/ }).check();
  await page.getByRole('button', { name: 'Devam et' }).click();
  await expect(page.getByRole('button', { name: 'Sunucu ekle' })).toBeVisible();
});

async function signedInLoose(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  await login(page, user.email, user.password);
  return page;
}

test('users can download their data and delete their account', async ({ browser }) => {
  await memberPage.goto('/app/settings/account');
  const download = memberPage.waitForEvent('download');
  await memberPage.getByRole('button', { name: 'Verilerimi indir' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^sisoda-verilerim.*\.json$/);
  const data = readFileSync(await file.path(), 'utf8');
  expect(data).toContain('Merhaba, özelden yazıyorum');

  const codeRes = await adminPage.request.post('/api/admin/registration-codes', {
    data: { maxUses: 1, expiresInHours: 1 },
  });
  const { code } = await codeRes.json();
  const leaver = { email: 'gecici@ornek.test', username: 'gecici', password: 'gecici-sifre-1' };
  const page = await (await browser.newContext()).newPage();
  await register(page, leaver, code.code);
  await verifyEmail(page, leaver.email);
  await page.goto('/app/settings/account');
  await page.getByRole('button', { name: 'Hesabı sil' }).click();
  const dialog = page.getByRole('dialog', { name: 'Hesabı sil' });
  await dialog.getByLabel('Şifre').fill(leaver.password);
  await dialog.getByRole('button', { name: 'Hesabımı sil' }).click();
  await expect(page).toHaveURL(/\/login/);
  await login(page, leaver.email, leaver.password);
  await expect(page.getByText('E-posta, kullanıcı adı veya şifre hatalı.')).toBeVisible();
});
