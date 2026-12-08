import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Admin owns the server (exempt from AutoMod); member is a plain member; outsider holds an exempt role.
test.describe.configure({ mode: 'serial' });

const baseURL = 'https://localhost:8443';
const outsider = { email: 'yabanci@ornek.test', username: 'yabanci', password: 'yabanci-sifre-1' };

let owner: Page;
let plain: Page;
let trusted: Page;
let anon: APIRequestContext;
let serverId = '';
let otherServerId = '';
let generalId = '';
let alertId = '';
let trustedRoleId = '';
const ids: Record<string, string> = {};

const composer = (page: Page) => page.getByRole('textbox', { name: 'Mesaj' });
const log = (page: Page) => page.getByRole('log', { name: 'Mesajlar' });

async function signedIn(browser: import('@playwright/test').Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, user);
  return page;
}

const send = (page: Page, content: string, channelId = generalId) =>
  page.request.post(`/api/channels/${channelId}/messages`, { data: { content } });

async function expectBlocked(res: Awaited<ReturnType<typeof send>>, message?: string) {
  expect(res.status()).toBe(403);
  const { error } = await res.json();
  expect(error.code).toBe('AUTOMOD_BLOCKED');
  if (message) expect(error.message).toBe(message);
}

const actions = (overrides: Record<string, unknown> = {}) => ({ block: true, notice: null, alertChannelId: null, timeoutMinutes: null, ...overrides });

async function createRule(body: Record<string, unknown>) {
  const res = await owner.request.post(`/api/servers/${serverId}/automod/rules`, {
    data: { enabled: true, exemptRoleIds: [], exemptChannelIds: [], actions: actions(), ...body },
  });
  expect(res.status()).toBe(201);
  return (await res.json()).rule as { id: string; name: string };
}

const deleteRule = async (ruleId: string) =>
  expect((await owner.request.delete(`/api/servers/${serverId}/automod/rules/${ruleId}`)).status()).toBe(204);

async function inviteCode(server: string) {
  const res = await owner.request.post(`/api/servers/${server}/invites`, { data: { maxUses: null, expiresInMinutes: null } });
  return (await res.json()).invite.code as string;
}

test.beforeAll(async ({ browser, playwright }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  plain = await signedIn(browser, member);
  trusted = await signedIn(browser, outsider);
  anon = await playwright.request.newContext({ baseURL, ignoreHTTPSErrors: true });
  for (const [name, page] of [
    ['owner', owner],
    ['plain', plain],
    ['trusted', trusted],
  ] as const) {
    ids[name] = (await (await page.request.get('/api/users/me')).json()).user.id;
  }
  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'AutoMod Odası' } })).json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  const other = await (await owner.request.post('/api/servers', { data: { name: 'Başka Oda' } })).json();
  otherServerId = other.server.id;
  const alert = await owner.request.post(`/api/servers/${serverId}/channels`, { data: { name: 'automod-uyarilari', type: 'TEXT', categoryId: null } });
  alertId = (await alert.json()).channel.id;
  for (const page of [plain, trusted]) {
    expect((await page.request.post(`/api/invites/${await inviteCode(serverId)}/accept`)).ok()).toBe(true);
  }
  const role = await owner.request.post(`/api/servers/${serverId}/roles`, { data: { name: 'Güvenilir' } });
  trustedRoleId = (await role.json()).role.id;
  expect((await owner.request.put(`/api/servers/${serverId}/members/${ids.trusted}/roles/${trustedRoleId}`)).ok()).toBe(true);
});

test.beforeEach(() => resetRateLimits());

test('a plain member can neither list nor change AutoMod rules', async () => {
  const base = `/api/servers/${serverId}/automod/rules`;
  expect((await plain.request.get(base)).status()).toBe(403);
  const body = { name: 'Sızma', type: 'KEYWORD', enabled: true, config: { keywords: ['deneme'] }, actions: actions() };
  expect((await plain.request.post(base, { data: body })).status()).toBe(403);
  const rule = await createRule({ name: 'Geçici', type: 'KEYWORD', config: { keywords: ['geçici'] } });
  expect((await plain.request.put(`${base}/${rule.id}`, { data: body })).status()).toBe(403);
  expect((await plain.request.delete(`${base}/${rule.id}`)).status()).toBe(403);
  await deleteRule(rule.id);
});

