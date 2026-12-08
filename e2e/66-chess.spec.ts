import { expect, test, type Locator } from '@playwright/test';
import { act, activityOf, closeGameRoom, expectFitsPhone, gameTile, openGameRoom, patchActivity, type GameRoom } from './games';
import { member, resetRateLimits } from './helpers';

test.describe.configure({ mode: 'serial' });

let room: GameRoom;

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  room = await openGameRoom(browser, 'Satranç Kulübü');
});

test.afterAll(async () => {
  await closeGameRoom(room);
});

const square = (game: Locator, name: string) => game.getByRole('group', { name: 'Satranç tahtası' }).getByRole('button', { name: new RegExp(`^${name}(,|$)`) });

async function move(game: Locator, from: string, to: string) {
  await square(game, from).click();
  await square(game, to).click();
}

test('Satranç: legal moves only, a checkmate with the clock running, and colors swap for the rematch', async () => {
  const { host, guest } = room;
  await host.page.getByRole('button', { name: 'Etkinlikler' }).click();
  const dialog = host.page.getByRole('dialog', { name: 'Etkinlik başlat' });
  await dialog.locator('label').filter({ has: host.page.getByRole('radio', { name: /^Satranç/ }) }).click();
  await dialog.getByLabel('Süre').selectOption({ label: 'Kişi başı 5 dakika' });
  await dialog.getByRole('button', { name: 'Başlat' }).click();
  const hostGame = gameTile(host.page, 'Satranç');
  const guestGame = gameTile(guest.page, 'Satranç');
  await guestGame.getByRole('button', { name: 'Otur' }).click();
  await expect(hostGame.getByRole('status')).toHaveText('Sıra sende');
  await expect(guestGame.getByText('5:00').first()).toBeVisible();

  // Moves the API refuses: out of turn, an illegal knight jump, a pawn three squares.
  expect(await act(room, guest, { type: 'chess', move: { do: 'move', from: 12, to: 28 } })).toBe('INVALID_MOVE');
  expect(await act(room, host, { type: 'chess', move: { do: 'move', from: 62, to: 46 } })).toBe('INVALID_MOVE');
  expect(await act(room, host, { type: 'chess', move: { do: 'move', from: 52, to: 28 } })).toBe('INVALID_MOVE');

  // The quickest mate: white weakens the king's diagonal, black's queen lands on h4.
  await move(hostGame, 'f2', 'f3');
  await expect(guestGame.getByRole('status')).toHaveText('Sıra sende');
  await move(guestGame, 'e7', 'e5');
  await move(hostGame, 'g2', 'g4');
  await move(guestGame, 'd8', 'h4');
  await expect(hostGame.getByRole('status')).toHaveText(`${member.username} kazandı · şah mat`);
  await expect(guestGame.getByRole('status')).toHaveText('Kazandın · şah mat');
  const finished = await activityOf(room);
  expect(finished.result).toEqual({ winner: 1, reason: 'checkmate' });
  expect(finished.moves).toEqual(['f3', 'e5', 'g4', '♕h4#']);
  expect(finished.clock.since).not.toBeNull();
  expect(finished.score).toEqual([0, 1]);

  // The rematch gives the guest white.
  await hostGame.getByRole('button', { name: 'Rövanş' }).click();
  await expect(guestGame.getByRole('status')).toHaveText('Sıra sende');
  await expect(square(guestGame, 'e2')).toHaveAccessibleName('e2, beyaz piyon');

  // A clock that ran out ends the game when anyone reports it; the API checks the time itself.
  await move(guestGame, 'e2', 'e4');
  await expect(hostGame.getByRole('status')).toHaveText('Sıra sende');
  patchActivity(room, { clock: { ms: [1000, 300_000], since: new Date(Date.now() - 5000).toISOString() } });
  expect(await act(room, guest, { type: 'advance' })).toBeNull();
  expect((await activityOf(room)).result).toEqual({ winner: 1, reason: 'time' });

  await expectFitsPhone(host.page, hostGame.getByRole('group', { name: 'Satranç tahtası' }));
  await host.page.setViewportSize({ width: 1280, height: 800 });
  await hostGame.getByRole('button', { name: 'Etkinliği bitir' }).click();
  await expect(guestGame).toHaveCount(0);
});
