import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { admin, fcmMessages, loginAs, member, resetRateLimits, sql } from './helpers';

// The phone app's notifications are drawn from FCM data messages (apps/api/src/push.ts); the e2e
// stack sends them to e2e/fcm-mock.mjs, which these tests read. The guest has no socket open, so to
// the API their phone is the only place they can be reached.
test.describe.configure({ mode: 'serial' });

const baseURL = 'https://localhost:8443';

let owner: Page;
let guest: APIRequestContext;
let guestId = '';
let serverId = '';
let generalId = '';
let dmId = '';
const token = `e2e-phone-token-${Date.now().toString(36)}`;

type Sent = ReturnType<typeof fcmMessages>[number];
const toPhone = (type: string) => fcmMessages().filter((m) => m.token === token && m.data.type === type);

async function arrived(type: string, match: (data: Record<string, string>) => boolean): Promise<Sent> {
  await expect.poll(() => toPhone(type).some((m) => match(m.data)), { message: `${type} push` }).toBe(true);
  return toPhone(type).find((m) => match(m.data))!;
}

async function send(channelId: string, content: string) {
  const res = await owner.request.post(`/api/channels/${channelId}/messages`, { data: { content } });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { message: { id: string } }).message.id;
}

test.beforeAll(async ({ browser, playwright }) => {
  resetRateLimits();
  // Tabs left open by earlier spec files would count as the guest being in front of a client.
  await Promise.all(browser.contexts().map((context) => context.close()));
  owner = await (await browser.newContext()).newPage();
  await loginAs(owner, admin);
  guest = await playwright.request.newContext({ baseURL, ignoreHTTPSErrors: true });
  expect((await guest.post('/api/auth/login', { data: { email: member.email, password: member.password } })).ok()).toBe(true);
  guestId = (await (await guest.get('/api/users/me')).json()).user.id;
  expect((await guest.put('/api/push/devices', { data: { platform: 'android', token, language: 'tr' } })).status()).toBe(204);

  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Telefon Odası' } })).json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  const { invite } = await (await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  expect((await guest.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
  const ownerId = (await (await owner.request.get('/api/users/me')).json()).user.id;
  await owner.request.delete(`/api/blocks/${guestId}`);
  await guest.delete(`/api/blocks/${ownerId}`);
  await owner.request.post('/api/relationships', { data: { username: member.username } });
  await guest.put(`/api/relationships/${ownerId}/accept`);
  dmId = (await (await owner.request.post('/api/dms', { data: { userIds: [guestId] } })).json()).channel.id;
});

test.beforeEach(() => resetRateLimits());

test.afterAll(async () => {
  await guest.delete('/api/push/devices', { data: { token } });
  await owner.request.delete(`/api/servers/${serverId}`);
  await owner.context().close();
});

test('a DM reaches the phone with what its conversation notification needs', async () => {
  const messageId = await send(dmId, 'Telefona ||gizli|| selam');
  const { data, android } = await arrived('message', (d) => d.messageId === messageId);
  expect(android.priority).toBe('HIGH');
  expect(data).toMatchObject({
    tag: dmId,
    kind: 'dm',
    // A one-to-one DM: the sender's name is the conversation's.
    conversation: '',
    authorUsername: admin.username,
    text: 'Telefona ▮▮▮▮ selam',
    url: `/app/dm/${dmId}`,
    origin: baseURL,
    lang: 'tr',
  });
  expect(Number(data.sentAt)).toBeGreaterThan(Date.now() - 60_000);
  expect(data.authorName).not.toBe('');
});

test('edits and deletes of a pushed message reach the phone', async () => {
  const messageId = await send(dmId, 'ilk hâli');
  await arrived('message', (d) => d.messageId === messageId);
  expect((await owner.request.patch(`/api/channels/${dmId}/messages/${messageId}`, { data: { content: 'düzeltilmiş hâli' } })).ok()).toBe(true);
  const edit = await arrived('edit', (d) => d.messageId === messageId);
  expect(edit.data).toMatchObject({ tag: dmId, text: 'düzeltilmiş hâli' });
  expect(edit.android.priority).toBe('NORMAL');
  expect((await owner.request.delete(`/api/channels/${dmId}/messages/${messageId}`)).status()).toBe(204);
  await arrived('remove', (d) => d.tag === dmId && d.messageIds.split(',').includes(messageId));
});

