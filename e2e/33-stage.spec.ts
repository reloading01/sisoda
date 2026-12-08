import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// The owner (admin) is a stage moderator; the member has no voice moderation bits and listens.
// A recorded voice as the microphone, so the speaking ring lights up (see 24-voice-speech).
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

const topic = 'Haftalık soru cevap';

let adminPage: Page;
let memberPage: Page;
let serverId = '';
let stageId = '';
let adminId = '';
let memberId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, user);
  return page;
}

// The video grant a token carries, read from the JWT's payload.
async function grantOf(page: Page) {
  const res = await page.request.post(`/api/voice/${stageId}/token`, { data: { e2ee: true } });
  expect(res.ok()).toBe(true);
  const { token } = await res.json();
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).video as { canPublish?: boolean };
}

const stageRegion = (page: Page) => page.getByRole('region', { name: 'Sahne', exact: true });
const speakers = (page: Page) => stageRegion(page).getByRole('region', { name: 'Konuşmacılar' });
const audience = (page: Page) => stageRegion(page).getByRole('region', { name: 'Dinleyiciler' });
const channelList = (page: Page) => page.getByRole('navigation', { name: 'Kanallar' });
const connectedStatus = (page: Page) => page.getByRole('region', { name: 'Ses bağlantısı' }).getByRole('status');

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  adminPage = await signedIn(browser, admin);
  memberPage = await signedIn(browser, member);
  adminId = (await (await adminPage.request.get('/api/users/me')).json()).user.id;
  memberId = (await (await memberPage.request.get('/api/users/me')).json()).user.id;
  const { server } = await (await adminPage.request.post('/api/servers', { data: { name: 'Sahne Sunucusu' } })).json();
  serverId = server.id;
  const created = await adminPage.request.post(`/api/servers/${serverId}/channels`, {
    data: { name: 'Sahne', type: 'STAGE', categoryId: null, userLimit: 2 },
  });
  expect(created.status()).toBe(201);
  stageId = (await created.json()).channel.id;
  const { invite } = await (
    await adminPage.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })
  ).json();
  expect((await memberPage.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
});

test.afterAll(async () => {
  await adminPage.request.delete(`/api/servers/${serverId}`);
  await adminPage.context().close();
  await memberPage.context().close();
});

test('a plain member can neither start a stage nor invite anyone to speak', async () => {
  expect((await memberPage.request.post(`/api/stages/${stageId}/start`, { data: { topic } })).status()).toBe(403);
  expect((await memberPage.request.post(`/api/stages/${stageId}/speakers/${adminId}`)).status()).toBe(403);
  expect((await memberPage.request.delete(`/api/stages/${stageId}/participants/${adminId}`)).status()).toBe(403);
  // A listener's token cannot publish anything.
  expect((await grantOf(memberPage)).canPublish).toBe(false);
});

test('a moderator starts the stage and the channel list shows it live', async () => {
  await adminPage.goto(`/app/servers/${serverId}`);
  await channelList(adminPage).getByRole('link', { name: 'Sahne', exact: true }).click();
  await expect(connectedStatus(adminPage)).toHaveText('Ses bağlantısı kuruldu', { timeout: 20_000 });
  await expect(speakers(adminPage).getByRole('listitem', { name: admin.username, exact: true })).toBeVisible();

  await stageRegion(adminPage).getByRole('button', { name: 'Sahneyi başlat' }).click();
  const start = adminPage.getByRole('dialog', { name: 'Sahneyi başlat' });
  await start.getByLabel('Konu', { exact: true }).fill(topic);
  await start.getByRole('switch', { name: 'Sunucuya haber ver' }).check();
  await start.getByRole('button', { name: 'Başlat', exact: true }).click();
  await expect(stageRegion(adminPage).getByText(topic)).toBeVisible();

  await memberPage.goto(`/app/servers/${serverId}`);
  await expect(channelList(memberPage).getByText('CANLI')).toBeVisible();
  await expect(channelList(memberPage).getByText(topic)).toBeVisible();
  expect((await adminPage.request.post(`/api/stages/${stageId}/start`, { data: { topic } })).status()).toBe(409);
});

