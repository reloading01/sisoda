import { expect, test, type Browser, type Page } from '@playwright/test';
import { io, type Socket } from 'socket.io-client';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Runs after 01/02, which create the admin, member and outsider accounts. Chromium uses fake media devices.
test.describe.configure({ mode: 'serial' });

const outsider = { email: 'yabanci@ornek.test', password: 'yabanci-sifre-1' };

let adminPage: Page;
let memberPage: Page;
let lateJoiner: Page;
let serverId = '';
let voiceChannelId = '';
let textChannelId = '';
let inviteCode = '';

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, user);
  return page;
}

// A raw Socket.IO client with the page's session cookies, to send events the UI never offers.
async function socketOf(page: Page) {
  const cookies = await page.context().cookies();
  const socket: Socket = io('https://localhost:8443', {
    path: '/socket.io',
    transports: ['websocket'],
    rejectUnauthorized: false,
    extraHeaders: { cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; ') },
  });
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('connect_error', reject);
  });
  return socket;
}

const voicePanel = (page: Page) => page.getByRole('region', { name: 'Ses bağlantısı' });
const stage = (page: Page) => page.getByRole('region', { name: 'Katılımcılar' });
const timer = (page: Page) => page.getByRole('region', { name: 'Odak zamanlayıcısı' });

async function connect(page: Page) {
  await page.goto(`/app/servers/${serverId}/${voiceChannelId}`);
  await page.getByRole('button', { name: 'Katıl' }).click();
  await expect(voicePanel(page).getByRole('status')).toHaveText('Ses bağlantısı kuruldu', { timeout: 15_000 });
}

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  adminPage = await signedIn(browser, admin);
  memberPage = await signedIn(browser, member);
  const created = await adminPage.request.post('/api/servers', { data: { name: 'Odak Odası' } });
  const { server } = await created.json();
  serverId = server.id;
  voiceChannelId = server.channels.find((c: { type: string }) => c.type === 'VOICE').id;
  textChannelId = server.channels.find((c: { type: string }) => c.type === 'TEXT').id;
  const inviteRes = await adminPage.request.post(`/api/servers/${serverId}/invites`, {
    data: { maxUses: null, expiresInMinutes: null },
  });
  inviteCode = (await inviteRes.json()).invite.code;
  expect((await memberPage.request.post(`/api/invites/${inviteCode}/accept`)).ok()).toBe(true);
});

test('only people connected to the voice channel can start a focus timer', async () => {
  const socket = await socketOf(memberPage);
  try {
    const start = (workMinutes: number) =>
      socket.timeout(5000).emitWithAck('focus:start', { channelId: voiceChannelId, workMinutes, breakMinutes: 5 });
    expect(await start(25)).toBe('NOT_IN_CHANNEL');
    expect(await start(2)).toBe('VALIDATION');
    expect(await socket.timeout(5000).emitWithAck('focus:stop', { channelId: voiceChannelId })).toBe('NOT_IN_CHANNEL');
  } finally {
    socket.disconnect();
  }
  expect((await (await memberPage.request.get(`/api/voice/${voiceChannelId}/focus`)).json()).focus).toBeNull();
});

test('a started timer shows live in the room and for a late joiner', async ({ browser }) => {
  await connect(adminPage);
  await connect(memberPage);

  await stage(adminPage).getByRole('button', { name: 'Odak zamanlayıcısı' }).click();
  await stage(adminPage).getByRole('radio', { name: '25 / 5 dk' }).check();
  await stage(adminPage).getByRole('button', { name: 'Başlat', exact: true }).click();

  for (const page of [adminPage, memberPage]) {
    await expect(timer(page)).toContainText('Odak');
    await expect(timer(page).getByRole('timer')).toHaveText(/^2[45]:\d\d$/);
    await expect(timer(page)).toContainText('1. tur');
  }

  lateJoiner = await signedIn(browser, outsider);
  expect((await lateJoiner.request.post(`/api/invites/${inviteCode}/accept`)).ok()).toBe(true);
  await lateJoiner.goto(`/app/servers/${serverId}/${voiceChannelId}`);
  await expect(timer(lateJoiner).getByRole('timer')).toHaveText(/^2[45]:\d\d$/);
  // Watching without being connected shows the timer but not its controls.
  await expect(timer(lateJoiner).getByRole('button')).toHaveCount(0);
});

