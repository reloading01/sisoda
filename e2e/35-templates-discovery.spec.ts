import { execFileSync } from 'node:child_process';
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { admin, latestMailLink, loginAs, member, resetRateLimits } from './helpers';

// Runs after 01 (admin) and 02 (member). Everyone else is registered here; the discovery owner's
// account is aged with SQL because new accounts can't list a server for 7 days.
test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);

const baseURL = 'https://localhost:8443';
const suffix = Date.now().toString(36);

let adminPage: Page;
let memberPage: Page;
let owner: Page;
let helpers: Page[] = [];
let visitor: Page;
let banned: Page;
let anon: APIRequestContext;
const ids: Record<string, string> = {};

let sourceId = '';
let templateCode = '';
let discoveryServerId = '';

function psql(sql: string) {
  return execFileSync(
    'docker',
    ['compose', '-p', 'sisoda-e2e', '-f', 'docker-compose.yml', '-f', 'e2e/compose.e2e.yml', 'exec', '-T', 'postgres', 'psql', '-U', 'sisoda', '-d', 'sisoda', '-tAc', sql],
    { encoding: 'utf8' },
  ).trim();
}

async function registerUser(browser: Browser, name: string, code: string) {
  const page = await (await browser.newContext({ baseURL, ignoreHTTPSErrors: true })).newPage();
  const email = `${name}-${suffix}@ornek.test`;
  const res = await page.request.post('/api/auth/register', {
    data: { email, username: `${name}${suffix}`.slice(0, 32), password: `${name}-sifre-123`, inviteCode: code, acceptTerms: true },
  });
  expect(res.ok()).toBe(true);
  const link = new URL(await latestMailLink(email, '/verify-email'), baseURL);
  expect((await page.request.post('/api/auth/verify-email', { data: { token: link.searchParams.get('token') } })).ok()).toBe(true);
  ids[name] = (await (await page.request.get('/api/users/me')).json()).user.id;
  return page;
}

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, user);
  return page;
}

async function createServer(page: Page, data: Record<string, unknown>) {
  const res = await page.request.post('/api/servers', { data });
  expect(res.status()).toBe(201);
  return (await res.json()).server as { id: string; channels: { id: string; name: string; type: string; topic: string | null; slowModeSeconds: number }[]; roles: { id: string; name: string; isDefault: boolean }[]; rulesText: string | null };
}

async function invite(page: Page, serverId: string) {
  const res = await page.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } });
  return (await res.json()).invite.code as string;
}

const keywordRule = (alertChannelId: string | null = null) => ({
  name: 'Kaba sözler',
  type: 'KEYWORD',
  enabled: true,
  config: { keywords: ['kötü*'] },
  actions: { block: true, notice: null, alertChannelId, timeoutMinutes: null },
  exemptRoleIds: [],
  exemptChannelIds: [],
});

test.beforeAll(async ({ browser, playwright }) => {
  resetRateLimits();
  adminPage = await signedIn(browser, admin);
  memberPage = await signedIn(browser, member);
  ids.member = (await (await memberPage.request.get('/api/users/me')).json()).user.id;
  const { code } = await (await adminPage.request.post('/api/admin/registration-codes', { data: { maxUses: 10, expiresInHours: 1 } })).json();
  owner = await registerUser(browser, 'kesifsahip', code.code);
  helpers = [];
  for (const name of ['kesifbir', 'kesifiki', 'kesifuc']) helpers.push(await registerUser(browser, name, code.code));
  visitor = await registerUser(browser, 'gezgin', code.code);
  banned = await registerUser(browser, 'yasakli', code.code);
  anon = await playwright.request.newContext({ baseURL, ignoreHTTPSErrors: true });
});

test.beforeEach(() => resetRateLimits());

