import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { io } from 'socket.io-client';
import { admin, latestMailLink, loginAs, member, resetRateLimits } from './helpers';

// Runs after 01, which signs the admin and the member up as adults through the UI.
test.describe.configure({ mode: 'serial' });

const mailpit = 'http://localhost:18025/api/v1';
const year = new Date().getUTCFullYear();

const child = { email: 'cocuk@ornek.test', username: 'cocuk', password: 'cocuk-sifre-1' };
const minor = { email: 'genc@ornek.test', username: 'genc', password: 'genc-sifre-1' };
const adult = { email: 'yetiskin@ornek.test', username: 'yetiskin', password: 'yetiskin-sifre-1' };
const late = { email: 'eski@ornek.test', username: 'eski', password: 'eski-sifre-1' };

let adminApi: APIRequestContext;
let memberApi: APIRequestContext;
let minorApi: APIRequestContext;
let adultApi: APIRequestContext;
let code = '';
const ids: Record<string, string> = {};

async function signedInPage(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, user);
  return page;
}

const signedIn = async (browser: Browser, user: { email: string; password: string }) => (await signedInPage(browser, user)).request;

function registerApi(api: APIRequestContext, user: typeof minor, birthYear?: number) {
  return api.post('/api/auth/register', { data: { ...user, inviteCode: code, acceptTerms: true, birthYear } });
}

async function registerVerified(browser: Browser, user: typeof minor, birthYear?: number) {
  const api = (await browser.newContext()).request;
  const res = await registerApi(api, user, birthYear);
  expect(res.status()).toBe(201);
  const token = new URLSearchParams((await latestMailLink(user.email, '/verify-email')).split('?')[1]).get('token');
  expect((await api.post('/api/auth/verify-email', { data: { token } })).status()).toBe(204);
  return api;
}

const me = async (api: APIRequestContext) => (await (await api.get('/api/users/me')).json()).user;

async function befriend(from: APIRequestContext, to: APIRequestContext, toUser: { username: string }, fromId: string) {
  expect((await from.post('/api/relationships', { data: { username: toUser.username } })).ok()).toBe(true);
  expect((await to.put(`/api/relationships/${fromId}/accept`)).ok()).toBe(true);
}

async function mails(to: string, subject: string) {
  const search = await fetch(`${mailpit}/search?query=${encodeURIComponent(`to:"${to}" subject:"${subject}"`)}`).then((r) => r.json());
  return (search.messages ?? []) as { ID: string }[];
}

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  adminApi = await signedIn(browser, admin);
  memberApi = await signedIn(browser, member);
  const res = await adminApi.post('/api/admin/registration-codes', { data: { maxUses: 5, expiresInHours: 1 } });
  code = (await res.json()).code.code;
  ids.admin = (await me(adminApi)).id;
  ids.member = (await me(memberApi)).id;
});

test('signup refuses a 12-year-old and accepts a 15-year-old as a minor', async ({ browser }) => {
  const refused = await registerApi((await browser.newContext()).request, child, year - 13);
  expect(refused.status()).toBe(400);
  expect((await refused.json()).error.fields.birthYear).toBe("Sisoda'yı kullanmak için en az 13 yaşında olmalısın.");

  minorApi = await registerVerified(browser, minor, year - 16);
  const minorMe = await me(minorApi);
  expect(minorMe).toMatchObject({ birthYear: year - 16, minor: true, ageConfirmed: false });
  ids.minor = minorMe.id;

  adultApi = await registerVerified(browser, adult, year - 31);
  const adultMe = await me(adultApi);
  expect(adultMe).toMatchObject({ birthYear: year - 31, minor: false });
  ids.adult = adultMe.id;

  // Public user objects never carry the birth year.
  const profile = await (await adultApi.get(`/api/users/${ids.minor}/profile`)).json();
  expect(JSON.stringify(profile)).not.toContain('birthYear');
  expect(JSON.stringify(profile)).not.toContain('"minor"');
});

