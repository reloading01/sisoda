import { expect, test, type Locator } from '@playwright/test';
import { act, activityOf, closeGameRoom, expectFitsPhone, gameTile, openGameRoom, patchActivity, startFromPicker, type GameRoom } from './games';
import { resetRateLimits } from './helpers';

test.describe.configure({ mode: 'serial' });

let room: GameRoom;

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  room = await openGameRoom(browser, 'Dama Masası');
});

test.afterAll(async () => {
  await closeGameRoom(room);
});

const square = (game: Locator, name: string) => game.getByRole('group', { name: 'Dama tahtası' }).getByRole('button', { name: new RegExp(`^${name}(,|$)`) });
const sq = (name: string) => 'abcdefgh'.indexOf(name.charAt(0)) + (8 - Number(name.charAt(1))) * 8;

test('Dama: straight moves, the longest capture is compulsory and a man reaching the far row is crowned', async () => {
  const { host, guest } = room;
  await startFromPicker(host.page, /^Dama/);
  const hostGame = gameTile(host.page, 'Dama');
  const guestGame = gameTile(guest.page, 'Dama');
  await guestGame.getByRole('button', { name: 'Otur' }).click();
  await expect(hostGame.getByRole('status')).toHaveText('Sıra sende');

  // A man may not move diagonally or backwards.
  expect(await act(room, host, { type: 'dama', move: { do: 'move', path: [sq('a3'), sq('b4')] } })).toBe('INVALID_MOVE');
  await square(hostGame, 'a3').click();
  await square(hostGame, 'a4').click();
  await expect(guestGame.getByRole('status')).toHaveText('Sıra sende');
  await square(guestGame, 'h6').click();
  await square(guestGame, 'h5').click();

  // c4 could take b4 alone, or c5 then c7; only the longer one is offered, and it ends on the far row.
  const board = [
    '........',
    '..b.b...',
    '........',
    '..b.....',
    '.bw.....',
    '........',
    '........',
    '.......b',
  ].join('');
  patchActivity(room, { board, turn: 'w' });
  await guestGame.getByRole('button', { name: 'Kalk' }).click();
  await guestGame.getByRole('button', { name: 'Otur' }).click();
  await expect(hostGame.getByRole('status')).toHaveText('Sıra sende · Taş almak zorunlu');
  expect(await act(room, host, { type: 'dama', move: { do: 'move', path: [sq('c4'), sq('a4')] } })).toBe('INVALID_MOVE');
  await square(hostGame, 'c4').click();
  await expect(square(hostGame, 'a4')).toBeDisabled();
  await square(hostGame, 'c6').click();
  await square(hostGame, 'c8').click();
  await expect(square(guestGame, 'c8')).toHaveAccessibleName('c8, beyaz dama');
  const after = await activityOf(room);
  expect(after.lastMove).toEqual({ path: [sq('c4'), sq('c6'), sq('c8')], captured: [sq('c5'), sq('c7')] });
  expect(after.board.charAt(sq('c8'))).toBe('W');

  await expectFitsPhone(guest.page, guestGame.getByRole('group', { name: 'Dama tahtası' }));
  await guest.page.setViewportSize({ width: 1280, height: 800 });
  await hostGame.getByRole('button', { name: 'Etkinliği bitir' }).click();
  await expect(guestGame).toHaveCount(0);
});
