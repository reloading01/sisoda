import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Runs after 01/02, which create the admin, member and outsider accounts. Chromium uses fake media devices.
test.describe.configure({ mode: 'serial' });

const outsider = { email: 'yabanci@ornek.test', password: 'yabanci-sifre-1' };

let adminPage: Page;
let memberPage: Page;
let serverId = '';
let voiceChannelId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, user);
  return page;
}

async function joinServer(page: Page, code: string) {
  const res = await page.request.post(`/api/invites/${code}/accept`);
  expect(res.ok()).toBe(true);
}

function voicePanel(page: Page) {
  return page.getByRole('region', { name: 'Ses bağlantısı' });
}

// Mute and deafen live next to the user's name, also before joining.
function userPanel(page: Page) {
  return page.getByRole('region', { name: 'Kullanıcı paneli' });
}

function grid(page: Page) {
  return page.getByRole('region', { name: 'Katılımcılar' });
}

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  adminPage = await signedIn(browser, admin);
  memberPage = await signedIn(browser, member);
  const created = await adminPage.request.post('/api/servers', { data: { name: 'Ses Odası' } });
  const { server } = await created.json();
  serverId = server.id;
  voiceChannelId = server.channels.find((c: { type: string }) => c.type === 'VOICE').id;
  const inviteRes = await adminPage.request.post(`/api/servers/${serverId}/invites`, {
    data: { maxUses: null, expiresInMinutes: null },
  });
  const { invite } = await inviteRes.json();
  await joinServer(memberPage, invite.code);
});

test('joining a voice channel shows the user to everyone in the server', async () => {
  await adminPage.goto(`/app/servers/${serverId}`);
  await memberPage.goto(`/app/servers/${serverId}`);

  await adminPage
    .getByRole('navigation', { name: 'Kanallar' })
    .getByRole('link', { name: 'Genel', exact: true })
    .click();
  await expect(adminPage).toHaveURL(new RegExp(`/app/servers/${serverId}/${voiceChannelId}$`));
  await expect(voicePanel(adminPage).getByRole('status')).toHaveText('Ses bağlantısı kuruldu', { timeout: 15_000 });

  const sidebarList = memberPage
    .getByRole('navigation', { name: 'Kanallar' })
    .getByRole('list', { name: 'Katılımcılar' });
  await expect(sidebarList.getByText(admin.username)).toBeVisible();

  // Right-clicking someone in the channel opens their menu only, not the channel's menu too.
  await sidebarList.getByRole('button', { name: admin.username }).click({ button: 'right' });
  await expect(memberPage.getByRole('menu', { name: 'Kişi menüsü' }).getByRole('menuitem', { name: 'Profil' })).toBeVisible();
  await expect(memberPage.getByRole('menu', { name: 'Kanal menüsü' })).toHaveCount(0);
  await memberPage.keyboard.press('Escape');
});

