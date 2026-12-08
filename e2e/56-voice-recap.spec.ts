import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { AccessToken } from 'livekit-server-sdk';
import { admin, apiEnv, loginAs, member, redisCli, resetRateLimits } from './helpers';

// Voice session recaps: when a server voice channel empties, its chat gets one card with who was
// there, how long, screen shares and the peak. Participants come from signed LiveKit webhooks.
test.describe.configure({ mode: 'serial' });

const shots = process.env.E2E_SHOTS;

let host: Page;
let guest: Page;
let hostId = '';
let guestId = '';
let serverId = '';
let voiceId = '';

async function signedIn(browser: Browser, user: { email: string; password: string }, phone = false) {
  const context = await browser.newContext(
    phone ? { viewport: { width: 390, height: 844 }, hasTouch: true } : { viewport: { width: 1400, height: 850 } },
  );
  const page = await context.newPage();
  await loginAs(page, user);
  return page;
}

async function livekitEvent(event: string, userId: string, extra: Record<string, unknown> = {}) {
  const body = JSON.stringify({ event, room: { name: voiceId }, participant: { identity: userId, sid: `PA_${userId.slice(0, 8)}` }, ...extra });
  const token = new AccessToken(apiEnv('LIVEKIT_API_KEY'), apiEnv('LIVEKIT_API_SECRET'));
  token.sha256 = createHash('sha256').update(body).digest('base64');
  const response = await host.request.post('/api/livekit/webhook', {
    data: body,
    headers: { 'content-type': 'application/webhook+json', authorization: await token.toJwt() },
  });
  expect(response.status()).toBeLessThan(300);
}

// As if the room had been occupied since `minutes` ago.
const backdateSession = (minutes: number) => redisCli('HSET', `room:${voiceId}`, 'since', new Date(Date.now() - minutes * 60_000).toISOString());

interface Recap {
  id: string;
  author: { id: string } | null;
  system: { type: string; participantIds: string[]; startedAt: string; endedAt: string; screenShares: number; peak: number } | null;
}
const recaps = async () =>
  ((await (await guest.request.get(`/api/channels/${voiceId}/messages`)).json()).messages as Recap[]).filter((m) => m.system?.type === 'VOICE_RECAP');

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  host = await signedIn(browser, admin);
  guest = await signedIn(browser, member);
  hostId = (await (await host.request.get('/api/users/me')).json()).user.id;
  guestId = (await (await guest.request.get('/api/users/me')).json()).user.id;
  const { server } = await (await host.request.post('/api/servers', { data: { name: 'Ses Özeti' } })).json();
  serverId = server.id;
  voiceId = server.channels.find((c: { type: string }) => c.type === 'VOICE').id;
  const { invite } = await (await host.request.post(`/api/servers/${serverId}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  expect((await guest.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
});

test.afterAll(async () => {
  await host.request.delete(`/api/servers/${serverId}`);
  await host.context().close();
  await guest.context().close();
});

test('a short session or one person alone leaves no recap', async () => {
  await livekitEvent('participant_joined', hostId);
  await livekitEvent('participant_joined', guestId);
  await livekitEvent('participant_left', hostId);
  await livekitEvent('participant_left', guestId);

  await livekitEvent('participant_joined', hostId);
  backdateSession(10);
  await livekitEvent('participant_left', hostId);
  expect(await recaps()).toHaveLength(0);
});

test('the voice chat shows the recap live when the channel empties', async () => {
  await guest.goto(`/app/servers/${serverId}/${voiceId}`);
  await guest.locator('header').getByRole('button', { name: /^Sohbet/ }).click();
  const log = guest.getByRole('log', { name: 'Mesajlar' });
  await expect(log).toBeVisible();

  await livekitEvent('participant_joined', hostId);
  await livekitEvent('participant_joined', guestId);
  await livekitEvent('track_published', hostId, { track: { sid: 'TR_screen1', source: 'SCREEN_SHARE' } });
  await livekitEvent('track_unpublished', hostId, { track: { sid: 'TR_screen1', source: 'SCREEN_SHARE' } });
  await livekitEvent('track_published', guestId, { track: { sid: 'TR_screen2', source: 'SCREEN_SHARE' } });
  backdateSession(75);
  await livekitEvent('participant_left', guestId);
  // Someone still in the room: no recap yet.
  expect(await recaps()).toHaveLength(0);
  await livekitEvent('participant_left', hostId);

  const card = log.locator('[data-voice-recap]');
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('Sesli sohbet bitti');
  await expect(card).toContainText('1 sa 15 dk');
  await expect(card).toContainText('yonetici, uye');
  await expect(card).toContainText('aynı anda en çok 2 kişi');
  await expect(card).toContainText('2 ekran paylaşımı');

  const [recap] = await recaps();
  expect(recap?.author?.id).toBe(hostId);
  expect(recap?.system).toMatchObject({ participantIds: [hostId, guestId], screenShares: 2, peak: 2 });
  // Nothing of the session is left behind for the next one.
  expect(redisCli('EXISTS', `recap:${voiceId}`)).toBe('0');
});

test('a new session counts from zero', async () => {
  await livekitEvent('participant_joined', guestId);
  await livekitEvent('participant_joined', hostId);
  backdateSession(3);
  await livekitEvent('participant_left', hostId);
  await livekitEvent('participant_left', guestId);
  await expect.poll(async () => (await recaps()).length).toBe(2);
  const latest = (await recaps()).at(-1);
  expect(latest?.author?.id).toBe(guestId);
  expect(latest?.system).toMatchObject({ participantIds: [guestId, hostId], screenShares: 0, peak: 2 });
  await expect(guest.getByRole('log', { name: 'Mesajlar' }).locator('[data-voice-recap]').last()).toContainText('3 dakika');
});

test('phone: the recap card fits the screen', async ({ browser }) => {
  const phone = await signedIn(browser, member, true);
  await phone.goto(`/app/servers/${serverId}/${voiceId}`);
  await phone.locator('header').getByRole('button', { name: /^Sohbet/ }).click();
  const card = phone.getByRole('log', { name: 'Mesajlar' }).locator('[data-voice-recap]').first();
  await expect(card).toBeVisible();
  const box = (await card.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  if (shots) await phone.screenshot({ path: join(shots, 'voice-recap-phone.png') });
  await phone.context().close();
});
