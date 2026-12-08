import { expect, test } from '@playwright/test';
import { act, closeGameRoom, expectFitsPhone, gameTile, openGameRoom, patchActivity, patchSecret, startFromPicker, type GameRoom } from './games';
import { admin, member, resetRateLimits } from './helpers';

test.describe.configure({ mode: 'serial' });

let room: GameRoom;

test.beforeAll(async ({ browser }) => {
  resetRateLimits();
  room = await openGameRoom(browser, 'Pişti Masası');
});

test.afterAll(async () => {
  await closeGameRoom(room);
});

const view = async (page: GameRoom['host']['page'], voiceId: string) => (await page.request.get(`/api/voice/${voiceId}/activity`)).json();

test('Pişti: each player sees only their own hand, a pişti scores and the hand is counted', async () => {
  const { host, guest, voiceId } = room;
  await startFromPicker(host.page, /^Pişti/);
  const hostGame = gameTile(host.page, 'Pişti');
  const guestGame = gameTile(guest.page, 'Pişti');
  await guestGame.getByRole('button', { name: 'Otur' }).click();
  await expect(hostGame.getByRole('status')).toHaveText('Sıra sende');
  await expect(hostGame.getByRole('group', { name: 'Elin' }).getByRole('button')).toHaveCount(4);
  await expect(guestGame.getByRole('img', { name: `${admin.username}: elinde 4 kart` })).toBeVisible();

  // The deal stays with the API: the shared state names only the face-up card, each hand reaches its owner alone.
  const hostView = await view(host.page, voiceId);
  const guestView = await view(guest.page, voiceId);
  expect(hostView.private.hand).toHaveLength(4);
  expect(guestView.private.hand).toHaveLength(4);
  for (const card of hostView.private.hand) {
    expect(guestView.private.hand).not.toContain(card);
    expect(JSON.stringify(guestView.activity)).not.toContain(`"${card}"`);
  }
  expect(guestView.activity).toMatchObject({ kind: 'pisti', faceDown: 3, deck: 40, hands: [4, 4], turn: 0 });
  expect(await act(room, guest, { type: 'pisti', card: guestView.private.hand[0] })).toBe('NOT_PLAYER');
  expect(await act(room, host, { type: 'pisti', card: guestView.private.hand[0] })).toBe('INVALID_MOVE');

  // The last four cards: the host's king matches the lone king for a pişti.
  patchSecret(room, { deck: [], hands: [['HK', 'D10'], ['C2', 'SA']], pile: ['SK'], taken: [[], []], lastTaker: null });
  patchActivity(room, { pile: ['SK'], faceDown: 0, deck: 0, hands: [2, 2], turn: 0 });
  await guestGame.getByRole('button', { name: 'Kalk' }).click();
  await guestGame.getByRole('button', { name: 'Otur' }).click();
  await hostGame.getByRole('button', { name: 'Kupa papaz' }).click();
  await expect(guestGame.getByText(`${admin.username} pişti yaptı, +10`)).toBeVisible();
  await guestGame.getByRole('button', { name: 'Sinek 2' }).click();
  await hostGame.getByRole('button', { name: 'Karo 10' }).click();
  await guestGame.getByRole('button', { name: 'Maça as' }).click();

  // The table goes to the host, who took last: pişti 10, ♣2 2, ♦10 3, ace 1, most cards 3.
  await expect(hostGame.getByRole('status')).toHaveText('Kazandın');
  await expect(guestGame.getByRole('status')).toHaveText(`${admin.username} kazandı`);
  const { activity } = await view(guest.page, voiceId);
  expect(activity.result).toEqual([
    { cards: 5, pisti: 10, special: 6, most: 3, total: 19 },
    { cards: 0, pisti: 0, special: 0, most: 0, total: 0 },
  ]);
  expect(activity.score).toEqual([19, 0]);
  await expect(guestGame.getByRole('row', { name: /Toplam/ })).toContainText('19');

  // A new hand deals again, the other player leads.
  await guestGame.getByRole('button', { name: 'Yeni el' }).click();
  await expect(guestGame.getByRole('status')).toHaveText('Sıra sende');
  await expect(hostGame.getByRole('status')).toHaveText(`Sıra: ${member.username}`);
  await expectFitsPhone(guest.page, guestGame.getByRole('group', { name: 'Elin' }));
  await guest.page.setViewportSize({ width: 1280, height: 800 });
  await hostGame.getByRole('button', { name: 'Etkinliği bitir' }).click();
  await expect(guestGame).toHaveCount(0);
});
