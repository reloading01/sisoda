import assert from 'node:assert/strict';
import { test } from 'node:test';
import { advanceDue, ADVANCE_RESEND_MS, mayResetActivity, type ConnectFourActivity, type WatchActivity } from '@sisoda/shared';
import { isPublicAddress } from '@sisoda/shared/net';

const connect4: ConnectFourActivity = {
  kind: 'connect4',
  channelId: 'c',
  startedBy: 'a',
  players: ['b', null],
  board: '-'.repeat(42),
  turn: 0,
  winner: 0,
  winLine: null,
  lastMove: null,
  score: [1, 0],
  round: 1,
};

test('only a seated player may start the next round', () => {
  assert.equal(mayResetActivity(connect4, 'b'), true);
  assert.equal(mayResetActivity(connect4, 'spectator'), false);
  // Starting the game is not a seat.
  assert.equal(mayResetActivity(connect4, 'a'), false);
  const watch: WatchActivity = { kind: 'watch', channelId: 'c', startedBy: 'a', videoId: 'x', playing: true, position: 0, updatedAt: '', updatedBy: 'a' };
  assert.equal(mayResetActivity(watch, 'a'), false);
});

test('a timed advance is sent once per deadline, then again every few seconds while it stays', () => {
  assert.equal(advanceDue(null, 'd1', 1000), true);
  const sent = { key: 'd1', at: 1000 };
  assert.equal(advanceDue(sent, 'd1', 1000 + ADVANCE_RESEND_MS - 1), false);
  assert.equal(advanceDue(sent, 'd1', 1000 + ADVANCE_RESEND_MS), true);
  assert.equal(advanceDue(sent, 'd2', 1001), true);
});

test('only public unicast addresses count as public', () => {
  const inside = ['10.0.0.1', '127.0.0.1', '169.254.169.254', '172.20.0.5', '192.168.1.1', '100.64.0.1', '::1', '::ffff:127.0.0.1', 'fd00::1', 'fe80::1', 'not-an-ip'];
  for (const address of inside) assert.equal(isPublicAddress(address), false, address);
  for (const address of ['1.1.1.1', '93.184.216.34', '2606:4700:4700::1111']) assert.equal(isPublicAddress(address), true, address);
});
