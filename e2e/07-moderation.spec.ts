import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Runs after 01-06. Admin owns the server; member gets the seeded "Moderatör" role; outsider is a plain member.
test.describe.configure({ mode: 'serial' });

const outsider = { email: 'yabanci@ornek.test', username: 'yabanci', password: 'yabanci-sifre-1' };

let owner: Page;
let mod: Page;
let plain: Page;
let serverId = '';
let generalId = '';
let ids: Record<string, string> = {};

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, user);
  return page;
}

async function invite(page: Page) {
  const res = await owner.request.post(`/api/servers/${serverId}/invites`, {
    data: { maxUses: null, expiresInMinutes: null },
  });
  const { invite } = await res.json();
  return page.request.post(`/api/invites/${invite.code}/accept`);
}

async function sendViaApi(page: Page, channelId: string, content: string) {
  return page.request.post(`/api/channels/${channelId}/messages`, { data: { content } });
}

const composer = (page: Page) => page.getByRole('textbox', { name: 'Mesaj' });
const log = (page: Page) => page.getByRole('log', { name: 'Mesajlar' });

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  mod = await signedIn(browser, member);
  plain = await signedIn(browser, outsider);
  for (const [name, page] of [
    ['owner', owner],
    ['mod', mod],
    ['plain', plain],
  ] as const) {
    ids[name] = (await (await page.request.get('/api/users/me')).json()).user.id;
  }
  const created = await owner.request.post('/api/servers', { data: { name: 'Moderasyon Odası' } });
  const { server } = await created.json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  expect((await invite(mod)).ok()).toBe(true);
  expect((await invite(plain)).ok()).toBe(true);
  const moderator = server.roles.find((r: { name: string }) => r.name === 'Moderatör');
  expect(moderator).toBeTruthy();
  const assign = await owner.request.put(`/api/servers/${serverId}/members/${ids.mod}/roles/${moderator.id}`);
  expect(assign.ok()).toBe(true);
});

test('a new server comes with default, admin and moderator roles; members cannot manage them', async () => {
  const { roles } = await (await owner.request.get(`/api/servers/${serverId}/roles`)).json();
  expect(roles.map((r: { name: string }) => r.name)).toEqual(expect.arrayContaining(['Yönetici', 'Moderatör']));
  expect(roles.some((r: { isDefault: boolean }) => r.isDefault)).toBe(true);
  expect((await plain.request.post(`/api/servers/${serverId}/roles`, { data: { name: 'Hack' } })).status()).toBe(403);
  // Moderators can't hand out roles above or equal to their own.
  const admins = roles.find((r: { name: string }) => r.name === 'Yönetici');
  expect((await mod.request.put(`/api/servers/${serverId}/members/${ids.mod}/roles/${admins.id}`)).status()).toBe(403);
});

test('a channel hidden from @everyone is invisible to members, including its events', async () => {
  const res = await owner.request.post(`/api/servers/${serverId}/channels`, {
    data: { name: 'yonetim', type: 'TEXT', categoryId: null },
  });
  const hidden = (await res.json()).channel.id;
  const { roles } = await (await owner.request.get(`/api/servers/${serverId}/roles`)).json();
  const everyone = roles.find((r: { isDefault: boolean }) => r.isDefault);
  const overwrite = await owner.request.put(`/api/channels/${hidden}/overwrites`, {
    data: { roleId: everyone.id, allow: '0', deny: '1' },
  });
  expect(overwrite.ok()).toBe(true);

  await plain.goto(`/app/servers/${serverId}/${generalId}`);
  await owner.goto(`/app/servers/${serverId}/${hidden}`);
  await expect(
    owner.getByRole('navigation', { name: 'Kanallar' }).getByRole('link', { name: 'yonetim' }),
  ).toBeVisible();
  await expect(plain.getByRole('navigation', { name: 'Kanallar' }).getByRole('link', { name: 'yonetim' })).toHaveCount(
    0,
  );
  expect((await plain.request.get(`/api/channels/${hidden}/messages`)).status()).toBe(404);

  // Moderator role has no VIEW override either, but an allow overwrite for the role lets them in.
  const modRole = roles.find((r: { name: string }) => r.name === 'Moderatör');
  await owner.request.put(`/api/channels/${hidden}/overwrites`, {
    data: { roleId: modRole.id, allow: '1', deny: '0' },
  });
  expect((await mod.request.get(`/api/channels/${hidden}/messages`)).status()).toBe(200);

  await sendViaApi(owner, hidden, 'gizli toplantı notu');
  await plain.waitForTimeout(500);
  await expect(plain.getByText('gizli toplantı notu')).toHaveCount(0);
});

