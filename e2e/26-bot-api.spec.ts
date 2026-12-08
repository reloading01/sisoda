import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { io, type Socket } from 'socket.io-client';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Admin owns a server with a bot; member is a plain member who uses it.
test.describe.configure({ mode: 'serial' });

const baseURL = 'https://localhost:8443';
const MANAGE_SERVER = 1n << 15n;

let owner: Page;
let guest: Page;
let anon: APIRequestContext;
let serverId = '';
let generalId = '';
let botId = '';
let botToken = '';
let ownerId = '';
let socket: Socket;

interface Interaction {
  id: string;
  token: string;
  type: string;
  command: { name: string; group: string | null; subcommand: string | null; options: { name: string; value: unknown; focused?: boolean; attachment?: { url: string; filename: string } }[] } | null;
  component: { customId: string; values: string[]; resolved: { users: { id: string }[] } | null } | null;
  modal: { customId: string; fields: { customId: string; value: string }[] } | null;
}
let onInteraction: (interaction: Interaction) => Promise<unknown> = async () => {};

const asBot = () => ({ Authorization: `Bot ${botToken}` });
const callback = (i: Interaction, data: unknown) => anon.post(`/api/interactions/${i.id}/${i.token}/callback`, { data });
const nextInteraction = () =>
  new Promise<Interaction>((resolve) => {
    onInteraction = async (i) => resolve(i);
  });
const run = (page: Page, body: Record<string, unknown>) =>
  page.request.post(`/api/channels/${generalId}/interactions`, { data: { type: 'command', botId, ...body } });

test.beforeAll(async ({ browser, playwright }) => {
  resetRateLimits();
  owner = await (await browser.newContext()).newPage();
  await loginAs(owner, admin);
  guest = await (await browser.newContext()).newPage();
  await loginAs(guest, member);
  anon = await playwright.request.newContext({ baseURL, ignoreHTTPSErrors: true });
  ownerId = (await (await owner.request.get('/api/users/me')).json()).user.id;
  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Bot API Odası' } })).json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  const { invite } = await (await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);

  const created = await (await owner.request.post('/api/bots', { data: { username: `api_bot_${Date.now().toString(36)}` } })).json();
  botId = created.bot.user.id;
  botToken = created.token;
  expect((await owner.request.patch(`/api/bots/${botId}`, { data: { privilegedIntents: ['MESSAGE_CONTENT'] } })).ok()).toBe(true);
  expect((await owner.request.post(`/api/servers/${serverId}/bots`, { data: { botId, permissions: String((1n << 0n) | (1n << 1n)) } })).status()).toBe(204);
  socket = io(baseURL, { path: '/socket.io', transports: ['websocket'], rejectUnauthorized: false, auth: { token: botToken } });
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('connect_error', reject);
  });
  socket.on('interaction:create', (interaction: Interaction) => {
    onInteraction(interaction).catch((err: unknown) => console.error('bot handler failed', err));
  });

  const commands = await anon.put('/api/v1/bots/@me/commands', {
    headers: asBot(),
    data: [
      {
        name: 'oyun',
        description: 'Oyun komutları',
        options: [
          {
            type: 'subcommand',
            name: 'başlat',
            description: 'Yeni oyun',
            options: [
              { type: 'integer', name: 'tur', description: 'Kaç tur', required: true, minValue: 1, maxValue: 10 },
              { type: 'string', name: 'ad', description: 'Oyun adı', autocomplete: true, maxLength: 20 },
              { type: 'attachment', name: 'dosya', description: 'Kurallar' },
            ],
          },
          { type: 'subcommandGroup', name: 'ayar', description: 'Ayarlar', options: [{ type: 'subcommand', name: 'sıfırla', description: 'Sıfırla' }] },
        ],
      },
      { name: 'yonet', description: 'Yalnızca yöneticiler', defaultMemberPermissions: MANAGE_SERVER.toString() },
      { name: 'form', description: 'Form açar' },
    ],
  });
  expect(commands.ok()).toBe(true);
});

// Members are limited to 10 interactions per 10 seconds; these tests send more than that.
test.beforeEach(() => resetRateLimits());

test.afterAll(async () => {
  socket.disconnect();
  await anon.dispose();
});

test('invalid command definitions are refused', async () => {
  const bad = (options: unknown[]) => anon.put('/api/bots/@me/commands', { headers: asBot(), data: [{ name: 'x', description: 'x', options }] });
  expect((await bad([{ type: 'string', name: 'a', description: 'a', autocomplete: true, choices: [{ name: 'b', value: 'b' }] }])).status()).toBe(400);
  expect((await bad([{ type: 'string', name: 'a', description: 'a', minValue: 1 }])).status()).toBe(400);
  expect((await bad([{ type: 'subcommand', name: 'a', description: 'a' }, { type: 'string', name: 'b', description: 'b' }])).status()).toBe(400);
  const zeroBits = await anon.put('/api/bots/@me/commands', { headers: asBot(), data: [{ name: 'x', description: 'x', defaultMemberPermissions: '0' }] });
  expect(zeroBits.status()).toBe(400);
});