test('the audience listens without a microphone', async () => {
  await channelList(memberPage).getByRole('link', { name: 'Sahne', exact: true }).click();
  await expect(connectedStatus(memberPage)).toHaveText('Ses bağlantısı kuruldu', { timeout: 20_000 });
  await expect(audience(adminPage).getByRole('button', { name: member.username, exact: true })).toBeVisible();
  await expect(memberPage.getByRole('button', { name: /^Dinleyicisin/ }).first()).toBeDisabled();
  expect((await grantOf(memberPage)).canPublish).toBe(false);
});

test('a raised hand is invited, accepted and heard by the others', async () => {
  await stageRegion(memberPage).getByRole('button', { name: 'El kaldır', exact: true }).click();
  await expect(audience(adminPage).getByRole('button', { name: `${member.username}, el kaldırdı` })).toBeVisible();

  await adminPage.getByRole('button', { name: 'Sahne yönetimi' }).click();
  const manage = adminPage.getByRole('complementary', { name: 'Sahne yönetimi' });
  await manage.getByRole('region', { name: 'El kaldıranlar' }).getByRole('button', { name: 'Konuşmaya davet et' }).click();

  const prompt = stageRegion(memberPage).getByRole('status').filter({ hasText: 'konuşmaya davet etti' });
  await expect(prompt).toBeVisible();
  await prompt.getByRole('button', { name: 'Konuşmacı ol' }).click();
  await expect(speakers(memberPage).getByRole('listitem', { name: member.username, exact: true })).toBeVisible();
  // LiveKit now allows the microphone, so the toggle is the ordinary one again.
  await expect(memberPage.getByRole('button', { name: 'Mikrofonu kapat' }).first()).toBeEnabled({ timeout: 15_000 });
  const memberTile = speakers(adminPage).getByRole('listitem', { name: member.username, exact: true });
  await expect(memberTile.locator('.outline-success')).toBeVisible({ timeout: 20_000 });
});

test('a moderator moves a speaker back and removes them from the stage', async () => {
  const manage = adminPage.getByRole('complementary', { name: 'Sahne yönetimi' });
  await manage.getByRole('region', { name: 'Konuşmacılar' }).getByRole('button', { name: 'Dinleyicilere al' }).click();
  await expect(audience(memberPage).getByRole('button', { name: member.username, exact: true })).toBeVisible();
  await expect(memberPage.getByRole('button', { name: /^Dinleyicisin/ }).first()).toBeDisabled({ timeout: 15_000 });
  expect((await adminPage.request.post(`/api/stages/${stageId}/invitation`, { data: { accept: true } })).status()).toBe(404);

  await manage.getByRole('button', { name: 'Kapat' }).click();
  await audience(adminPage).getByRole('button', { name: member.username, exact: true }).click();
  await adminPage.getByRole('menuitem', { name: 'Sahneden çıkar' }).click();
  await expect(memberPage.getByRole('region', { name: 'Ses bağlantısı' }).getByText('Ses bağlantısı kesildi')).toBeVisible({
    timeout: 15_000,
  });
  await expect(audience(adminPage).getByRole('button', { name: member.username, exact: true })).toHaveCount(0);
  expect((await memberPage.request.delete(`/api/stages/${stageId}/speakers/${memberId}`)).status()).toBe(404);
});

test('ending the stage takes it off the channel list', async () => {
  await stageRegion(adminPage).getByRole('button', { name: 'Sahneyi bitir' }).click();
  await expect(stageRegion(adminPage).getByRole('button', { name: 'Sahneyi başlat' })).toBeVisible();
  await expect(channelList(memberPage).getByText('CANLI')).toHaveCount(0);
  // The moderator keeps their speaker seat after the end.
  await expect(speakers(adminPage).getByRole('listitem', { name: admin.username, exact: true })).toBeVisible();
});