test('two users hear each other and see mute state live', async () => {
  await memberPage.goto(`/app/servers/${serverId}/${voiceChannelId}`);
  await memberPage.getByRole('button', { name: 'Katıl' }).click();
  await expect(voicePanel(memberPage).getByRole('status')).toHaveText('Ses bağlantısı kuruldu', { timeout: 15_000 });

  await expect(grid(adminPage).getByRole('listitem').filter({ hasText: member.username })).toBeVisible();
  await expect(grid(memberPage).getByRole('listitem').filter({ hasText: admin.username })).toBeVisible();
  // Volume control exists only on other people's tiles while connected.
  const volume = grid(memberPage).getByRole('button', { name: 'Ses seviyesi' });
  await expect(volume).toHaveCount(1);
  await volume.click();
  await expect(grid(memberPage).getByRole('slider', { name: 'Ses seviyesi' })).toBeVisible();
  await memberPage.keyboard.press('Escape');
  // The same volume, and a mute that only this listener hears, from the person's menu on their tile.
  await grid(memberPage).getByRole('listitem').filter({ hasText: admin.username }).click({ button: 'right' });
  const personMenu = memberPage.getByRole('menu', { name: 'Kişi menüsü' });
  await expect(personMenu.getByRole('slider', { name: 'Ses seviyesi' })).toBeVisible();
  await personMenu.getByRole('menuitemcheckbox', { name: 'Benim için sustur' }).click();
  // A toggle keeps the menu open at the pointer, so close it before opening it again.
  await memberPage.keyboard.press('Escape');
  await expect(personMenu).toHaveCount(0);
  await grid(memberPage).getByRole('listitem').filter({ hasText: admin.username }).click({ button: 'right' });
  await expect(personMenu.getByRole('menuitemcheckbox', { name: 'Benim için sustur' })).toHaveAttribute('aria-checked', 'true');
  await personMenu.getByRole('menuitemcheckbox', { name: 'Benim için sustur' }).click();

  await userPanel(adminPage).getByRole('button', { name: 'Mikrofonu kapat' }).click();
  const adminTile = grid(memberPage).getByRole('listitem').filter({ hasText: admin.username });
  await expect(adminTile.getByRole('img', { name: 'Mikrofon kapalı' })).toBeVisible();

  await userPanel(adminPage).getByRole('button', { name: 'Sağırlaştır' }).click();
  await expect(adminTile.getByRole('img', { name: 'Sağırlaştırılmış' })).toBeVisible();
  await userPanel(adminPage).getByRole('button', { name: 'Sağırlaştırmayı kaldır' }).click();
  await expect(adminTile.getByRole('img', { name: 'Sağırlaştırılmış' })).toHaveCount(0);
  await expect(adminTile.getByRole('img', { name: 'Mikrofon kapalı' })).toBeVisible();
  await userPanel(adminPage).getByRole('button', { name: 'Mikrofonu aç' }).click();
  await expect(adminTile.getByRole('img', { name: 'Mikrofon kapalı' })).toHaveCount(0);
});

test('the voice status opens connection details with a measured ping', async () => {
  await voicePanel(memberPage).getByRole('button', { name: 'Ses bağlantısı kuruldu' }).click();
  const details = memberPage.getByRole('dialog', { name: 'Bağlantı ayrıntıları' });
  await expect(details.getByText('Ortalama ping')).toBeVisible();
  await expect(details.getByText(/^\d+ ms$/).first()).toBeVisible({ timeout: 15_000 });
  await expect(details.getByText('Ses yolu')).toBeVisible();
  await memberPage.keyboard.press('Escape');
  await expect(details).toHaveCount(0);
});

test('the voice channel has its own text chat', async () => {
  const chat = (page: Page) => page.getByRole('log', { name: 'Mesajlar' });
  for (const page of [adminPage, memberPage]) {
    if (!(await chat(page).isVisible())) await page.getByRole('button', { name: 'Sohbet' }).click();
  }
  await memberPage.getByRole('textbox', { name: 'Mesaj' }).fill('Ses kanalından link: https://ornek.test');
  await memberPage.keyboard.press('Enter');
  await expect(chat(adminPage).getByText('Ses kanalından link')).toBeVisible();
});

test('a user limit keeps extra people out', async ({ browser }) => {
  const res = await adminPage.request.patch(`/api/servers/${serverId}/channels/${voiceChannelId}`, {
    data: { userLimit: 2 },
  });
  expect(res.ok()).toBe(true);

  const third = await signedIn(browser, outsider);
  const inviteRes = await adminPage.request.post(`/api/servers/${serverId}/invites`, {
    data: { maxUses: 1, expiresInMinutes: 30 },
  });
  await joinServer(third, (await inviteRes.json()).invite.code);
  await third.goto(`/app/servers/${serverId}/${voiceChannelId}`);
  await expect(third.getByRole('button', { name: 'Kanal dolu' })).toBeDisabled();
  expect((await third.request.post(`/api/voice/${voiceChannelId}/token`, { data: { e2ee: true } })).status()).toBe(409);
  // Non-members never get a token.
  const outsiderServer = await third.request.post('/api/servers', { data: { name: 'Başka Oda' } });
  const otherVoice = (await outsiderServer.json()).server.channels.find((c: { type: string }) => c.type === 'VOICE');
  expect((await adminPage.request.post(`/api/voice/${otherVoice.id}/token`, { data: { e2ee: true } })).status()).toBe(404);
});

