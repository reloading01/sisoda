import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Runs after 01-07. Admin owns a fresh server; member joins it.
test.describe.configure({ mode: 'serial' });

let owner: Page;
let guest: Page;
let serverId = '';
let generalId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, user);
  return page;
}

async function send(page: Page, channelId: string, content: string) {
  const res = await page.request.post(`/api/channels/${channelId}/messages`, { data: { content } });
  expect(res.ok()).toBe(true);
  return (await res.json()).message;
}

const log = (page: Page) => page.getByRole('log', { name: 'Mesajlar' });

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  const created = await owner.request.post('/api/servers', { data: { name: 'Topluluk Odası' } });
  const { server } = await created.json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  const inviteRes = await owner.request.post(`/api/servers/${serverId}/invites`, {
    data: { maxUses: null, expiresInMinutes: null },
  });
  const { invite } = await inviteRes.json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
});

test('search finds messages by Turkish word stems and opens them', async () => {
  await send(guest, generalId, 'Yarın kitap kulübünde buluşuyoruz');
  await send(owner, generalId, 'Bambaşka bir konu');
  const res = await owner.request.get(`/api/servers/${serverId}/search?q=${encodeURIComponent('kitaplar')}`);
  const { messages } = await res.json();
  expect(messages.map((m: { content: string }) => m.content)).toContain('Yarın kitap kulübünde buluşuyoruz');

  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await owner.getByRole('searchbox', { name: 'Mesajlarda ara' }).fill('kulüp');
  await owner.keyboard.press('Enter');
  await expect(owner.getByRole('region', { name: 'Arama sonuçları' })).toContainText('kitap kulübünde');
});

test('link previews are fetched safely: private addresses are never fetched', async () => {
  const message = await send(guest, generalId, 'iç ağ: http://127.0.0.1:3000/api/health ve http://169.254.169.254/');
  await owner.waitForTimeout(3000);
  const { messages } = await (await owner.request.get(`/api/channels/${generalId}/messages`)).json();
  const stored = messages.find((m: { id: string }) => m.id === message.id);
  expect(stored.embeds).toEqual([]);
});

test('a poll collects votes live', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  await owner.getByRole('button', { name: 'Diğer eklemeler' }).click();
  await owner.getByRole('menuitem', { name: 'Anket oluştur' }).click();
  const dialog = owner.getByRole('dialog', { name: 'Anket oluştur' });
  await dialog.getByLabel('Soru').fill('Akşam hangi oyunu oynayalım?');
  await dialog.getByLabel('Seçenek 1').fill('Satranç');
  await dialog.getByLabel('Seçenek 2').fill('Tavla');
  await dialog.getByRole('button', { name: 'Gönder' }).click();

  const poll = guest.getByRole('region', { name: 'Anket: Akşam hangi oyunu oynayalım?' });
  await poll.getByRole('radio', { name: /Tavla/ }).check();
  await poll.getByRole('button', { name: 'Oy ver' }).click();
  await expect(poll.getByText('Senin oyun')).toBeVisible();
  await expect(owner.getByRole('region', { name: 'Anket: Akşam hangi oyunu oynayalım?' })).toContainText('1');
});

test('a thread starts from a message and keeps its own conversation', async () => {
  const starter = await send(guest, generalId, 'Turnuva planlaması için konu açalım');
  const res = await owner.request.post(`/api/channels/${generalId}/messages/${starter.id}/threads`, {
    data: { name: 'Turnuva' },
  });
  expect(res.ok()).toBe(true);
  const { thread } = await res.json();
  await send(guest, thread.id, 'Cumartesi uygun mu?');
  await owner.goto(`/app/servers/${serverId}/${generalId}/threads/${thread.id}`);
  // The thread opens in a panel beside the channel, with its own message list.
  await expect(owner.getByRole('region', { name: 'Turnuva' }).getByRole('log').getByText('Cumartesi uygun mu?')).toBeVisible();
  // The thread's messages don't show up in the parent channel.
  const parent = await (await owner.request.get(`/api/channels/${generalId}/messages`)).json();
  expect(parent.messages.some((m: { content: string }) => m.content === 'Cumartesi uygun mu?')).toBe(false);
});

test('the composer menu starts an empty thread', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await owner.getByRole('button', { name: 'Diğer eklemeler' }).click();
  await owner.getByRole('menuitem', { name: 'Konu başlat' }).click();
  const dialog = owner.getByRole('dialog', { name: 'Konu başlat' });
  await expect(dialog.getByLabel('Konu adı')).toHaveValue('');
  await dialog.getByLabel('Konu adı').fill('Boş konu');
  await dialog.getByRole('button', { name: 'Oluştur' }).click();
  await expect(owner).toHaveURL(new RegExp(`/app/servers/${serverId}/${generalId}/threads/`));
  const threadId = owner.url().split('/threads/')[1]!;
  const { threads } = await (await owner.request.get(`/api/channels/${generalId}/threads`)).json();
  expect(threads.find((t: { id: string }) => t.id === threadId)).toMatchObject({ name: 'Boş konu', starterMessageId: null });
});

