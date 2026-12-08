import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tavlaApply, tavlaLegalSteps, tavlaMove, tavlaNewRound, type TavlaActivity, type TavlaBoard } from '@sisoda/shared';

function board(white: Record<number, number>, black: Record<number, number>, extra: Partial<TavlaBoard> = {}): TavlaBoard {
  const points = Array<number>(24).fill(0);
  for (const [p, n] of Object.entries(white)) points[Number(p)] = n;
  for (const [p, n] of Object.entries(black)) points[Number(p)] = -n;
  return { points, bar: [0, 0], off: [0, 0], ...extra };
}

const game = (b: TavlaBoard, extra: Partial<TavlaActivity> = {}): TavlaActivity => ({
  kind: 'tavla',
  channelId: 'c',
  startedBy: 'a',
  players: ['a', 'b'],
  score: [0, 0],
  round: 1,
  ...tavlaNewRound(1),
  board: b,
  ...extra,
});

const keys = (steps: { from: unknown; to: unknown; die: number }[]) => steps.map((s) => `${s.from}>${s.to}:${s.die}`).sort();

test('the opening position has fifteen checkers each and the right first moves', () => {
  const { board: start } = tavlaNewRound(1);
  assert.equal(start.points.filter((n) => n > 0).reduce((a, b) => a + b, 0), 15);
  assert.equal(start.points.filter((n) => n < 0).reduce((a, b) => a + b, 0), -15);
  // White on 23 can't land on 18 (black's five) with a 5.
  assert.ok(!keys(tavlaLegalSteps(start, 0, [5, 3])).includes('23>18:5'));
  assert.ok(keys(tavlaLegalSteps(start, 0, [5, 3])).includes('12>7:5'));
});

test('a checker on the bar must enter first, onto an open point of the opposite home', () => {
  const b = board({ 12: 2 }, { 18: 2, 20: 2 }, { bar: [1, 0] });
  // Die 6 enters on 18 (blocked), die 4 on 20 (blocked), die 3 on 21 (open).
  assert.deepEqual(keys(tavlaLegalSteps(b, 0, [6, 4])), []);
  assert.deepEqual(keys(tavlaLegalSteps(b, 0, [6, 3])), ['bar>21:3']);
});

test('hitting a lone checker sends it to the bar', () => {
  const b = tavlaApply(board({ 10: 1 }, { 7: 1 }), 0, { from: 10, to: 7, die: 3 });
  assert.equal(b.points[7], 1);
  assert.deepEqual(b.bar, [0, 1]);
});

test('bearing off needs all checkers home and an exact or higher die only from the highest point', () => {
  assert.deepEqual(keys(tavlaLegalSteps(board({ 3: 1, 8: 1 }, { 20: 1 }), 0, [4])), ['8>4:4']);
  const home = board({ 1: 2, 3: 1 }, { 20: 1 });
  // A 6 bears off from the highest point (3); a 2 bears off exactly from 1 or moves 3 to 1.
  assert.deepEqual(keys(tavlaLegalSteps(home, 0, [6])), ['3>off:6']);
  assert.deepEqual(keys(tavlaLegalSteps(home, 0, [2])), ['1>off:2', '3>1:2']);
  // Bearing off the last checker wins at once, so it needn't wait for the other die to be played first.
  assert.deepEqual(keys(tavlaLegalSteps(board({ 2: 1 }, { 20: 1 }, { off: [14, 0] }), 0, [3, 1])), ['2>1:1', '2>off:3']);
  // Black bears off toward 23.
  assert.deepEqual(keys(tavlaLegalSteps(board({ 5: 1 }, { 22: 1 }), 1, [2])), ['22>off:2']);
});

test('both dice must be played when possible, otherwise the larger one', () => {
  // 10>4 is blocked, but 10>9 then 9>3 plays both dice, so the 1 must go first.
  assert.deepEqual(keys(tavlaLegalSteps(board({ 10: 1 }, { 4: 2 }), 0, [6, 1])), ['10>9:1']);
  // Neither order plays both (7 is blocked), so only the larger die may be played.
  assert.deepEqual(keys(tavlaLegalSteps(board({ 10: 1 }, { 7: 2 }), 0, [2, 1])), ['10>8:2']);
});

test('doubles give four moves and the turn passes after the last one', () => {
  let a = game(board({ 20: 2 }, { 0: 1 }));
  const dice = [4, 4];
  a = tavlaMove(a, { do: 'roll' }, () => dice.shift()!)!;
  assert.deepEqual(a.left, [4, 4, 4, 4]);
  for (const [from, to] of [
    [20, 16],
    [16, 12],
    [20, 16],
  ]) {
    a = tavlaMove(a, { do: 'step', from: from!, to: to!, die: 4 })!;
    assert.equal(a.turn, 0);
  }
  a = tavlaMove(a, { do: 'step', from: 16, to: 12, die: 4 })!;
  assert.equal(a.turn, 1);
  assert.equal(a.dice, null);
  assert.equal(a.moved.length, 4);
});

test('a roll with no legal move passes the turn, and the last checker off wins a mars', () => {
  const blocked = game(board({ 12: 1 }, { 18: 2, 19: 2, 20: 2, 21: 2, 22: 2, 23: 2 }, { bar: [1, 0] }));
  const passed = tavlaMove(blocked, { do: 'roll' }, () => 3)!;
  assert.equal(passed.turn, 1);
  assert.deepEqual(passed.passed, { seat: 0, dice: [3, 3] });

  let a = game(board({ 0: 1 }, { 12: 15 }, { off: [14, 0] }));
  a = tavlaMove(a, { do: 'roll' }, () => 2)!;
  a = tavlaMove(a, { do: 'step', from: 0, to: 'off', die: 2 })!;
  assert.equal(a.winner, 0);
  assert.equal(a.points, 2);
  assert.deepEqual(a.score, [2, 0]);
  assert.equal(tavlaMove(a, { do: 'roll' }, () => 1), null);
});