test('a moderator deletes messages and times a member out', async () => {
  await sendViaApi(plain, generalId, 'kural dışı mesaj');
  await mod.goto(`/app/servers/${serverId}/${generalId}`);
  const message = log(mod)
    .getByRole('article', { name: `${outsider.username} mesajı` })
    .filter({ hasText: 'kural dışı' });
  await message.click({ position: { x: 5, y: 5 } });
  await message.getByRole('toolbar', { name: 'Mesaj işlemleri' }).getByRole('button', { name: 'Diğer' }).click();
  await mod.getByRole('menuitem', { name: 'Sil' }).click();
  await mod.getByRole('dialog', { name: 'Mesajı sil' }).getByRole('button', { name: 'Sil' }).click();
  await expect(log(plain).getByText('kural dışı mesaj')).toHaveCount(0);

  await mod.getByRole('button', { name: `${outsider.username} için işlemler` }).click();
  await mod.getByRole('menuitem', { name: 'Zaman aşımı' }).click();
  const dialog = mod.getByRole('dialog', { name: 'Zaman aşımı' });
  await dialog.getByRole('radio', { name: '10 dk' }).check();
  await dialog.getByRole('button', { name: 'Uygula' }).click();

  await expect(plain.getByText(/Zaman aşımındasın/)).toBeVisible();
  expect((await sendViaApi(plain, generalId, 'deneme')).status()).toBe(403);
  const lift = await mod.request.put(`/api/servers/${serverId}/members/${ids.plain}/timeout`, {
    data: { minutes: null },
  });
  expect(lift.ok()).toBe(true);
  expect((await sendViaApi(plain, generalId, 'tekrar buradayım')).ok()).toBe(true);
});

test('slow mode limits how fast members can write, moderators are exempt', async () => {
  await owner.request.patch(`/api/servers/${serverId}/channels/${generalId}`, { data: { slowModeSeconds: 30 } });
  expect((await sendViaApi(plain, generalId, 'bir')).ok()).toBe(true);
  expect((await sendViaApi(plain, generalId, 'iki')).status()).toBe(429);
  expect((await sendViaApi(mod, generalId, 'moderatör bir')).ok()).toBe(true);
  expect((await sendViaApi(mod, generalId, 'moderatör iki')).ok()).toBe(true);
  await owner.request.patch(`/api/servers/${serverId}/channels/${generalId}`, { data: { slowModeSeconds: 0 } });
});

test('@everyone pings only work for members allowed to use them', async () => {
  const plainMsg = await (await sendViaApi(plain, generalId, '@everyone bakın')).json();
  expect(plainMsg.message.everyoneMention).toBeNull();
  const ownerMsg = await (await sendViaApi(owner, generalId, '@everyone toplantı var')).json();
  expect(ownerMsg.message.everyoneMention).toBe('everyone');
});

