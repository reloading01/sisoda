import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits, sql } from './helpers';

// Question of the day and birthdays: set up in the server settings, posted by the API, suggested
// and approved, a birthday set in the profile and celebrated with the cake on the profile card.
test.describe.configure({ mode: 'serial' });

const shots = process.env.E2E_SHOTS;

// A zone where it is between 09:00 and 22:00 now, so the birthday post (09:00) is due today.
const zone = ['Europe/Istanbul', 'Asia/Tokyo', 'Pacific/Kiritimati', 'America/New_York', 'Pacific/Honolulu'].find((tz) => {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
  return hour >= 9 && hour < 22;
})!;
const local = (date = new Date()) => {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: zone, day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date);
  const value = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { day: value('day'), month: value('month'), hour: value('hour'), minute: value('minute') };
};

let owner: Page;
let guest: Page;
let ownerId = '';
let guestId = '';
let serverId = '';
let generalId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }, phone = false) {
  const context = await browser.newContext({
    timezoneId: zone,
    ...(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true } : { viewport: { width: 1400, height: 850 } }),
  });
  const page = await context.newPage();
  await loginAs(page, user);
  return page;
}

const log = (page: Page) => page.getByRole('log', { name: 'Mesajlar' });

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  ownerId = (await (await owner.request.get('/api/users/me')).json()).user.id;
  guestId = (await (await guest.request.get('/api/users/me')).json()).user.id;
  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Gündem Odası' } })).json();
  serverId = server.id;
  generalId = server.channels.find((c: { type: string }) => c.type === 'TEXT').id;
  const { invite } = await (await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
});

test.afterAll(async () => {
  await guest.request.patch('/api/users/me', { data: { birthday: null, birthdayVisible: false } });
  await owner.request.delete(`/api/servers/${serverId}`);
  await owner.context().close();
  await guest.context().close();
});

test('only managers open the settings; members cannot read or change them', async () => {
  expect((await guest.request.get(`/api/servers/${serverId}/rituals`)).status()).toBe(403);
  expect((await guest.request.patch(`/api/servers/${serverId}/rituals`, { data: { questionChannelId: generalId } })).status()).toBe(403);
  expect((await guest.request.get(`/api/servers/${serverId}/questions`)).status()).toBe(403);
  const outsiderServer = await (await guest.request.post('/api/servers', { data: { name: 'Başka' } })).json();
  expect((await owner.request.get(`/api/servers/${outsiderServer.server.id}/rituals`)).status()).toBe(404);
  await guest.request.delete(`/api/servers/${outsiderServer.server.id}`);
});

test('the question of the day goes out at the chosen time and reaches members live', async () => {
  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  await expect(log(guest)).toBeVisible();
  await owner.goto(`/app/servers/${serverId}/settings/rituals`);
  await expect(owner.getByRole('heading', { name: 'Günün sorusu' })).toBeVisible();
  await owner.getByLabel('Kanal', { exact: true }).first().selectOption(generalId);
  await owner.getByLabel('Hazır soruların dili').selectOption('tr');
  // The time is "now", so the question is due at once; wait out a minute about to roll over.
  if (new Date().getSeconds() > 50) await owner.waitForTimeout(12_000);
  const now = local();
  await owner.getByLabel('Saat', { exact: true }).fill(`${String(now.hour).padStart(2, '0')}:${String(now.minute).padStart(2, '0')}`);
  await expect(owner.getByText(`Saatler ${zone} saat dilimine göre.`)).toBeVisible();
  await owner.getByRole('button', { name: 'Kaydet' }).click();
  await expect(owner.getByText('Kaydedildi')).toBeVisible();

  const card = log(guest).locator('[data-daily-question]');
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('Günün sorusu');
  await expect(card.getByRole('button', { name: 'Yanıtla' })).toBeVisible();
  const rituals = (await (await owner.request.get(`/api/servers/${serverId}/rituals`)).json()).rituals;
  expect(rituals).toMatchObject({ questionChannelId: generalId, questionMinute: now.hour * 60 + now.minute, questionLanguage: 'tr', timeZone: zone });

  // Saving again the same day posts nothing more.
  expect((await owner.request.patch(`/api/servers/${serverId}/rituals`, { data: { questionLanguage: 'tr' } })).ok()).toBe(true);
  await guest.waitForTimeout(500);
  await expect(card).toHaveCount(1);
});

test('answering replies to the question', async () => {
  const card = log(guest).locator('[data-daily-question]');
  await card.getByRole('button', { name: 'Yanıtla' }).click();
  await guest.keyboard.type('Sabah kahvesi, kesinlikle.');
  await guest.keyboard.press('Enter');
  const answer = log(guest).getByRole('article').filter({ hasText: 'Sabah kahvesi, kesinlikle.' });
  await expect(answer).toBeVisible();
  await expect(answer).toContainText('Günün sorusu');
  const questionId = await card.getAttribute('data-message-id');
  // The answer shows before the send completes, so the stored copy is polled.
  await expect
    .poll(async () => {
      const { messages } = await (await guest.request.get(`/api/channels/${generalId}/messages`)).json();
      return (messages as { content: string; replyTo: { id: string } | null }[]).find((m) => m.content === 'Sabah kahvesi, kesinlikle.')?.replyTo?.id;
    })
    .toBe(questionId);
});