test('a subcommand runs with its options checked against their limits', async () => {
  expect((await run(guest, { name: 'oyun', subcommand: 'başlat', options: { tur: 11 } })).status()).toBe(400);
  const tooLong = await run(guest, { name: 'oyun', subcommand: 'başlat', options: { tur: 3, ad: 'x'.repeat(21) } });
  expect((await tooLong.json()).error.fields['options.ad']).toBeTruthy();
  // The command itself can't be run when it only holds subcommands.
  expect((await run(guest, { name: 'oyun', options: {} })).status()).toBe(404);

  const received = nextInteraction();
  expect((await run(guest, { name: 'oyun', subcommand: 'başlat', options: { tur: 3 } })).ok()).toBe(true);
  const interaction = await received;
  expect(interaction.command).toMatchObject({ name: 'oyun', group: null, subcommand: 'başlat', options: [{ name: 'tur', value: 3 }] });
  expect((await callback(interaction, { type: 'message', data: { content: 'Oyun başladı' } })).status()).toBe(204);

  const grouped = nextInteraction();
  expect((await run(guest, { name: 'oyun', group: 'ayar', subcommand: 'sıfırla' })).ok()).toBe(true);
  expect((await grouped).command).toMatchObject({ group: 'ayar', subcommand: 'sıfırla' });
});

test('an attachment option hands the bot the file the member uploaded', async () => {
  const upload = await guest.request.post(`/api/channels/${generalId}/attachments`, {
    multipart: { file: { name: 'kurallar.txt', mimeType: 'text/plain', buffer: Buffer.from('kural 1') } },
  });
  const { attachment } = await upload.json();
  // Someone else's upload can't be passed off as one's own.
  expect((await run(owner, { name: 'oyun', subcommand: 'başlat', options: { tur: 1, dosya: attachment.id } })).status()).toBe(400);
  const received = nextInteraction();
  expect((await run(guest, { name: 'oyun', subcommand: 'başlat', options: { tur: 1, dosya: attachment.id } })).ok()).toBe(true);
  const option = (await received).command!.options.find((o) => o.name === 'dosya');
  expect(option?.attachment).toMatchObject({ filename: 'kurallar.txt', url: expect.stringContaining('/files/') });
});

test('commands that need a permission are hidden from and refused to members without it', async () => {
  const names = async (page: Page) =>
    ((await (await page.request.get(`/api/servers/${serverId}/commands`)).json()).commands as { name: string }[]).map((c) => c.name);
  expect(await names(guest)).not.toContain('yonet');
  expect(await names(owner)).toContain('yonet');
  expect((await run(guest, { name: 'yonet' })).status()).toBe(404);
});

test('the bot suggests values while the member types', async () => {
  onInteraction = async (i) => {
    expect(i.type).toBe('autocomplete');
    const typed = String(i.command!.options.find((o) => o.focused)?.value);
    await callback(i, { type: 'autocomplete', data: { choices: ['Satranç', 'Sayı avı', 'Tabu'].filter((n) => n.toLowerCase().startsWith(typed)).map((n) => ({ name: n, value: n })) } });
  };
  const res = await guest.request.post(`/api/channels/${generalId}/autocomplete`, {
    data: { botId, name: 'oyun', subcommand: 'başlat', options: { ad: 'sa' }, focused: 'ad' },
  });
  expect((await res.json()).choices.map((c: { name: string }) => c.name)).toEqual(['Satranç', 'Sayı avı']);
  // Only options marked for autocomplete.
  const refused = await guest.request.post(`/api/channels/${generalId}/autocomplete`, {
    data: { botId, name: 'oyun', subcommand: 'başlat', options: {}, focused: 'tur' },
  });
  expect(refused.status()).toBe(400);
});