test('a reported message lands in the server report queue', async () => {
  const sent = await (await sendViaApi(plain, generalId, 'şikayet edilecek mesaj')).json();
  await mod.goto(`/app/servers/${serverId}/${generalId}`);
  const message = log(mod)
    .getByRole('article', { name: `${outsider.username} mesajı` })
    .filter({
      hasText: 'şikayet edilecek',
    });
  await message.click({ position: { x: 5, y: 5 } });
  await message.getByRole('toolbar', { name: 'Mesaj işlemleri' }).getByRole('button', { name: 'Diğer' }).click();
  await mod.getByRole('menuitem', { name: 'Rapor et' }).click();
  const dialog = mod.getByRole('dialog', { name: 'Rapor et' });
  await expect(dialog.getByRole('figure', { name: 'Rapor edilen mesaj' })).toContainText('şikayet edilecek mesaj');
  await dialog.getByRole('radio', { name: 'Taciz veya hakaret' }).check();
  await dialog.getByLabel('Ayrıntı').fill('Hakaret içeriyor');
  await dialog.getByRole('button', { name: 'Rapor et' }).click();

  await expect(mod.getByText('Raporun iletildi, teşekkürler.')).toBeVisible();
  await expect
    .poll(async () => {
      const { reports } = await (await owner.request.get(`/api/servers/${serverId}/reports?status=OPEN`)).json();
      return reports.some((r: { messageContent: string }) => r.messageContent === sent.message.content);
    })
    .toBe(true);
  expect((await plain.request.get(`/api/servers/${serverId}/reports`)).status()).toBe(403);
});

test('a ban removes the member and blocks rejoining; the audit log records it', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await owner.getByRole('button', { name: `${outsider.username} için işlemler` }).click();
  await owner.getByRole('menuitem', { name: 'Yasakla' }).click();
  const dialog = owner.getByRole('dialog', { name: 'Yasakla' });
  await dialog.getByLabel('Sebep').fill('Kurallara uymadı');
  await dialog.getByRole('button', { name: 'Yasakla' }).click();

  await expect(plain).not.toHaveURL(new RegExp(serverId));
  expect((await invite(plain)).ok()).toBe(false);
  const { bans } = await (await owner.request.get(`/api/servers/${serverId}/bans`)).json();
  expect(bans[0].reason).toBe('Kurallara uymadı');
  const { entries } = await (await owner.request.get(`/api/servers/${serverId}/audit-log`)).json();
  expect(entries.map((e: { action: string }) => e.action)).toEqual(
    expect.arrayContaining(['MEMBER_BAN', 'MEMBER_TIMEOUT', 'MESSAGE_DELETE']),
  );
  expect((await mod.request.get(`/api/servers/${serverId}/audit-log`)).ok()).toBe(true);

  await owner.request.delete(`/api/servers/${serverId}/bans/${ids.plain}`);
  expect((await invite(plain)).ok()).toBe(true);
});

test('server rules must be accepted before taking part', async () => {
  await owner.request.patch(`/api/servers/${serverId}`, { data: { rulesText: '1. Saygılı ol.\n2. Reklam yok.' } });
  // The re-joined member hasn't accepted the new rules yet.
  await plain.goto(`/app/servers/${serverId}/${generalId}`);
  const rules = plain.getByRole('dialog', { name: 'Sunucu kuralları' });
  await expect(rules).toContainText('Saygılı ol');
  expect((await sendViaApi(plain, generalId, 'kuralları okumadan')).status()).toBe(403);
  await rules.getByRole('button', { name: 'Okudum, kabul ediyorum' }).click();
  await expect(rules).toHaveCount(0);
  await composer(plain).fill('kuralları kabul ettim');
  await composer(plain).press('Enter');
  await expect(log(owner).getByText('kuralları kabul ettim')).toBeVisible();
});

test('the owner creates a role with permissions in settings', async () => {
  await owner.goto(`/app/servers/${serverId}/settings`);
  await owner.getByRole('link', { name: 'Roller' }).click();
  await owner.getByRole('button', { name: 'Rol oluştur' }).click();
  // The first role is already open; wait until the new one replaces it in the editor.
  await expect(owner.getByLabel('Rol adı')).toHaveValue('yeni rol');
  await owner.getByLabel('Rol adı').fill('Etkinlik ekibi');
  await owner.getByRole('switch', { name: 'Mesajları yönet' }).check();
  await owner.getByRole('button', { name: 'Kaydet' }).click();
  await expect
    .poll(async () => {
      const { roles } = await (await owner.request.get(`/api/servers/${serverId}/roles`)).json();
      const role = roles.find((r: { name: string }) => r.name === 'Etkinlik ekibi');
      return role ? (BigInt(role.permissions) & (1n << 5n)) === 1n << 5n : false;
    })
    .toBe(true);
});
