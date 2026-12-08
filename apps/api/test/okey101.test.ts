import assert from 'node:assert/strict';
import { test } from 'node:test';
import { okey101Deal, okey101Extend, okey101Meld, okey101Move, okey101Points, okeyOf, type Okey101Activity, type Okey101Move, type OkeyHidden } from '@sisoda/shared';

// Indicator yellow 4: yellow 5s are the okeys and the false jokers 'xa'/'xb' play as yellow 5.
const okey = okeyOf('y4a');
const points = (tiles: string[]) => {
  const meld = okey101Meld(tiles, okey);
  return meld && okey101Points(meld, okey);
};

function game(hands: string[][], extra: Partial<Okey101Activity> = {}, pile = ['b2b', 'b3b', 'b4b']): { activity: Okey101Activity; hidden: OkeyHidden } {
  return {
    activity: {
      kind: 'okey101',
      channelId: 'c',
      startedBy: 'a',
      players: ['a', 'b', 'c', 'd'],
      dealer: 0,
      turn: 1,
      phase: 'play',
      indicator: 'y4a',
      discards: [[], [], [], []],
      pile: pile.length,
      hands: hands.map((h) => h.length),
      melds: [],
      opened: [null, null, null, null],
      openedWith: [0, 0, 0, 0],
      taken: null,
      laid: false,
      justOpened: false,
      penalties: [0, 0, 0, 0],
      result: null,
      rounds: 5,
      sheet: [],
      score: [0, 0, 0, 0],
      round: 1,
      ...extra,
    },
    hidden: { pile, hands },
  };
}

function play(state: { activity: Okey101Activity; hidden: OkeyHidden }, ...moves: Okey101Move[]) {
  let current = state;
  for (const move of moves) {
    const next = okey101Move(current.activity, current.hidden, move);
    assert.ok(next, `move ${JSON.stringify(move)} was refused`);
    current = next;
  }
  return current;
}

const filler = ['k1a', 'b5a', 'r3b', 'y9a', 'k12b', 'b7b', 'r1b', 'y12b', 'k4b', 'b13b', 'r6b', 'y2b'];

test('the deal gives 21 tiles a seat and 22 to the one after the dealer, who plays first', () => {
  const { state, hidden } = okey101Deal(2, Math.random);
  assert.deepEqual(hidden.hands.map((h) => h.length), [21, 21, 21, 22]);
  assert.equal(state.turn, 3);
  assert.equal(state.phase, 'play');
  assert.equal(hidden.pile.length, 106 - 1 - 85);
  assert.ok(!state.indicator.startsWith('x'));
});

test('sets and runs count their face values; 1 only starts a run', () => {
  assert.equal(points(['r10a', 'r11a', 'r12a', 'r13a']), 46);
  assert.equal(points(['k13a', 'r13a', 'b13a']), 39);
  assert.equal(points(['r1a', 'r2a', 'r3a']), 6);
  assert.equal(points(['r12a', 'r13a', 'r1a']), null);
  assert.equal(points(['r13a', 'r1a', 'r2a']), null);
  // Same color twice is no set.
  assert.equal(points(['r7a', 'r7b', 'b7a']), null);
  // Picked out of order, a run is put in order.
  assert.deepEqual(okey101Meld(['b9a', 'b7a', 'b8a'], okey), { kind: 'run', tiles: ['b7a', 'b8a', 'b9a'] });
});

test('an okey counts as the tile it stands for, and a false joker as the okey face', () => {
  // Gap filler: r5 okey r7 makes 5-6-7.
  assert.equal(points(['r5a', 'y5a', 'r7a']), 18);
  // As given, the okey after k8 k9 is the 10.
  assert.equal(points(['k8a', 'k9a', 'y5b']), 27);
  // Out of order, a spare okey goes on top where it is worth most: k8 k9 + okey = 8-9-10.
  assert.equal(points(['y5b', 'k9a', 'k8a']), 27);
  // ...unless the run already reaches 13.
  assert.equal(points(['y5b', 'k12a', 'k13a']), 36);
  assert.equal(points(['k7a', 'r7a', 'y5a']), 21);
  // False jokers are yellow 5s: y3 y4 xa is 3-4-5.
  assert.equal(points(['y3a', 'y4a', 'xa']), 12);
});

const opening = ['r10a', 'r11a', 'r12a', 'r13a', 'b9a', 'b10a', 'b11a'];

