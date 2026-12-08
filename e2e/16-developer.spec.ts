import { createHash, randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { io, type Socket } from 'socket.io-client';
import { admin, loginAs, member, redisKeyExists, resetRateLimits } from './helpers';

// Admin owns a fresh server and a bot; member joins as a plain member and uses the bot.
test.describe.configure({ mode: 'serial' });

const baseURL = 'https://localhost:8443';
const VIEW_SEND_REACT = (1n << 0n) | (1n << 1n) | (1n << 2n);

let owner: Page;
let guest: Page;
let anon: APIRequestContext;
let serverId = '';
let generalId = '';
let botId = '';
let botToken = '';
let socket: Socket;

interface Interaction {
  id: string;
  token: string;
  type: 'command' | 'component';
  user: { id: string; username: string };
  command: { name: string; options: { name: string; value: unknown }[] } | null;
  component: { customId: string; values: string[] } | null;
}
// What the bot does with each interaction; tests swap it.
let onInteraction: (interaction: Interaction) => Promise<void> = async () => {};

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, user);
  return page;
}

const asBot = () => ({ Authorization: `Bot ${botToken}` });
const log = (page: Page) => page.getByRole('log', { name: 'Mesajlar' });
const callback = (i: Interaction, data: unknown) => anon.post(`/api/interactions/${i.id}/${i.token}/callback`, { data });

async function runCommand(page: Page, prefix: string, name: string) {
  const box = page.getByRole('textbox', { name: 'Mesaj' });
  await box.fill(prefix);
  await page.getByRole('listbox', { name: 'Komut önerileri' }).getByRole('option', { name: new RegExp(`^/${name}`) }).click();
  return page.getByRole('form', { name: `/${name} komutu` });
}

test.beforeAll(async ({ browser, playwright }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  anon = await playwright.request.newContext({ baseURL, ignoreHTTPSErrors: true });
  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Geliştirici Odası' } })).json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  const { invite } = await (await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);

  const created = await (await owner.request.post('/api/bots', { data: { username: 'oyun_bot' } })).json();
  botId = created.bot.user.id;
  botToken = created.token;
  socket = io(baseURL, { path: '/socket.io', transports: ['websocket'], rejectUnauthorized: false, auth: { token: botToken } });
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('connect_error', reject);
  });
  socket.on('interaction:create', (interaction: Interaction) => {
    onInteraction(interaction).catch((err: unknown) => console.error('bot handler failed', err));
  });
});

test.afterAll(async () => {
  socket.disconnect();
  await anon.dispose();
});

test('the install link adds the bot with a role only the bot holds', async () => {
  // A plain member has nowhere to install it.
  expect((await guest.request.post(`/api/servers/${serverId}/bots`, { data: { botId, permissions: '3' } })).status()).toBe(403);

  await owner.goto(`/oauth2/authorize?client_id=${botId}&permissions=${VIEW_SEND_REACT}`);
  await expect(owner.getByText('Bot şu izinleri istiyor')).toBeVisible();
  await expect(owner.getByRole('listitem').filter({ hasText: 'Mesaj gönder' })).toBeVisible();
  await owner.getByLabel('Sunucu').selectOption({ label: 'Geliştirici Odası' });
  await owner.getByRole('button', { name: 'Yetkilendir' }).click();
  await expect(owner.getByRole('status')).toContainText('oyun_bot, Geliştirici Odası sunucusuna eklendi.');

  const { roles } = await (await owner.request.get(`/api/servers/${serverId}/roles`)).json();
  const role = roles.find((r: { botId: string | null }) => r.botId === botId);
  expect(role).toMatchObject({ name: 'oyun_bot', permissions: VIEW_SEND_REACT.toString() });
  const { members } = await (await owner.request.get(`/api/servers/${serverId}/members`)).json();
  expect(members.find((m: { user: { id: string } }) => m.user.id === botId).roleIds).toContain(role.id);
  const guestId = members.find((m: { user: { username: string } }) => m.user.username === member.username).user.id;

  expect((await owner.request.delete(`/api/servers/${serverId}/roles/${role.id}`)).status()).toBe(400);
  expect((await owner.request.put(`/api/servers/${serverId}/members/${guestId}/roles/${role.id}`)).status()).toBe(400);
});

