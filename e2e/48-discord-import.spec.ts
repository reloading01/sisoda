import { expect, test, type Page } from '@playwright/test';
import { admin, loginAs, resetRateLimits, sql } from './helpers';

// The e2e stack points DISCORD_API_URL at e2e/discord-mock.mjs, which serves template "sisliOda1".
test.describe.configure({ mode: 'serial' });

// Permission bits from packages/shared/src/permissions.ts.
const Permission = {
  VIEW_CHANNEL: 1n << 0n,
  SEND_MESSAGES: 1n << 1n,
  MANAGE_MESSAGES: 1n << 5n,
  CONNECT: 1n << 6n,
  SPEAK: 1n << 7n,
  KICK_MEMBERS: 1n << 16n,
  MODERATE_MEMBERS: 1n << 18n,
  ADMINISTRATOR: 1n << 20n,
};

let owner: Page;

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await (await browser.newContext()).newPage();
  await loginAs(owner, admin);
});

test('a Discord template link previews its layout and builds a server from it', async () => {
  const preview = await owner.request.get(`/api/discord-templates/${encodeURIComponent('https://discord.new/sisliOda1')}`);
  expect(preview.status()).toBe(200);
  const { template } = await preview.json();
  expect(template.name).toBe('Eski Sunucu');
  expect(template.outline.roles.map((r: { name: string }) => r.name)).toEqual(['Yöneticiler', 'Moderatörler']);
  expect(template.outline.categories.map((c: { name: string }) => c.name)).toEqual(['Genel Alan', 'Ses']);

  const created = await owner.request.post('/api/servers', { data: { name: 'Taşınan Sunucu', discordTemplate: 'https://discord.com/template/sisliOda1' } });
  expect(created.status()).toBe(201);
  const serverId = (await created.json()).server.id;

  const channels = sql(
    `SELECT coalesce(cat.name, '-') || '|' || c.name || '|' || c.type || '|' || c.slow_mode_seconds || '|' || c.user_limit
     FROM channels c LEFT JOIN categories cat ON cat.id = c.category_id WHERE c.server_id = '${serverId}' ORDER BY cat.position NULLS FIRST, c.position`,
  ).split('\n');
  expect(channels).toEqual([
    '-|kurallar|TEXT|0|0',
    'Genel Alan|genel-sohbet|TEXT|5|0',
    'Genel Alan|duyurular|ANNOUNCEMENT|0|0',
    'Ses|Oyun Odası|VOICE|0|5',
    'Ses|fikirler|FORUM|0|0',
  ]);

  const roles = new Map(
    sql(`SELECT name || '|' || permissions || '|' || coalesce(color, '-') || '|' || hoist FROM roles WHERE server_id = '${serverId}' ORDER BY position`)
      .split('\n')
      .map((line) => {
        const [name, permissions, color, hoist] = line.split('|');
        return [name, { permissions: BigInt(permissions!), color, hoist }];
      }),
  );
  // Read message history has no Sisoda counterpart and is dropped.
  expect(roles.get('everyone')!.permissions).toBe(Permission.VIEW_CHANNEL | Permission.SEND_MESSAGES | Permission.CONNECT | Permission.SPEAK);
  expect(roles.get('Moderatörler')).toEqual({
    permissions: Permission.MANAGE_MESSAGES | Permission.KICK_MEMBERS | Permission.MODERATE_MEMBERS,
    color: '#3498db',
    hoist: 'true',
  });
  expect(roles.get('Yöneticiler')!.permissions).toBe(Permission.ADMINISTRATOR);

  // The announcement channel keeps its role overwrites; the member overwrite is dropped.
  const overwrites = sql(
    `SELECT r.name || '|' || o.allow || '|' || o.deny FROM channel_permission_overwrites o JOIN roles r ON r.id = o.role_id
     JOIN channels c ON c.id = o.channel_id WHERE c.server_id = '${serverId}' AND c.name = 'duyurular' ORDER BY r.position`,
  ).split('\n');
  expect(overwrites).toEqual([`everyone|0|${Permission.SEND_MESSAGES}`, `Moderatörler|${Permission.SEND_MESSAGES}|0`]);
});

test('unknown templates and bad links are refused', async () => {
  expect((await owner.request.get('/api/discord-templates/yokBoyle1')).status()).toBe(404);
  const bad = await owner.request.post('/api/servers', { data: { name: 'Olmaz', discordTemplate: 'https://example.com/x' } });
  expect(bad.status()).toBe(400);
  expect((await owner.request.post('/api/servers', { data: { name: 'Olmaz', discordTemplate: 'yokBoyle1' } })).status()).toBe(404);
});

async function openDiscordStep() {
  await owner.goto('/app');
  await owner.getByRole('button', { name: 'Sunucu ekle' }).click();
  const wizard = owner.getByRole('dialog');
  await wizard.getByRole('button', { name: "Discord'dan taşı" }).click();
  await expect(wizard).toHaveAccessibleName("Discord'dan taşı");
  return wizard;
}

test('the create-server dialog previews a Discord template and builds the server from it', async () => {
  const wizard = await openDiscordStep();
  await expect(wizard.getByRole('button', { name: 'İleri' })).toBeDisabled();
  await wizard.getByLabel('Discord şablon bağlantısı').fill('https://discord.new/sisliOda1');
  await wizard.getByRole('button', { name: 'Önizle' }).click();
  const preview = wizard.getByRole('region', { name: 'Şablon önizlemesi' });
  await expect(preview.getByText('Genel Alan')).toBeVisible();
  await expect(preview.getByText('Moderatörler')).toBeVisible();
  await expect(wizard.getByText(/mesajları, üyeleri, emojileri ve yüklenen dosyaları paylaşmaz/)).toBeVisible();

  await wizard.getByRole('button', { name: 'İleri' }).click();
  await expect(wizard).toHaveAccessibleName('Sunucuna kimlik ver');
  await expect(wizard.getByLabel('Sunucu adı')).toHaveValue('Eski Sunucu');
  await wizard.getByRole('button', { name: 'İleri' }).click();
  await wizard.getByRole('button', { name: 'Oluştur', exact: true }).click();
  await expect(owner.getByRole('dialog', { name: /sunucusuna davet et$/ })).toBeVisible();
  await owner.keyboard.press('Escape');
  await expect(owner.getByRole('navigation', { name: 'Kanallar' }).getByRole('link', { name: 'genel-sohbet' })).toBeVisible();
});

test('the dialog refuses links that are not Discord templates and templates Discord does not know', async () => {
  const wizard = await openDiscordStep();
  const link = wizard.getByLabel('Discord şablon bağlantısı');
  await link.fill('https://example.com/x');
  await wizard.getByRole('button', { name: 'Önizle' }).click();
  await expect(wizard.getByRole('alert')).toHaveText('Bu bir Discord şablon bağlantısı değil.');
  await link.fill('yokBoyle1');
  await wizard.getByRole('button', { name: 'Önizle' }).click();
  await expect(wizard.getByRole('alert')).toHaveText('Bu Discord şablonu bulunamadı ya da silinmiş.');
  await expect(wizard.getByRole('button', { name: 'İleri' })).toBeDisabled();
});