test('a modal collects the form and its submit reaches the bot once', async () => {
  const opened = nextInteraction();
  const { interaction } = await (await run(guest, { name: 'form' })).json();
  await callback(await opened, {
    type: 'modal',
    data: { customId: 'basvuru', title: 'Başvuru', fields: [{ customId: 'neden', label: 'Neden?', style: 'paragraph', minLength: 5 }] },
  });
  const submit = (fields: Record<string, string>) =>
    guest.request.post(`/api/channels/${generalId}/interactions`, { data: { type: 'modalSubmit', interactionId: interaction.id, fields } });
  expect((await submit({ neden: 'kısa' })).status()).toBe(400);
  // Only the member it was opened for can submit it.
  expect((await owner.request.post(`/api/channels/${generalId}/interactions`, { data: { type: 'modalSubmit', interactionId: interaction.id, fields: { neden: 'başkası yazdı' } } })).status()).toBe(404);

  const submitted = nextInteraction();
  expect((await submit({ neden: 'Topluluğa katkı için' })).ok()).toBe(true);
  const received = await submitted;
  expect(received).toMatchObject({ type: 'modalSubmit', modal: { customId: 'basvuru', fields: [{ customId: 'neden', value: 'Topluluğa katkı için' }] } });
  expect((await submit({ neden: 'ikinci kez gönderim' })).status()).toBe(404);
  // A form can't answer a form.
  expect((await callback(received, { type: 'modal', data: { customId: 'x', title: 'x', fields: [{ customId: 'y', label: 'y' }] } })).status()).toBe(400);
});

test('a member picker resolves the chosen people for the bot', async () => {
  const { message } = await (
    await anon.post(`/api/channels/${generalId}/messages`, {
      headers: asBot(),
      data: { content: 'Takım arkadaşını seç', components: [{ components: [{ type: 'userSelect', customId: 'takim', maxValues: 2 }] }] },
    })
  ).json();
  const click = (values: string[]) =>
    guest.request.post(`/api/channels/${generalId}/interactions`, { data: { type: 'component', messageId: message.id, customId: 'takim', values } });
  expect((await click(['00000000-0000-7000-8000-000000000000'])).status()).toBe(400);
  const received = nextInteraction();
  expect((await click([ownerId])).ok()).toBe(true);
  const { component } = await received;
  expect(component).toMatchObject({ customId: 'takim', values: [ownerId] });
  expect(component!.resolved!.users[0]!.id).toBe(ownerId);
});

test('follow-ups and the answer can be edited and deleted with the interaction token', async () => {
  const received = nextInteraction();
  await run(guest, { name: 'oyun', subcommand: 'başlat', options: { tur: 2 } });
  const i = await received;
  await callback(i, { type: 'message', data: { content: 'İlk yanıt' } });
  const base = `/api/interactions/${i.id}/${i.token}`;
  const { message: followup } = await (await anon.post(`${base}/followup`, { data: { content: 'Ek' } })).json();
  const edited = await anon.patch(`${base}/messages/${followup.id}`, { data: { content: 'Ek (düzeltildi)' } });
  expect((await edited.json()).message.content).toBe('Ek (düzeltildi)');
  expect((await anon.delete(`${base}/messages/${followup.id}`)).status()).toBe(204);
  expect((await anon.delete(`${base}/original`)).status()).toBe(204);
  const { messages } = await (await owner.request.get(`/api/channels/${generalId}/messages?limit=5`)).json();
  expect(messages.map((m: { content: string }) => m.content)).not.toContain('İlk yanıt');
});

test('one message, forward paging and the /api/v1 address', async () => {
  const sent = [];
  for (const content of ['bir', 'iki', 'üç']) {
    sent.push((await (await anon.post(`/api/v1/channels/${generalId}/messages`, { headers: asBot(), data: { content } })).json()).message);
  }
  const one = await (await anon.get(`/api/v1/channels/${generalId}/messages/${sent[1].id}`, { headers: asBot() })).json();
  expect(one.message.content).toBe('iki');
  const page = await (await anon.get(`/api/v1/channels/${generalId}/messages?after=${sent[0].id}&limit=1`, { headers: asBot() })).json();
  expect(page).toMatchObject({ messages: [{ content: 'iki' }], hasMore: true });
});

test('rate limited answers say how long to wait', async () => {
  expect((await owner.request.patch(`/api/servers/${serverId}/channels/${generalId}`, { data: { slowModeSeconds: 30 } })).ok()).toBe(true);
  await guest.request.post(`/api/channels/${generalId}/messages`, { data: { content: 'ilk' } });
  const limited = await guest.request.post(`/api/channels/${generalId}/messages`, { data: { content: 'ikinci' } });
  expect(limited.status()).toBe(429);
  const seconds = Number(limited.headers()['retry-after']);
  expect(seconds).toBeGreaterThan(0);
  expect((await limited.json()).error.retryAfter).toBe(seconds);
  await owner.request.patch(`/api/servers/${serverId}/channels/${generalId}`, { data: { slowModeSeconds: 0 } });
});