test('rules are validated: no * inside a word, alert channels from this server only', async () => {
  const base = `/api/servers/${serverId}/automod/rules`;
  const keyword = (keywords: string[], extra: Record<string, unknown> = {}) => ({
    name: 'Hatalı',
    type: 'KEYWORD',
    enabled: true,
    config: { keywords },
    actions: actions(extra),
  });
  expect((await owner.request.post(base, { data: keyword(['ko*tu']) })).status()).toBe(400);
  const { server: other } = await (await owner.request.get(`/api/servers/${otherServerId}`)).json();
  const foreignChannel = other.channels.find((c: { type: string }) => c.type === 'TEXT').id;
  const res = await owner.request.post(base, { data: keyword(['deneme'], { alertChannelId: foreignChannel }) });
  expect(res.status()).toBe(400);
  expect((await res.json()).error.fields.alertChannelId).toBeTruthy();
});

test('a keyword rule made from the preset blocks wildcard and Turkish-case matches; the composer keeps the draft', async () => {
  await owner.goto(`/app/servers/${serverId}/settings/automod`);
  await owner.getByRole('button', { name: /^Kelime filtresi/ }).click();
  await owner.getByLabel('Kural adı').fill('Kaba sözler');
  await owner.getByLabel('Engellenen kelimeler').fill('kötü*\nyasaklı');
  await owner.getByLabel('İzin verilen kelimeler').fill('kötümser');
  await owner.getByLabel('Gönderene gösterilecek uyarı').fill('Lütfen kibar ol.');
  await owner.getByRole('button', { name: 'Kaydet' }).click();
  await expect(owner.getByRole('status').filter({ hasText: 'Kaydedildi.' })).toBeVisible();
  await owner.getByRole('button', { name: 'Kurallara dön' }).click();
  await expect(owner.getByRole('switch', { name: 'Kaba sözler' })).toBeChecked();

  await expectBlocked(await send(plain, 'Bu tam bir KÖTÜLÜK'), 'Lütfen kibar ol.');
  // Turkish lowercasing: "YASAKLI" is "yasaklı".
  await expectBlocked(await send(plain, 'YASAKLI kelime'));
  expect((await send(plain, 'Biraz kötümser hissediyorum')).status()).toBe(201);
  expect((await send(plain, 'yasaklılar listesi')).status()).toBe(201);
  // Owner and administrators are exempt.
  expect((await send(owner, 'kötü bir gün')).status()).toBe(201);

  await plain.goto(`/app/servers/${serverId}/${generalId}`);
  await composer(plain).fill('çok kötü bir fikir');
  await composer(plain).press('Enter');
  await expect(plain.getByRole('alert').filter({ hasText: 'Lütfen kibar ol.' })).toBeVisible();
  await expect(composer(plain)).toHaveValue('çok kötü bir fikir');
  await expect(log(plain).getByText('çok kötü bir fikir')).toHaveCount(0);

  // Poll questions and options, thread names and webhook messages go through the same rule.
  const poll = await plain.request.post(`/api/channels/${generalId}/polls`, {
    data: { question: 'Hangisi?', options: ['iyi', 'kötü'], multiple: false, durationHours: null },
  });
  await expectBlocked(poll);
  await expectBlocked(await plain.request.post(`/api/channels/${generalId}/threads`, { data: { name: 'yasaklı konu' } }));
  const hook = await owner.request.post(`/api/channels/${generalId}/webhooks`, { data: { name: 'Dış servis' } });
  const hookPath = new URL((await hook.json()).url).pathname;
  await expectBlocked(await anon.post(hookPath, { data: { content: 'yasaklı haber' } }));
  expect((await anon.post(hookPath, { data: { content: 'temiz haber' } })).status()).toBe(204);

  const { rules } = await (await owner.request.get(`/api/servers/${serverId}/automod/rules`)).json();
  for (const rule of rules) await deleteRule(rule.id);
});

