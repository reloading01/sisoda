import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Admin owns a fresh server that member joins; outsider (created in 05) is a friend of both.
test.describe.configure({ mode: 'serial' });

const outsider = { email: 'yabanci@ornek.test', username: 'yabanci', password: 'yabanci-sifre-1' };
// A valid 1x1 PNG; the API scales banners up to 960x384.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

let owner: Page;
let guest: Page;
let third: Page;
let ids: Record<'owner' | 'guest' | 'third', string>;
let serverId = '';
let generalId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, user);
  return page;
}

async function befriend(a: Page, b: Page, bName: string, aId: string) {
  await a.request.post('/api/relationships', { data: { username: bName } });
  await b.request.put(`/api/relationships/${aId}/accept`);
}

const log = (page: Page) => page.getByRole('log', { name: 'Mesajlar' });
const card = (page: Page) => page.getByRole('dialog', { name: member.username });

// The guest's latest message, after one from someone else so it starts a group with its name shown.
async function guestMessage(page: Page) {
  await owner.request.post(`/api/channels/${generalId}/messages`, { data: { content: 'ara mesaj' } });
  const res = await guest.request.post(`/api/channels/${generalId}/messages`, { data: { content: 'profil denemesi' } });
  const { message } = await res.json();
  await page.goto(`/app/servers/${serverId}/${generalId}`);
  return log(page).locator(`article[data-message-id="${message.id}"]`);
}

async function openGuestCard(name = member.username) {
  await (await guestMessage(owner)).getByRole('button', { name, exact: true }).click();
  await expect(card(owner)).toBeVisible();
}

// Every test here reloads the app several times as the same people, which adds up to the per-user rate limit.
test.beforeEach(() => resetRateLimits());

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  owner = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  third = await signedIn(browser, outsider);
  const me = async (page: Page) => (await (await page.request.get('/api/users/me')).json()).user.id as string;
  ids = { owner: await me(owner), guest: await me(guest), third: await me(third) };

  // Start from no blocks or friendships between the three, whatever earlier files left.
  for (const [page, others] of [
    [owner, [ids.guest, ids.third]],
    [guest, [ids.owner, ids.third]],
    [third, [ids.owner, ids.guest]],
  ] as const) {
    for (const other of others) {
      await page.request.delete(`/api/blocks/${other}`);
      await page.request.delete(`/api/relationships/${other}`);
    }
  }
  await befriend(owner, third, outsider.username, ids.owner);
  await befriend(guest, third, outsider.username, ids.guest);

  const { server } = await (await owner.request.post('/api/servers', { data: { name: 'Profil Odası' } })).json();
  serverId = server.id;
  generalId = server.channels.find((c: { name: string }) => c.name === 'genel').id;
  const { invite } = await (
    await owner.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })
  ).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
});

test.afterAll(async () => {
  await owner.request.delete(`/api/blocks/${ids.guest}`);
  await guest.request.delete('/api/users/me/banner');
  await guest.request.patch('/api/users/me', { data: { displayName: null, pronouns: null, theme: null, links: [] } });
});

test('a banner uploaded in profile settings shows on the profile card', async () => {
  await guest.goto('/app/settings/profile');
  await guest.getByLabel('Kapak yükle').setInputFiles({ name: 'kapak.png', mimeType: 'image/png', buffer: png });
  await guest.getByRole('dialog', { name: 'Resmi kırp' }).getByRole('button', { name: 'Uygula' }).click();
  await expect(guest.getByRole('button', { name: 'Kapağı kaldır' })).toBeVisible();
  const { user } = await (await guest.request.get('/api/users/me')).json();
  expect(user.bannerUrl).toMatch(/\/files\/banners\/.+\.webp$/);

  await openGuestCard();
  await expect(card(owner).locator(`img[src="${user.bannerUrl}"]`)).toBeVisible();
});

test('the card counts mutual friends and servers and opens the full profile on that tab', async () => {
  const profile = await (await owner.request.get(`/api/users/${ids.guest}/profile`)).json();
  expect(profile.mutualFriends.map((u: { id: string }) => u.id)).toContain(ids.third);
  expect(profile.mutualServers.some((s: { id: string }) => s.id === serverId)).toBe(true);

  await openGuestCard();
  const friends = card(owner).getByRole('button', { name: `${profile.mutualFriends.length} ortak arkadaş` });
  await expect(friends).toBeVisible();
  await expect(card(owner).getByRole('button', { name: `${profile.mutualServers.length} ortak sunucu` })).toBeVisible();

  await friends.click();
  const full = owner.locator('dialog[open]');
  await expect(full.getByRole('tab', { name: /Ortak Arkadaşlar/ })).toHaveAttribute('aria-selected', 'true');
  await expect(full.getByRole('tabpanel').getByText(outsider.username, { exact: true })).toBeVisible();
  await full.getByRole('tab', { name: /Ortak Sunucular/ }).click();
  await expect(full.getByRole('tabpanel').getByText('Profil Odası')).toBeVisible();
});