test('leaving removes the user from the channel for others', async () => {
  await voicePanel(memberPage).getByRole('button', { name: 'Bağlantıyı kes' }).click();
  await expect(voicePanel(memberPage)).toHaveCount(0);
  await expect(grid(adminPage).getByRole('listitem').filter({ hasText: member.username })).toHaveCount(0, {
    timeout: 15_000,
  });
  await voicePanel(adminPage).getByRole('button', { name: 'Bağlantıyı kes' }).click();
});

test('joining, muting and leaving play their sound cues', async ({ browser }) => {
  const page = await signedIn(browser, admin);
  // Records the length of every sound sample the page starts playing.
  await page.addInitScript(() => {
    const played: number[] = [];
    Object.assign(window, { played });
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      played.push(this.buffer?.duration ?? 0);
      return start.apply(this, args);
    };
  });
  const played = () => page.evaluate(() => (window as unknown as { played: number[] }).played);
  await page.goto(`/app/servers/${serverId}`);
  await page.getByRole('navigation', { name: 'Kanallar' }).getByRole('link', { name: 'Genel', exact: true }).click();
  await expect(voicePanel(page).getByRole('status')).toHaveText('Ses bağlantısı kuruldu', { timeout: 15_000 });
  await expect.poll(async () => (await played()).length).toBe(1);
  await userPanel(page).getByRole('button', { name: 'Mikrofonu kapat' }).click();
  await expect.poll(async () => (await played()).length).toBe(2);
  await voicePanel(page).getByRole('button', { name: 'Ekranı paylaş' }).click();
  await expect.poll(async () => (await played()).length).toBe(3);
  await voicePanel(page).getByRole('button', { name: 'Paylaşımı durdur' }).click();
  await expect.poll(async () => (await played()).length).toBe(4);
  await voicePanel(page).getByRole('button', { name: 'Bağlantıyı kes' }).click();
  await expect.poll(async () => (await played()).length).toBe(5);
  // Join and leave are a longer swell, the mute click is short.
  const [joined, muted, , , left] = await played();
  expect(muted).toBeLessThan(joined!);
  expect(muted).toBeLessThan(left!);
  await page.context().close();
});

test('a reload rejoins the voice channel the tab was in, but not after leaving', async ({ browser }) => {
  const page = await signedIn(browser, admin);
  await page.goto(`/app/servers/${serverId}`);
  await page.getByRole('navigation', { name: 'Kanallar' }).getByRole('link', { name: 'Genel', exact: true }).click();
  await expect(voicePanel(page).getByRole('status')).toHaveText('Ses bağlantısı kuruldu', { timeout: 15_000 });
  await page.reload();
  await expect(voicePanel(page).getByRole('status')).toHaveText('Ses bağlantısı kuruldu', { timeout: 15_000 });
  await voicePanel(page).getByRole('button', { name: 'Bağlantıyı kes' }).click();
  await expect(voicePanel(page)).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('navigation', { name: 'Kanallar' })).toBeVisible();
  await page.waitForTimeout(2000);
  await expect(voicePanel(page)).toHaveCount(0);
  await page.context().close();
});

