import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { io, type Socket } from 'socket.io-client';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Admin owns a server with a bot; member is a plain member who uses it.
test.describe.configure({ mode: 'serial' });

const baseURL = 'https://localhost:8443';
const VIEW_CHANNEL = 1n << 0n;
const SEND_MESSAGES = 1n << 1n;
const MANAGE_MESSAGES = 1n << 5n;
const KICK_MEMBERS = 1n << 16n;
const VIEW_AUDIT_LOG = 1n << 19n;
const Intent = { SERVERS: 1 << 0, SERVER_MEMBERS: 1 << 1, SERVER_MODERATION: 1 << 2, SERVER_MESSAGES: 1 << 9, MESSAGE_CONTENT: 1 << 15 };

let owner: Page;
let guest: Page;
let anon: APIRequestContext;
let serverId = '';
let generalId = '';
let botId = '';
let botToken = '';
let guestId = '';
const sockets: Socket[] = [];

interface Interaction {
  id: string;
  token: string;
  type: string;
  locale: string;
  appPermissions: string;
  command: { id: string; type: string; name: string; target: { user: { id: string } | null; message: { id: string; content: string } | null } | null } | null;
  component: { customId: string } | null;
  modal: { customId: string; fields: { customId: string; value: string; values?: string[] }[] } | null;
  message: { id: string; ephemeral?: boolean } | null;
}

const asBot = () => ({ Authorization: `Bot ${botToken}` });
const callback = (i: Interaction, data: unknown) => anon.post(`/api/interactions/${i.id}/${i.token}/callback`, { data });