test('forwarding a message with a blocked word into the server is blocked too', async () => {
  const rule = await createRule({ name: 'İletilen', type: 'KEYWORD', config: { keywords: ['kötü*'] } });
  // The owner is exempt, so the word gets into the server; a member forwarding it is not.
  const source = await (await send(owner, 'kötü haber geldi')).json();
  const res = await plain.request.post(`/api/channels/${generalId}/messages/${source.message.id}/forward`, {
    data: { channelIds: [generalId] },
  });
  await expectBlocked(res);
  await deleteRule(rule.id);
});

test('each trigger is in the audit log without the message, and the AutoMod page links there', async () => {
  const { entries } = await (await owner.request.get(`/api/servers/${serverId}/audit-log?action=AUTOMOD_BLOCK`)).json();
  const entry = entries.find((e: { actor: { id: string } | null; details: { name?: string } }) => e.actor?.id === ids.plain && e.details.name === 'Kaba sözler');
  expect(entry.details).toMatchObject({ name: 'Kaba sözler', ruleType: 'KEYWORD', channelName: 'genel', blocked: true });
  expect(JSON.stringify(entry.details)).not.toContain('KÖTÜLÜK');
  expect(entries.some((e: { actor: unknown; details: { webhookName?: string } }) => e.actor === null && e.details.webhookName === 'Dış servis')).toBe(true);

  await owner.goto(`/app/servers/${serverId}/settings/automod`);
  await owner.getByRole('link', { name: 'Son tetiklenmeler' }).click();
  await expect(owner).toHaveURL(/\/settings\/audit-log\?action=AUTOMOD_BLOCK$/);
  await expect(owner.getByLabel('İşlem')).toHaveValue('AUTOMOD_BLOCK');
  await expect(owner.getByText(/AutoMod, .+ kişisinin #genel kanalındaki mesajını engelledi \(Kaba sözler kuralı\)\./).first()).toBeVisible();
});

test('the link rule blocks other sites outside the allow list and invites to other servers', async () => {
  const rule = await createRule({
    name: 'Linkler',
    type: 'LINK',
    config: { blockLinks: true, allowedDomains: ['ornek.com'], blockInvites: true },
  });
  await expectBlocked(await send(plain, 'bak https://kotu.example/indir'));
  await expectBlocked(await send(plain, 'şuraya gel www.baska.net'));
  expect((await send(plain, 'belgeler: https://docs.ornek.com/baslangic')).status()).toBe(201);
  await expectBlocked(await send(plain, `buraya katılın ${baseURL}/invite/${await inviteCode(otherServerId)}`));
  expect((await send(plain, `arkadaşını çağır ${baseURL}/invite/${await inviteCode(serverId)}`)).status()).toBe(201);
  await deleteRule(rule.id);
});

test('the mention rule blocks messages with too many people tagged, @everyone included', async () => {
  const rule = await createRule({ name: 'Bahsetme', type: 'MENTION_SPAM', config: { maxMentions: 2, countEveryone: true } });
  await expectBlocked(await send(plain, `<@${ids.owner}> <@${ids.trusted}> <@${ids.plain}> bakın`));
  await expectBlocked(await send(plain, `<@${ids.owner}> <@${ids.trusted}> @everyone bakın`));
  expect((await send(plain, `<@${ids.owner}> <@${ids.trusted}> <@${ids.owner}> bakın`)).status()).toBe(201);
  await deleteRule(rule.id);
});

test('the spam rule stops the same text sent too often', async () => {
  const rule = await createRule({ name: 'Tekrar', type: 'SPAM', config: { duplicates: { max: 2, seconds: 60 }, rate: null } });
  expect((await send(plain, 'Aynı mesaj')).status()).toBe(201);
  expect((await send(plain, 'aynı   mesaj')).status()).toBe(201);
  await expectBlocked(await send(plain, 'AYNI MESAJ'));
  expect((await send(plain, 'başka bir şey')).status()).toBe(201);
  await deleteRule(rule.id);
});

test('exempt roles and exempt channels skip the rule', async () => {
  const rule = await createRule({
    name: 'Muafiyet',
    type: 'KEYWORD',
    config: { keywords: ['muafkelime'] },
    exemptRoleIds: [trustedRoleId],
    exemptChannelIds: [alertId],
  });
  await expectBlocked(await send(plain, 'muafkelime'));
  expect((await send(trusted, 'muafkelime')).status()).toBe(201);
  expect((await send(plain, 'muafkelime', alertId)).status()).toBe(201);
  await deleteRule(rule.id);
});

test('an alert with the author, channel and the blocked text in a spoiler goes to the alert channel', async () => {
  const rule = await createRule({ name: 'Uyarı', type: 'KEYWORD', config: { keywords: ['uyarikelimesi'] }, actions: actions({ alertChannelId: alertId }) });
  await expectBlocked(await send(plain, 'bu bir uyarikelimesi denemesi'));
  const { messages } = await (await owner.request.get(`/api/channels/${alertId}/messages`)).json();
  const alert = messages.at(-1);
  expect(alert.author).toBeNull();
  expect(alert.webhook.name).toBe('AutoMod');
  expect(alert.mentionIds).toEqual([]);
  const [embed] = alert.richEmbeds;
  expect(embed.title).toBe('AutoMod: Uyarı');
  expect(embed.description).toBe('||bu bir uyarikelimesi denemesi||');
  expect(embed.fields).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ value: `<@${ids.plain}>` }),
      expect.objectContaining({ value: '#genel' }),
      expect.objectContaining({ value: 'uyarikelimesi' }),
    ]),
  );
  await owner.goto(`/app/servers/${serverId}/${alertId}`);
  await expect(log(owner).getByText('AutoMod: Uyarı')).toBeVisible();
  await deleteRule(rule.id);
});