test('a bot registers slash commands and members of its servers see them', async () => {
  const commands = [
    { name: 'tkm', description: 'Taş, kağıt, makas oyna' },
    { name: 'tahmin', description: 'Bir sayı tahmin et', options: [{ name: 'sayı', description: '1 ile 100 arası', type: 'integer', required: true }] },
    { name: 'gizli', description: 'Yalnızca sana bir sır söyler' },
    { name: 'sessiz', description: 'Hiç yanıt vermez' },
  ];
  expect((await owner.request.put('/api/bots/@me/commands', { data: commands })).status()).toBe(403);
  expect((await anon.put('/api/bots/@me/commands', { headers: asBot(), data: [{ name: 'Büyük', description: 'x' }] })).status()).toBe(400);
  const saved = await anon.put('/api/bots/@me/commands', { headers: asBot(), data: commands });
  expect(saved.ok()).toBe(true);
  expect((await saved.json()).commands.map((c: { name: string }) => c.name).sort()).toEqual(['gizli', 'sessiz', 'tahmin', 'tkm']);

  const listed = await (await guest.request.get(`/api/servers/${serverId}/commands`)).json();
  expect(listed.commands.find((c: { name: string }) => c.name === 'tahmin')).toMatchObject({ botId, bot: { username: 'oyun_bot' } });
  expect((await guest.request.post(`/api/channels/${generalId}/interactions`, { data: { type: 'command', botId, name: 'tahmin', options: {} } })).status()).toBe(400);
});

test('a command from the composer gets an embed with buttons, and a click updates the message', async () => {
  onInteraction = async (i) => {
    if (i.command?.name === 'tkm') {
      const res = await callback(i, {
        type: 'message',
        data: {
          embeds: [{ title: 'Taş, kağıt, makas', description: '**Seçimini yap**', color: '#d9a55b', footer: { text: 'Tur 1' } }],
          components: [
            {
              components: [
                { type: 'button', style: 'primary', label: 'Taş', customId: 'tkm:tas' },
                { type: 'button', style: 'secondary', label: 'Kağıt', customId: 'tkm:kagit' },
              ],
            },
          ],
        },
      });
      expect(res.status()).toBe(204);
    } else if (i.component?.customId === 'tkm:tas') {
      expect(i.user.username).toBe(member.username);
      await callback(i, { type: 'update', data: { content: 'Taş seçtin, makas yendi.', embeds: [], components: [] } });
    }
  };
  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  const form = await runCommand(guest, '/tk', 'tkm');
  await form.getByRole('button', { name: 'Gönder' }).click();

  const answer = log(guest).locator('article', { hasText: 'Taş, kağıt, makas' });
  await expect(answer.getByText(`${member.username} /tkm kullandı`)).toBeVisible();
  await expect(answer.getByText('Seçimini yap')).toBeVisible();
  await expect(answer.getByText('Tur 1')).toBeVisible();
  // Others see the same message, with who ran the command.
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await expect(log(owner).getByText(`${member.username} /tkm kullandı`)).toBeVisible();

  await answer.getByRole('button', { name: 'Taş' }).click();
  await expect(log(guest).getByText('Taş seçtin, makas yendi.')).toBeVisible();
  await expect(log(guest).getByRole('button', { name: 'Taş' })).toHaveCount(0);
  await expect(log(owner).getByText('Taş seçtin, makas yendi.')).toBeVisible();
});