test('a template copies structure, never messages or members', async () => {
  const source = await createServer(owner, { name: `Kaynak ${suffix}`, rulesText: 'Saygılı ol.' });
  sourceId = source.id;
  const general = source.channels.find((c) => c.name === 'genel')!;
  const everyone = source.roles.find((r) => r.isDefault)!;
  const role = await (await owner.request.post(`/api/servers/${sourceId}/roles`, { data: { name: 'Kaptan', color: '#c9a36b', hoist: true } })).json();
  const notes = await (await owner.request.post(`/api/servers/${sourceId}/channels`, { data: { name: 'notlar', type: 'TEXT', categoryId: null } })).json();
  expect((await owner.request.patch(`/api/servers/${sourceId}/channels/${notes.channel.id}`, { data: { topic: 'Ders notları', slowModeSeconds: 30 } })).ok()).toBe(true);
  expect(
    (await owner.request.put(`/api/channels/${notes.channel.id}/overwrites`, { data: { roleId: everyone.id, allow: '0', deny: '2' } })).ok(),
  ).toBe(true);
  expect((await owner.request.post(`/api/servers/${sourceId}/automod/rules`, { data: keywordRule(notes.channel.id) })).status()).toBe(201);
  expect((await memberPage.request.post(`/api/invites/${await invite(owner, sourceId)}/accept`)).ok()).toBe(true);
  expect((await owner.request.post(`/api/channels/${general.id}/messages`, { data: { content: 'gizli mesaj içeriği' } })).status()).toBe(201);

  // Managing the template needs MANAGE_SERVER.
  expect((await memberPage.request.get(`/api/servers/${sourceId}/template`)).status()).toBe(403);
  expect((await memberPage.request.post(`/api/servers/${sourceId}/template`, { data: { name: 'Sızma', description: null } })).status()).toBe(403);

  const created = await owner.request.post(`/api/servers/${sourceId}/template`, { data: { name: 'Çalışma düzeni', description: 'Notlar ve sorular' } });
  expect(created.status()).toBe(201);
  templateCode = (await created.json()).template.code;
  expect(templateCode).toMatch(/^[a-z0-9]{16}$/);
  expect((await owner.request.post(`/api/servers/${sourceId}/template`, { data: { name: 'İkinci', description: null } })).status()).toBe(409);

  // Anyone signed in can preview it; nothing of the server's content or people is in the response.
  const preview = await visitor.request.get(`/api/templates/${templateCode}`);
  expect(preview.ok()).toBe(true);
  const raw = await preview.text();
  expect(raw).not.toContain('gizli mesaj');
  expect(raw).not.toContain(member.username);
  expect(raw).not.toContain('kötü');
  const { template } = JSON.parse(raw);
  expect(template.name).toBe('Çalışma düzeni');
  expect(template.outline.roles.map((r: { name: string }) => r.name)).toContain('Kaptan');
  expect(template.outline.channels.map((c: { name: string }) => c.name)).toContain('notlar');
  expect(template.outline.automodRuleCount).toBe(1);
  expect((await anon.get(`/api/templates/${templateCode}`)).status()).toBe(401);
  expect((await visitor.request.get('/api/templates/olmayankod1234567')).status()).toBe(404);

  // A server made from it gets the structure, rules and AutoMod rule, and only its creator.
  const copy = await createServer(visitor, { name: 'Kopya', templateCode });
  const copiedNotes = copy.channels.find((c) => c.name === 'notlar')!;
  expect(copiedNotes.topic).toBe('Ders notları');
  expect(copiedNotes.slowModeSeconds).toBe(30);
  expect(copy.rulesText).toBe('Saygılı ol.');
  expect(copy.roles.some((r) => r.name === 'Kaptan')).toBe(true);
  expect(copy.roles.some((r) => r.id === role.role.id)).toBe(false);
  const members = await (await visitor.request.get(`/api/servers/${copy.id}/members`)).json();
  expect(members.members).toHaveLength(1);
  const copiedEveryone = copy.roles.find((r) => r.isDefault)!;
  const overwrites = await (await visitor.request.get(`/api/channels/${copiedNotes.id}/overwrites`)).json();
  expect(overwrites.overwrites).toEqual([expect.objectContaining({ roleId: copiedEveryone.id, deny: '2' })]);
  const rules = await (await visitor.request.get(`/api/servers/${copy.id}/automod/rules`)).json();
  expect(rules.rules).toHaveLength(1);
  expect(rules.rules[0].actions.alertChannelId).toBe(copiedNotes.id);
  const messages = await (await visitor.request.get(`/api/channels/${copy.channels.find((c) => c.name === 'genel')!.id}/messages`)).json();
  expect(messages.messages).toHaveLength(0);
  expect((await visitor.request.delete(`/api/servers/${copy.id}`)).ok()).toBe(true);
});

