import { expect, type Browser, type Page } from '@playwright/test';
import { io, type Socket } from 'socket.io-client';
import { admin, loginAs, member, redisCli } from './helpers';

// Two people in a real voice room of a fresh server, each with a page and a test socket of their own.
export interface Player {
  page: Page;
  id: string;
  socket: Socket;
}

export interface GameRoom {
  host: Player;
  guest: Player;
  serverId: string;
  voiceId: string;
}

async function signedIn(browser: Browser, user: { email: string; password: string }): Promise<Player> {
  const page = await (await browser.newContext()).newPage();
  await loginAs(page, user);
  const id = (await (await page.request.get('/api/users/me')).json()).user.id as string;
  const cookies = await page.context().cookies();
  const socket = io('https://localhost:8443', {
    path: '/socket.io',
    transports: ['websocket'],
    rejectUnauthorized: false,
    extraHeaders: { cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; ') },
  });
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('connect_error', reject);
  });
  return { page, id, socket };
}

export async function openGameRoom(browser: Browser, name: string): Promise<GameRoom> {
  const host = await signedIn(browser, admin);
  const guest = await signedIn(browser, member);
  const { server } = await (await host.page.request.post('/api/servers', { data: { name } })).json();
  const voiceId = server.channels.find((c: { type: string }) => c.type === 'VOICE').id as string;
  const { invite } = await (await host.page.request.post(`/api/servers/${server.id}/invites`, { data: { maxUses: null, expiresInMinutes: null } })).json();
  expect((await guest.page.request.post(`/api/invites/${invite.code}/accept`)).ok()).toBe(true);
  guest.socket.disconnect().connect();
  await new Promise<void>((resolve) => guest.socket.once('connect', () => resolve()));
  for (const player of [host, guest]) {
    await player.page.goto(`/app/servers/${server.id}/${voiceId}`);
    await player.page.getByRole('button', { name: 'Katıl' }).click();
    await expect(player.page.getByRole('region', { name: 'Ses bağlantısı' }).getByRole('status')).toHaveText('Ses bağlantısı kuruldu', { timeout: 20_000 });
  }
  return { host, guest, serverId: server.id, voiceId };
}

export async function closeGameRoom(room: GameRoom) {
  await room.host.page.request.delete(`/api/servers/${room.serverId}`);
  for (const player of [room.host, room.guest]) {
    player.socket.disconnect();
    await player.page.context().close();
  }
}

export const act = (room: GameRoom, player: Player, payload: Record<string, unknown>) =>
  player.socket.timeout(5000).emitWithAck('activity:action', { channelId: room.voiceId, ...payload });

export const activityOf = async (room: GameRoom, player: Player = room.host) =>
  (await (await player.page.request.get(`/api/voice/${room.voiceId}/activity`)).json()).activity;

// Overwrites part of the running game in Redis, as if play had led there; the next state change
// (a seat taken again, a move) sends it to everyone.
export function patchActivity(room: GameRoom, patch: Record<string, unknown>) {
  const activity = { ...JSON.parse(redisCli('HGET', `room:${room.voiceId}`, 'activity')), ...patch };
  redisCli('HSET', `room:${room.voiceId}`, 'activity', JSON.stringify(activity));
  return activity;
}

export function patchSecret(room: GameRoom, secret: Record<string, unknown>) {
  redisCli('HSET', `room:${room.voiceId}`, 'drawSecret', JSON.stringify(secret));
}

export async function startFromPicker(page: Page, option: RegExp) {
  await page.getByRole('button', { name: 'Etkinlikler' }).click();
  const dialog = page.getByRole('dialog', { name: 'Etkinlik başlat' });
  // The radio is visually hidden; people pick the card around it. Game marks may hold letters, so match the radio's name.
  await dialog.locator('label').filter({ has: page.getByRole('radio', { name: option }) }).click();
  await expect(dialog.getByRole('radio', { name: option })).toBeChecked();
  await dialog.getByRole('button', { name: 'Başlat' }).click();
}

export const gameTile = (page: Page, name: string) => page.getByRole('listitem', { name });

// The board must fit a phone screen without sideways scrolling.
export async function expectFitsPhone(page: Page, board: ReturnType<Page['getByRole']>) {
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(board).toBeVisible();
  const box = (await board.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390.5);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
}
