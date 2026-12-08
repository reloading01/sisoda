import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Needs the two accounts from 01-auth. The owner sets the server up; the member joins it afterwards.
test.describe.configure({ mode: 'serial' });

let owner: Page;
let guest: Page;
let serverId = '';
let generalId = '';
let guestId = '';
const icon = readFileSync('apps/web/public/apple-touch-icon.png');

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, user);
  return page;
}

async function ok<T>(response: Promise<{ ok(): boolean; status(): number; text(): Promise<string>; json(): Promise<T> }>) {
  const res = await response;
  expect(res.ok(), `${res.status()} ${await res.text()}`).toBe(true);
  return res.status() === 204 ? (undefined as T) : res.json();
}

async function inviteCode(serverIdOf: string) {
  const { invite } = await ok<{ invite: { code: string } }>(
    owner.request.post(`/api/servers/${serverIdOf}/invites`, { data: { maxUses: null, expiresInMinutes: null } }),
  );
  return invite.code;
}

const log = (page: Page) => page.getByRole('log', { name: 'Mesajlar' });

function psql(sql: string) {
  return execFileSync(
    'docker',
    ['compose', '-p', 'sisoda-e2e', '-f', 'docker-compose.yml', '-f', 'e2e/compose.e2e.yml', 'exec', '-T', 'postgres', 'psql', '-U', 'sisoda', '-d', 'sisoda', '-tAc', sql],
    { encoding: 'utf8' },
  ).trim();
}

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  guestId = (await ok<{ user: { id: string } }>(guest.request.get('/api/users/me'))).user.id;
  const { server } = await ok<{ server: { id: string; channels: { id: string; name: string }[] } }>(
    owner.request.post('/api/servers', { data: { name: 'Yönetim Odası' } }),
  );
  serverId = server.id;
  generalId = server.channels.find((c) => c.name === 'genel')!.id;
});