test('an adult who is not a friend cannot reach the minor in DMs until they are friends', async () => {
  const before = await adultApi.post('/api/dms', { data: { userIds: [ids.minor] } });
  expect(before.status()).toBe(400);
  expect((await before.json()).error.code).toBe('VALIDATION');

  await befriend(adultApi, minorApi, minor, ids.adult);
  const after = await adultApi.post('/api/dms', { data: { userIds: [ids.minor] } });
  expect(after.status()).toBe(201);

  // The adult's other friend is a stranger to the minor, so a group with both is refused.
  await befriend(adultApi, memberApi, member, ids.adult);
  const group = await adultApi.post('/api/dms', { data: { userIds: [ids.minor, ids.member] } });
  expect(group.status()).toBe(400);
  await befriend(adultApi, adminApi, admin, ids.adult);
  const adultsOnly = await adultApi.post('/api/dms', { data: { userIds: [ids.member, ids.admin] } });
  expect(adultsOnly.status()).toBe(201);
  const { channel } = await adultsOnly.json();
  expect((await adultApi.put(`/api/dms/${channel.id}/recipients/${ids.minor}`)).status()).toBe(400);
});

test('a minor cannot confirm being 18 or change their birth year', async () => {
  expect((await minorApi.post('/api/users/me/age-confirm')).status()).toBe(403);
  expect((await me(minorApi)).ageConfirmed).toBe(false);
  expect((await minorApi.put('/api/users/me/birth-year', { data: { birthYear: year - 31 } })).status()).toBe(409);
  expect((await me(minorApi)).birthYear).toBe(year - 16);
});