function connect(auth: Record<string, unknown>) {
  const socket = io(baseURL, { path: '/socket.io', transports: ['websocket'], rejectUnauthorized: false, auth: { token: botToken, ...auth } });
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

let bot: Socket;

test.beforeAll(async ({ browser, playwright }) => {
  resetRateLimits();
  owner = await (await browser.newContext()).newPage();
  await loginAs(owner, admin);
  guest = await (await browser.newContext()).newPage();
  await loginAs(guest, member);
  anon = await playwright.request.newContext({ baseURL, ignoreHTTPSErrors: true });
  guestId = (await (await guest.request.get('/api/users/me')).json()).user.id;
  const { server } = await (await owner.request.post('/api/servers', { data: { name: `Platform ${Date.now().toString(36)}` } })).json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  const { invite } = await (await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);

  const created = await (await owner.request.post('/api/bots', { data: { username: `platform_${Date.now().toString(36)}` } })).json();
  botId = created.bot.user.id;
  botToken = created.token;
  expect(created.bot.privilegedIntents).toEqual([]);
  const permissions = VIEW_CHANNEL | SEND_MESSAGES | MANAGE_MESSAGES | KICK_MEMBERS | VIEW_AUDIT_LOG;
  expect((await owner.request.post(`/api/servers/${serverId}/bots`, { data: { botId, permissions: permissions.toString() } })).status()).toBe(204);
  bot = connect({});
  await new Promise<void>((resolve, reject) => {
    bot.once('ready', () => resolve());
    bot.once('connect_error', reject);
  });
});

test.beforeEach(() => resetRateLimits());

test.afterAll(async () => {
  for (const socket of sockets) socket.disconnect();
  await anon.dispose();
});

test('a bot cannot join discoverable servers on its own, and search hides content without the intent', async () => {
  expect((await anon.post(`/api/discovery/${serverId}/join`, { headers: asBot() })).status()).toBe(403);
  const word = `aramagizli${Date.now().toString(36)}`;
  expect((await owner.request.post(`/api/channels/${generalId}/messages`, { data: { content: word } })).status()).toBe(201);
  const found = await (await anon.get(`/api/servers/${serverId}/search?q=${word}`, { headers: asBot() })).json();
  expect(found.messages).toHaveLength(1);
  expect(found.messages[0].content).toBe('');
});

test('privileged intents must be turned on before a bot asks for them', async () => {
  const refused = connect({ intents: Intent.MESSAGE_CONTENT });
  await expect(new Promise((resolve) => refused.once('connect_error', (err: Error) => resolve(err.message)))).resolves.toBe('DISALLOWED_INTENTS');
  refused.disconnect();
  const invalid = connect({ intents: 1 << 30 });
  await expect(new Promise((resolve) => invalid.once('connect_error', (err: Error) => resolve(err.message)))).resolves.toBe('INVALID_INTENTS');
  invalid.disconnect();

  // Without MESSAGE_CONTENT other people's messages arrive emptied, except those mentioning the bot.
  const plain = nextEvent<{ message: { content: string; id: string } }>(bot, 'message:created', (p) => p.message.id !== '');
  await guest.request.post(`/api/channels/${generalId}/messages`, { data: { content: 'gizli içerik' } });
  expect((await plain).message.content).toBe('');
  const mention = nextEvent<{ message: { content: string } }>(bot, 'message:created', (p) => p.message.content !== '');
  await guest.request.post(`/api/channels/${generalId}/messages`, { data: { content: `<@${botId}> merhaba` } });
  expect((await mention).message.content).toContain('merhaba');
  const page = await (await anon.get(`/api/v1/channels/${generalId}/messages?limit=5`, { headers: asBot() })).json();
  expect(page.messages.find((m: { content: string }) => m.content === 'gizli içerik')).toBeUndefined();

  // Turning it on applies to the open connection at once.
  const updated = await owner.request.patch(`/api/bots/${botId}`, { data: { privilegedIntents: ['MESSAGE_CONTENT', 'SERVER_MEMBERS'] } });
  expect((await updated.json()).bot.privilegedIntents).toEqual(['SERVER_MEMBERS', 'MESSAGE_CONTENT']);
  const full = nextEvent<{ message: { content: string } }>(bot, 'message:created', (p) => p.message.content !== '');
  await guest.request.post(`/api/channels/${generalId}/messages`, { data: { content: 'artık görünür' } });
  expect((await full).message.content).toBe('artık görünür');
});

test('a bot gets only the intents it asks for, and ready says which', async () => {
  const narrow = connect({ intents: Intent.SERVERS });
  const ready = await nextEvent<{ user: { id: string }; serverIds: string[]; intents: number; recovered: boolean }>(narrow, 'ready');
  expect(ready).toMatchObject({ user: { id: botId }, intents: Intent.SERVERS, recovered: false });
  expect(ready.serverIds).toContain(serverId);
  let got = 0;
  narrow.on('message:created', () => got++);
  const seen = nextEvent(bot, 'message:created');
  await guest.request.post(`/api/channels/${generalId}/messages`, { data: { content: 'yalnızca geniş bağlantıya' } });
  await seen;
  await owner.waitForTimeout(300);
  expect(got).toBe(0);
  narrow.disconnect();
});

test('user and message commands run on their target, and server commands sit next to global ones', async () => {
  const put = await anon.put('/api/v1/bots/@me/commands', {
    headers: asBot(),
    data: [
      { name: 'merhaba', nameLocalizations: { en: 'hello' }, description: 'Selam verir', descriptionLocalizations: { en: 'Says hi' } },
      { type: 'user', name: 'Profil kartı' },
      { type: 'message', name: 'Alıntıla' },
    ],
  });
  expect(put.ok()).toBe(true);
  const commands = (await put.json()).commands as { id: string; type: string; name: string; serverId: string | null }[];
  const userCommand = commands.find((c) => c.type === 'user')!;
  const messageCommand = commands.find((c) => c.type === 'message')!;
  expect((await anon.put('/api/v1/bots/@me/commands', { headers: asBot(), data: [{ type: 'user', name: 'x', description: 'olmaz' }] })).status()).toBe(400);

  const local = await anon.put(`/api/v1/bots/@me/servers/${serverId}/commands`, { headers: asBot(), data: [{ name: 'merhaba', description: 'Bu sunucunun' }] });
  expect(local.ok()).toBe(true);
  const listed = (await (await guest.request.get(`/api/servers/${serverId}/commands?channelId=${generalId}&type=all`)).json()).commands;
  expect(listed.filter((c: { name: string }) => c.name === 'merhaba')).toHaveLength(2);
  expect((await (await guest.request.get(`/api/servers/${serverId}/commands?channelId=${generalId}`)).json()).commands.every((c: { type: string }) => c.type === 'chatInput')).toBe(true);

  // Single-command endpoints.
  const one = await anon.post('/api/v1/bots/@me/commands', { headers: asBot(), data: { name: 'tek', description: 'Tek komut' } });
  expect(one.status()).toBe(201);
  const single = (await one.json()).command;
  const patched = await anon.patch(`/api/v1/bots/@me/commands/${single.id}`, { headers: asBot(), data: { description: 'Değişti' } });
  expect((await patched.json()).command).toMatchObject({ id: single.id, name: 'tek', description: 'Değişti' });
  expect((await anon.delete(`/api/v1/bots/@me/commands/${single.id}`, { headers: asBot() })).status()).toBe(204);
  expect((await anon.get(`/api/v1/bots/@me/commands/${single.id}`, { headers: asBot() })).status()).toBe(404);

  const { message } = await (await guest.request.post(`/api/channels/${generalId}/messages`, { data: { content: 'alıntılanacak söz' } })).json();
  const received = nextEvent<Interaction>(bot, 'interaction:create');
  const run = await guest.request.post(`/api/channels/${generalId}/interactions`, {
    headers: { 'Accept-Language': 'en' },
    data: { type: 'command', commandId: messageCommand.id, targetId: message.id },
  });
  expect(run.ok()).toBe(true);
  const interaction = await received;
  expect(interaction.locale).toBe('en');
  expect(BigInt(interaction.appPermissions) & MANAGE_MESSAGES).toBe(MANAGE_MESSAGES);
  expect(interaction.command).toMatchObject({ type: 'message', name: 'Alıntıla', target: { message: { id: message.id, content: 'alıntılanacak söz' } } });
  expect((await callback(interaction, { type: 'message', data: { content: 'alıntı', ephemeral: true } })).status()).toBe(204);

  const onUser = nextEvent<Interaction>(bot, 'interaction:create');
  await guest.request.post(`/api/channels/${generalId}/interactions`, { data: { type: 'command', commandId: userCommand.id, targetId: guestId } });
  expect((await onUser).command?.target?.user?.id).toBe(guestId);
  const missingTarget = await guest.request.post(`/api/channels/${generalId}/interactions`, { data: { type: 'command', commandId: userCommand.id } });
  expect(missingTarget.status()).toBe(400);
});

test('an ephemeral answer can carry buttons that still work, and forms take select menus', async () => {
  const listed = (await (await guest.request.get(`/api/servers/${serverId}/commands?channelId=${generalId}`)).json()).commands;
  const command = listed.find((c: { name: string; serverId: string | null }) => c.name === 'merhaba' && c.serverId === null);
  const first = nextEvent<Interaction>(bot, 'interaction:create');
  await guest.request.post(`/api/channels/${generalId}/interactions`, { data: { type: 'command', commandId: command.id } });
  const interaction = await first;
  const answer = await callback(interaction, {
    type: 'message',
    data: { content: 'Emin misin?', ephemeral: true, components: [{ components: [{ type: 'button', style: 'danger', label: 'Evet', customId: 'evet' }] }] },
  });
  expect(answer.status()).toBe(204);
  const original = (await (await anon.get(`/api/interactions/${interaction.id}/${interaction.token}/original`)).json()).message;
  expect(original).toMatchObject({ ephemeral: true, content: 'Emin misin?' });

  const click = nextEvent<Interaction>(bot, 'interaction:create');
  expect((await guest.request.post(`/api/channels/${generalId}/interactions`, { data: { type: 'component', messageId: original.id, customId: 'evet' } })).ok()).toBe(true);
  const clicked = await click;
  expect(clicked.message).toMatchObject({ id: original.id, ephemeral: true });
  // Nobody else may use someone's ephemeral buttons.
  expect((await owner.request.post(`/api/channels/${generalId}/interactions`, { data: { type: 'component', messageId: original.id, customId: 'evet' } })).status()).toBe(400);

  const form = {
    customId: 'anket',
    title: 'Kısa anket',
    fields: [
      { type: 'text', content: 'Lütfen **dürüst** ol.' },
      { type: 'select', customId: 'renk', label: 'Renk', options: [{ label: 'Mavi', value: 'mavi' }, { label: 'Bakır', value: 'bakir' }] },
      { customId: 'neden', label: 'Neden?', required: false },
    ],
  };
  expect((await callback(clicked, { type: 'modal', data: form })).status()).toBe(204);
  const bad = await guest.request.post(`/api/channels/${generalId}/interactions`, { data: { type: 'modalSubmit', interactionId: clicked.id, fields: { renk: ['mor'] } } });
  expect(bad.status()).toBe(400);
  const submitted = nextEvent<Interaction>(bot, 'interaction:create');
  await guest.request.post(`/api/channels/${generalId}/interactions`, { data: { type: 'modalSubmit', interactionId: clicked.id, fields: { renk: ['bakir'] } } });
  const submit = await submitted;
  expect(submit.modal?.fields.find((f) => f.customId === 'renk')).toMatchObject({ values: ['bakir'] });
  expect(submit.message?.ephemeral).toBe(true);
  expect((await callback(submit, { type: 'update', data: { content: 'Tamam', components: [] } })).status()).toBe(204);
  const edited = (await (await anon.get(`/api/interactions/${submit.id}/${submit.token}/original`)).json()).message;
  expect(edited).toMatchObject({ id: original.id, content: 'Tamam', components: [] });
});

test('allowed mentions decide who a bot message pings', async () => {
  const quiet = await anon.post(`/api/v1/channels/${generalId}/messages`, {
    headers: asBot(),
    data: { content: `<@${guestId}> sessiz`, allowedMentions: { parse: [] }, silent: true, suppressEmbeds: true },
  });
  expect((await quiet.json()).message).toMatchObject({ mentionIds: [], silent: true, suppressEmbeds: true });
  const only = await anon.post(`/api/v1/channels/${generalId}/messages`, {
    headers: asBot(),
    data: { content: `<@${guestId}> seçili`, allowedMentions: { users: [guestId] } },
  });
  expect((await only.json()).message.mentionIds).toEqual([guestId]);
});

test('reactions can be listed and removed by moderators, and bulk delete takes message ids', async () => {
  const { message } = await (await guest.request.post(`/api/channels/${generalId}/messages`, { data: { content: 'tepki alacak' } })).json();
  const emoji = encodeURIComponent('👍');
  await guest.request.put(`/api/channels/${generalId}/messages/${message.id}/reactions/${emoji}`);
  expect((await anon.put(`/api/v1/channels/${generalId}/messages/${message.id}/reactions/${emoji}/@me`, { headers: asBot() })).status()).toBe(204);
  const users = (await (await anon.get(`/api/v1/channels/${generalId}/messages/${message.id}/reactions/${emoji}`, { headers: asBot() })).json()).users;
  expect(users.map((u: { id: string }) => u.id).sort()).toEqual([botId, guestId].sort());
  expect((await guest.request.delete(`/api/channels/${generalId}/messages/${message.id}/reactions/${emoji}/${botId}`)).status()).toBe(403);
  expect((await anon.delete(`/api/v1/channels/${generalId}/messages/${message.id}/reactions/${emoji}/${guestId}`, { headers: asBot() })).status()).toBe(204);
  expect((await anon.delete(`/api/v1/channels/${generalId}/messages/${message.id}/reactions`, { headers: asBot() })).status()).toBe(204);
  const after = (await (await anon.get(`/api/v1/channels/${generalId}/messages/${message.id}`, { headers: asBot() })).json()).message;
  expect(after.reactions).toEqual([]);

  const ids: string[] = [];
  for (const content of ['toplu bir', 'toplu iki']) ids.push((await (await guest.request.post(`/api/channels/${generalId}/messages`, { data: { content } })).json()).message.id);
  const deleted = await anon.post(`/api/v1/channels/${generalId}/messages/bulk-delete`, { headers: asBot(), data: { messageIds: ids } });
  expect((await deleted.json()).deleted).toBe(2);
});

test('the audit log takes a reason header and bots hear about new entries', async () => {
  const victim = (await (await owner.request.post('/api/bots', { data: { username: `atilacak_${Date.now().toString(36)}` } })).json()).bot.user;
  await owner.request.post(`/api/servers/${serverId}/bots`, { data: { botId: victim.id } });
  const entry = nextEvent<{ entry: { action: string; details: { reason?: string } } }>(bot, 'auditLog:created', (p) => p.entry.action === 'MEMBER_KICK');
  const kicked = await anon.delete(`/api/v1/servers/${serverId}/members/${victim.id}`, {
    headers: { ...asBot(), 'X-Audit-Log-Reason': encodeURIComponent('kural ihlali') },
  });
  expect(kicked.status()).toBe(204);
  expect((await entry).entry.details.reason).toBe('kural ihlali');
});

test('emoji changes and a moderator renaming a member are audited, and one member can be fetched', async () => {
  const gif = readFileSync(join(process.cwd(), 'e2e/fixtures/animated.gif'));
  const uploaded = await owner.request.post(`/api/servers/${serverId}/emojis`, {
    multipart: { name: 'denetim', emoji: { name: 'e.gif', mimeType: 'image/gif', buffer: gif } },
  });
  expect(uploaded.status()).toBe(201);
  const { emoji } = await uploaded.json();
  expect((await owner.request.delete(`/api/servers/${serverId}/emojis/${emoji.id}`)).status()).toBe(204);
  const emojiLog = await (await owner.request.get(`/api/servers/${serverId}/audit-log`)).json();
  const emojiActions = emojiLog.entries.filter((e: { targetId: string }) => e.targetId === emoji.id).map((e: { action: string }) => e.action);
  expect(emojiActions).toEqual(['EMOJI_DELETE', 'EMOJI_CREATE']);

  const renamed = await owner.request.patch(`/api/servers/${serverId}/members/${guestId}/nickname`, {
    data: { nickname: 'Yeni ad' },
    headers: { 'X-Audit-Log-Reason': encodeURIComponent('uygunsuz ad') },
  });
  expect(renamed.status()).toBe(204);
  const { entries } = await (await owner.request.get(`/api/servers/${serverId}/audit-log?action=MEMBER_NICKNAME_UPDATE`)).json();
  expect(entries[0]).toMatchObject({ targetId: guestId, details: { after: { nickname: 'Yeni ad' }, reason: 'uygunsuz ad' } });

  const one = await anon.get(`/api/v1/servers/${serverId}/members/${guestId}`, { headers: asBot() });
  expect((await one.json()).member).toMatchObject({ user: { id: guestId }, nickname: 'Yeni ad' });
  expect((await anon.get(`/api/v1/servers/${serverId}/members/${randomUUID()}`, { headers: asBot() })).status()).toBe(404);
});

test('responses carry the rate limit bucket', async () => {
  const res = await anon.get('/api/v1/users/me', { headers: asBot() });
  expect(res.headers()['x-ratelimit-bucket']).toBe('global');
  const send = await anon.post(`/api/v1/channels/${generalId}/messages`, { headers: asBot(), data: { content: 'kova' } });
  expect(send.headers()['x-ratelimit-bucket']).toMatch(/^[0-9a-f]{16}$/);
  expect(Number(send.headers()['x-ratelimit-remaining'])).toBeGreaterThanOrEqual(0);
});

test('a webhook manages itself with its secret, edits its messages and posts into threads', async () => {
  const { url, webhook } = await (await owner.request.post(`/api/channels/${generalId}/webhooks`, { data: { name: 'Kanca' } })).json();
  const path = new URL(url).pathname;
  expect((await (await anon.get(path)).json()).webhook).toMatchObject({ id: webhook.id, name: 'Kanca', createdBy: null });
  expect((await anon.patch(path, { data: { name: 'Yeni kanca' } })).ok()).toBe(true);

  const sent = (await (await anon.post(`${path}?wait=true`, { data: { content: 'ilk hali' } })).json()).message;
  expect(sent.webhook).toMatchObject({ name: 'Yeni kanca', avatarUrl: null });
  const edited = await anon.patch(`${path}/messages/${sent.id}`, { data: { content: 'düzenlendi' } });
  expect((await edited.json()).message.content).toBe('düzenlendi');

  const { thread } = await (await owner.request.post(`/api/channels/${generalId}/threads`, { data: { name: 'kanca konusu' } })).json();
  const inThread = (await (await anon.post(`${path}?wait=true&threadId=${thread.id}`, { data: { content: 'konuda' } })).json()).message;
  expect(inThread.channelId).toBe(thread.id);

  const slack = await anon.post(`${path}/slack`, { data: { text: 'slack biçimi', attachments: [{ title: 'Başlık', text: 'Gövde', color: '#3a9372' }] } });
  expect((await slack.json()).message).toMatchObject({ content: 'slack biçimi', richEmbeds: [{ title: 'Başlık', description: 'Gövde', color: '#3a9372' }] });

  expect((await anon.delete(`${path}/messages/${sent.id}`)).status()).toBe(204);
  expect((await anon.delete(path)).status()).toBe(204);
  expect((await anon.get(path)).status()).toBe(401);
});

test('OAuth2: a person authorizes an app and the app reads their account with the token', async () => {
  const redirect = 'http://localhost:9/callback';
  await owner.request.patch(`/api/bots/${botId}`, { data: { redirectUris: [redirect] } });
  const { clientSecret } = await (await owner.request.post(`/api/bots/${botId}/client-secret`)).json();
  const query = new URLSearchParams({ client_id: botId, response_type: 'code', scope: 'identify email servers', redirect_uri: redirect, state: 'xyz' });
  expect((await guest.request.get(`/api/oauth2/authorize?${query}&redirect_uri=https://kotu.example/cb`)).status()).toBe(400);
  const info = await (await guest.request.get(`/api/oauth2/authorize?${query}`)).json();
  expect(info).toMatchObject({ scopes: ['identify', 'email', 'servers'], redirectUri: redirect, alreadyAuthorized: false });

  // The consent page sends the browser back with a code.
  await guest.route('http://localhost:9/**', (route) => route.fulfill({ status: 200, body: 'ok' }));
  await guest.goto(`/oauth2/authorize?${query}`);
  await expect(guest.getByText('Kullanıcı adın, görünen adın ve avatarın')).toBeVisible();
  await guest.getByRole('button', { name: 'Yetkilendir' }).click();
  await guest.waitForURL(/localhost:9\/callback/);
  const back = new URL(guest.url());
  expect(back.searchParams.get('state')).toBe('xyz');
  const code = back.searchParams.get('code')!;

  const basic = `Basic ${Buffer.from(`${botId}:${clientSecret}`).toString('base64')}`;
  const form = (data: Record<string, string>) => ({ headers: { Authorization: basic, 'Content-Type': 'application/x-www-form-urlencoded' }, data: new URLSearchParams(data).toString() });
  const wrong = await anon.post('/api/oauth2/token', form({ grant_type: 'authorization_code', code, redirect_uri: 'http://localhost:9/other' }));
  expect((await wrong.json()).error).toBe('invalid_grant');
  // A code works once, and the failed try above already used it.
  const used = await anon.post('/api/oauth2/token', form({ grant_type: 'authorization_code', code, redirect_uri: redirect }));
  expect(used.status()).toBe(400);

  const approve = await (await guest.request.post('/api/oauth2/authorize', { data: Object.fromEntries(query) })).json();
  const secondCode = new URL(approve.location).searchParams.get('code')!;
  const tokens = await (await anon.post('/api/oauth2/token', form({ grant_type: 'authorization_code', code: secondCode, redirect_uri: redirect }))).json();
  expect(tokens).toMatchObject({ token_type: 'Bearer', scope: 'identify email servers' });
  const me = await (await anon.get('/api/oauth2/@me', { headers: { Authorization: `Bearer ${tokens.access_token}` } })).json();
  expect(me.user).toMatchObject({ id: guestId, email: member.email });
  const servers = await (await anon.get('/api/oauth2/@me/servers', { headers: { Authorization: `Bearer ${tokens.access_token}` } })).json();
  expect(servers.servers.some((s: { id: string }) => s.id === serverId)).toBe(true);
  // The token is not a key to the rest of the API.
  expect((await anon.get('/api/users/me', { headers: { Authorization: `Bearer ${tokens.access_token}` } })).status()).toBe(401);

  const refreshed = await (await anon.post('/api/oauth2/token', form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token }))).json();
  expect(refreshed.access_token).not.toBe(tokens.access_token);
  expect((await anon.get('/api/oauth2/@me', { headers: { Authorization: `Bearer ${tokens.access_token}` } })).status()).toBe(401);

  const authorizations = (await (await guest.request.get('/api/oauth2/authorizations')).json()).authorizations;
  expect(authorizations.some((a: { application: { id: string } }) => a.application.id === botId)).toBe(true);
  expect((await anon.post('/api/oauth2/token/revoke', form({ token: refreshed.access_token }))).status()).toBe(200);
  expect((await anon.get('/api/oauth2/@me', { headers: { Authorization: `Bearer ${refreshed.access_token}` } })).status()).toBe(401);
});