test('onboarding questions hand out roles and the join message offers a wave', async () => {
  const { role } = await ok<{ role: { id: string } }>(owner.request.post(`/api/servers/${serverId}/roles`, { data: { name: 'Oyuncu' } }));
  await ok(
    owner.request.patch(`/api/servers/${serverId}`, { data: { systemChannelId: generalId, joinMessages: true, tag: 'SIS' } }),
  );
  await ok(
    owner.request.put(`/api/servers/${serverId}/onboarding`, {
      data: {
        enabled: true,
        prompts: [
          {
            title: 'Neler oynarsın?',
            single: true,
            required: true,
            options: [{ label: 'Strateji', description: null, emoji: '♟', roleIds: [role.id], channelIds: [] }],
          },
        ],
        guide: { welcome: 'Sisli odaya hoş geldin.', steps: [{ title: 'Kendini tanıt', description: null, channelId: generalId }], resources: [] },
      },
    }),
  );

  await ok(guest.request.post(`/api/invites/${await inviteCode(serverId)}/accept`));
  // Onboarding is still open, so writing waits.
  const blocked = await guest.request.post(`/api/channels/${generalId}/messages`, { data: { content: 'merhaba' } });
  expect(blocked.status()).toBe(403);

  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  const dialog = guest.getByRole('dialog', { name: 'Yönetim Odası sunucusuna hoş geldin' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Bitir' })).toBeDisabled();
  await dialog.getByText('Strateji').click();
  await dialog.getByRole('button', { name: 'Bitir' }).click();
  await expect(dialog).toBeHidden();
  const { member: info } = await ok<{ member: { roleIds: string[] } }>(guest.request.get(`/api/servers/${serverId}/members/${guestId}`));
  expect(info.roleIds).toContain(role.id);

  await expect(guest.getByRole('link', { name: 'Sunucu rehberi' })).toBeVisible();
  await expect(guest.getByRole('link', { name: 'Kanallar ve Roller' })).toBeVisible();

  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const wave = log(owner).getByRole('button', { name: 'Selam ver' });
  await expect(wave).toBeVisible();
  const joinId = await wave.locator('xpath=ancestor::div[@data-message-id]').getAttribute('data-message-id');
  const joinRow = log(owner).locator(`[data-message-id="${joinId}"]`);
  await wave.click();
  await expect(log(owner).getByText('👋')).toBeVisible();

  await joinRow.click({ button: 'right' });
  await owner.getByRole('menuitem', { name: 'Sil' }).click();
  await owner.getByRole('dialog').getByRole('button', { name: 'Sil' }).click();
  await expect(joinRow).toHaveCount(0);
});

test('the verification level keeps members without a role read-only', async () => {
  const { server } = await ok<{ server: { roles: { id: string; name: string }[] } }>(guest.request.get(`/api/servers/${serverId}`));
  const role = server.roles.find((r) => r.name === 'Oyuncu')!;
  // Members with a role are exempt, so take it away first.
  await ok(owner.request.delete(`/api/servers/${serverId}/members/${guestId}/roles/${role.id}`));
  // The account's age depends on how long the suite has run, so pin it: brand new first, then a day old.
  const createdAt = psql(`SELECT created_at FROM users WHERE id = '${guestId}'`);
  psql(`UPDATE users SET created_at = now() WHERE id = '${guestId}'`);
  // Changing the level also drops the cached member data the gate reads.
  await ok(owner.request.patch(`/api/servers/${serverId}`, { data: { verificationLevel: 3 } }));
  const res = await guest.request.post(`/api/channels/${generalId}/messages`, { data: { content: 'deneme' } });
  expect(res.status()).toBe(403);
  expect((await res.json()).error.message).toContain('5 dakikalık');
  const detail = await ok<{ server: { verificationGate: { reason: string } | null } }>(guest.request.get(`/api/servers/${serverId}`));
  expect(detail.server.verificationGate?.reason).toBe('ACCOUNT_AGE');
  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  await expect(guest.getByText(/Hesabın yeni/)).toBeVisible();

  // An old account that joined minutes ago waits for the membership age instead.
  psql(`UPDATE users SET created_at = now() - interval '1 day' WHERE id = '${guestId}'`);
  await ok(owner.request.patch(`/api/servers/${serverId}`, { data: { verificationLevel: 0 } }));
  await ok(owner.request.patch(`/api/servers/${serverId}`, { data: { verificationLevel: 3 } }));
  const late = await guest.request.post(`/api/channels/${generalId}/messages`, { data: { content: 'deneme' } });
  expect(late.status()).toBe(403);
  expect((await late.json()).error.message).toContain('10 dakikadır');
  await guest.reload();
  await expect(guest.getByText(/Bu sunucuya yeni katıldın/)).toBeVisible();
  psql(`UPDATE users SET created_at = '${createdAt}' WHERE id = '${guestId}'`);
  await ok(owner.request.patch(`/api/servers/${serverId}`, { data: { verificationLevel: 0 } }));
});

test('role gradients, role icons and the server tag show next to names', async () => {
  const { role } = await ok<{ role: { id: string } }>(
    owner.request.post(`/api/servers/${serverId}/roles`, { data: { name: 'Gece', color: '#4a86c5', color2: '#b0699f', iconEmoji: '🌙' } }),
  );
  await ok(owner.request.put(`/api/servers/${serverId}/members/${guestId}/roles/${role.id}`));
  await ok(guest.request.put('/api/users/me/tag', { data: { serverId } }));
  await ok(guest.request.post(`/api/channels/${generalId}/messages`, { data: { content: 'etiketli mesaj' } }));
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const message = log(owner).locator('[data-message-id]').filter({ hasText: 'etiketli mesaj' });
  await expect(message.getByRole('img', { name: 'Gece' })).toBeVisible();
  await expect(message.getByText('SIS', { exact: true })).toBeVisible();
  const background = await message.getByRole('button', { name: member.username }).evaluate((el) => getComputedStyle(el).backgroundImage);
  expect(background).toContain('linear-gradient');
});

test('age-restricted channels ask before showing messages', async () => {
  const { channel } = await ok<{ channel: { id: string } }>(
    owner.request.post(`/api/servers/${serverId}/channels`, { data: { name: 'yetiskin', type: 'TEXT', categoryId: null } }),
  );
  await ok(owner.request.patch(`/api/servers/${serverId}/channels/${channel.id}`, { data: { nsfw: true } }));
  const before = await guest.request.get(`/api/channels/${channel.id}/messages`);
  expect(before.status()).toBe(403);
  await guest.goto(`/app/servers/${serverId}/${channel.id}`);
  await expect(guest.getByRole('heading', { name: 'Yaş sınırlı kanal' })).toBeVisible();
  await guest.getByRole('button', { name: '18 yaşından büyüğüm' }).click();
  await expect(guest.getByRole('textbox', { name: 'Mesaj' })).toBeVisible();
  expect((await guest.request.get(`/api/channels/${channel.id}/messages`)).ok()).toBe(true);
});

test('spoiler images and the media filter blur pictures until clicked', async () => {
  await ok(owner.request.patch(`/api/servers/${serverId}`, { data: { mediaFilter: 'ALL' } }));
  for (const name of ['SPOILER_gizli.png', 'acik.png']) {
    const { attachment } = await ok<{ attachment: { id: string } }>(
      owner.request.post(`/api/channels/${generalId}/attachments`, { multipart: { file: { name, mimeType: 'image/png', buffer: icon } } }),
    );
    await ok(owner.request.post(`/api/channels/${generalId}/messages`, { data: { content: name, attachmentIds: [attachment.id] } }));
  }
  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  await expect(log(guest).getByRole('button', { name: 'Spoiler resmi göster' })).toBeVisible();
  const sensitive = log(guest).getByRole('button', { name: 'Hassas resmi göster' });
  await expect(sensitive).toBeVisible();
  await sensitive.click();
  await expect(log(guest).getByRole('button', { name: 'acik.png görselini büyüt' })).toBeVisible();
  await ok(owner.request.patch(`/api/servers/${serverId}`, { data: { mediaFilter: 'OFF' } }));
});

test('paused invites stop joins, and a banned member can appeal', async () => {
  const name = `İtiraz Odası ${Date.now() % 10_000}`;
  const { server } = await ok<{ server: { id: string } }>(owner.request.post('/api/servers', { data: { name } }));
  const code = await inviteCode(server.id);
  await ok(owner.request.put(`/api/servers/${server.id}/safety`, { data: { invitesPausedHours: 1 } }));
  const preview = await ok<{ invite: { invitesPaused: boolean } }>(guest.request.get(`/api/invites/${code}`));
  expect(preview.invite.invitesPaused).toBe(true);
  expect((await guest.request.post(`/api/invites/${code}/accept`)).status()).toBe(403);
  await ok(owner.request.put(`/api/servers/${server.id}/safety`, { data: { invitesPausedHours: 0 } }));
  await ok(guest.request.post(`/api/invites/${code}/accept`));

  await ok(owner.request.patch(`/api/servers/${server.id}`, { data: { banAppeals: true } }));
  await ok(owner.request.put(`/api/servers/${server.id}/bans/${guestId}`, { data: { reason: 'Kural ihlali' } }));
  await guest.goto('/app/settings/bans');
  const row = guest.getByRole('listitem').filter({ hasText: name });
  await row.getByRole('button', { name: 'İtiraz et' }).click();
  const form = guest.getByRole('dialog', { name: `${name} için itiraz` });
  await form.getByLabel('İtirazın').fill('Yanlış anlaşılma oldu, kuralları okudum.');
  await form.getByRole('button', { name: 'Gönder' }).click();
  await expect(row.getByText('İtirazın inceleniyor.')).toBeVisible();

  await owner.goto(`/app/servers/${server.id}/settings/appeals`);
  await expect(owner.getByText('Yanlış anlaşılma oldu, kuralları okudum.')).toBeVisible();
  await owner.getByRole('button', { name: 'Kabul et' }).click();
  const answer = owner.getByRole('dialog', { name: `${member.username} yasağını kaldır` });
  await answer.getByLabel('Kişiye not (isteğe bağlı)').fill('Tekrar hoş geldin.');
  await answer.getByRole('button', { name: 'Kabul et' }).click();
  await expect(owner.getByText('Burada itiraz yok.')).toBeVisible();

  const bans = await ok<{ bans: { server: { id: string } }[]; accepted: { response: string; server: { id: string } }[] }>(
    guest.request.get('/api/users/me/bans'),
  );
  expect(bans.bans.some((b) => b.server.id === server.id)).toBe(false);
  expect(bans.accepted.find((a) => a.server.id === server.id)?.response).toBe('Tekrar hoş geldin.');
  const audit = await ok<{ entries: { action: string }[] }>(owner.request.get(`/api/servers/${server.id}/audit-log`));
  expect(audit.entries.map((e) => e.action)).toEqual(expect.arrayContaining(['MEMBER_UNBAN', 'BAN_APPEAL_ACCEPT', 'SAFETY_UPDATE']));
});

test('prune previews, insights count members and messages, events repeat with a cover', async () => {
  const preview = await ok<{ count: number }>(owner.request.get(`/api/servers/${serverId}/prune?days=7`));
  expect(preview.count).toBe(0);
  expect((await guest.request.get(`/api/servers/${serverId}/prune?days=7`)).status()).toBe(403);

  const insights = await ok<{ days: { members: number; messages: number; joins: number }[]; topChannels: { id: string }[] }>(
    owner.request.get(`/api/servers/${serverId}/insights?days=7`),
  );
  expect(insights.days).toHaveLength(7);
  expect(insights.days.at(-1)?.members).toBe(2);
  expect(insights.days.at(-1)?.joins).toBeGreaterThanOrEqual(1);
  expect(insights.topChannels[0]?.id).toBe(generalId);
  expect((await guest.request.get(`/api/servers/${serverId}/insights`)).status()).toBe(403);

  const { event } = await ok<{ event: { id: string } }>(
    owner.request.post(`/api/servers/${serverId}/events`, {
      data: {
        title: 'Haftalık oyun gecesi',
        description: null,
        startsAt: new Date(Date.now() + 86_400_000).toISOString(),
        endsAt: null,
        channelId: null,
        location: 'Discord dışı',
        recurrence: 'WEEKLY',
      },
    }),
  );
  const covered = await ok<{ event: { coverUrl: string | null; recurrence: string } }>(
    owner.request.put(`/api/servers/${serverId}/events/${event.id}/cover`, { multipart: { cover: { name: 'kapak.png', mimeType: 'image/png', buffer: icon } } }),
  );
  expect(covered.event.coverUrl).toBeTruthy();
  await owner.goto(`/app/servers/${serverId}/events`);
  await expect(owner.getByText('Her hafta')).toBeVisible();

  await owner.goto(`/app/servers/${serverId}/settings/insights`);
  await expect(owner.getByRole('img', { name: 'Üyeler' })).toBeVisible();
  await expect(owner.getByText('En hareketli kanallar')).toBeVisible();
});

test.afterAll(async () => {
  await owner.request.delete(`/api/servers/${serverId}`);
});
