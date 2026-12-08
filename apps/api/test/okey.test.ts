import assert from 'node:assert/strict';
import { test } from 'node:test';
import { okeyDeal, okeyMelds, okeyMove, okeyOf, okeyPairs, okeyTiles, type OkeyActivity, type OkeyHidden } from '@sisoda/shared';

// Indicator yellow 4: the okey is yellow 5, so 'y5a' and 'y5b' are wild and 'xa'/'xb' play as yellow 5.
const okey = okeyOf('y4a');

test('the set has 106 tiles and the okey is one above the indicator, 13 wrapping to 1', () => {
  assert.equal(okeyTiles().length, 106);
  assert.deepEqual(okeyOf('k13b'), { color: 'k', number: 1 });
  const { state, hidden } = okeyDeal(1, Math.random);
  assert.deepEqual(hidden.hands.map((h) => h.length), [14, 15, 14, 14]);
  assert.equal(state.turn, 1);
  assert.equal(state.phase, 'discard');
  assert.equal(hidden.pile.length, 106 - 1 - 57);
  assert.ok(!state.indicator.startsWith('x'));
});

test('sets and runs finish a rack; 12-13-1 is a run, 13-1-2 is not', () => {
  // r1 r2 r3 | b7 y7 k7 | r12 r13 r1 | k9 k10 k11 k12 | y2 ... with no wilds: 14 tiles.
  const rack = ['r1a', 'r2a', 'r3a', 'b7a', 'y7a', 'k7a', 'r12a', 'r13a', 'r1b', 'k9a', 'k10a', 'k11a', 'k12a', 'b7b'];
  assert.equal(okeyMelds(rack, okey), false);
  const fixed = rack.slice(0, 13).concat('r7a');
  assert.equal(okeyMelds(fixed, okey), true);
  const wrapped = ['k13a', 'k1a', 'k2a', 'r1a', 'r2a', 'r3a', 'b7a', 'y7a', 'k7a', 'r9a', 'r10a', 'r11a', 'r12a', 'r13a'];
  assert.equal(okeyMelds(wrapped, okey), false);
  // A set needs different colors.
  assert.equal(okeyMelds(['r7a', 'r7b', 'b7a', 'k1a', 'k2a', 'k3a', 'b1a', 'b2a', 'b3a', 'y9a', 'y10a', 'y11a', 'r11a', 'r12a'], okey), false);
});

test('the okey stands in for any tile and false jokers play as the okey face', () => {
  // Wild y5 fills the gap in red 3-?-5; false joker is a yellow 5 in a yellow run 3-4-5.
  const rack = ['r3a', 'y5a', 'r5a', 'y3a', 'y4b', 'xa', 'b9a', 'b10a', 'b11a', 'k1a', 'k2a', 'k3a', 'k4a', 'k5a'];
  assert.equal(okeyMelds(rack, okey), true);
  // Without the wild the red run breaks.
  assert.equal(okeyMelds(rack.map((t) => (t === 'y5a' ? 'b13a' : t)), okey), false);
});

test('seven pairs finish too, with the okey pairing anything', () => {
  const pairs = ['r1a', 'r1b', 'b4a', 'b4b', 'k9a', 'k9b', 'y12a', 'y12b', 'r6a', 'r6b', 'xa', 'xb', 'b2a', 'y5a'];
  assert.equal(okeyPairs(pairs, okey), true);
  assert.equal(okeyPairs(pairs.map((t) => (t === 'y5a' ? 'k3a' : t)), okey), false);
});

function game(hands: string[][], pile: string[], extra: Partial<OkeyActivity> = {}): { activity: OkeyActivity; hidden: OkeyHidden } {
  return {
    activity: {
      kind: 'okey',
      channelId: 'c',
      startedBy: 'a',
      players: ['a', 'b', 'c', 'd'],
      score: [0, 0, 0, 0],
      round: 1,
      dealer: 0,
      turn: 1,
      phase: 'discard',
      indicator: 'y4a',
      discards: [[], [], [], []],
      pile: pile.length,
      hands: hands.map((h) => h.length),
      result: null,
      ...extra,
    },
    hidden: { pile, hands },
  };
}

test('turns: discard, then the next seat draws from the pile or takes that discard', () => {
  const hands = [okeyTiles().slice(2, 16), okeyTiles().slice(16, 31), okeyTiles().slice(31, 45), okeyTiles().slice(45, 59)];
  let { activity, hidden } = game(hands, ['b13a', 'b13b']);
  assert.equal(okeyMove(activity, hidden, { do: 'draw', from: 'pile' }), null);
  ({ activity, hidden } = okeyMove(activity, hidden, { do: 'discard', tile: hands[1]![0]! })!);
  assert.equal(activity.turn, 2);
  assert.equal(activity.phase, 'draw');
  ({ activity, hidden } = okeyMove(activity, hidden, { do: 'draw', from: 'discard' })!);
  assert.ok(hidden.hands[2]!.includes(hands[1]![0]!));
  assert.deepEqual(activity.discards[1], []);
  assert.equal(okeyMove(activity, hidden, { do: 'draw', from: 'pile' }), null);
});

test('finishing checks the rack, and finishing with the okey or pairs doubles the points', () => {
  const winning = ['r1a', 'r2a', 'r3a', 'b7a', 'y7a', 'k7a', 'r12a', 'r13a', 'r1b', 'k9a', 'k10a', 'k11a', 'k12a', 'r7a'];
  const stuck = game([[], [...winning, 'b13b'], [], []], ['b13a']);
  assert.equal(okeyMove(stuck.activity, stuck.hidden, { do: 'finish', tile: 'r7a' }), null);
  const { activity, hidden } = game([[], [...winning, 'y5a'], [], []], ['b13a']);
  const done = okeyMove(activity, hidden, { do: 'finish', tile: 'y5a' })!;
  assert.deepEqual(done.activity.result, { winner: 1, points: 4, pairs: false, okeyDiscard: true, tiles: winning });
  assert.deepEqual(done.activity.score, [0, 4, 0, 0]);
  assert.equal(okeyMove(done.activity, done.hidden, { do: 'discard', tile: 'r1a' }), null);
});
