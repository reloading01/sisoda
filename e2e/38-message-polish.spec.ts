import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Emoji search order, the phone reaction row, reply pings, the unread bar, the threads browser and
// poll results. Admin owns a fresh server; member joins it.
test.describe.configure({ mode: 'serial' });

let owner: Page;
let guest: Page;
let serverId = '';
let generalId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }, phone = false) {
  const context = await browser.newContext(
    phone ? { viewport: { width: 390, height: 844 }, hasTouch: true } : { viewport: { width: 1400, height: 850 } },
  );
  const page = await context.newPage();
  await loginAs(page, user);
  return page;
}

async function send(page: Page, channelId: string, data: Record<string, unknown>) {
  const res = await page.request.post(`/api/channels/${channelId}/messages`, { data });
  expect(res.ok()).toBe(true);
  return (await res.json()).message as { id: string; mentionIds: string[] };
}

async function newChannel(name: string) {
  const res = await owner.request.post(`/api/servers/${serverId}/channels`, { data: { name, type: 'TEXT', categoryId: null } });
  expect(res.ok()).toBe(true);
  return (await res.json()).channel.id as string;
}

const log = (page: Page) => page.getByRole('log', { name: 'Mesajlar' });
const composer = (page: Page) => page.getByRole('textbox', { name: 'Mesaj' });

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Cila Odası' } })).json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  const { invite } = await (
    await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })
  ).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
});

test('emoji search ranks name matches: "thumbs" lists 👍 before 👎, in the picker and after ":"', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await composer(owner).pressSequentially(':thumbs');
  const suggestions = owner.getByRole('listbox', { name: 'Emoji önerileri' });
  await expect(suggestions.getByRole('option').first()).toContainText('👍');
  await expect(suggestions.getByRole('option').nth(1)).toContainText('👎');
  await composer(owner).fill('');

  await owner.getByRole('button', { name: 'Emoji ekle' }).click();
  const picker = owner.getByRole('dialog', { name: 'Emoji seç' });
  await picker.getByRole('searchbox', { name: 'Emoji ara' }).fill('thumbs');
  const cells = picker.getByRole('gridcell');
  await expect(cells.nth(0)).toHaveAccessibleName(/^thumbs up/i);
  await expect(cells.nth(1)).toHaveAccessibleName(/^thumbs down/i);
  // An exact shortcode beats names that merely start with it.
  await picker.getByRole('searchbox', { name: 'Emoji ara' }).fill('fire');
  await expect(cells.nth(0)).toHaveText('🔥');
  await owner.keyboard.press('Enter');
  await expect(picker).toHaveCount(0);
  await expect(composer(owner)).toHaveValue('🔥');
  await composer(owner).fill('');
});