test('opening with sets and runs needs 101 points, counting the okey', () => {
  const short = game([[], [...opening, 'k7a', 'k8a', 'k9a', ...filler], [], []]);
  assert.equal(okey101Move(short.activity, short.hidden, { do: 'open', melds: [opening.slice(0, 4), opening.slice(4), ['k7a', 'k8a', 'k9a']] }), null);
  const enough = game([[], [...opening, 'k8a', 'k9a', 'y5b', ...filler], [], []]);
  const { activity, hidden } = play(enough, { do: 'open', melds: [opening.slice(0, 4), opening.slice(4), ['k8a', 'k9a', 'y5b']] });
  assert.deepEqual(activity.opened, [null, 'melds', null, null]);
  assert.equal(activity.openedWith[1], 103);
  assert.equal(activity.melds.length, 3);
  assert.equal(hidden.hands[1]!.length, filler.length);
  // Opening is once per hand.
  assert.equal(okey101Move(activity, hidden, { do: 'open', melds: [['k1a', 'b5a', 'r3b']] }), null);
});

test('five pairs open too, an okey pairing anything; four are not enough', () => {
  const pairs = ['r1a', 'r1b', 'b4a', 'b4b', 'k9a', 'k9b', 'y12a', 'y12b', 'r6a', 'y5a'];
  const run = ['b10a', 'b11a', 'b12a'];
  const state = game([[], [...pairs, ...run, ...filler], [], []]);
  const melds = [0, 2, 4, 6, 8].map((i) => pairs.slice(i, i + 2));
  assert.equal(okey101Move(state.activity, state.hidden, { do: 'open', melds: melds.slice(0, 4) }), null);
  assert.equal(okey101Move(state.activity, state.hidden, { do: 'open', melds: [['r1a', 'b4a'], ...melds.slice(1)] }), null);
  // Pairs and runs don't mix.
  assert.equal(okey101Move(state.activity, state.hidden, { do: 'open', melds: [...melds, run] }), null);
  const { activity, hidden } = play(state, { do: 'open', melds });
  assert.deepEqual(activity.opened, [null, 'pairs', null, null]);
  assert.equal(activity.openedWith[1], 5);
  // A pairs opener may lay more pairs later, never a set or run.
  assert.equal(okey101Move(activity, hidden, { do: 'meld', tiles: run }), null);
});

test('after opening, tiles go onto any set or run on the table, never onto pairs', () => {
  const table = [
    { owner: 0, kind: 'run' as const, tiles: ['k8b', 'k9b', 'k10b'] },
    { owner: 0, kind: 'set' as const, tiles: ['r7a', 'b7a', 'k7a'] },
    { owner: 2, kind: 'pair' as const, tiles: ['b2a', 'b2b'] },
  ];
  const hand = ['k11a', 'k7b', 'y7a', 'b2b', 'y3a', 'r9a'];
  const opened = game([[], hand, [], []], { melds: table, opened: ['melds', 'melds', 'pairs', null] });
  let { activity, hidden } = play(opened, { do: 'add', meld: 0, tile: 'k11a' }, { do: 'add', meld: 0, tile: 'k7b' }, { do: 'add', meld: 1, tile: 'y7a' });
  assert.deepEqual(activity.melds[0]!.tiles, ['k7b', 'k8b', 'k9b', 'k10b', 'k11a']);
  assert.deepEqual(activity.melds[1]!.tiles, ['r7a', 'b7a', 'k7a', 'y7a']);
  assert.equal(okey101Move(activity, hidden, { do: 'add', meld: 2, tile: 'b2b' }), null);
  assert.equal(okey101Move(activity, hidden, { do: 'add', meld: 0, tile: 'r9a' }), null);
  // Not before opening.
  const closed = game([[], hand, [], []], { melds: table, opened: ['melds', null, 'pairs', null] });
  assert.equal(okey101Move(closed.activity, closed.hidden, { do: 'add', meld: 0, tile: 'k11a' }), null);
  // The last tile stays in the rack for the discard.
  ({ activity, hidden } = game([[], ['k11a'], [], []], { melds: table, opened: ['melds', 'melds', 'pairs', null] }));
  assert.equal(okey101Move(activity, hidden, { do: 'add', meld: 0, tile: 'k11a' }), null);
  assert.equal(okey101Extend(table[0]!, 'y5a', okey)?.at(-1), 'y5a');
});