test('an edit that would break a rule is refused and the message stays as it was', async () => {
  const sent = await send(plain, 'temiz bir mesaj');
  const { message } = await sent.json();
  const rule = await createRule({ name: 'Düzenleme', type: 'KEYWORD', config: { keywords: ['gizlikelime'] } });
  const edit = await plain.request.patch(`/api/channels/${generalId}/messages/${message.id}`, { data: { content: 'artık gizlikelime var' } });
  await expectBlocked(edit);
  const { message: current } = await (await plain.request.get(`/api/channels/${generalId}/messages/${message.id}`)).json();
  expect(current.content).toBe('temiz bir mesaj');
  await deleteRule(rule.id);
});

test('the timeout action times the member out and is audited', async () => {
  const rule = await createRule({ name: 'Zaman aşımı', type: 'KEYWORD', config: { keywords: ['cezakelime'] }, actions: actions({ timeoutMinutes: 5 }) });
  await expectBlocked(await send(plain, 'cezakelime'));
  const after = await send(plain, 'normal bir mesaj');
  expect(after.status()).toBe(403);
  expect((await after.json()).error.code).toBe('FORBIDDEN');
  const { entries } = await (await owner.request.get(`/api/servers/${serverId}/audit-log?action=AUTOMOD_TIMEOUT`)).json();
  expect(entries[0]).toMatchObject({ targetId: ids.plain, details: { name: 'Zaman aşımı', minutes: 5 } });
  const lift = await owner.request.put(`/api/servers/${serverId}/members/${ids.plain}/timeout`, { data: { minutes: null, reason: null } });
  expect(lift.ok()).toBe(true);
  await deleteRule(rule.id);
});

test('the AutoMod page fits a phone screen', async () => {
  await createRule({ name: 'Telefon', type: 'MENTION_SPAM', config: { maxMentions: 5, countEveryone: false } });
  await owner.setViewportSize({ width: 390, height: 844 });
  await owner.goto(`/app/servers/${serverId}/settings/automod`);
  await expect(owner.getByRole('switch', { name: 'Telefon' })).toBeVisible();
  expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await owner.getByRole('button', { name: 'Düzenle' }).click();
  await expect(owner.getByLabel('En fazla bahsetme')).toHaveValue('5');
  expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test.afterAll(async () => {
  await owner.request.delete(`/api/servers/${serverId}`);
  await owner.request.delete(`/api/servers/${otherServerId}`);
});