test('options reach the bot resolved, and a deferred answer replaces the thinking line', async () => {
  let seen: unknown;
  onInteraction = async (i) => {
    if (i.command?.name !== 'tahmin') return;
    seen = i.command.options;
    expect((await callback(i, { type: 'defer' })).status()).toBe(204);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const res = await anon.patch(`/api/interactions/${i.id}/${i.token}/original`, { data: { content: `Tahminin: ${i.command.options[0]?.value}` } });
    expect(res.ok()).toBe(true);
  };
  const form = await runCommand(guest, '/tah', 'tahmin');
  await form.getByLabel('sayı').fill('7');
  await form.getByRole('button', { name: 'Gönder' }).click();
  await expect(log(guest).getByText('oyun_bot düşünüyor…')).toBeVisible();
  await expect(log(guest).getByText('Tahminin: 7')).toBeVisible();
  await expect(log(guest).getByText('oyun_bot düşünüyor…')).toHaveCount(0);
  expect(seen).toEqual([{ name: 'sayı', type: 'integer', value: 7 }]);
});

test('an ephemeral answer reaches only the member who ran the command and is never stored', async () => {
  onInteraction = async (i) => {
    if (i.command?.name === 'gizli') await callback(i, { type: 'message', data: { content: 'Sır: 42', ephemeral: true } });
  };
  const form = await runCommand(guest, '/giz', 'gizli');
  await form.getByRole('button', { name: 'Gönder' }).click();
  const secret = log(guest).locator('article', { hasText: 'Sır: 42' });
  await expect(secret.getByText('Yalnızca sen görebilirsin')).toBeVisible();

  await expect(log(owner).getByText(`${member.username} /tahmin kullandı`)).toBeVisible();
  await expect(log(owner).getByText('Sır: 42')).toHaveCount(0);
  const { messages } = await (await owner.request.get(`/api/channels/${generalId}/messages`)).json();
  expect(JSON.stringify(messages)).not.toContain('Sır: 42');

  await secret.getByRole('button', { name: 'Kapat' }).click();
  await expect(log(guest).getByText('Sır: 42')).toHaveCount(0);
});

test('a bot that does not answer in time shows "did not respond" and its late answer is refused', async () => {
  let late: Interaction | null = null;
  onInteraction = async (i) => {
    if (i.command?.name === 'sessiz') late = i;
  };
  const form = await runCommand(guest, '/ses', 'sessiz');
  await form.getByRole('button', { name: 'Gönder' }).click();
  await expect(log(guest).getByText('Uygulama yanıt vermedi.')).toBeVisible({ timeout: 8000 });
  expect(late).not.toBeNull();
  expect((await callback(late!, { type: 'message', data: { content: 'Geç kaldım' } })).status()).toBe(409);
  // Wrong token: the interaction is unknown.
  expect((await anon.post(`/api/interactions/${late!.id}/${'x'.repeat(43)}/callback`, { data: { type: 'deferUpdate' } })).status()).toBe(404);
});

test('only bots attach components; a webhook may send link buttons only', async () => {
  const spoof = await guest.request.post(`/api/channels/${generalId}/messages`, {
    data: { content: 'sahte düğme', components: [{ components: [{ type: 'button', style: 'primary', label: 'Tıkla', customId: 'x' }] }], embeds: [{ title: 'sahte' }] },
  });
  expect(spoof.status()).toBe(201);
  const { message } = await spoof.json();
  expect(message.components).toEqual([]);
  expect(message.richEmbeds).toEqual([]);
  const click = await guest.request.post(`/api/channels/${generalId}/interactions`, { data: { type: 'component', messageId: message.id, customId: 'x' } });
  expect(click.status()).toBe(400);

  const { url } = await (await owner.request.post(`/api/channels/${generalId}/webhooks`, { data: { name: 'Duyuru' } })).json();
  const path = new URL(url).pathname;
  const button = { type: 'button', style: 'primary', label: 'Tıkla', customId: 'x' };
  expect((await anon.post(path, { data: { content: 'x', components: [{ components: [button] }] } })).status()).toBe(400);
  const link = { type: 'button', style: 'link', label: 'Sürüm notları', url: 'https://ornek.com/notlar' };
  const posted = await anon.post(`${path}?wait=true`, { data: { embeds: [{ title: 'v2.0 yayında' }], components: [{ components: [link] }] } });
  expect(posted.status()).toBe(200);
  await expect(log(guest).getByRole('link', { name: 'Sürüm notları' })).toHaveAttribute('href', 'https://ornek.com/notlar');
});

