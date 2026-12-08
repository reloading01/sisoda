import type { TavlaActivity } from '../voice.js';

// Tavla (backgammon) rules. Points are 0..23; seat 0 (white) owns positive counts and moves
// toward 0, seat 1 (black) owns negative counts and moves toward 23.
export interface TavlaBoard {
  points: number[];
  bar: [number, number];
  off: [number, number];
}

export type TavlaFrom = number | 'bar';
export type TavlaTo = number | 'off';
export interface TavlaStep {
  from: TavlaFrom;
  to: TavlaTo;
  die: number;
}

export const TAVLA_CHECKERS = 15;

export function tavlaStartBoard(): TavlaBoard {
  const points = Array<number>(24).fill(0);
  for (const [point, count] of [
    [23, 2],
    [12, 5],
    [7, 3],
    [5, 5],
  ] as const) {
    points[point] = count;
    points[23 - point] = -count;
  }
  return { points, bar: [0, 0], off: [0, 0] };
}

// The seat's own view of a point: it always moves from 23 toward 0, home is 0..5.
const real = (seat: 0 | 1, p: number) => (seat === 0 ? p : 23 - p);
const mine = (board: TavlaBoard, seat: 0 | 1, point: number) => Math.max(0, seat === 0 ? board.points[point]! : -board.points[point]!);
const theirs = (board: TavlaBoard, seat: 0 | 1, point: number) => mine(board, seat === 0 ? 1 : 0, point);

function singleSteps(board: TavlaBoard, seat: 0 | 1, die: number): TavlaStep[] {
  if (board.bar[seat] > 0) {
    const to = real(seat, 24 - die);
    return theirs(board, seat, to) <= 1 ? [{ from: 'bar', to, die }] : [];
  }
  let highest = -1;
  for (let p = 23; p >= 0 && highest === -1; p--) if (mine(board, seat, real(seat, p)) > 0) highest = p;
  const allHome = highest <= 5;
  const steps: TavlaStep[] = [];
  for (let p = 0; p <= highest; p++) {
    const from = real(seat, p);
    if (mine(board, seat, from) === 0) continue;
    const target = p - die;
    if (target >= 0) {
      const to = real(seat, target);
      if (theirs(board, seat, to) <= 1) steps.push({ from, to, die });
    } else if (allHome && (target === -1 || p === highest)) {
      steps.push({ from, to: 'off', die });
    }
  }
  return steps;
}

export function tavlaApply(board: TavlaBoard, seat: 0 | 1, step: TavlaStep): TavlaBoard {
  const sign = seat === 0 ? 1 : -1;
  const points = [...board.points];
  const bar: [number, number] = [...board.bar];
  const off: [number, number] = [...board.off];
  if (step.from === 'bar') bar[seat]--;
  else points[step.from]! -= sign;
  if (step.to === 'off') off[seat]++;
  else {
    if (points[step.to] === -sign) {
      points[step.to] = 0;
      bar[seat === 0 ? 1 : 0]++;
    }
    points[step.to]! += sign;
  }
  return { points, bar, off };
}

const without = (dice: number[], die: number) => {
  const rest = [...dice];
  rest.splice(rest.indexOf(die), 1);
  return rest;
};

// How many of the dice can still be played in the best order from here; bearing off the last
// checker ends the game, which counts as using them all.
function mostPlayable(board: TavlaBoard, seat: 0 | 1, dice: number[]): number {
  if (board.off[seat] === TAVLA_CHECKERS) return dice.length;
  if (dice.length === 0) return 0;
  let best = 0;
  for (const die of new Set(dice)) {
    for (const step of singleSteps(board, seat, die)) {
      best = Math.max(best, 1 + mostPlayable(tavlaApply(board, seat, step), seat, without(dice, die)));
      if (best === dice.length) return best;
    }
  }
  return best;
}

// The steps that may be played now: each must start a sequence that uses as many dice as possible,
// and when only one of two different dice can be played it must be the larger.
export function tavlaLegalSteps(board: TavlaBoard, seat: 0 | 1, dice: number[]): TavlaStep[] {
  const scored = [...new Set(dice)].flatMap((die) =>
    singleSteps(board, seat, die).map((step) => ({ step, total: 1 + mostPlayable(tavlaApply(board, seat, step), seat, without(dice, die)) })),
  );
  const best = Math.max(0, ...scored.map((s) => s.total));
  let legal = scored.filter((s) => s.total === best).map((s) => s.step);
  if (best === 1 && dice.length === 2 && dice[0] !== dice[1]) {
    const larger = Math.max(...dice);
    if (legal.some((s) => s.die === larger)) legal = legal.filter((s) => s.die === larger);
  }
  return legal;
}

export const tavlaDiceOf = (a: number, b: number) => (a === b ? [a, a, a, a] : [a, b]);

// A gammon (mars): the loser bore off nothing, worth two points.
export const tavlaWinPoints = (board: TavlaBoard, winner: 0 | 1) => (board.off[winner === 0 ? 1 : 0] === 0 ? 2 : 1);

export type TavlaMove = { do: 'roll' } | { do: 'step'; from: TavlaFrom; to: TavlaTo; die: number };

export function tavlaNewRound(round: number): Pick<TavlaActivity, 'board' | 'turn' | 'dice' | 'left' | 'moved' | 'passed' | 'winner' | 'points'> {
  return { board: tavlaStartBoard(), turn: round % 2 === 1 ? 0 : 1, dice: null, left: [], moved: [], passed: null, winner: null, points: 0 };
}

const nextTurn = (activity: TavlaActivity): TavlaActivity => ({ ...activity, turn: activity.turn === 0 ? 1 : 0, dice: null, left: [] });

// The state after the seat on turn plays `move`, or null when it isn't allowed; rollDie returns 1..6.
export function tavlaMove(activity: TavlaActivity, move: TavlaMove, rollDie: () => number): TavlaActivity | null {
  if (activity.winner !== null) return null;
  const seat = activity.turn;
  if (move.do === 'roll') {
    if (activity.dice) return null;
    const dice: [number, number] = [rollDie(), rollDie()];
    const left = tavlaDiceOf(...dice);
    const rolled = { ...activity, dice, left, moved: [], passed: null };
    return tavlaLegalSteps(activity.board, seat, left).length > 0 ? rolled : { ...nextTurn(rolled), passed: { seat, dice } };
  }
  if (!activity.dice) return null;
  const step = tavlaLegalSteps(activity.board, seat, activity.left).find((s) => s.from === move.from && s.to === move.to && s.die === move.die);
  if (!step) return null;
  const board = tavlaApply(activity.board, seat, step);
  const left = without(activity.left, step.die);
  const played = { ...activity, board, left, moved: [...activity.moved, step] };
  if (board.off[seat] === TAVLA_CHECKERS) {
    const points = tavlaWinPoints(board, seat);
    const score: [number, number] = [...activity.score];
    score[seat] += points;
    return { ...played, left: [], winner: seat, points, score };
  }
  return left.length > 0 && tavlaLegalSteps(board, seat, left).length > 0 ? played : nextTurn(played);
}