test('a long voice error stays inside the channel column', async ({ browser }) => {
  const first = await signedIn(browser, admin);
  const second = await signedIn(browser, admin);
  for (const page of [first, second]) {
    await page.goto(`/app/servers/${serverId}`);
    await page.getByRole('navigation', { name: 'Kanallar' }).getByRole('link', { name: 'Genel', exact: true }).click();
    await expect(voicePanel(page).getByRole('status')).toHaveText('Ses bağlantısı kuruldu', { timeout: 15_000 });
  }
  // The second tab took over; the first shows the duplicate-session error in its dock.
  await expect(voicePanel(first).getByRole('alert')).toContainText('başka bir sekmeden', { timeout: 15_000 });
  const panel = await voicePanel(first).boundingBox();
  const column = await first.getByRole('navigation', { name: 'Kanallar' }).boundingBox();
  expect(panel!.x + panel!.width).toBeLessThanOrEqual(column!.x + column!.width + 1);
  await voicePanel(second).getByRole('button', { name: 'Bağlantıyı kes' }).click();
  await first.context().close();
  await second.context().close();
});

test('mute and deafen carry over to the next join, after a reload too', async () => {
  const page = memberPage;
  const panel = voicePanel(page);
  const seenByAdmin = adminPage
    .getByRole('navigation', { name: 'Kanallar' })
    .getByRole('list', { name: 'Katılımcılar' })
    .getByRole('listitem')
    .filter({ hasText: member.username });
  await page.goto(`/app/servers/${serverId}/${voiceChannelId}`);
  await page.getByRole('button', { name: 'Katıl' }).click();
  await expect(panel.getByRole('status')).toHaveText('Ses bağlantısı kuruldu', { timeout: 15_000 });
  await userPanel(page).getByRole('button', { name: 'Mikrofonu kapat' }).click();
  await panel.getByRole('button', { name: 'Bağlantıyı kes' }).click();
  await expect(panel).toHaveCount(0);

  await page.getByRole('button', { name: 'Katıl' }).click();
  await expect(panel.getByRole('status')).toHaveText('Ses bağlantısı kuruldu', { timeout: 15_000 });
  await expect(userPanel(page).getByRole('button', { name: 'Mikrofonu aç' })).toBeVisible();
  await expect(seenByAdmin.getByRole('img', { name: 'Mikrofon kapalı' })).toBeVisible();

  await userPanel(page).getByRole('button', { name: 'Sağırlaştır' }).click();
  await page.reload();
  await expect(panel.getByRole('status')).toHaveText('Ses bağlantısı kuruldu', { timeout: 15_000 });
  await expect(userPanel(page).getByRole('button', { name: 'Sağırlaştırmayı kaldır' })).toBeVisible();
  await expect(seenByAdmin.getByRole('img', { name: 'Sağırlaştırılmış' })).toBeVisible();

  // Undeafening goes back to the mute chosen before, which was on.
  await userPanel(page).getByRole('button', { name: 'Sağırlaştırmayı kaldır' }).click();
  await expect(userPanel(page).getByRole('button', { name: 'Mikrofonu aç' })).toBeVisible();
  await userPanel(page).getByRole('button', { name: 'Mikrofonu aç' }).click();
  await expect(seenByAdmin.getByRole('img', { name: 'Mikrofon kapalı' })).toHaveCount(0);
});

test('the connection panel starts activities and toggles noise suppression', async () => {
  const noise = voicePanel(memberPage).getByRole('button', { name: "Gürültü engellemeyi kapat" });
  await expect(noise).toHaveAttribute('aria-pressed', 'true');
  await noise.click();
  await expect(voicePanel(memberPage).getByRole('button', { name: "Gürültü engellemeyi aç" })).toHaveAttribute('aria-pressed', 'false');
  await voicePanel(memberPage).getByRole('button', { name: "Gürültü engellemeyi aç" }).click();
  await voicePanel(memberPage).getByRole('button', { name: 'Etkinlik başlat' }).click();
  const picker = memberPage.getByRole('dialog', { name: 'Etkinlik başlat' });
  await expect(picker).toBeVisible();
  await picker.getByRole('button', { name: 'Vazgeç' }).click();
});

test('the room goes full screen from the corner button and back', async () => {
  const toolbar = memberPage.getByRole('region', { name: 'Katılımcılar' });
  await toolbar.getByRole('button', { name: 'Tam ekran', exact: true }).last().click();
  await expect.poll(() => memberPage.evaluate(() => document.fullscreenElement?.getAttribute('aria-label'))).toBe('Katılımcılar');
  await toolbar.getByRole('button', { name: 'Tam ekrandan çık' }).click();
  await expect.poll(() => memberPage.evaluate(() => document.fullscreenElement)).toBeNull();
});