test('OAuth2 with PKCE needs no client secret', async () => {
  const redirect = 'http://localhost:9/callback';
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const approve = await (
    await guest.request.post('/api/oauth2/authorize', {
      data: { client_id: botId, response_type: 'code', scope: 'identify', redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256' },
    })
  ).json();
  const code = new URL(approve.location).searchParams.get('code')!;
  const withoutVerifier = await anon.post('/api/oauth2/token', { data: { grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: botId } });
  expect(withoutVerifier.status()).toBe(400);
  const again = await (
    await guest.request.post('/api/oauth2/authorize', {
      data: { client_id: botId, response_type: 'code', scope: 'identify', redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256' },
    })
  ).json();
  const tokens = await anon.post('/api/oauth2/token', {
    data: { grant_type: 'authorization_code', code: new URL(again.location).searchParams.get('code'), redirect_uri: redirect, client_id: botId, code_verifier: verifier },
  });
  expect(tokens.ok()).toBe(true);
  const me = await (await anon.get('/api/oauth2/@me', { headers: { Authorization: `Bearer ${(await tokens.json()).access_token}` } })).json();
  expect(me.user.email).toBeUndefined();
});

test('the developer portal shows the intents and OAuth2 settings', async () => {
  await owner.goto(`/developers/applications/${botId}/bot`);
  await expect(owner.getByRole('switch', { name: 'Mesaj içeriği' })).toBeChecked();
  await owner.goto(`/developers/applications/${botId}/oauth2`);
  await expect(owner.getByRole('listitem').getByText('http://localhost:9/callback')).toBeVisible();
  await expect(owner.getByLabel('Bağlantı')).toHaveValue(/response_type=code/);
});