test('sync refreshes the template from the server; the template page builds a server', async () => {
  await owner.request.post(`/api/servers/${sourceId}/channels`, { data: { name: 'sınav-takvimi', type: 'TEXT', categoryId: null } });
  const before = await (await visitor.request.get(`/api/templates/${templateCode}`)).json();
  expect(before.template.outline.channels.map((c: { name: string }) => c.name)).not.toContain('sınav-takvimi');
  expect((await memberPage.request.post(`/api/servers/${sourceId}/template/sync`)).status()).toBe(403);
  expect((await owner.request.post(`/api/servers/${sourceId}/template/sync`)).ok()).toBe(true);
  const after = await (await visitor.request.get(`/api/templates/${templateCode}`)).json();
  expect(after.template.outline.channels.map((c: { name: string }) => c.name)).toContain('sınav-takvimi');

  await visitor.goto(`/template/${templateCode}`);
  await expect(visitor.getByRole('heading', { name: 'Çalışma düzeni' })).toBeVisible();
  await expect(visitor.getByText('sınav-takvimi')).toBeVisible();
  await visitor.getByRole('button', { name: 'Bu şablonla sunucu oluştur' }).click();
  const dialog = visitor.getByRole('dialog');
  await dialog.getByLabel('Sunucu adı').fill('Şablondan Gelen');
  await dialog.getByRole('button', { name: 'İleri' }).click();
  await expect(dialog.getByLabel('Kurallar (isteğe bağlı)')).toHaveValue('Saygılı ol.');
  await dialog.getByRole('button', { name: 'Oluştur' }).click();
  await expect(visitor).toHaveURL(/\/app\/servers\//);
  await expect(visitor.getByRole('link', { name: 'sınav-takvimi', exact: true })).toBeVisible();
  const usage = await (await owner.request.get(`/api/servers/${sourceId}/template`)).json();
  expect(usage.template.usageCount).toBe(2);
});

test('a built-in starter template from the create dialog', async () => {
  await visitor.goto('/app');
  await visitor.getByRole('button', { name: 'Sunucu ekle' }).click();
  const dialog = visitor.getByRole('dialog');
  await dialog.getByRole('button', { name: /^Ders çalışma grubu/ }).click();
  await dialog.getByLabel('Sunucu adı').fill('Final haftası');
  await dialog.getByRole('button', { name: 'İleri' }).click();
  await dialog.getByRole('button', { name: 'Oluştur' }).click();
  await expect(visitor.getByRole('link', { name: 'kaynaklar', exact: true })).toBeVisible();
  await expect(visitor.getByText('Çalışma odası', { exact: true })).toBeVisible();
});

test('vanity addresses are validated, normalized, unique and held after a change', async () => {
  const base = `/api/servers/${sourceId}/vanity`;
  const other = await createServer(visitor, { name: 'Başka sunucu' });
  for (const code of ['ab', 'admin', 'sisoda-resmi', 'boşluk var', '-tire', 'a'.repeat(33)]) {
    expect((await owner.request.put(base, { data: { code } })).status(), code).toBe(400);
  }
  expect((await memberPage.request.put(base, { data: { code: `uye-${suffix}` } })).status()).toBe(403);

  const first = `Şişli-Oda-${suffix}`;
  const normalized = `sisli-oda-${suffix}`;
  const set = await owner.request.put(base, { data: { code: first } });
  expect(set.ok()).toBe(true);
  expect((await set.json()).vanity.code).toBe(normalized);
  // Case and Turkish letters fold to the same address.
  expect((await visitor.request.put(`/api/servers/${other.id}/vanity`, { data: { code: normalized.toUpperCase() } })).status()).toBe(409);

  // Signed-out preview and the normal invite flow.
  const preview = await anon.get(`/api/invites/${normalized}`);
  expect(preview.ok()).toBe(true);
  expect((await preview.json()).invite.server.name).toBe(`Kaynak ${suffix}`);
  expect((await helpers[0]!.request.post(`/api/invites/${normalized}/accept`)).ok()).toBe(true);
  const members = await (await owner.request.get(`/api/servers/${sourceId}/members`)).json();
  const joined = members.members.find((m: { user: { id: string } }) => m.user.id === ids.kesifbir);
  expect(joined.joinedVia).toEqual({ code: normalized, inviter: null });
  // The vanity row isn't listed or deletable as a normal invite.
  const invites = await (await owner.request.get(`/api/servers/${sourceId}/invites`)).json();
  expect(invites.invites.some((i: { code: string }) => i.code === normalized)).toBe(false);

  expect((await owner.request.put(`/api/servers/${sourceId}/bans/${ids.yasakli}`, { data: {} })).ok()).toBe(true);
  expect((await banned.request.post(`/api/invites/${normalized}/accept`)).status()).toBe(403);

  // Changing frees nothing for others during the cool-down; the old address stops working.
  const second = `kaynak-${suffix}`;
  expect((await owner.request.put(base, { data: { code: second } })).ok()).toBe(true);
  expect((await anon.get(`/api/invites/${normalized}`)).status()).toBe(404);
  expect((await visitor.request.post(`/api/invites/${normalized}/accept`)).status()).toBe(404);
  expect((await visitor.request.put(`/api/servers/${other.id}/vanity`, { data: { code: normalized } })).status()).toBe(409);
  psql(`UPDATE invites SET retired_at = now() - interval '25 hours' WHERE code = '${normalized}'`);
  expect((await visitor.request.put(`/api/servers/${other.id}/vanity`, { data: { code: normalized } })).ok()).toBe(true);
  expect((await (await anon.get(`/api/invites/${normalized}`)).json()).invite.server.name).toBe('Başka sunucu');

  const log = await (await owner.request.get(`/api/servers/${sourceId}/audit-log?action=VANITY_UPDATE`)).json();
  expect(log.entries.length).toBeGreaterThanOrEqual(2);

  await owner.goto(`/app/servers/${sourceId}/settings/invites`);
  await expect(owner.getByLabel('Adres')).toHaveValue(second);
  await owner.getByLabel('Adres').fill('Çay Ocağı');
  await expect(owner.getByText('Yalnızca harf, rakam ve araya tire kullanabilirsin.')).toHaveCount(0);
  await owner.getByRole('button', { name: 'Kaydet' }).click();
  await expect(owner.getByText('Yalnızca harf, rakam ve araya tire kullanabilirsin.')).toBeVisible();
  expect((await visitor.request.delete(`/api/servers/${other.id}`)).ok()).toBe(true);
});

test('discovery lists a server only once it meets the requirements', async () => {
  const server = await createServer(owner, { name: `Keşif Kulübü ${suffix}` });
  discoveryServerId = server.id;
  const base = `/api/servers/${discoveryServerId}/discovery`;
  const settings = await (await owner.request.get(base)).json();
  expect(settings.unmet).toEqual(expect.arrayContaining(['members', 'description', 'rules', 'ownerAge', 'automod']));
  const body = { enabled: true, tags: ['EDUCATION', 'CHAT'], language: 'tr' };
  expect((await owner.request.put(base, { data: body })).status()).toBe(400);
  expect((await memberPage.request.get(base)).status()).toBe(404);
  expect((await owner.request.put(base, { data: { ...body, tags: ['OYUN'] } })).status()).toBe(400);
  expect((await owner.request.put(base, { data: { ...body, tags: ['GAMING', 'MUSIC', 'ART', 'SPORTS', 'ANIME', 'OTHER'] } })).status()).toBe(400);

  await owner.goto(`/app/servers/${discoveryServerId}/settings/discovery`);
  await expect(owner.getByText('Sunucu sahibinin hesabı en az 7 günlük')).toBeVisible();
  await expect(owner.getByRole('switch', { name: 'Keşifte listele' })).toBeDisabled();

  const code = await invite(owner, discoveryServerId);
  for (const page of [memberPage, ...helpers]) expect((await page.request.post(`/api/invites/${code}/accept`)).ok()).toBe(true);
  await owner.request.patch(`/api/servers/${discoveryServerId}`, { data: { description: 'Birlikte ders çalışan bir kulüp.', rulesText: 'Saygılı ol.' } });
  expect((await owner.request.post(`/api/servers/${discoveryServerId}/automod/rules`, { data: keywordRule() })).status()).toBe(201);
  expect((await (await owner.request.get(base)).json()).unmet).toEqual(['ownerAge']);
  psql(`UPDATE users SET created_at = now() - interval '8 days' WHERE id = '${ids.kesifsahip}'`);

  const listed = await owner.request.put(base, { data: body });
  expect(listed.ok()).toBe(true);
  expect((await listed.json()).unmet).toEqual([]);
  expect((await owner.request.put(`/api/servers/${discoveryServerId}/bans/${ids.yasakli}`, { data: {} })).ok()).toBe(true);
});

test('the discovery listing searches, filters and joins with "discovery" as the source', async () => {
  const find = async (query: string) =>
    ((await (await visitor.request.get(`/api/discovery?${query}`)).json()).servers as { id: string; memberCount: number; joined: boolean }[]).find(
      (s) => s.id === discoveryServerId,
    );
  expect(await find(`q=${encodeURIComponent(`Kulübü ${suffix}`)}`)).toBeTruthy();
  expect(await find(`q=${encodeURIComponent('ders çalışan')}`)).toBeTruthy();
  expect(await find('q=hicbiryerde-olmayan')).toBeUndefined();
  expect(await find('tag=EDUCATION&language=tr&sort=activity')).toBeTruthy();
  expect(await find('tag=GAMING')).toBeUndefined();
  expect(await find('language=en')).toBeUndefined();
  expect((await visitor.request.get('/api/discovery?tag=YOK')).status()).toBe(400);
  expect((await anon.get('/api/discovery')).status()).toBe(401);
  expect((await find(`q=${suffix}`))?.memberCount).toBe(5);

  expect((await banned.request.post(`/api/discovery/${discoveryServerId}/join`)).status()).toBe(403);
  expect((await visitor.request.post(`/api/discovery/${sourceId}/join`)).status()).toBe(404);

  await visitor.goto('/app/discover');
  await visitor.getByLabel('Sunucu ara').fill(`Kulübü ${suffix}`);
  await visitor.getByRole('button', { name: `Keşif Kulübü ${suffix} sunucusuna katıl` }).click();
  await expect(visitor).toHaveURL(new RegExp(`/app/servers/${discoveryServerId}`));
  expect((await find(`q=${suffix}`))?.joined).toBe(true);
  const members = await (await owner.request.get(`/api/servers/${discoveryServerId}/members`)).json();
  expect(members.members.find((m: { user: { id: string } }) => m.user.id === ids.gezgin).joinedVia).toEqual({ code: null, inviter: null });

  // Requirements are checked on every listing: without rules the server drops out.
  await owner.request.patch(`/api/servers/${discoveryServerId}`, { data: { rulesText: null } });
  expect(await find(`q=${suffix}`)).toBeUndefined();
  await owner.request.patch(`/api/servers/${discoveryServerId}`, { data: { rulesText: 'Saygılı ol.' } });
  expect(await find(`q=${suffix}`)).toBeTruthy();
});

test('an instance admin delists and relists a server, with an audit entry', async () => {
  const delist = `/api/admin/servers/${discoveryServerId}/delist`;
  expect((await owner.request.put(delist, { data: { reason: 'deneme' } })).status()).toBe(403);
  expect((await adminPage.request.put(delist, { data: { reason: 'Spam şikayeti' } })).status()).toBe(204);
  const listing = await (await visitor.request.get(`/api/discovery?q=${suffix}`)).json();
  expect(listing.servers.some((s: { id: string }) => s.id === discoveryServerId)).toBe(false);
  expect((await helpers[0]!.request.post(`/api/discovery/${discoveryServerId}/join`)).status()).toBe(404);
  const base = `/api/servers/${discoveryServerId}/discovery`;
  expect((await owner.request.put(base, { data: { enabled: true, tags: ['CHAT'], language: 'tr' } })).status()).toBe(403);
  expect((await (await owner.request.get(base)).json()).settings.delisted).toBe(true);
  const log = await (await owner.request.get(`/api/servers/${discoveryServerId}/audit-log?action=DISCOVERY_DELIST`)).json();
  expect(log.entries[0].details.reason).toBe('Spam şikayeti');

  await adminPage.goto('/app/settings/servers');
  await adminPage.getByRole('dialog').getByRole('searchbox', { name: 'Ara', exact: true }).fill(`Keşif Kulübü ${suffix}`);
  const row = adminPage.getByRole('listitem').filter({ hasText: `Keşif Kulübü ${suffix}` });
  await expect(row.getByText('Keşiften kaldırıldı')).toBeVisible();
  await row.getByRole('button', { name: 'İşlemler' }).click();
  await adminPage.getByRole('menuitem', { name: 'Keşfe geri al' }).click();
  // "Keşifte" is also the start of "Keşiften kaldırıldı", so the old label must be gone first.
  await expect(row).not.toContainText('Keşiften kaldırıldı');
  await expect(row).toContainText('Keşifte');
  const relisted = await (await visitor.request.get(`/api/discovery?q=${suffix}`)).json();
  expect(relisted.servers.some((s: { id: string }) => s.id === discoveryServerId)).toBe(true);
});
