import { expect, test, type Browser, type Page } from '@playwright/test';
import { admin, loginAs, member, resetRateLimits } from './helpers';

// Runs after 05, which makes the admin and member friends with a DM between them.
test.describe.configure({ mode: 'serial' });

let adminPage: Page;
let memberPage: Page;
let dmId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }) {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, user);
  return page;
}

const callRegion = (page: Page) => page.getByRole('region', { name: 'Arama' });
const incoming = (page: Page) => page.getByRole('alertdialog', { name: 'Gelen arama' });

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  adminPage = await signedIn(browser, admin);
  memberPage = await signedIn(browser, member);
  const memberId = (await (await memberPage.request.get('/api/users/me')).json()).user.id;
  const res = await adminPage.request.post('/api/dms', { data: { userIds: [memberId] } });
  dmId = (await res.json()).channel.id;
  await adminPage.goto(`/app/dm/${dmId}`);
  await memberPage.goto('/app/friends');
});

// Left open, the admin's tab would keep reading this DM for later spec files.
test.afterAll(async () => {
  await adminPage.context().close();
  await memberPage.context().close();
});

test('a voice call rings, is accepted and connects both sides', async () => {
  await adminPage.getByRole('button', { name: 'Sesli arama başlat' }).click();
  await expect(callRegion(adminPage)).toContainText('Aranıyor…');
  // While ringing the caller's lone tile fits inside the short call panel instead of being cut off.
  const lone = await callRegion(adminPage).getByRole('listitem', { name: admin.username }).boundingBox();
  const controls = await callRegion(adminPage).getByRole('button', { name: 'Aramayı iptal et' }).boundingBox();
  expect(lone!.y + lone!.height).toBeLessThanOrEqual(controls!.y);

  await expect(incoming(memberPage)).toContainText(admin.username);
  await incoming(memberPage).getByRole('button', { name: 'Kabul et' }).click();
  await expect(memberPage).toHaveURL(new RegExp(`/app/dm/${dmId}$`));
  await expect(incoming(memberPage)).toHaveCount(0);

  for (const page of [adminPage, memberPage]) {
    await expect(callRegion(page)).toContainText('Arama sürüyor', { timeout: 15_000 });
    await expect(callRegion(page).getByRole('listitem', { name: admin.username })).toBeVisible();
    await expect(callRegion(page).getByRole('listitem', { name: member.username })).toBeVisible();
  }
});

test('turning the camera on shows live video to the other side', async () => {
  await callRegion(memberPage).getByRole('button', { name: 'Kamerayı aç' }).click();
  const tile = callRegion(adminPage).getByRole('listitem', { name: member.username });
  await expect
    .poll(() => tile.locator('video').evaluate((v: HTMLVideoElement) => v.readyState >= 2 && v.videoWidth > 0), {
      timeout: 15_000,
    })
    .toBe(true);
  await callRegion(memberPage).getByRole('button', { name: 'Kamerayı kapat' }).click();
});

test('screen sharing appears as its own tile and plays a cue for the others', async () => {
  // Counts the sound samples the other side starts playing from here on.
  await memberPage.evaluate(() => {
    const played: number[] = [];
    Object.assign(window, { played });
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      played.push(this.buffer?.duration ?? 0);
      return start.apply(this, args);
    };
  });
  const played = () => memberPage.evaluate(() => (window as unknown as { played: number[] }).played.length);
  // The chevron only picks the quality; the button itself shares at once.
  await callRegion(adminPage).getByRole('button', { name: 'Ekran paylaşımı seçenekleri' }).click();
  await adminPage.getByRole('menuitemradio', { name: '1080p 15 fps, metin' }).click();
  await expect(callRegion(adminPage).getByRole('button', { name: 'Paylaşımı durdur' })).toHaveCount(0);
  await callRegion(adminPage).getByRole('button', { name: 'Ekranı paylaş' }).click();
  const shared = callRegion(memberPage).getByRole('listitem', { name: `${admin.username} ekranı` });
  await expect(shared).toBeVisible({ timeout: 15_000 });
  await expect.poll(played).toBe(1);
  await shared.getByRole('button', { name: 'Büyüt' }).click();
  await expect(shared.getByRole('button', { name: 'Küçült' })).toBeVisible();
  await callRegion(adminPage).getByRole('button', { name: 'Paylaşımı durdur' }).click();
  await expect(shared).toHaveCount(0);
  await expect.poll(played).toBe(2);
});

test('a reload during a call reconnects to it', async () => {
  await memberPage.reload();
  await expect(callRegion(memberPage)).toContainText('Arama sürüyor', { timeout: 15_000 });
  await expect(callRegion(memberPage).getByRole('listitem', { name: admin.username })).toBeVisible();
  await expect(callRegion(adminPage).getByRole('listitem', { name: member.username })).toBeVisible({ timeout: 15_000 });
});

test('leaving ends the call for the other side', async () => {
  await callRegion(memberPage).getByRole('button', { name: 'Aramadan ayrıl' }).click();
  await expect(callRegion(adminPage).getByRole('listitem', { name: member.username })).toHaveCount(0, {
    timeout: 15_000,
  });
  await callRegion(adminPage).getByRole('button', { name: 'Aramadan ayrıl' }).click();
  await expect(callRegion(adminPage)).toHaveCount(0);
});

test('the finished call leaves a card in the DM and leads the conversation list', async () => {
  for (const page of [adminPage, memberPage]) await expect(page.getByText('Arama sona erdi')).toBeVisible();
  const { channels } = await (await memberPage.request.get('/api/dms')).json();
  const dm = channels.find((c: { id: string }) => c.id === dmId);
  expect(dm.lastMessage).toMatchObject({ kind: 'call', content: '' });
  expect(dm.lastMessageId).toBe(dm.lastMessage.id);
});

test('a declined call tells the caller', async () => {
  await adminPage.getByRole('button', { name: 'Görüntülü arama başlat' }).click();
  await expect(incoming(memberPage)).toContainText('Seni görüntülü arıyor');
  await incoming(memberPage).getByRole('button', { name: 'Reddet' }).click();
  await expect(adminPage.getByText('Arama reddedildi').first()).toBeVisible();
  await expect(incoming(memberPage)).toHaveCount(0);
});

test('whoever never joined sees a missed call', async () => {
  // The caller's side hangs up on its own after the decline, which ends the call.
  await expect(memberPage.getByText('Cevapsız arama')).toBeVisible({ timeout: 15_000 });
  await expect(adminPage.getByText('Arama sona erdi')).toHaveCount(2);
});

test('the DM list previews the newest message with its author', async () => {
  const sent = await adminPage.request.post(`/api/channels/${dmId}/messages`, { data: { content: 'Akşam maç var mı?' } });
  const { message } = await sent.json();
  const { channels } = await (await memberPage.request.get('/api/dms')).json();
  expect(channels[0].id).toBe(dmId);
  expect(channels[0].lastMessage).toMatchObject({ id: message.id, authorId: message.author.id, content: 'Akşam maç var mı?', kind: 'text' });
});