test('settings open over the call without leaving the channel', async () => {
  await expect(voicePanel(memberPage).getByRole('link', { name: 'Ses ve görüntü ayarları' })).toHaveCount(0);
  await userPanel(memberPage).getByRole('link', { name: 'Ayarlar' }).click();
  await memberPage.getByRole('dialog', { name: 'Ayarlar' }).getByRole('link', { name: 'Ses ve görüntü' }).click();
  await expect(voicePanel(memberPage).getByRole('status')).toHaveText('Ses bağlantısı kuruldu');
});

test('with preview first on, the camera only starts after confirming', async () => {
  const page = memberPage;
  const panel = voicePanel(page);
  await page.getByRole('switch', { name: 'Kamerayı açmadan önce önizle' }).check();
  await page.goto(`/app/servers/${serverId}/${voiceChannelId}`);
  await expect(panel.getByRole('status')).toHaveText('Ses bağlantısı kuruldu', { timeout: 15_000 });

  const prompt = page.getByRole('dialog', { name: 'Kamera önizlemesi' });
  await panel.getByRole('button', { name: 'Kamerayı aç' }).click();
  await expect(prompt.locator('video')).toBeVisible();
  // The preview spans the dialog's content width instead of sitting in one corner.
  const video = await prompt.locator('video').boundingBox();
  const actions = await prompt.getByRole('button', { name: 'Kamerayı aç' }).boundingBox();
  expect(video!.x + video!.width).toBeGreaterThanOrEqual(actions!.x + actions!.width - 2);
  await prompt.getByRole('button', { name: 'Vazgeç' }).click();
  await expect(prompt).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Kamerayı aç' })).toBeVisible();

  await panel.getByRole('button', { name: 'Kamerayı aç' }).click();
  await prompt.getByRole('button', { name: 'Kamerayı aç' }).click();
  await expect(panel.getByRole('button', { name: 'Kamerayı kapat' })).toBeVisible({ timeout: 15_000 });
  // Others see it in the channel list without opening the channel.
  await adminPage.goto(`/app/servers/${serverId}`);
  const others = adminPage.getByRole('navigation', { name: 'Kanallar' }).getByRole('list', { name: 'Katılımcılar' });
  await expect(others.getByRole('img', { name: 'Kamerası açık' })).toBeVisible({ timeout: 15_000 });
  await panel.getByRole('button', { name: 'Kamerayı kapat' }).click();
  await expect(panel.getByRole('button', { name: 'Kamerayı aç' })).toBeVisible();
  await expect(others.getByRole('img', { name: 'Kamerası açık' })).toHaveCount(0);
  await panel.getByRole('button', { name: 'Bağlantıyı kes' }).click();
});

test('the microphone options change the input volume and keep it', async () => {
  const page = memberPage;
  const options = page.getByRole('dialog', { name: 'Mikrofon seçenekleri' });
  await userPanel(page).getByRole('button', { name: 'Mikrofon seçenekleri' }).click();
  const slider = options.getByRole('slider', { name: 'Giriş sesi' });
  await expect(slider).toHaveValue('100');
  await expect(options.getByRole('meter', { name: 'Mikrofon seviyesi' })).toBeVisible();
  await slider.focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  await expect(slider).toHaveValue('120');
  await expect(options.getByText('%120')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(options).toHaveCount(0);

  await page.reload();
  await userPanel(page).getByRole('button', { name: 'Mikrofon seçenekleri' }).click();
  await expect(options.getByRole('slider', { name: 'Giriş sesi' })).toHaveValue('120');
  await page.keyboard.press('Escape');
  await page.goto('/app/settings/voice');
  await expect(page.getByRole('slider', { name: 'Mikrofon ses seviyesi' })).toHaveValue('120');
});