test('a child-safety report skips the server moderators, reaches the admin and emails them', async () => {
  const { server } = await (await memberApi.post('/api/servers', { data: { name: 'Güvenlik Odası' } })).json();
  const generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  const { invite } = await (await memberApi.post(`/api/servers/${server.id}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  expect((await minorApi.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
  expect((await adultApi.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
  const sent = await adultApi.post(`/api/channels/${generalId}/messages`, { data: { content: 'uygunsuz teklif mesajı' } });
  const messageId = (await sent.json()).message.id;

  const adminMailsBefore = (await mails(admin.email, 'çocuk güvenliği')).length;
  const generalMailsBefore = (await mails(admin.email, 'Sisoda: yeni şikayet')).length;
  const general = await minorApi.post('/api/reports', { data: { messageId, reason: 'genel şikayet' } });
  expect(general.status()).toBe(201);
  expect((await general.json()).report.category).toBe('GENERAL');
  const childSafety = await minorApi.post('/api/reports', { data: { messageId, reason: 'çocuğa yönelik taciz', category: 'CHILD_SAFETY' } });
  expect(childSafety.status()).toBe(201);
  const reportId = (await childSafety.json()).report.id;

  const { reports: serverReports } = await (await memberApi.get(`/api/servers/${server.id}/reports`)).json();
  expect(serverReports.map((r: { reason: string }) => r.reason)).toEqual(['genel şikayet']);
  expect((await memberApi.patch(`/api/reports/${reportId}`, { data: { status: 'DISMISSED' } })).status()).toBe(404);

  const { reports: flagged } = await (await adminApi.get('/api/admin/reports?category=CHILD_SAFETY')).json();
  expect(flagged).toHaveLength(1);
  expect(flagged[0]).toMatchObject({ id: reportId, category: 'CHILD_SAFETY', reason: 'çocuğa yönelik taciz', messageContent: 'uygunsuz teklif mesajı' });
  const { reports: queue } = await (await adminApi.get('/api/admin/reports')).json();
  expect(queue[0].id).toBe(reportId);

  await expect.poll(async () => (await mails(admin.email, 'çocuk güvenliği')).length).toBe(adminMailsBefore + 1);
  // Server reports reach the admins too, so none waits past 24 hours.
  await expect.poll(async () => (await mails(admin.email, 'Sisoda: yeni şikayet')).length).toBe(generalMailsBefore + 1);
  const [latest] = await mails(admin.email, 'çocuk güvenliği');
  const message = await fetch(`${mailpit}/message/${latest!.ID}`).then((r) => r.json());
  expect(message.Text).toContain('/app/settings/reports');
  expect(message.Text).not.toContain('uygunsuz teklif');
  expect(message.Text).not.toContain('çocuğa yönelik taciz');
});

test('an existing user without a birth year keeps working and can set it once', async ({ browser }) => {
  const lateApi = await registerVerified(browser, late);
  expect(await me(lateApi)).toMatchObject({ birthYear: null, minor: false });
  expect((await lateApi.post('/api/users/me/age-confirm')).ok()).toBe(true);
  expect((await me(lateApi)).ageConfirmed).toBe(true);

  expect((await lateApi.put('/api/users/me/birth-year', { data: { birthYear: year - 13 } })).status()).toBe(400);
  const set = await lateApi.put('/api/users/me/birth-year', { data: { birthYear: year - 17 } });
  expect(set.ok()).toBe(true);
  // A minor's year takes back the earlier 18+ confirmation.
  expect((await set.json()).user).toMatchObject({ birthYear: year - 17, minor: true, ageConfirmed: false });
  expect((await lateApi.put('/api/users/me/birth-year', { data: { birthYear: year - 40 } })).status()).toBe(409);
  expect((await me(lateApi)).birthYear).toBe(year - 17);
});

test('an age-restricted channel keeps its live messages and its voice from minors', async () => {
  const { server } = await (await memberApi.post('/api/servers', { data: { name: 'Yetişkin Odası' } })).json();
  const textId = server.channels.find((c: { type: string }) => c.type === 'TEXT').id;
  const voiceId = server.channels.find((c: { type: string }) => c.type === 'VOICE').id;
  const { invite } = await (await memberApi.post(`/api/servers/${server.id}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  for (const api of [minorApi, adultApi]) expect((await api.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
  for (const channelId of [textId, voiceId]) {
    expect((await memberApi.patch(`/api/servers/${server.id}/channels/${channelId}`, { data: { nsfw: true } })).ok()).toBe(true);
  }
  expect((await adultApi.post('/api/users/me/age-confirm')).ok()).toBe(true);
  expect((await memberApi.post('/api/users/me/age-confirm')).ok()).toBe(true);

  const socketOf = async (api: APIRequestContext) => {
    const { cookies } = await api.storageState();
    const socket = io('https://localhost:8443', {
      path: '/socket.io',
      transports: ['websocket'],
      rejectUnauthorized: false,
      extraHeaders: { cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; ') },
    });
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve());
      socket.once('connect_error', reject);
    });
    const seen: string[] = [];
    socket.on('message:created', ({ message }: { message: { content: string } }) => seen.push(message.content));
    return { socket, seen };
  };
  const minorSocket = await socketOf(minorApi);
  const adultSocket = await socketOf(adultApi);
  expect((await memberApi.post(`/api/channels/${textId}/messages`, { data: { content: 'yetişkin içerik' } })).status()).toBe(201);
  await expect.poll(() => adultSocket.seen).toContain('yetişkin içerik');
  expect(minorSocket.seen).not.toContain('yetişkin içerik');
  minorSocket.socket.disconnect();
  adultSocket.socket.disconnect();

  expect((await minorApi.post(`/api/voice/${voiceId}/token`, { data: { e2ee: true } })).status()).toBe(403);
  expect((await adultApi.post(`/api/voice/${voiceId}/token`, { data: { e2ee: true } })).ok()).toBe(true);
});

test('the signup form shows the age limit on the birth year field', async ({ browser }) => {
  const page = await (await browser.newContext()).newPage();
  await page.goto(`/register?code=${code}`);
  const yearField = page.getByLabel('Doğum yılı');
  await expect(yearField).toHaveAccessibleDescription(/Yaşını doğrulamak için kimlik istemiyoruz; yalnızca doğum yılını soruyoruz\./);
  await page.getByLabel('E-posta').fill('kucuk@ornek.test');
  await page.getByLabel('Kullanıcı adı').fill('kucuk');
  await page.getByLabel('Şifre').fill('kucuk-sifre-1');
  await yearField.fill(String(year - 13));
  await page.getByRole('checkbox', { name: /kabul ediyorum/ }).check();
  await page.getByRole('button', { name: 'Hesap oluştur' }).click();
  await expect(yearField).toHaveAccessibleDescription(/en az 13 yaşında olmalısın/);
  await expect(page).toHaveURL(/\/register/);
  await page.context().close();
});

async function sharedServer(name: string, members: APIRequestContext[]) {
  const { server } = await (await memberApi.post('/api/servers', { data: { name } })).json();
  const { invite } = await (await memberApi.post(`/api/servers/${server.id}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  for (const api of members) expect((await api.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
  return { serverId: server.id as string, textId: server.channels.find((c: { type: string }) => c.type === 'TEXT').id as string };
}

test('a minor sees an 18+ channel as closed, with no way to confirm', async ({ browser }) => {
  const { serverId, textId } = await sharedServer('Kapalı Oda', [minorApi]);
  expect((await memberApi.patch(`/api/servers/${serverId}/channels/${textId}`, { data: { nsfw: true } })).ok()).toBe(true);
  const page = await signedInPage(browser, minor);
  await page.goto(`/app/servers/${serverId}/${textId}`);
  await expect(page.getByText('Bu kanal 18 yaşından küçükler için kapalı.')).toBeVisible();
  await expect(page.getByRole('button', { name: '18 yaşından büyüğüm' })).toHaveCount(0);
  await page.context().close();
});

test('a child-safety report from the report dialog is flagged in the admin queue', async ({ browser }) => {
  resetRateLimits();
  const { serverId, textId } = await sharedServer('Rapor Odası', [minorApi, adultApi]);
  expect((await adultApi.post(`/api/channels/${textId}/messages`, { data: { content: 'rahatsız edici özel teklif' } })).ok()).toBe(true);

  const page: Page = await signedInPage(browser, minor);
  await page.goto(`/app/servers/${serverId}/${textId}`);
  const message = page.getByRole('log', { name: 'Mesajlar' }).getByRole('article').filter({ hasText: 'rahatsız edici özel teklif' });
  await message.click({ position: { x: 5, y: 5 } });
  await message.getByRole('toolbar', { name: 'Mesaj işlemleri' }).getByRole('button', { name: 'Diğer' }).click();
  await page.getByRole('menuitem', { name: 'Rapor et' }).click();
  const dialog = page.getByRole('dialog', { name: 'Rapor et' });
  await expect(dialog.getByRole('radio', { name: 'Genel' })).toBeChecked();
  await dialog.getByRole('radio', { name: /^Çocuk güvenliği/ }).check();
  await expect(dialog.getByText('Doğrudan Sisoda ekibine gider, sunucu moderatörleri görmez.')).toBeVisible();
  await dialog.getByLabel('Ayrıntı').fill('beni rahatsız ediyor');
  await dialog.getByRole('button', { name: 'Rapor et' }).click();
  await expect(page.getByText('Raporun iletildi, teşekkürler.')).toBeVisible();
  await page.context().close();

  const adminPage = await signedInPage(browser, admin);
  await adminPage.goto('/app/settings/reports');
  await adminPage.getByRole('checkbox', { name: 'Yalnızca çocuk güvenliği raporları' }).check();
  const item = adminPage.getByRole('listitem').filter({ hasText: 'Çocuk güvenliği: beni rahatsız ediyor' });
  await expect(item).toBeVisible();
  await expect(item.getByText('Çocuk güvenliği', { exact: true })).toBeVisible();
  await expect(item).toContainText('rahatsız edici özel teklif');
  await adminPage.context().close();
});