test('a member suggests a question, the owner approves it and it is asked next', async () => {
  await log(guest).locator('[data-daily-question]').getByRole('button', { name: 'Soru öner' }).click();
  const dialog = guest.getByRole('dialog', { name: 'Soru öner' });
  await dialog.getByLabel('Soru', { exact: true }).fill('En sevdiğin sokak yemeği hangisi?');
  await dialog.getByRole('button', { name: 'Gönder' }).click();
  await expect(dialog.getByText('Önerin yöneticilere iletildi.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Kapat' }).last().click();

  await owner.reload();
  const row = owner.locator('[data-question-id]').filter({ hasText: 'En sevdiğin sokak yemeği hangisi?' });
  await expect(row).toContainText('Onay bekliyor');
  await expect(row).toContainText('uye önerdi');
  await row.getByRole('button', { name: 'Onayla' }).click();
  await expect(row).toContainText('Sırada');

  // As if the day had turned: the next post takes the approved suggestion first.
  sql(`UPDATE servers SET question_last_date = '2000-01-01' WHERE id = '${serverId}'`);
  expect((await owner.request.patch(`/api/servers/${serverId}/rituals`, { data: { questionLanguage: 'en' } })).ok()).toBe(true);
  const asked = log(guest).locator('[data-daily-question]').filter({ hasText: 'En sevdiğin sokak yemeği hangisi?' });
  await expect(asked).toBeVisible();
  await expect(asked).toContainText('uye önerdi');
  await owner.reload();
  await expect(owner.locator('[data-question-id]')).toHaveCount(0);
  await expect(owner.getByText('Sırada soru yok; hazır listeden sorulacak.')).toBeVisible();
});

test('birthdays: set in the profile, the year never shared, celebrated with a mention', async () => {
  const today = local();
  await guest.goto('/app/settings/profile');
  await guest.getByLabel('Gün', { exact: true }).selectOption(String(today.day));
  await guest.getByLabel('Ay', { exact: true }).selectOption(String(today.month));
  await guest.getByRole('switch', { name: 'Doğum günümü göster' }).check();
  await guest.getByRole('button', { name: 'Kaydet' }).click();
  await expect(guest.getByText('Kaydedildi')).toBeVisible();
  const me = (await (await guest.request.get('/api/users/me')).json()).user;
  expect(me).toMatchObject({ birthday: { day: today.day, month: today.month }, birthdayVisible: true });

  const profile = await (await owner.request.get(`/api/users/${guestId}/profile`)).json();
  expect(profile.birthday).toEqual({ day: today.day, month: today.month });
  expect(JSON.stringify(profile)).not.toContain('birthYear');

  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  await owner.goto(`/app/servers/${serverId}/settings/rituals`);
  await owner.getByLabel('Kanal', { exact: true }).nth(1).selectOption(generalId);
  await owner.getByRole('button', { name: 'Kaydet' }).click();
  await expect(owner.getByText('Kaydedildi')).toBeVisible();

  const party = log(guest).locator('[data-birthday]');
  await expect(party).toHaveCount(1);
  await expect(party).toContainText('Bugün @uye doğum gününü kutluyor. İyi ki doğdun!');
  const inbox = (await (await guest.request.get('/api/inbox')).json()).items as { message: { system: { type: string } | null }; reason: string }[];
  expect(inbox.find((i) => i.message.system?.type === 'BIRTHDAY')?.reason).toBe('MENTION');
  // The owner hasn't opted in, so only the member is in it.
  const birthday = ((await (await owner.request.get(`/api/channels/${generalId}/messages`)).json()).messages as { system: { type: string } | null; mentionIds: string[] }[]).find(
    (m) => m.system?.type === 'BIRTHDAY',
  );
  expect(birthday?.mentionIds).toEqual([guestId]);
  expect(birthday?.mentionIds).not.toContain(ownerId);

  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await owner.getByRole('complementary', { name: 'Üyeler' }).getByText(member.username, { exact: true }).click();
  await expect(owner.getByRole('dialog', { name: member.username }).locator('[data-birthday-today]')).toHaveText('Bugün doğum günü');
});

test('a hidden birthday is neither shown nor celebrated', async () => {
  expect((await guest.request.patch('/api/users/me', { data: { birthdayVisible: false } })).ok()).toBe(true);
  expect((await (await owner.request.get(`/api/users/${guestId}/profile`)).json()).birthday).toBeNull();
  const invalid = await guest.request.patch('/api/users/me', { data: { birthday: { day: 31, month: 2 } } });
  expect(invalid.status()).toBe(400);
});

test('phone: the settings page fits the screen', async ({ browser }) => {
  const phone = await signedIn(browser, admin, true);
  await phone.goto(`/app/servers/${serverId}/settings/rituals`);
  await expect(phone.getByRole('heading', { name: 'Doğum günleri' })).toBeVisible();
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  if (shots) await phone.screenshot({ path: join(shots, 'rituals-phone.png'), fullPage: true });
  await phone.goto(`/app/servers/${serverId}/${generalId}`);
  const card = log(phone).locator('[data-daily-question]').last();
  await expect(card).toBeVisible();
  expect((await card.boundingBox())!.width).toBeLessThanOrEqual(390);
  if (shots) await phone.screenshot({ path: join(shots, 'question-phone.png') });
  await phone.context().close();
});