test('right-clicking around an open full profile does not open the message menu behind it', async () => {
  await openGuestCard();
  await card(owner).getByRole('button', { name: 'Tam profili görüntüle' }).click();
  const full = owner.locator('dialog[open]');
  await expect(full.getByRole('tab', { name: /Ortak Sunucular/ })).toBeVisible();
  const box = (await full.boundingBox())!;
  await owner.mouse.click(Math.max(4, box.x - 40), box.y + 40, { button: 'right' });
  await full.click({ button: 'right', position: { x: box.width - 20, y: box.height - 20 } });
  await expect(owner.getByRole('menu')).toHaveCount(0);
  await expect(full).toBeVisible();
  await owner.keyboard.press('Escape');
  await expect(full).toBeHidden();
});

test('your own full profile lists your friends and servers and links to editing', async () => {
  await owner.goto(`/app/servers/${serverId}/${generalId}`);
  await owner.getByRole('complementary', { name: 'Üyeler' }).getByRole('button', { name: admin.username }).first().click();
  await owner.getByRole('dialog', { name: admin.username }).getByRole('button', { name: 'Tam profili görüntüle' }).click();
  const full = owner.locator('dialog[open]');
  await expect(full.getByRole('tab', { name: /^Arkadaşlar/ })).toBeVisible();
  await full.getByRole('tab', { name: /^Sunucular/ }).click();
  await expect(full.getByRole('tabpanel').getByText('Profil Odası')).toBeVisible();
  await full.getByRole('button', { name: 'Profili düzenle' }).click();
  await expect(owner.getByRole('dialog', { name: 'Ayarlar' }).getByRole('link', { name: 'Profil', exact: true })).toHaveAttribute('aria-current', 'page');
});

test('a private note is saved for its author only', async () => {
  await openGuestCard();
  await card(owner).getByRole('button', { name: 'Tam profili görüntüle' }).click();
  const note = owner.locator('dialog[open]').getByLabel('Not (sadece sana görünür)');
  await note.fill('Cuma günleri müsait');
  await note.blur();
  await expect
    .poll(async () => (await (await owner.request.get(`/api/users/${ids.guest}/profile`)).json()).note)
    .toBe('Cuma günleri müsait');

  const ownView = await (await guest.request.get(`/api/users/${ids.guest}/profile`)).json();
  const otherView = await (await third.request.get(`/api/users/${ids.guest}/profile`)).json();
  expect(ownView.note).toBeNull();
  expect(otherView.note).toBeNull();

  await owner.reload();
  await openGuestCard();
  await card(owner).getByRole('button', { name: 'Tam profili görüntüle' }).click();
  await expect(owner.locator('dialog[open]').getByLabel('Not (sadece sana görünür)')).toHaveValue('Cuma günleri müsait');

  expect((await owner.request.put(`/api/users/${ids.guest}/note`, { data: { note: 'x'.repeat(257) } })).status()).toBe(400);
  await owner.request.put(`/api/users/${ids.guest}/note`, { data: { note: '' } });
  expect((await (await owner.request.get(`/api/users/${ids.guest}/profile`)).json()).note).toBeNull();
});

test('blocking from the card menu hides mutual friends and can be undone there', async () => {
  await openGuestCard();
  await card(owner).getByRole('button', { name: `${member.username} için seçenekler` }).click();
  await owner.getByRole('menuitem', { name: 'Engelle' }).click();
  await owner.getByRole('dialog', { name: 'Engelle' }).getByRole('button', { name: 'Engelle' }).click();

  await expect
    .poll(async () => {
      const { relationships } = await (await owner.request.get('/api/relationships')).json();
      return relationships.find((r: { user: { id: string } }) => r.user.id === ids.guest)?.type;
    })
    .toBe('BLOCKED');
  const blocked = await (await owner.request.get(`/api/users/${ids.guest}/profile`)).json();
  expect(blocked.mutualFriends).toEqual([]);
  const fromGuest = await (await guest.request.get(`/api/users/${ids.owner}/profile`)).json();
  expect(fromGuest.mutualFriends).toEqual([]);

  await card(owner).getByRole('button', { name: `${member.username} için seçenekler` }).click();
  await owner.getByRole('menuitem', { name: 'Engeli kaldır' }).click();
  await expect
    .poll(async () => {
      const { relationships } = await (await owner.request.get('/api/relationships')).json();
      return relationships.some((r: { user: { id: string } }) => r.user.id === ids.guest);
    })
    .toBe(false);
});

test('the profile card stays readable on a phone', async () => {
  await owner.setViewportSize({ width: 375, height: 812 });
  await openGuestCard();
  const box = await card(owner).boundingBox();
  expect(box && box.x >= 0 && box.x + box.width <= 375).toBe(true);
  await card(owner).getByRole('button', { name: 'Tam profili görüntüle' }).click();
  // The dialog scales in, so measure it once the opening animation has settled.
  await expect.poll(async () => (await owner.locator('dialog[open]').boundingBox())?.width).toBe(375);
  await owner.setViewportSize({ width: 1280, height: 720 });
});