test('a bot that drops for a moment gets the events it missed', async () => {
  const missed: string[] = [];
  socket.on('message:created', ({ message }: { message: { content: string } }) => missed.push(message.content));
  const reconnected = new Promise<void>((resolve) => socket.once('connect', () => resolve()));
  socket.io.engine.close();
  await guest.request.post(`/api/channels/${generalId}/messages`, { data: { content: 'bot yokken yazıldı' } });
  await reconnected;
  expect(socket.recovered).toBe(true);
  await expect.poll(() => missed).toContain('bot yokken yazıldı');
});

test('the interactions URL is only for the owner and must answer a signed ping', async () => {
  const mine = await (await owner.request.get(`/api/bots/${botId}`)).json();
  expect(mine.bot.interactions.publicKey).toMatch(/^[0-9a-f]{64}$/);
  expect(mine.bot.interactions.url).toBeNull();
  expect((await guest.request.get(`/api/bots/${botId}`)).status()).toBe(404);
  // Private addresses are never called.
  const refused = await owner.request.patch(`/api/bots/${botId}`, { data: { interactionsUrl: 'https://localhost/etkilesim' } });
  expect(refused.status()).toBe(400);
  expect((await refused.json()).error.fields.interactionsUrl).toBeTruthy();
});

test('in the app: a subcommand with suggestions, then a form the bot opens', async () => {
  onInteraction = async (i) => {
    if (i.type === 'autocomplete') {
      await callback(i, { type: 'autocomplete', data: { choices: [{ name: 'Satranç', value: 'satranc' }] } });
    } else if (i.type === 'command') {
      await callback(i, { type: 'modal', data: { customId: 'not', title: 'Oyun notu', fields: [{ customId: 'not', label: 'Not', style: 'paragraph' }] } });
    } else if (i.type === 'modalSubmit') {
      await callback(i, { type: 'message', data: { content: `Not alındı: ${i.modal!.fields[0]!.value}` } });
    }
  };
  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  const box = guest.getByRole('textbox', { name: 'Mesaj' });
  await box.fill('/oyun ba');
  await guest.getByRole('listbox', { name: 'Komut önerileri' }).getByRole('option', { name: /^\/oyun başlat/ }).click();
  const form = guest.getByRole('form', { name: '/oyun başlat komutu' });
  await form.getByLabel('tur').fill('2');
  await form.getByRole('combobox', { name: /^ad/ }).fill('sa');
  await guest.getByRole('listbox', { name: 'ad önerileri' }).getByRole('option', { name: 'Satranç' }).click();
  await form.getByRole('button', { name: 'Gönder' }).click();

  const dialog = guest.getByRole('dialog', { name: 'Oyun notu' });
  await dialog.getByLabel('Not').fill('İlk tur bende');
  await dialog.getByRole('button', { name: 'Gönder' }).click();
  await expect(guest.getByRole('log', { name: 'Mesajlar' }).getByText('Not alındı: İlk tur bende')).toBeVisible();
});

test('a bot can no longer rename itself', async () => {
  expect((await anon.patch('/api/v1/users/me', { headers: asBot(), data: { username: 'baska_ad' } })).status()).toBe(403);
});

test('the audit log filters by person and action', async () => {
  const query = (params: string) => owner.request.get(`/api/servers/${serverId}/audit-log?${params}`).then((r) => r.json());
  const bots = await query('action=BOT_ADD');
  expect(bots.entries.length).toBeGreaterThan(0);
  expect(bots.entries.every((e: { action: string }) => e.action === 'BOT_ADD')).toBe(true);
  const guestId = (await (await guest.request.get('/api/users/me')).json()).user.id;
  expect((await query(`actorId=${guestId}`)).entries).toEqual([]);
  expect((await owner.request.get(`/api/servers/${serverId}/audit-log?action=NOPE`)).status()).toBe(400);

  await owner.goto(`/app/servers/${serverId}/settings/audit-log`);
  await owner.getByLabel('İşlem').selectOption({ label: 'Bot eklendi' });
  await expect(owner.getByText(/botunu sunucuya ekledi/).first()).toBeVisible();
  await owner.getByLabel('Kişi').selectOption({ label: member.username });
  await expect(owner.getByText('Bu filtreyle kayıt yok.')).toBeVisible();
});

test("the app's general details save from the bar at the bottom", async () => {
  await owner.goto(`/developers/applications/${botId}`);
  // The interactions section below has its own Kaydet; this bar only shows once something changed.
  const form = owner.locator('form').filter({ has: owner.getByLabel('Açıklama') });
  const save = form.getByRole('button', { name: 'Değişiklikleri kaydet' });
  await expect(save).toHaveCount(0);
  await owner.getByLabel('Açıklama').fill('Oyun botu');
  await save.click();
  await expect(form.getByRole('status')).toHaveText('Kaydedildi.');
  expect((await (await owner.request.get(`/api/bots/${botId}`)).json()).bot.about).toBe('Oyun botu');
});