test('an event can be created and RSVPd', async () => {
  const startsAt = new Date(Date.now() + 2 * 24 * 3600 * 1000).toISOString();
  const res = await owner.request.post(`/api/servers/${serverId}/events`, {
    data: {
      title: 'Oyun gecesi',
      description: 'Herkes davetli',
      startsAt,
      endsAt: null,
      channelId: null,
      location: 'Ses kanalı',
    },
  });
  expect(res.ok()).toBe(true);
  await guest.goto(`/app/servers/${serverId}/events`);
  await guest.getByRole('article', { name: 'Oyun gecesi' }).getByRole('button', { name: 'Katılıyorum' }).click();
  await expect
    .poll(async () => {
      const { events } = await (await owner.request.get(`/api/servers/${serverId}/events`)).json();
      return events.find((e: { title: string }) => e.title === 'Oyun gecesi').rsvpCount;
    })
    .toBe(1);
  expect(
    (
      await guest.request.post(`/api/servers/${serverId}/events`, {
        data: { title: 'izinsiz', description: null, startsAt, endsAt: null, channelId: null, location: null },
      })
    ).status(),
  ).toBe(403);
});

test('nicknames replace usernames inside the server', async () => {
  const res = await guest.request.patch(`/api/servers/${serverId}/members/me/nickname`, {
    data: { nickname: 'Satranç Ustası' },
  });
  expect(res.ok()).toBe(true);
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await expect(owner.getByRole('complementary', { name: 'Üyeler' }).getByText('Satranç Ustası')).toBeVisible();
});

test('Ctrl+K opens the quick switcher', async () => {
  await owner.goto('/app');
  // The shortcut is registered by the app shell, which mounts after the page load event.
  await expect(owner.getByRole('navigation', { name: 'Sunucular' })).toBeVisible();
  await owner.keyboard.press('Control+k');
  const dialog = owner.getByRole('dialog', { name: 'Hızlı geçiş' });
  await dialog.getByRole('combobox', { name: 'Nereye gitmek istiyorsun?' }).fill('Topluluk');
  // Enter picks the highlighted result, so wait until the list has caught up with the typing.
  await expect(dialog.getByRole('option').first()).toContainText('Topluluk');
  await owner.keyboard.press('Enter');
  await expect(owner).toHaveURL(new RegExp(`/app/servers/${serverId}`));
});

test('a voice message is recorded, sent and playable', async () => {
  await guest.goto(`/app/servers/${serverId}/${generalId}`);
  await guest.getByRole('button', { name: 'Sesli mesaj kaydet' }).click();
  await guest.waitForTimeout(1500);
  await guest.getByRole('button', { name: 'Gönder', exact: true }).click();
  const message = log(owner)
    .getByRole('article', { name: /mesajı$/ })
    .last();
  await expect(message.getByRole('button', { name: 'Oynat' })).toBeVisible({ timeout: 15_000 });
});

test('notification settings are stored per server', async () => {
  const res = await guest.request.put(`/api/notification-settings/${serverId}`, {
    data: { level: 'MENTIONS', muted: false },
  });
  expect(res.ok()).toBe(true);
  const { settings } = await (await guest.request.get('/api/notification-settings')).json();
  expect(settings.find((s: { scopeId: string }) => s.scopeId === serverId).level).toBe('MENTIONS');
});

test('search and threads never reveal a hidden channel', async () => {
  const res = await owner.request.post(`/api/servers/${serverId}/channels`, {
    data: { name: 'gizli-oda', type: 'TEXT', categoryId: null },
  });
  const hidden = (await res.json()).channel.id;
  const { roles } = await (await owner.request.get(`/api/servers/${serverId}/roles`)).json();
  const everyone = roles.find((r: { isDefault: boolean }) => r.isDefault);
  await owner.request.put(`/api/channels/${hidden}/overwrites`, {
    data: { roleId: everyone.id, allow: '0', deny: '1' },
  });
  const secret = await send(owner, hidden, 'gizlizümrüt kelimesi');
  const thread = await owner.request.post(`/api/channels/${hidden}/messages/${secret.id}/threads`, {
    data: { name: 'Gizli konu' },
  });
  const threadId = (await thread.json()).thread.id;
  await send(owner, threadId, 'gizlizümrüt konuda da');

  const asGuest = await (await guest.request.get(`/api/servers/${serverId}/search?q=gizlizümrüt`)).json();
  expect(asGuest.messages).toEqual([]);
  expect((await guest.request.get(`/api/channels/${threadId}/messages`)).status()).toBe(404);
  const asOwner = await (await owner.request.get(`/api/servers/${serverId}/search?q=gizlizümrüt`)).json();
  expect(asOwner.messages.length).toBe(2);
});

test('nicknames follow the role hierarchy and poll rules hold', async () => {
  const adminId = (await (await owner.request.get('/api/users/me')).json()).user.id;
  const res = await guest.request.patch(`/api/servers/${serverId}/members/${adminId}/nickname`, {
    data: { nickname: 'Patron' },
  });
  expect(res.status()).toBe(403);

  const created = await owner.request.post(`/api/channels/${generalId}/polls`, {
    data: { question: 'Tek seçim', options: ['A', 'B'], multiple: false, durationHours: 1 },
  });
  const poll = (await created.json()).message.poll;
  const both = await guest.request.post(`/api/polls/${poll.id}/votes`, {
    data: { optionIds: poll.options.map((o: { id: string }) => o.id) },
  });
  expect(both.status()).toBe(400);
});