test('with message previews off the phone gets who wrote but not what', async () => {
  expect((await guest.patch('/api/users/me/preferences', { data: { notificationPreview: false } })).ok()).toBe(true);
  try {
    const messageId = await send(dmId, 'bunu kilit ekranı görmesin');
    const { data } = await arrived('message', (d) => d.messageId === messageId);
    expect(data).toMatchObject({ authorUsername: admin.username, text: 'Yeni mesaj' });
    expect(JSON.stringify(data)).not.toContain('kilit ekranı');
    expect((await owner.request.patch(`/api/channels/${dmId}/messages/${messageId}`, { data: { content: 'yine görmesin' } })).ok()).toBe(true);
    // Edits are pushed right after the response; give one the time it would take to arrive.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(toPhone('edit').some((m) => m.data.messageId === messageId)).toBe(false);
  } finally {
    await guest.patch('/api/users/me/preferences', { data: { notificationPreview: true } });
  }
});

test('reading the conversation on the web clears it from the phone once', async ({ browser }) => {
  const messageId = await send(dmId, 'web sekmesinde okunacak');
  await arrived('message', (d) => d.messageId === messageId);

  const tab = await (await browser.newContext()).newPage();
  await loginAs(tab, member);
  await tab.goto(`/app/dm/${dmId}`);
  await expect(tab.getByText('web sekmesinde okunacak')).toBeVisible();
  const read = await arrived('read', (d) => d.tag === dmId && d.lastReadMessageId === messageId);
  expect(read.android.priority).toBe('NORMAL');
  await tab.context().close();

  // Nothing is left on the phone, so reading again sends nothing; a later message proves the order.
  const reads = toPhone('read').length;
  expect((await guest.post(`/api/channels/${dmId}/read`, { data: { messageId } })).status()).toBe(204);
  const next = await send(dmId, 'sonraki');
  await arrived('message', (d) => d.messageId === next);
  expect(toPhone('read').length).toBe(reads);
});

test('server channels push mentions with the channel as the title and follow its notification setting', async () => {
  const plain = await send(generalId, 'herkese günaydın');
  const mention = await send(generalId, `<@${guestId}> bakar mısın`);
  const { data } = await arrived('message', (d) => d.messageId === mention);
  expect(data).toMatchObject({ tag: generalId, kind: 'mention', conversation: 'Telefon Odası / #genel', text: `@${member.username} bakar mısın` });
  expect(toPhone('message').some((m) => m.data.messageId === plain)).toBe(false);
  const pushed = (messageId: string) => toPhone('message').some((m) => m.data.messageId === messageId);

  // As on Discord, a muted channel still lets mentions through; "nothing" holds back even those.
  const setting = (level: string | null, muted: boolean) => guest.put(`/api/notification-settings/${generalId}`, { data: { level, muted } });
  expect((await setting('ALL', true)).ok()).toBe(true);
  const mutedPlain = await send(generalId, 'susturulmuş kanalda sohbet');
  const mutedMention = await send(generalId, `<@${guestId}> susturulmuşken`);
  await arrived('message', (d) => d.messageId === mutedMention);
  expect(pushed(mutedPlain)).toBe(false);

  expect((await setting('NONE', false)).ok()).toBe(true);
  const silenced = await send(generalId, `<@${guestId}> hiçbiri seçiliyken`);
  expect((await setting(null, false)).ok()).toBe(true);
  const after = await send(generalId, `<@${guestId}> ayar sıfırlandı`);
  await arrived('message', (d) => d.messageId === after);
  expect(pushed(silenced)).toBe(false);
});

test('a ringing call reaches the phone and stops there when declined elsewhere', async () => {
  expect((await owner.request.post(`/api/dms/${dmId}/call`, { data: { video: true } })).status()).toBe(204);
  const ring = await arrived('call', (d) => d.channel === dmId && !toPhone('call_end').some((end) => end.data.callId === d.callId));
  expect(ring.android.priority).toBe('HIGH');
  expect(ring.data).toMatchObject({ tag: `call:${dmId}`, video: '1', callerUsername: admin.username, url: `/app/dm/${dmId}` });
  expect(Number(ring.data.expiresAt)).toBeGreaterThan(Date.now());

  // Answering from a locked phone holds the ring while the app starts.
  expect((await guest.post(`/api/dms/${dmId}/call/answering`)).status()).toBe(204);
  const held = (await (await guest.get(`/api/dms/${dmId}/call`)).json()).ringing;
  expect(Date.parse(held.expiresAt)).toBeGreaterThan(Number(ring.data.expiresAt) + 10_000);

  expect((await guest.post(`/api/dms/${dmId}/call/decline`)).status()).toBe(204);
  const end = await arrived('call_end', (d) => d.callId === ring.data.callId);
  expect(end.data).toMatchObject({ channel: dmId, reason: 'declined' });
  expect(end.android.priority).toBe('HIGH');
});

test('a token FCM no longer knows is forgotten', async () => {
  const gone = `gone-${token}`;
  expect((await guest.put('/api/push/devices', { data: { platform: 'android', token: gone, language: 'en' } })).status()).toBe(204);
  await send(dmId, 'eski telefona');
  await expect.poll(() => sql(`SELECT count(*) FROM push_devices WHERE token = '${gone}'`)).toBe('0');
});
