import { createECDH, randomBytes } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { admin, apiLog, loginAs, member, resetRateLimits } from './helpers';

// The e2e stack has a test VAPID key pair. No push reaches a device here: the subscriptions are
// made up, so the API's "push sending" log line (written once the recipients are decided, before
// delivery) is what these tests read. Runs after 05, which makes the admin and member friends.
test.describe.configure({ mode: 'serial' });

const baseURL = 'https://localhost:8443';

let owner: Page;
let guest: APIRequestContext;
let anon: APIRequestContext;
let guestId = '';
let serverId = '';
let generalId = '';
let dmId = '';

const fakeSubscription = () => ({
  endpoint: `https://sisoda-e2e.push.apple.com/3/device/${randomBytes(16).toString('hex')}`,
  keys: {
    p256dh: createECDH('prime256v1').generateKeys().toString('base64url'),
    auth: randomBytes(16).toString('base64url'),
  },
  language: 'tr',
});

// A fresh endpoint each time: a push service that rejected the previous one may still be deleting it.
async function subscribe() {
  expect((await guest.post('/api/push/subscriptions', { data: fakeSubscription() })).status()).toBe(204);
}

// How many pushes to the guest were decided for this tag so far.
function pushCount(tag: string) {
  return apiLog()
    .split('\n')
    .filter((line) => line.includes('"push sending"'))
    .map((line) => JSON.parse(line) as { userIds: string[]; tag: string })
    .filter((entry) => entry.tag === tag && entry.userIds.includes(guestId)).length;
}

// Runs `skipped` (actions that must not push) and then `pushed` (one that must): once the push
// for `pushed` is logged, the earlier ones would have been logged too.
async function expectOnePush(tag: string, skipped: () => Promise<unknown>, pushed: () => Promise<unknown>) {
  const before = pushCount(tag);
  await skipped();
  await pushed();
  await expect.poll(() => pushCount(tag)).toBeGreaterThan(before);
  expect(pushCount(tag)).toBe(before + 1);
}

const send = async (channelId: string, content: string) =>
  expect((await owner.request.post(`/api/channels/${channelId}/messages`, { data: { content } })).ok()).toBe(true);

async function guestLogin() {
  const res = await guest.post('/api/auth/login', { data: { email: member.email, password: member.password } });
  expect(res.ok()).toBe(true);
}

async function guestPresence() {
  const { members } = (await (await owner.request.get(`/api/servers/${serverId}/members`)).json()) as {
    members: { user: { id: string }; presence: string }[];
  };
  return members.find((m) => m.user.id === guestId)?.presence;
}

test.beforeAll(async ({ browser, playwright }) => {
  resetRateLimits();
  // Earlier spec files leave their tabs open in this worker; an open tab means "no push".
  await Promise.all(browser.contexts().map((context) => context.close()));
  owner = await (await browser.newContext()).newPage();
  await loginAs(owner, admin);
  // No page and so no socket: to the API the guest has the app closed.
  guest = await playwright.request.newContext({ baseURL, ignoreHTTPSErrors: true });
  anon = await playwright.request.newContext({ baseURL, ignoreHTTPSErrors: true });
  await guestLogin();
  guestId = (await (await guest.get('/api/users/me')).json()).user.id;

  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Bildirim Odası' } })).json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  const { invite } = await (await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  expect((await guest.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
  // DMs need a friendship; earlier spec files usually leave one, but this file must not depend on them.
  const ownerId = (await (await owner.request.get('/api/users/me')).json()).user.id;
  await owner.request.delete(`/api/blocks/${guestId}`);
  await guest.delete(`/api/blocks/${ownerId}`);
  await owner.request.post('/api/relationships', { data: { username: member.username } });
  await guest.put(`/api/relationships/${ownerId}/accept`);
  dmId = (await (await owner.request.post('/api/dms', { data: { userIds: [guestId] } })).json()).channel.id;
});

// These tests send more messages than the 10-per-10-seconds limit allows.
test.beforeEach(() => resetRateLimits());

test.afterAll(async () => {
  await owner.request.delete(`/api/servers/${serverId}`);
  await owner.context().close();
});

test('the public key is for signed-in people, and bots get no push routes', async () => {
  expect((await anon.get('/api/push/key')).status()).toBe(401);
  expect((await anon.post('/api/push/subscriptions', { data: fakeSubscription() })).status()).toBe(401);
  const { publicKey } = await (await guest.get('/api/push/key')).json();
  expect(publicKey).toMatch(/^B[\w-]{86}$/);

  const created = await (await owner.request.post('/api/bots', { data: { username: `push_bot_${Date.now().toString(36)}` } })).json();
  const headers = { Authorization: `Bot ${created.token}` };
  expect((await anon.get('/api/push/key', { headers })).status()).toBe(403);
  // Subscriptions belong to a login session, which bots don't have.
  expect((await anon.post('/api/push/subscriptions', { headers, data: fakeSubscription() })).status()).toBe(401);
  expect((await anon.delete('/api/push/subscriptions', { headers, data: { endpoint: 'x' } })).status()).toBe(401);
  await owner.request.delete(`/api/bots/${created.bot.user.id}`);
});