test('skipping moves everyone to the break', async () => {
  await timer(memberPage).getByRole('button', { name: 'Molaya geç' }).click();
  for (const page of [adminPage, memberPage, lateJoiner]) {
    await expect(timer(page)).toContainText('Mola');
    await expect(timer(page).getByRole('timer')).toHaveText(/^[45]:\d\d$/);
  }
  await expect(timer(adminPage).getByRole('button', { name: 'Odağa dön' })).toBeVisible();
});

test('stopping clears the timer for everyone', async () => {
  await timer(adminPage).getByRole('button', { name: 'Durdur' }).click();
  for (const page of [adminPage, memberPage, lateJoiner]) await expect(timer(page)).toHaveCount(0);
});

test('the timer ends when the channel empties', async () => {
  await stage(memberPage).getByRole('button', { name: 'Odak zamanlayıcısı' }).click();
  await stage(memberPage).getByRole('radio', { name: '50 / 10 dk' }).check();
  await stage(memberPage).getByRole('button', { name: 'Başlat', exact: true }).click();
  await expect(timer(lateJoiner).getByRole('timer')).toHaveText(/^(50|49):\d\d$/);

  for (const page of [memberPage, adminPage]) await voicePanel(page).getByRole('button', { name: 'Bağlantıyı kes' }).click();
  await expect(timer(lateJoiner)).toHaveCount(0, { timeout: 20_000 });
  await lateJoiner.reload();
  await expect(stage(lateJoiner)).toBeVisible();
  await expect(timer(lateJoiner)).toHaveCount(0);
  await lateJoiner.context().close();
});

test('appearance settings apply to the page and survive a reload', async () => {
  const html = adminPage.locator('html');
  await adminPage.goto('/app/settings/appearance');
  await adminPage.getByRole('radio', { name: 'Kompakt' }).check();
  await adminPage.goto('/app/settings/accessibility');
  await adminPage.getByRole('slider', { name: 'Yazı boyutu' }).fill('6');
  await adminPage.getByRole('switch', { name: 'Animasyonları azalt' }).check();
  await expect(html).toHaveAttribute('data-density', 'compact');
  await expect(html).toHaveAttribute('data-reduced-motion', '');

  await adminPage.reload();
  await expect(html).toHaveAttribute('data-density', 'compact');
  await expect(html).toHaveAttribute('data-reduced-motion', '');
  expect(await html.evaluate((el) => el.style.getPropertyValue('--sis-font-scale'))).toBe('1.15');
  // A reload closes the settings window, so open it again to read the kept size.
  await adminPage.goto('/app/settings/accessibility');
  await expect(adminPage.getByText('%115')).toBeVisible();
  await adminPage.goto('/app/settings/appearance');
  await expect(adminPage.getByRole('radio', { name: 'Kompakt' })).toBeChecked();

  await adminPage.getByRole('radio', { name: 'Rahat' }).check();
  await adminPage.goto('/app/settings/accessibility');
  await adminPage.getByRole('slider', { name: 'Yazı boyutu' }).fill('3');
  await adminPage.getByRole('switch', { name: 'Animasyonları azalt' }).uncheck();
  await expect(html).toHaveAttribute('data-density', 'comfortable');
  await expect(html).not.toHaveAttribute('data-reduced-motion');
  expect(await html.evaluate((el) => el.style.getPropertyValue('--sis-font-scale'))).toBe('1');
});

test('the keyboard reaches the message box and Escape closes a dialog', async () => {
  await adminPage.goto(`/app/servers/${serverId}/${textChannelId}`);
  const box = adminPage.getByRole('textbox', { name: 'Mesaj' });
  await expect(box).toBeVisible();
  await adminPage.locator('body').focus();
  let reached = false;
  for (let i = 0; i < 80 && !reached; i++) {
    await adminPage.keyboard.press('Tab');
    reached = await box.evaluate((el) => el === document.activeElement);
  }
  expect(reached).toBe(true);

  await adminPage.getByRole('button', { name: 'Sunucu ekle' }).focus();
  await adminPage.keyboard.press('Enter');
  const dialog = adminPage.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await adminPage.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(adminPage.getByRole('button', { name: 'Sunucu ekle' })).toBeFocused();
});
