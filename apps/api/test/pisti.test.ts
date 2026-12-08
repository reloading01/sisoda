import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pistiDeal, pistiPlay, pistiTally, type PistiActivity, type PistiHidden } from '@sisoda/shared';

function game(hidden: PistiHidden, extra: Partial<PistiActivity> = {}): { activity: PistiActivity; hidden: PistiHidden } {
  const { state } = pistiDeal(1, Math.random);
  return {
    activity: {
      kind: 'pisti',
      channelId: 'c',
      startedBy: 'a',
      players: ['a', 'b'],
      score: [0, 0],
      round: 1,
      ...state,
      turn: 0,
      pile: hidden.pile.slice(-1),
      faceDown: Math.max(0, hidden.pile.length - 1),
      deck: hidden.deck.length,
      hands: [hidden.hands[0].length, hidden.hands[1].length],
      ...extra,
    },
    hidden,
  };
}

test('the deal gives four cards each and four to the table, one face up, and the other player leads', () => {
  const { state, hidden } = pistiDeal(1, Math.random);
  assert.equal(hidden.hands[0].length, 4);
  assert.equal(hidden.hands[1].length, 4);
  assert.equal(hidden.pile.length, 4);
  assert.equal(hidden.deck.length, 40);
  assert.deepEqual(state.pile, hidden.pile.slice(-1));
  assert.equal(state.faceDown, 3);
  assert.equal(state.turn, 0);
  assert.equal(pistiDeal(2, Math.random).state.turn, 1);
  assert.equal(new Set([...hidden.deck, ...hidden.pile, ...hidden.hands.flat()]).size, 52);
});

test('a matching rank or a jack takes the table; matching a lone card is a pişti, two jacks double', () => {
  let { activity, hidden } = game({ deck: ['S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9'], hands: [['H7', 'C9'], ['D7', 'HJ']], pile: ['C5'], taken: [[], []], lastTaker: null });
  // H7 on C5: no take.
  ({ activity, hidden } = pistiPlay(activity, hidden, 'H7')!);
  assert.deepEqual(activity.pile, ['C5', 'H7']);
  // D7 matches the top but two cards lie there: a plain take.
  ({ activity, hidden } = pistiPlay(activity, hidden, 'D7')!);
  assert.deepEqual(activity.lastTake, { seat: 1, cards: 3, pisti: 0 });
  assert.deepEqual(activity.pile, []);
  // C9 on the empty table, then a jack takes it: no pişti for a jack on another rank.
  ({ activity, hidden } = pistiPlay(activity, hidden, 'C9')!);
  ({ activity, hidden } = pistiPlay(activity, hidden, 'HJ')!);
  assert.deepEqual(activity.lastTake, { seat: 1, cards: 2, pisti: 0 });
  // Both hands empty: four more each.
  assert.deepEqual(hidden.hands, [['S2', 'S3', 'S4', 'S5'], ['S6', 'S7', 'S8', 'S9']]);
  assert.equal(activity.deck, 0);

  const lone = game({ deck: [], hands: [['DK', 'CJ'], ['SJ', 'H2']], pile: ['HK'], taken: [[], []], lastTaker: null });
  let next = pistiPlay(lone.activity, lone.hidden, 'DK')!;
  assert.deepEqual(next.activity.lastTake, { seat: 0, cards: 2, pisti: 10 });
  next = pistiPlay(next.activity, next.hidden, 'SJ')!;
  next = pistiPlay(next.activity, next.hidden, 'CJ')!;
  assert.deepEqual(next.activity.lastTake, { seat: 0, cards: 2, pisti: 20 });
  assert.deepEqual(next.activity.pisti, [30, 0]);
});

test('only the seat on turn plays, and only cards in its hand', () => {
  const { activity, hidden } = game({ deck: [], hands: [['H7'], ['D7']], pile: ['C5'], taken: [[], []], lastTaker: null });
  assert.equal(pistiPlay(activity, hidden, 'D7'), null);
  assert.equal(pistiPlay(activity, hidden, 'S7'), null);
});

test('the last taker gets what is left, and the hand is scored', () => {
  // Seat 0 takes with the ten of diamonds, seat 1 leaves the two of clubs on the table at the end.
  let { activity, hidden } = game({ deck: [], hands: [['D10'], ['C2']], pile: ['H10'], taken: [['SA', 'HA', 'S3'], []], lastTaker: 0 });
  ({ activity, hidden } = pistiPlay(activity, hidden, 'D10')!);
  ({ activity, hidden } = pistiPlay(activity, hidden, 'C2')!);
  assert.deepEqual(hidden.taken[0].sort(), ['C2', 'D10', 'H10', 'HA', 'S3', 'SA'].sort());
  assert.deepEqual(activity.pile, []);
  assert.equal(activity.winner, 0);
  // Pişti 10, aces 2, ♦10 3, ♣2 2, most cards 3.
  assert.deepEqual(activity.result![0], { cards: 6, pisti: 10, special: 7, most: 3, total: 20 });
  assert.deepEqual(activity.result![1], { cards: 0, pisti: 0, special: 0, most: 0, total: 0 });
  assert.deepEqual(activity.score, [20, 0]);
  assert.equal(pistiPlay(activity, hidden, 'C2'), null);
});

test('equal card counts give nobody the three points', () => {
  const [a, b] = pistiTally([['S3', 'S4'], ['H3', 'HJ']], [0, 0]);
  assert.equal(a.most, 0);
  assert.equal(b.most, 0);
  assert.equal(b.total, 1);
});
