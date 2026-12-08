import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { io, type Socket } from 'socket.io-client';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Runs after 01-11. Admin owns a fresh server; member joins it as a plain member.
test.describe.configure({ mode: 'serial' });

const baseURL = 'https://localhost:8443';

let owner: Page;
let guest: Page;
let anon: APIRequestContext;
let serverId = '';
let generalId = '';
let webhookId = '';
let webhookPath = '';
let botId = '';
let botToken = '';
const sockets: Socket[] = [];

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, user);
  return page;
}

const asBot = (token: string) => ({ Authorization: `Bot ${token}` });
const pathOf = (url: string) => new URL(url).pathname;
const log = (page: Page) => page.getByRole('log', { name: 'Mesajlar' });

function connectBot(token: string) {
  const socket = io(baseURL, { path: '/socket.io', transports: ['websocket'], rejectUnauthorized: false, auth: { token } });
  sockets.push(socket);
  return socket;
}

function nextEvent<T>(socket: Socket, event: string, match: (payload: T) => boolean = () => true) {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ${event} within 10s`)), 10_000);
    const handler = (payload: T) => {
      if (!match(payload)) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(payload);
    };
    socket.on(event, handler);
  });
}

test.beforeAll(async ({ browser, playwright }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  // No cookies: what an outside service or a bot process sees.
  anon = await playwright.request.newContext({ baseURL, ignoreHTTPSErrors: true });
  const created = await owner.request.post('/api/servers', { data: { name: 'Entegrasyon Odası' } });
  const { server } = await created.json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  const inviteRes = await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } });
  const { invite } = await inviteRes.json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
});

test.afterAll(async () => {
  for (const socket of sockets) socket.disconnect();
  await anon.dispose();
  await owner.request.delete(`/api/servers/${serverId}`);
});

test('a member without MANAGE_WEBHOOKS can neither list nor create webhooks', async () => {
  expect((await guest.request.get(`/api/servers/${serverId}/webhooks`)).status()).toBe(403);
  expect((await guest.request.get(`/api/channels/${generalId}/webhooks`)).status()).toBe(403);
  expect((await guest.request.post(`/api/channels/${generalId}/webhooks`, { data: { name: 'Sızma' } })).status()).toBe(403);
});

test('creating a webhook in the UI shows its URL once', async () => {
  await owner.goto(`/app/servers/${serverId}/settings/integrations`);
  await owner.getByRole('button', { name: 'Webhook oluştur' }).click();
  const dialog = owner.getByRole('dialog', { name: 'Webhook oluştur' });
  await dialog.getByLabel('Ad').fill('Derleyici');
  await dialog.getByRole('button', { name: 'Oluştur' }).click();
  const secret = owner.getByRole('dialog', { name: 'Webhook adresi' });
  await expect(secret.getByText('bir daha gösterilmeyecek')).toBeVisible();
  const url = await secret.getByLabel('Adres').inputValue();
  expect(url).toMatch(/\/api\/webhooks\/[0-9a-f-]{36}\/[\w-]{43}$/);
  await secret.getByRole('button', { name: 'Kopyaladım' }).click();
  webhookPath = pathOf(url);
  webhookId = webhookPath.split('/')[3] ?? '';

  // The list never carries the secret again.
  const list = await (await owner.request.get(`/api/servers/${serverId}/webhooks`)).json();
  expect(list.webhooks.map((w: { id: string }) => w.id)).toContain(webhookId);
  expect(JSON.stringify(list)).not.toContain(webhookPath.split('/')[4]);
  await expect(owner.getByText('Derleyici', { exact: true })).toBeVisible();
});

test('executing the webhook posts a live message under its name, without pinging anyone', async () => {
  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  await expect(log(guest)).toBeVisible();
  const guestId = (await (await guest.request.get('/api/users/me')).json()).user.id;
  const res = await anon.post(webhookPath, { data: { content: `Derleme bitti <@${guestId}>`, username: 'Gece derlemesi' } });
  expect(res.status()).toBe(204);
  await expect(log(guest).getByText('Gece derlemesi')).toBeVisible();
  await expect(log(guest).getByText(/Derleme bitti/)).toBeVisible();

  const waited = await anon.post(`${webhookPath}?wait=true`, { data: { content: 'İkinci rapor' } });
  expect(waited.status()).toBe(200);
  const { message } = await waited.json();
  expect(message.author).toBeNull();
  expect(message.webhook).toMatchObject({ id: webhookId, name: 'Derleyici' });
  expect(message.mentionIds).toEqual([]);
  await expect(log(guest).getByText('İkinci rapor')).toBeVisible();
});

test('a wrong token and an unknown webhook get the same 401', async () => {
  const [, , , id, token] = webhookPath.split('/');
  const wrongToken = await anon.post(`/api/webhooks/${id}/${'x'.repeat(43)}`, { data: { content: 'deneme' } });
  const unknownId = await anon.post(`/api/webhooks/00000000-0000-7000-8000-000000000000/${token}`, { data: { content: 'deneme' } });
  expect(wrongToken.status()).toBe(401);
  expect(unknownId.status()).toBe(401);
  expect(await wrongToken.json()).toEqual(await unknownId.json());
});

test('renewing the URL stops the old one', async () => {
  const renewed = await owner.request.post(`/api/webhooks/${webhookId}/token`);
  expect(renewed.ok()).toBe(true);
  const newPath = pathOf((await renewed.json()).url);
  expect(newPath).not.toBe(webhookPath);
  expect((await anon.post(webhookPath, { data: { content: 'eski adres' } })).status()).toBe(401);
  expect((await anon.post(newPath, { data: { content: 'yeni adres' } })).status()).toBe(204);
  webhookPath = newPath;
});

test('a burst of webhook calls is rate limited', async () => {
  // The burst window is two seconds; start in a fresh one.
  await owner.waitForTimeout(2100);
  const statuses = await Promise.all(
    Array.from({ length: 7 }, (_, i) => anon.post(webhookPath, { data: { content: `seri ${i}` } }).then((r) => r.status())),
  );
  expect(statuses.filter((s) => s === 204).length).toBeLessThanOrEqual(5);
  expect(statuses).toContain(429);
});

test('deleting the webhook kills its URL and every change is in the audit log', async () => {
  expect((await owner.request.delete(`/api/webhooks/${webhookId}`)).status()).toBe(204);
  expect((await anon.post(webhookPath, { data: { content: 'silindi' } })).status()).toBe(401);
  const audit = await (await owner.request.get(`/api/servers/${serverId}/audit-log`)).json();
  const actions = audit.entries.map((e: { action: string }) => e.action);
  expect(actions).toEqual(expect.arrayContaining(['WEBHOOK_CREATE', 'WEBHOOK_TOKEN_RESET', 'WEBHOOK_DELETE']));
});

test('a bot token works on the REST API and on Socket.IO once the bot is added', async () => {
  const created = await owner.request.post('/api/bots', { data: { username: 'yanki_bot' } });
  expect(created.status()).toBe(201);
  const secret = await created.json();
  botToken = secret.token;
  botId = secret.bot.user.id;
  expect(botToken.startsWith(`${botId}.`)).toBe(true);

  const me = await anon.get('/api/users/me', { headers: asBot(botToken) });
  expect(me.ok()).toBe(true);
  expect((await me.json()).user).toMatchObject({ id: botId, bot: true });

  expect((await guest.request.post(`/api/servers/${serverId}/bots`, { data: { botId } })).status()).toBe(403);
  // New applications don't get other people's message content until the owner turns it on.
  expect((await owner.request.patch(`/api/bots/${botId}`, { data: { privilegedIntents: ['MESSAGE_CONTENT'] } })).ok()).toBe(true);

  const socket = connectBot(botToken);
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('connect_error', reject);
  });
  const joined = nextEvent<{ server: { id: string } }>(socket, 'server:joined');
  expect((await owner.request.post(`/api/servers/${serverId}/bots`, { data: { botId } })).status()).toBe(204);
  expect((await joined).server.id).toBe(serverId);

  const ping = nextEvent<{ message: { content: string } }>(socket, 'message:created', (p) => p.message.content === '!ping');
  expect((await owner.request.post(`/api/channels/${generalId}/messages`, { data: { content: '!ping' } })).ok()).toBe(true);
  await ping;

  const sent = await anon.post(`/api/channels/${generalId}/messages`, { headers: asBot(botToken), data: { content: 'pong' } });
  expect(sent.status()).toBe(201);
  expect((await sent.json()).message.author).toMatchObject({ id: botId, bot: true });

  const members = await (await owner.request.get(`/api/servers/${serverId}/members`)).json();
  expect(members.members.find((m: { user: { id: string } }) => m.user.id === botId).user.bot).toBe(true);
});

test('a bot cannot use account routes or log in with a password', async () => {
  const headers = asBot(botToken);
  const { user } = await (await anon.get('/api/users/me', { headers })).json();
  expect((await anon.get('/api/users/me/export', { headers })).status()).toBe(403);
  expect((await anon.delete('/api/users/me', { headers, data: { password: 'x' } })).status()).toBe(403);
  expect((await anon.post('/api/relationships', { headers, data: { username: member.username } })).status()).toBe(403);
  expect((await anon.get('/api/dms', { headers })).status()).toBe(403);
  expect((await anon.post('/api/servers', { headers, data: { name: 'Bot sunucusu' } })).status()).toBe(403);
  expect((await anon.post('/api/bots', { headers, data: { username: 'alt_bot' } })).status()).toBe(403);
  expect((await anon.patch('/api/users/me/password', { headers, data: { currentPassword: 'x', newPassword: 'yeni-sifre-123' } })).status()).toBe(401);
  const login = await anon.post('/api/auth/login', { data: { email: user.email, password: 'herhangi-bir-sifre' } });
  expect(login.status()).toBe(401);
  expect(login.headers()['set-cookie']).toBeUndefined();
});

test("someone else's private bot cannot be added until it is made public", async () => {
  const created = await guest.request.post('/api/bots', { data: { username: 'uye_botu' } });
  expect(created.status()).toBe(201);
  const guestBotId = (await created.json()).bot.user.id;
  expect((await owner.request.post(`/api/servers/${serverId}/bots`, { data: { botId: guestBotId } })).status()).toBe(404);
  expect((await guest.request.patch(`/api/bots/${guestBotId}`, { data: { public: true } })).ok()).toBe(true);
  expect((await owner.request.post(`/api/servers/${serverId}/bots`, { data: { botId: guestBotId } })).status()).toBe(204);
  // Only the owner manages it.
  expect((await owner.request.post(`/api/bots/${guestBotId}/token`)).status()).toBe(404);
  expect((await guest.request.delete(`/api/bots/${guestBotId}`)).status()).toBe(204);
});

test('renewing the bot token stops the old one and drops its socket', async () => {
  const socket = sockets[0]!;
  const dropped = new Promise<void>((resolve) => socket.once('disconnect', () => resolve()));
  const renewed = await owner.request.post(`/api/bots/${botId}/token`);
  expect(renewed.ok()).toBe(true);
  const { token } = await renewed.json();
  await dropped;
  expect((await anon.get('/api/users/me', { headers: asBot(botToken) })).status()).toBe(401);
  expect((await anon.get('/api/users/me', { headers: asBot(token) })).ok()).toBe(true);

  const stale = io(baseURL, { path: '/socket.io', transports: ['websocket'], rejectUnauthorized: false, auth: { token: botToken }, reconnection: false });
  sockets.push(stale);
  const error = await new Promise<Error>((resolve) => stale.once('connect_error', resolve));
  expect(error.message).toBe('UNAUTHORIZED');
  botToken = token;
});

test('the developer portal creates an application and shows its token once, then deletes it', async () => {
  await owner.goto('/developers/applications');
  await owner.getByRole('button', { name: 'Uygulama oluştur' }).click();
  const dialog = owner.getByRole('dialog', { name: 'Uygulama oluştur' });
  await dialog.getByLabel('Ad').fill('arayuz_bot');
  await dialog.getByRole('button', { name: 'Oluştur' }).click();
  const secret = owner.getByRole('dialog', { name: 'Bot anahtarı' });
  await expect(secret.getByText('bir daha gösterilmeyecek')).toBeVisible();
  expect(await secret.getByLabel('Anahtar').inputValue()).toMatch(/^[0-9a-f-]{36}\.[\w-]{43}$/);
  await secret.getByRole('button', { name: 'Kopyaladım' }).click();
  await expect(owner).toHaveURL(/\/developers\/applications\/[0-9a-f-]{36}$/);
  await expect(owner.getByRole('heading', { level: 1 })).toHaveText('Genel Bilgiler');
  await expect(owner.getByRole('button', { name: 'Uygulama değiştir' })).toContainText('arayuz_bot');
  await owner.getByRole('navigation', { name: 'Uygulama bölümleri' }).getByRole('link', { name: 'OAuth2' }).click();
  await expect(owner).toHaveURL(/\/oauth2$/);
  await expect(owner.getByRole('heading', { level: 1 })).toHaveText('OAuth2');

  await owner.goto('/app/settings/appearance');
  await expect(owner.getByRole('link', { name: 'Geliştirici' })).toHaveAttribute('target', '_blank');

  const { bots } = await (await owner.request.get('/api/bots')).json();
  for (const bot of bots) expect((await owner.request.delete(`/api/bots/${bot.user.id}`)).status()).toBe(204);
  const members = await (await owner.request.get(`/api/servers/${serverId}/members`)).json();
  expect(members.members.some((m: { user: { bot: boolean } }) => m.user.bot)).toBe(false);
});