test('tapping a message author on a touch phone opens the profile card', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const phone = await context.newPage();
  await loginAs(phone, admin);
  await (await guestMessage(phone)).getByRole('button', { name: member.username, exact: true }).tap();
  await expect(card(phone)).toBeVisible();
  await context.close();
});

test('a long bio is cut on the card and shown in full on the profile', async () => {
  const about = Array.from({ length: 12 }, (_, i) => `Biyografi satırı ${i + 1}`).join('\n');
  expect((await guest.request.patch('/api/users/me', { data: { about } })).ok()).toBe(true);
  await openGuestCard();
  await card(owner).getByRole('button', { name: 'Tam biyografiyi görüntüle' }).click();
  await expect(owner.locator('dialog[open]').getByText('Biyografi satırı 12')).toBeVisible();
  await owner.keyboard.press('Escape');
  expect((await guest.request.patch('/api/users/me', { data: { about: null } })).ok()).toBe(true);
});

test('display name, pronouns, theme and links show on the card, the full profile and in chat', async () => {
  await guest.goto('/app/settings/profile');
  await guest.getByLabel('Görünen ad').fill('Sisli Üye');
  await guest.getByLabel('Zamirler').fill('o/onu');
  await guest.getByRole('button', { name: 'Bağlantı ekle' }).click();
  await guest.getByLabel('1. bağlantının adı').fill('Site');
  await guest.getByLabel('1. bağlantının adresi').fill('https://ornek.test/sisoda');
  await guest.getByRole('group', { name: 'Tema ana rengi' }).getByRole('button', { name: '#4a86c5 rengini seç' }).click();
  await guest.getByRole('group', { name: 'Tema vurgu rengi' }).getByRole('button', { name: '#b0699f rengini seç' }).click();
  await guest.getByRole('button', { name: 'Kaydet' }).click();
  await expect(guest.getByRole('status').filter({ hasText: 'Kaydedildi.' })).toBeVisible();

  const { user } = await (await guest.request.get('/api/users/me')).json();
  expect(user).toMatchObject({
    displayName: 'Sisli Üye',
    username: member.username,
    pronouns: 'o/onu',
    theme: { primary: '#4a86c5', accent: '#b0699f' },
    links: [{ label: 'Site', url: 'https://ornek.test/sisoda' }],
  });

  // The guest has no nickname in this server, so chat shows the display name; mentions stay @username.
  await openGuestCard('Sisli Üye');
  const popout = card(owner);
  await expect(popout.getByText('Sisli Üye', { exact: true })).toBeVisible();
  await expect(popout.getByText(member.username, { exact: true })).toBeVisible();
  await expect(popout.getByText('o/onu')).toBeVisible();
  const link = popout.getByRole('link', { name: /Site/ });
  await expect(link).toHaveAttribute('href', 'https://ornek.test/sisoda');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer nofollow');
  expect(await popout.evaluate((el) => getComputedStyle(el).backgroundImage)).toContain('linear-gradient');

  await popout.getByRole('button', { name: 'Tam profili görüntüle' }).click();
  await expect(card(owner)).toBeHidden();
  const full = owner.locator('dialog[open]');
  await expect(full.getByRole('link', { name: /Site/ })).toHaveAttribute('href', 'https://ornek.test/sisoda');
  await expect(full.getByText('o/onu')).toBeVisible();
  await owner.keyboard.press('Escape');
  await expect(full).toBeHidden();
});

test('a link that is not https is rejected', async () => {
  const res = await guest.request.patch('/api/users/me', { data: { links: [{ label: 'Eski', url: 'http://ornek.test' }] } });
  expect(res.status()).toBe(400);

  await guest.goto('/app/settings/profile');
  await guest.getByLabel('1. bağlantının adresi').fill('http://ornek.test');
  await guest.getByRole('button', { name: 'Kaydet' }).click();
  await expect(guest.getByText('Yalnızca https adresleri kullanılabilir.')).toBeVisible();
  const { user } = await (await guest.request.get('/api/users/me')).json();
  expect(user.links).toEqual([{ label: 'Site', url: 'https://ornek.test/sisoda' }]);
});

test('a note typed into the full profile is kept when it closes without leaving the field', async () => {
  await openGuestCard('Sisli Üye');
  await card(owner).getByRole('button', { name: 'Tam profili görüntüle' }).click();
  await owner.locator('dialog[open]').getByLabel('Not (sadece sana görünür)').fill('Kapanırken kaydet');
  await owner.keyboard.press('Escape');
  await expect
    .poll(async () => (await (await owner.request.get(`/api/users/${ids.guest}/profile`)).json()).note)
    .toBe('Kapanırken kaydet');
  await owner.request.put(`/api/users/${ids.guest}/note`, { data: { note: '' } });
});
