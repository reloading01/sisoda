import { join } from 'node:path';
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { admin, latestMailLink, loginAs, member, resetRateLimits } from './helpers';

// Stage layout at desktop and phone width: start panel, speaker cards, listener grid.
test.describe.configure({ mode: 'serial' });
test.use({
  launchOptions: {
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${join(process.cwd(), 'e2e/fixtures/speech.wav')}`,
    ],
  },
});

const listeners = [
  {
    email: 'ayse.sahne@ornek.test',
    username: 'ayse',
    password: 'ayse-sifre-62',
  },
  {
    email: 'mert.sahne@ornek.test',
    username: 'mert',
    password: 'mert-sifre-62',
  },
  {
    email: 'deniz.sahne@ornek.test',
    username: 'deniz',
    password: 'deniz-sifre-62',
  },
];
const desktop = { width: 1440, height: 900 };
const phone = { width: 390, height: 844 };

let adminPage: Page;
let memberPage: Page;
const listenerPages: Page[] = [];
let serverId = '';
let stageId = '';

const stageRegion = (page: Page) => page.getByRole('region', { name: 'Sahne', exact: true });
const speakers = (page: Page) => stageRegion(page).getByRole('region', { name: 'Konuşmacılar' });
const audience = (page: Page) => stageRegion(page).getByRole('region', { name: 'Dinleyiciler' });

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext({ viewport: desktop })).newPage();
  await loginAs(page, user);
  return page;
}

async function registerVerified(api: APIRequestContext, user: (typeof listeners)[number], code: string) {
  const res = await api.post('/api/auth/register', {
    data: {
      ...user,
      inviteCode: code,
      acceptTerms: true,
      birthYear: new Date().getUTCFullYear() - 25,
    },
  });
  expect(res.status()).toBe(201);
  const token = new URLSearchParams((await latestMailLink(user.email, '/verify-email')).split('?')[1]).get('token');
  expect((await api.post('/api/auth/verify-email', { data: { token } })).status()).toBe(204);
}

async function joinStage(page: Page) {
  await page.goto(`/app/servers/${serverId}`);
  await page.getByRole('navigation', { name: 'Kanallar' }).getByRole('link', { name: 'Sahne', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Ses bağlantısı' }).getByRole('status')).toHaveText('Ses bağlantısı kuruldu', {
    timeout: 20_000,
  });
}

// Both widths, and the phone never scrolls sideways.
async function shoot(page: Page, name: string) {
  await page.setViewportSize(desktop);
  await page.screenshot({
    path: test.info().outputPath(`${name}-desktop.png`),
  });
  await page.setViewportSize(phone);
  await expect(stageRegion(page)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone.width);
  await page.screenshot({ path: test.info().outputPath(`${name}-phone.png`) });
  await page.setViewportSize(desktop);
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(90_000);
  resetRateLimits();
  adminPage = await signedIn(browser, admin);
  memberPage = await signedIn(browser, member);
  const { server } = await (
    await adminPage.request.post('/api/servers', {
      data: { name: 'Sahne Akşamı' },
    })
  ).json();
  serverId = server.id;
  const created = await adminPage.request.post(`/api/servers/${serverId}/channels`, {
    data: { name: 'Sahne', type: 'STAGE', categoryId: null, userLimit: 0 },
  });
  stageId = (await created.json()).channel.id;
  const { invite } = await (
    await adminPage.request.post(`/api/servers/${serverId}/invites`, {
      data: { maxUses: null, expiresInMinutes: null },
    })
  ).json();
  const signup = await adminPage.request.post('/api/admin/registration-codes', {
    data: { maxUses: 3, expiresInHours: 1 },
  });
  const code = (await signup.json()).code.code;
  expect((await memberPage.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
  for (const user of listeners) {
    const context = await browser.newContext({ viewport: desktop });
    await registerVerified(context.request, user, code);
    // Signing up already signed this context in.
    const page = await context.newPage();
    expect((await page.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
    listenerPages.push(page);
  }
});

test.afterAll(async () => {
  await adminPage.request.delete(`/api/servers/${serverId}`);
  for (const page of [adminPage, memberPage, ...listenerPages]) await page.context().close();
});

test('before the stage goes live a moderator starts it from the header and a listener sees a waiting note', async () => {
  await joinStage(adminPage);
  await expect(stageRegion(adminPage).getByRole('switch')).toHaveCount(0);
  await shoot(adminPage, 'not-live-moderator');

  await memberPage.goto(`/app/servers/${serverId}/${stageId}`);
  await expect(stageRegion(memberPage).getByText(/^Sahne şu an canlı değil\./)).toBeVisible();
  await expect(stageRegion(memberPage).getByRole('button', { name: 'Sahneyi başlat' })).toHaveCount(0);
  await shoot(memberPage, 'not-live-listener');
});

test('a live stage shows its topic, running time and the speaker as an avatar card', async () => {
  await stageRegion(adminPage).getByRole('button', { name: 'Sahneyi başlat' }).click();
  const start = adminPage.getByRole('dialog', { name: 'Sahneyi başlat' });
  await expect(start.getByRole('switch', { name: 'Sunucuya haber ver' })).toBeVisible();
  await start.getByLabel('Konu', { exact: true }).fill('Kitap kulübü: Tutunamayanlar');
  await start.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
  await adminPage.screenshot({ path: test.info().outputPath('start-dialog-desktop.png') });
  await start.getByRole('button', { name: 'Başlat', exact: true }).click();
  await expect(start).toHaveCount(0);
  await expect(stageRegion(adminPage).getByText('Kitap kulübü: Tutunamayanlar')).toBeVisible();
  await expect(stageRegion(adminPage).getByText('CANLI')).toBeVisible();
  await expect(stageRegion(adminPage).getByLabel(/^Canlı süresi: \d+:\d\d$/)).toBeVisible();
  await expect(audience(adminPage).getByText('Dinleyen kimse yok.')).toBeVisible();
  const card = speakers(adminPage).getByRole('listitem', {
    name: admin.username,
    exact: true,
  });
  await expect(card.locator('.outline-success')).toBeVisible({
    timeout: 20_000,
  });
  // An audio-only speaker is a card, not a video-sized tile.
  expect((await card.boundingBox())!.width).toBeLessThan(160);
  await shoot(adminPage, 'live-one-speaker');
});

test('two speakers and three listeners, one with a raised hand the moderator can see', async () => {
  for (const page of [memberPage, ...listenerPages]) await joinStage(page);
  const memberId = (await (await memberPage.request.get('/api/users/me')).json()).user.id;
  expect((await adminPage.request.post(`/api/stages/${stageId}/speakers/${memberId}`)).ok()).toBe(true);
  expect(
    (
      await memberPage.request.post(`/api/stages/${stageId}/invitation`, {
        data: { accept: true },
      })
    ).ok(),
  ).toBe(true);
  await stageRegion(listenerPages[1]!).getByRole('button', { name: 'El kaldır', exact: true }).click();

  await expect(speakers(adminPage).getByRole('listitem')).toHaveCount(2);
  await expect(audience(adminPage).getByRole('button')).toHaveCount(4);
  await expect(audience(adminPage).getByRole('button', { name: 'mert, el kaldırdı' })).toBeVisible();
  await expect(stageRegion(adminPage).getByText('3 dinleyici')).toBeVisible();
  await audience(adminPage).getByRole('button', { name: 'El kaldıranlar · 1' }).click();
  const manage = adminPage.getByRole('complementary', {
    name: 'Sahne yönetimi',
  });
  await expect(manage.getByRole('region', { name: 'El kaldıranlar' }).getByText('mert')).toBeVisible();
  await manage.getByRole('button', { name: 'Kapat' }).click();
  await shoot(adminPage, 'live-full-moderator');
  await shoot(listenerPages[0]!, 'live-full-listener');
});