test('a taken discard must be used this turn, in the opening if not opened yet, or put back', () => {
  const hand = [...opening, 'k8a', 'k9a', ...filler.slice(0, 11)];
  const state = game([['xb'], hand, [], []], { phase: 'draw', discards: [['k10a'], [], [], []] });
  const took = play(state, { do: 'draw', from: 'discard' });
  assert.equal(took.activity.taken, 'k10a');
  assert.equal(okey101Move(took.activity, took.hidden, { do: 'discard', tile: 'k1a' }), null);
  assert.equal(okey101Move(took.activity, took.hidden, { do: 'open', melds: [opening.slice(0, 4), opening.slice(4)] }), null);
  const back = play(took, { do: 'return' });
  assert.deepEqual(back.activity.discards[0], ['k10a']);
  assert.equal(back.activity.phase, 'draw');
  const opened = play(took, { do: 'open', melds: [opening.slice(0, 4), opening.slice(4), ['k8a', 'k9a', 'k10a']] }, { do: 'discard', tile: 'k1a' });
  assert.equal(opened.activity.turn, 2);
  assert.equal(opened.activity.taken, null);
  assert.equal(opened.activity.penalties[1], 0);
});

test('discarding an okey or a tile that fits the table costs 101', () => {
  const table = [{ owner: 0, kind: 'run' as const, tiles: ['k8b', 'k9b', 'k10b'] }];
  const state = game([[], ['k11a', 'y5a', 'r2a', 'b9b'], [], []], { melds: table });
  assert.deepEqual(play(state, { do: 'discard', tile: 'k11a' }).activity.penalties, [0, 101, 0, 0]);
  assert.deepEqual(play(state, { do: 'discard', tile: 'y5a' }).activity.penalties, [0, 101, 0, 0]);
  assert.deepEqual(play(state, { do: 'discard', tile: 'r2a' }).activity.penalties, [0, 0, 0, 0]);
});

const winner = ['b2a', 'b3a', 'b4a', 'r9b'];
const table = [{ owner: 0, kind: 'run' as const, tiles: ['k8b', 'k9b', 'k10b'] }];

test('going out: -101 for the winner, rack values for openers, 202 for the rest, okeys in hand 101', () => {
  const state = game([['r13a', 'y5b'], winner, ['k3a', 'k4b'], ['b1a']], { melds: table, opened: ['melds', 'melds', 'pairs', null], penalties: [0, 0, 101, 0] });
  const { activity } = play(state, { do: 'meld', tiles: ['b2a', 'b3a', 'b4a'] }, { do: 'discard', tile: 'r9b' });
  assert.equal(activity.result?.winner, 1);
  // 13 + 101 for the okey; the pairs opener pays double, plus a penalty from before.
  assert.deepEqual(activity.result?.points, [114, -101, 101 + 14, 202]);
  assert.deepEqual(activity.score, [114, -101, 115, 202]);
  assert.equal(activity.sheet.length, 1);
  assert.equal(okey101Move(activity, state.hidden, { do: 'discard', tile: 'r13a' }), null);
});

test('going out with an okey or after a pairs opening doubles everything', () => {
  const okeyFinish = game([['r13a'], ['b2a', 'b3a', 'b4a', 'y5a'], ['k3a'], ['b1a']], { melds: table, opened: ['melds', 'melds', 'pairs', null] });
  const done = play(okeyFinish, { do: 'meld', tiles: ['b2a', 'b3a', 'b4a'] }, { do: 'discard', tile: 'y5a' });
  assert.deepEqual(done.activity.result?.points, [26, -202, 12, 404]);
  assert.equal(done.activity.result?.okeyDiscard, true);
  const pairsWin = game([['r13a'], ['b2a', 'b2b', 'r9b'], ['k3a'], ['b1a']], { melds: table, opened: ['melds', 'pairs', 'pairs', null] });
  const paired = play(pairsWin, { do: 'meld', tiles: ['b2a', 'b2b'] }, { do: 'discard', tile: 'r9b' });
  assert.deepEqual(paired.activity.result?.points, [26, -202, 12, 404]);
});

test('putting the whole rack down in one turn before anyone opened needs no 101 and pays 404', () => {
  const rack = ['r1a', 'r2a', 'r3a', 'b1a', 'b2a', 'b3a', 'k5a', 'r5a', 'b5a', 'y9a'];
  const state = game([['r13a'], rack, ['k3a'], ['b1b']]);
  const { activity } = play(state, { do: 'open', melds: [rack.slice(0, 3), rack.slice(3, 6), rack.slice(6, 9)] }, { do: 'discard', tile: 'y9a' });
  assert.equal(activity.result?.direct, true);
  assert.deepEqual(activity.result?.points, [404, -202, 404, 404]);
});

test('the hand ends without a winner when the pile runs out, okeys in hand still cost 101', () => {
  const state = game([['y5a', 'r2a'], ['r3a'], ['k3a'], ['b1b']], { phase: 'draw', opened: ['melds', null, null, null] }, []);
  const { activity } = play(state, { do: 'draw', from: 'pile' });
  assert.equal(activity.result?.reason, 'pile');
  assert.deepEqual(activity.result?.points, [101, 0, 0, 0]);
});