test('on a phone, long-pressing a message starts the sheet with quick reactions from recent picks', async ({ browser }) => {
  await send(guest, generalId, { content: 'basılı tutulacak mesaj' });
  const phone = await signedIn(browser, admin, true);
  await phone.goto(`/app/servers/${serverId}/${generalId}`);
  const message = log(phone).getByRole('article').filter({ hasText: 'basılı tutulacak mesaj' });
  await message.click({ button: 'right' });
  const sheet = phone.getByRole('dialog', { name: 'Mesaj menüsü' });
  const row = sheet.getByRole('group', { name: 'Hızlı tepkiler' });
  await expect(row.getByRole('button')).toHaveCount(6);
  await row.getByRole('button', { name: '👍' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(message.getByRole('button', { name: /👍/, pressed: true })).toBeVisible();

  // "More" opens the picker; what is picked there leads the row next time.
  await message.click({ button: 'right' });
  await expect(row.getByRole('button', { name: '👍', pressed: true })).toBeVisible();
  await row.getByRole('button', { name: 'Başka tepki ekle' }).click();
  const picker = phone.getByRole('dialog', { name: 'Emoji seç' });
  await picker.getByRole('searchbox', { name: 'Emoji ara' }).fill('rocket');
  await picker.getByRole('gridcell', { name: /^rocket/i }).first().click();
  await expect(message.getByRole('button', { name: /🚀/ })).toBeVisible();
  await message.click({ button: 'right' });
  await expect(row.getByRole('button').first()).toHaveAccessibleName('🚀');
  await phone.keyboard.press('Escape');
  await phone.context().close();
});

test('a reply pings its original author unless "@ ON" is switched off', async () => {
  const original = await send(guest, generalId, { content: 'yanıtlanacak mesaj' });
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  const target = log(owner).locator(`article[data-message-id="${original.id}"]`);

  await target.hover();
  await target.getByRole('button', { name: 'Yanıtla' }).click();
  const ping = owner.getByRole('button', { name: 'Yanıtlanan kişiden bahset' });
  await expect(ping).toHaveAttribute('aria-pressed', 'true');
  await expect(ping).toHaveText('@ AÇIK');
  await composer(owner).fill('bahsederek yanıt');
  await composer(owner).press('Enter');

  await target.hover();
  await target.getByRole('button', { name: 'Yanıtla' }).click();
  await ping.click();
  await expect(ping).toHaveText('@ KAPALI');
  await composer(owner).fill('sessiz yanıt');
  await composer(owner).press('Enter');
  // Stored once the optimistic copy is replaced by the server's.
  await expect(log(owner).locator('article:not([data-message-id^="local:"])').filter({ hasText: 'sessiz yanıt' })).toBeVisible();

  const { messages } = await (await owner.request.get(`/api/channels/${generalId}/messages`)).json();
  const loud = messages.find((m: { content: string }) => m.content === 'bahsederek yanıt');
  const quiet = messages.find((m: { content: string }) => m.content === 'sessiz yanıt');
  const guestId = (await (await guest.request.get('/api/users/me')).json()).user.id;
  expect(loud.replyTo.id).toBe(original.id);
  expect(loud.mentionIds).toContain(guestId);
  expect(quiet.replyTo.id).toBe(original.id);
  expect(quiet.mentionIds).not.toContain(guestId);

  await expect
    .poll(async () => (await (await guest.request.get('/api/inbox')).json()).items.map((i: { message: { id: string }; reason: string }) => `${i.message.id}:${i.reason}`))
    .toContain(`${loud.id}:REPLY`);
  const inbox = (await (await guest.request.get('/api/inbox')).json()).items.map((i: { message: { id: string } }) => i.message.id);
  expect(inbox).not.toContain(quiet.id);

  // Editing a pinged reply keeps the ping; the flag is validated.
  await owner.request.patch(`/api/channels/${generalId}/messages/${loud.id}`, { data: { content: 'bahsederek yanıt (düzenlendi)' } });
  const edited = (await (await owner.request.get(`/api/channels/${generalId}/messages/${loud.id}`)).json()).message;
  expect(edited.mentionIds).toContain(guestId);
  const bad = await owner.request.post(`/api/channels/${generalId}/messages`, { data: { content: 'x', replyToId: original.id, replyPing: 'hayır' } });
  expect(bad.status()).toBe(400);
});

test('unread messages above the screen show a "new messages" bar that jumps back or marks them read', async () => {
  const channelId = await newChannel('okuma-seridi');
  const tall = Array.from({ length: 14 }, (_, i) => `satır ${i + 1}`).join('\n');
  for (let i = 1; i <= 6; i++) await send(guest, channelId, { content: `uzun mesaj ${i}\n${tall}` });

  await owner.goto(`/app/servers/${serverId}/${channelId}`);
  await expect(owner.getByRole('separator', { name: 'Yeni mesajlar' })).toBeInViewport();
  const bar = owner.getByRole('button', { name: /6 yeni mesaj, .* tarihinden beri/ });
  await expect(bar).toHaveCount(0);

  await log(owner).hover();
  await owner.mouse.wheel(0, 500);
  await expect(bar).toBeVisible();
  await bar.click();
  await expect(owner.getByRole('separator', { name: 'Yeni mesajlar' })).toBeInViewport();
  await expect(bar).toHaveCount(0);

  await owner.mouse.wheel(0, 500);
  await owner.getByRole('button', { name: 'Okundu olarak işaretle' }).click();
  await expect(bar).toHaveCount(0);
  await expect
    .poll(async () => {
      const { channels } = await (await owner.request.get('/api/unread')).json();
      const state = channels.find((c: { channelId: string }) => c.channelId === channelId);
      return state.lastReadMessageId === state.lastMessageId;
    })
    .toBe(true);
});

test('the threads panel starts a new thread and splits active from archived ones', async () => {
  expect((await owner.request.post(`/api/channels/${generalId}/threads`, { data: { name: 'Açık konu' } })).ok()).toBe(true);
  const old = (await (await owner.request.post(`/api/channels/${generalId}/threads`, { data: { name: 'Eski konu' } })).json()).thread;
  expect((await owner.request.patch(`/api/threads/${old.id}`, { data: { archived: true } })).ok()).toBe(true);

  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await owner.getByRole('button', { name: 'Konular' }).click();
  const panel = owner.getByRole('region', { name: 'Konular' });
  await expect(panel.getByRole('tab', { name: 'Etkin' })).toHaveAttribute('aria-selected', 'true');
  await expect(panel.getByRole('link', { name: /Açık konu/ })).toBeVisible();
  await expect(panel.getByRole('link', { name: /Eski konu/ })).toHaveCount(0);
  await panel.getByRole('tab', { name: 'Etkin' }).press('ArrowRight');
  await expect(panel.getByRole('tab', { name: 'Arşivlenmiş' })).toHaveAttribute('aria-selected', 'true');
  await expect(panel.getByRole('link', { name: /Eski konu/ })).toBeVisible();
  await expect(panel.getByRole('link', { name: /Açık konu/ })).toHaveCount(0);

  await panel.getByRole('button', { name: 'Yeni konu' }).click();
  const create = owner.getByRole('dialog', { name: 'Konu başlat' });
  await create.getByLabel('Konu adı').fill('Panelden açılan konu');
  await create.getByRole('button', { name: 'Oluştur' }).click();
  await expect(owner).toHaveURL(/\/threads\//);
  await expect(owner.getByRole('region', { name: 'Panelden açılan konu' })).toBeVisible();
});

test('poll results stay hidden until you vote, unless you ask to see them', async () => {
  const created = await owner.request.post(`/api/channels/${generalId}/polls`, {
    data: { question: 'Hangi gün buluşalım?', options: ['Cumartesi', 'Pazar'], multiple: false, durationHours: 24 },
  });
  expect(created.ok()).toBe(true);
  const { message } = await created.json();
  await owner.request.post(`/api/polls/${message.poll.id}/votes`, { data: { optionIds: [message.poll.options[1].id] } });

  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  const poll = guest.getByRole('region', { name: 'Anket: Hangi gün buluşalım?' });
  await expect(poll.getByRole('radio', { name: /Pazar/ })).toBeVisible();
  await expect(poll).not.toContainText('%');
  await expect(poll).toContainText('1 kişi oy verdi');

  await poll.getByRole('button', { name: 'Sonuçları göster' }).click();
  await expect(poll).toContainText('1 oy · %100');
  await expect(poll.getByRole('radio')).toHaveCount(0);
  await expect(poll.getByRole('button', { name: 'Oy ver' })).toHaveCount(0);
  await poll.getByRole('button', { name: 'Oylamaya dön' }).click();
  await expect(poll).not.toContainText('%');

  await poll.getByRole('radio', { name: /Cumartesi/ }).check();
  await poll.getByRole('button', { name: 'Oy ver' }).click();
  await expect(poll).toContainText('1 oy · %50');
  await expect(poll.getByRole('button', { name: 'Sonuçları göster' })).toHaveCount(0);
});
