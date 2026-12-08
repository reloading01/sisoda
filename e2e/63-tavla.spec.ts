import { expect, test } from '@playwright/test';
import { act, activityOf, closeGameRoom, expectFitsPhone, gameTile, openGameRoom, patchActivity, startFromPicker, type GameRoom } from './games';
import { admin, resetRateLimits } from './helpers';

test.describe.configure({ mode: 'serial' });

let room: GameRoom;

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  room = await openGameRoom(browser, 'Tavla Masası');
});

test.afterAll(async () => {
  await closeGameRoom(room);
});

test('Tavla: seats, rolling in turn, moves the API checks, and bearing off the last checker', async () => {
  const { host, guest } = room;
  await startFromPicker(host.page, /^Tavla/);
  const hostGame = gameTile(host.page, 'Tavla');
  const guestGame = gameTile(guest.page, 'Tavla');
  await expect(guestGame.getByRole('status')).toHaveText('Rakip bekleniyor');
  expect(await act(room, host, { type: 'tavla', move: { do: 'roll' } })).toBe('INVALID_MOVE');
  await guestGame.getByRole('button', { name: 'Otur' }).click();
  await expect(hostGame.getByRole('status')).toHaveText('Zar at');
  await expect(guestGame.getByRole('status')).toHaveText(`${admin.username} zar atacak`);

  // Only the player on turn rolls, once; a step needs dice and must be legal.
  expect(await act(room, guest, { type: 'tavla', move: { do: 'roll' } })).toBe('NOT_PLAYER');
  await hostGame.getByRole('button', { name: 'Zar at' }).click();
  await expect.poll(async () => (await activityOf(room)).dice).not.toBeNull();
  expect(await act(room, host, { type: 'tavla', move: { do: 'roll' } })).toBe('INVALID_MOVE');
  expect(await act(room, host, { type: 'tavla', move: { do: 'step', from: 0, to: 'off', die: 1 } })).toBe('INVALID_MOVE');

  // Last checker on point 3 with 3-1 to play, black has borne nothing off: a mars.
  const points = Array(24).fill(0);
  points[2] = 1;
  points[12] = -15;
  patchActivity(room, { board: { points, bar: [0, 0], off: [14, 0] }, turn: 0, dice: [3, 1], left: [3, 1], moved: [], passed: null });
  await guestGame.getByRole('button', { name: 'Kalk' }).click();
  await guestGame.getByRole('button', { name: 'Otur' }).click();
  await hostGame.getByRole('button', { name: '3. hane, 1 Beyaz taş' }).click();
  await hostGame.getByRole('button', { name: 'Taşı topla' }).click();
  await expect(guestGame.getByRole('status')).toHaveText(`${admin.username} kazandı · Mars, 2 sayı`);
  await expect(hostGame.getByRole('status')).toHaveText('Kazandın · Mars, 2 sayı');
  await expect(guestGame.getByText('Skor: beyaz 2, siyah 0')).toBeAttached();
  expect(await activityOf(room, guest)).toMatchObject({ winner: 0, points: 2, score: [2, 0] });

  // The next round starts from the opening position, with black to roll.
  await guestGame.getByRole('button', { name: 'Yeni raund' }).click();
  await expect(guestGame.getByRole('status')).toHaveText('Zar at');
  const next = await activityOf(room);
  expect(next).toMatchObject({ round: 2, turn: 1, winner: null, dice: null, board: { bar: [0, 0], off: [0, 0] } });
  expect(next.board.points[23]).toBe(2);
  expect(next.board.points[0]).toBe(-2);

  // Black counts the points from its own side: its farthest pair is its 24th point.
  await expectFitsPhone(guest.page, guestGame.getByRole('group', { name: 'Tavla tahtası' }));
  await expect(guestGame.getByRole('button', { name: '24. hane, 2 Siyah taş' })).toBeVisible();
  await guest.page.setViewportSize({ width: 1280, height: 800 });
  await hostGame.getByRole('button', { name: 'Etkinliği bitir' }).click();
  await expect(guestGame).toHaveCount(0);
});