test('only https endpoints of known push services with well-formed keys are stored', async () => {
  const valid = fakeSubscription();
  const invalid = [
    { ...valid, endpoint: valid.endpoint.replace('https:', 'http:') },
    { ...valid, endpoint: 'https://example.com/push/1' },
    { ...valid, endpoint: 'https://push.apple.com.example.com/push/1' },
    { ...valid, endpoint: `https://fcm.googleapis.com/fcm/send/${'a'.repeat(1100)}` },
    { ...valid, keys: { ...valid.keys, p256dh: 'kısa' } },
    { ...valid, keys: { p256dh: valid.keys.p256dh } },
    { ...valid, language: 'de' },
  ];
  for (const data of invalid) expect((await guest.post('/api/push/subscriptions', { data })).status()).toBe(400);

  expect((await guest.post('/api/push/subscriptions', { data: valid })).status()).toBe(204);
  // The same browser subscribing again updates its row.
  expect((await guest.post('/api/push/subscriptions', { data: { ...valid, language: 'en' } })).status()).toBe(204);
  // Someone else can't remove it.
  expect((await owner.request.delete('/api/push/subscriptions', { data: { endpoint: valid.endpoint } })).status()).toBe(204);

  const exported = await (await guest.get('/api/users/me/export')).json();
  const entries = exported.pushSubscriptions as { service: string }[];
  expect(entries.filter((e) => e.service === 'sisoda-e2e.push.apple.com').length).toBeGreaterThan(0);
  expect(JSON.stringify(exported)).not.toContain(valid.endpoint);

  expect((await guest.delete('/api/push/subscriptions', { data: { endpoint: valid.endpoint } })).status()).toBe(204);
});

test('a DM pushes to a closed app, not while it is open or on Do Not Disturb', async ({ browser }) => {
  await subscribe();
  await expectOnePush(dmId, async () => {}, () => send(dmId, 'uygulama kapalıyken'));

  await expectOnePush(
    dmId,
    async () => {
      expect((await guest.patch('/api/users/me', { data: { status: 'DND' } })).ok()).toBe(true);
      await send(dmId, 'rahatsız etmeyin');
      expect((await guest.patch('/api/users/me', { data: { status: 'ONLINE' } })).ok()).toBe(true);
    },
    () => send(dmId, 'durum geri açıldı'),
  );

  const tab = await (await browser.newContext()).newPage();
  await loginAs(tab, member);
  await expect.poll(guestPresence).not.toBe('OFFLINE');
  await expectOnePush(
    dmId,
    async () => {
      await send(dmId, 'sekme açıkken');
      await tab.context().close();
      await expect.poll(guestPresence).toBe('OFFLINE');
    },
    () => send(dmId, 'sekme kapandı'),
  );
});

test('a tab left in the background no longer holds back pushes', async ({ browser }) => {
  await subscribe();
  const tab = await (await browser.newContext()).newPage();
  await loginAs(tab, member);
  await expect.poll(guestPresence).not.toBe('OFFLINE');
  await expectOnePush(
    dmId,
    () => send(dmId, 'sekme önde'),
    async () => {
      // The tab goes to the background, as when the person switches to another window.
      await tab.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await tab.waitForTimeout(500);
      await send(dmId, 'sekme arkada');
    },
  );
  await tab.context().close();
});

test('server channels push mentions by default and follow the notification settings', async () => {
  await subscribe();
  await expectOnePush(generalId, () => send(generalId, 'herkese merhaba'), () => send(generalId, `<@${guestId}> bakar mısın`));

  const setLevel = async (scopeId: string, data: Record<string, unknown>) =>
    expect((await guest.put(`/api/notification-settings/${scopeId}`, { data })).ok()).toBe(true);
  await expectOnePush(
    generalId,
    async () => {
      await setLevel(serverId, { level: 'NONE', muted: false });
      await send(generalId, `<@${guestId}> sessizde`);
      await setLevel(serverId, { level: 'ALL', muted: false });
    },
    () => send(generalId, 'tüm mesajlar açık'),
  );
  await setLevel(serverId, { level: null, muted: false });

  await expectOnePush(
    dmId,
    async () => {
      await setLevel(dmId, { level: null, muted: true });
      await send(dmId, 'susturulmuş DM');
      await setLevel(dmId, { level: null, muted: false });
    },
    () => send(dmId, 'susturma kalktı'),
  );
});

test('an incoming call rings as a push', async () => {
  await subscribe();
  await expectOnePush(`call:${dmId}`, async () => {}, async () => {
    expect((await owner.request.post(`/api/dms/${dmId}/call`, { data: { video: false } })).status()).toBe(204);
  });
  expect((await guest.post(`/api/dms/${dmId}/call/decline`)).status()).toBe(204);
});

test('logging out removes the subscriptions of that session', async () => {
  await subscribe();
  expect((await guest.post('/api/auth/logout')).ok()).toBe(true);
  await guestLogin();
  const exported = await (await guest.get('/api/users/me/export')).json();
  expect(exported.pushSubscriptions).toEqual([]);
});

test('phone app devices belong to a login session', async () => {
  const device = { platform: 'android', token: 'fcm-token-for-test_1234567890', language: 'tr' };
  expect((await anon.put('/api/push/devices', { data: device })).status()).toBe(401);
  expect((await guest.put('/api/push/devices', { data: device })).status()).toBe(204);
  expect((await guest.delete('/api/push/devices', { data: { token: device.token } })).status()).toBe(204);
});