test('embed images are fetched only once the bot may post', async () => {
  const { channel } = await (await owner.request.post(`/api/servers/${serverId}/channels`, { data: { name: 'salt-okunur', type: 'TEXT', categoryId: null } })).json();
  await owner.request.put(`/api/channels/${channel.id}/overwrites`, { data: { userId: botId, allow: '0', deny: (1n << 1n).toString() } });
  // An unresolvable host fails the fetch; the remembered failure shows whether one was tried.
  const imageUrl = `https://resim-${randomUUID()}.invalid/kapak.png`;
  const tried = () => redisKeyExists(`embed-image-failed:${createHash('sha256').update(imageUrl).digest('hex')}`);
  const post = (channelId: string) => anon.post(`/api/channels/${channelId}/messages`, { headers: asBot(), data: { embeds: [{ title: 'Kapak', imageUrl }] } });

  expect((await post(channel.id)).status()).toBe(403);
  expect(tried()).toBe(false);
  const posted = await post(generalId);
  expect(posted.status()).toBe(201);
  expect((await posted.json()).message.richEmbeds[0]).toMatchObject({ title: 'Kapak', image: null });
  expect(tried()).toBe(true);
});

test('renaming a bot renames the role it got on install', async () => {
  expect((await owner.request.patch(`/api/bots/${botId}`, { data: { username: 'oyun_bot2' } })).ok()).toBe(true);
  // Only the owner renames it; the bot itself can't, so the role never falls out of step.
  expect((await anon.patch('/api/users/me', { headers: asBot(), data: { username: 'oyun_bot3' } })).status()).toBe(403);
  expect((await anon.patch('/api/users/me', { headers: asBot(), data: { about: 'oyun', theme: null } })).status()).toBe(403);
  expect((await anon.delete('/api/users/me/avatar', { headers: asBot() })).status()).toBe(403);
  const { roles } = await (await owner.request.get(`/api/servers/${serverId}/roles`)).json();
  expect(roles.find((r: { botId: string | null }) => r.botId === botId).name).toBe('oyun_bot2');
});

test('the old developer addresses redirect to the portal', async () => {
  await owner.goto('/ayarlar/gelistirici');
  await expect(owner).toHaveURL(/\/developers\/applications$/);
  await owner.goto('/gelistirici');
  await expect(owner).toHaveURL(/\/developers\/docs$/);
});

test('a bot sets its custom status, and leaving the server removes its role', async () => {
  expect((await anon.patch('/api/users/me', { headers: asBot(), data: { customStatus: { text: '/tkm ile oyna', expiresInMinutes: null } } })).ok()).toBe(true);
  await expect(guest.getByRole('complementary', { name: 'Üyeler' }).getByText('/tkm ile oyna')).toBeVisible();

  // A suspended bot can't be found, added or used.
  expect((await owner.request.put(`/api/admin/users/${botId}/suspension`, { data: { reason: 'deneme' } })).status()).toBe(204);
  expect((await owner.request.get(`/api/bots/${botId}`)).status()).toBe(404);
  const listed = await (await guest.request.get(`/api/servers/${serverId}/commands`)).json();
  expect(listed.commands.some((c: { botId: string }) => c.botId === botId)).toBe(false);
  expect((await owner.request.delete(`/api/admin/users/${botId}/suspension`)).status()).toBe(204);

  expect((await owner.request.delete(`/api/servers/${serverId}/members/${botId}`)).status()).toBe(204);
  const { roles } = await (await owner.request.get(`/api/servers/${serverId}/roles`)).json();
  expect(roles.some((r: { botId: string | null }) => r.botId === botId)).toBe(false);
  expect(roles.map((r: { position: number }) => r.position).sort((a: number, b: number) => a - b)).toEqual(roles.map((_: unknown, i: number) => i));
  expect((await owner.request.delete(`/api/bots/${botId}`)).status()).toBe(204);
});
