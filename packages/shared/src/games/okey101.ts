import type { Okey101Activity, Okey101Meld } from '../voice.js';
import { faceIn, isWild, okeyOf, okeyShuffle, OKEY_SEATS, type OkeyFace, type OkeyHidden } from './okey.js';

// 101 Okey, after pagat.com/rummy/okey101.html: the okey tile set with 21 tiles a seat (22 for the
// one who starts), runs never wrap past 13, and an opening needs 101 points or five pairs.
export const OKEY101_OPEN_POINTS = 101;
export const OKEY101_OPEN_PAIRS = 5;
const PENALTY = 101;

// A run in the given order, low to high: one color, consecutive, 1 only at the bottom.
function orderedRun(tiles: string[], okey: OkeyFace): number[] | null {
  if (tiles.length < 3 || tiles.length > 13) return null;
  let start: number | null = null;
  let color: string | null = null;
  for (const [i, tile] of tiles.entries()) {
    if (isWild(tile, okey)) continue;
    const face = faceIn(tile, okey);
    if (color !== null && face.color !== color) return null;
    color = face.color;
    if (start === null) start = face.number - i;
    else if (face.number !== start + i) return null;
  }
  if (start === null || start < 1 || start + tiles.length - 1 > 13) return null;
  return tiles.map((_, i) => start + i);
}

// Tiles picked in any order as a run: as given, reversed, or sorted with wilds filling the gaps
// and then extending it upwards, which is worth the most.
function asRun(tiles: string[], okey: OkeyFace): string[] | null {
  for (const order of [tiles, [...tiles].reverse()]) if (orderedRun(order, okey)) return order;
  const wilds = tiles.filter((t) => isWild(t, okey));
  const real = tiles.filter((t) => !isWild(t, okey)).sort((a, b) => faceIn(a, okey).number - faceIn(b, okey).number);
  const faces = real.map((t) => faceIn(t, okey));
  if (faces.length === 0 || faces.some((f, i) => f.color !== faces[0]!.color || (i > 0 && f.number === faces[i - 1]!.number))) return null;
  const low = faces[0]!.number;
  const high = faces.at(-1)!.number;
  const spare = wilds.length - (high - low + 1 - real.length);
  if (spare < 0) return null;
  const up = Math.min(spare, 13 - high);
  const order: string[] = [];
  for (let n = low - (spare - up); n <= high + up; n++) {
    const at = faces.findIndex((f) => f.number === n);
    order.push(at === -1 ? wilds.pop()! : real[at]!);
  }
  return orderedRun(order, okey) ? order : null;
}

// Three or four of one number in different colors.
function isSet(tiles: string[], okey: OkeyFace) {
  if (tiles.length < 3 || tiles.length > 4) return false;
  const real = tiles.filter((t) => !isWild(t, okey)).map((t) => faceIn(t, okey));
  return real.every((f) => f.number === real[0]!.number) && new Set(real.map((f) => f.color)).size === real.length;
}

function isPair(tiles: string[], okey: OkeyFace) {
  if (tiles.length !== 2) return false;
  const [a, b] = tiles.map((t) => (isWild(t, okey) ? null : faceIn(t, okey)));
  return !a || !b || (a.color === b.color && a.number === b.number);
}

// What these tiles make: a pair, a run (as given, else rearranged), or a set.
export function okey101Meld(tiles: string[], okey: OkeyFace): Omit<Okey101Meld, 'owner'> | null {
  if (tiles.length === 2) return isPair(tiles, okey) ? { kind: 'pair', tiles } : null;
  if (orderedRun(tiles, okey)) return { kind: 'run', tiles };
  if (isSet(tiles, okey)) return { kind: 'set', tiles };
  const run = asRun(tiles, okey);
  return run ? { kind: 'run', tiles: run } : null;
}

// Points of a set or run: the numbers its tiles play as, an okey counting as the tile it stands for.
export function okey101Points(meld: Omit<Okey101Meld, 'owner'>, okey: OkeyFace) {
  if (meld.kind === 'run') return orderedRun(meld.tiles, okey)!.reduce((sum, n) => sum + n, 0);
  if (meld.kind === 'set') {
    const real = meld.tiles.find((t) => !isWild(t, okey));
    return real ? faceIn(real, okey).number * meld.tiles.length : 0;
  }
  return 0;
}

// The meld with `tile` added at either end, or null when it doesn't fit; pairs never grow.
export function okey101Extend(meld: Okey101Meld, tile: string, okey: OkeyFace): string[] | null {
  if (meld.kind === 'set') return isSet([...meld.tiles, tile], okey) ? [...meld.tiles, tile] : null;
  if (meld.kind === 'run') {
    for (const tiles of [[...meld.tiles, tile], [tile, ...meld.tiles]]) if (orderedRun(tiles, okey)) return tiles;
  }
  return null;
}

// What a rack left at the end counts: face values, and 101 for each okey still in it.
export const okey101HandValue = (tiles: string[], okey: OkeyFace) => tiles.reduce((sum, t) => sum + (isWild(t, okey) ? PENALTY : faceIn(t, okey).number), 0);

type RoundState = Pick<
  Okey101Activity,
  'dealer' | 'turn' | 'phase' | 'indicator' | 'discards' | 'pile' | 'hands' | 'melds' | 'opened' | 'openedWith' | 'taken' | 'laid' | 'justOpened' | 'penalties' | 'result'
>;

// The seat after the dealer starts with 22 tiles and plays without drawing.
export function okey101Deal(dealer: number, random: () => number): { state: RoundState; hidden: OkeyHidden } {
  const { indicator, pile, hands } = okeyShuffle(dealer, 21, random);
  const seats = [...Array(OKEY_SEATS).keys()];
  return {
    state: {
      dealer,
      turn: (dealer + 1) % OKEY_SEATS,
      phase: 'play',
      indicator,
      discards: seats.map(() => []),
      pile: pile.length,
      hands: hands.map((h) => h.length),
      melds: [],
      opened: seats.map(() => null),
      openedWith: seats.map(() => 0),
      taken: null,
      laid: false,
      justOpened: false,
      penalties: seats.map(() => 0),
      result: null,
    },
    hidden: { pile, hands },
  };
}

// Each seat's points for a finished hand. A finish doubles for an okey discard and for a pairs
// opener winning; a hand put down whole in one turn before anyone opened is worth 202 (404).
function handPoints(activity: Okey101Activity, hands: string[][], winner: number | null, okeyDiscard: boolean, direct: boolean) {
  const okey = okeyOf(activity.indicator);
  return hands.map((hand, seat) => {
    const penalty = activity.penalties[seat]!;
    if (winner === null) return penalty + PENALTY * hand.filter((t) => isWild(t, okey)).length;
    const okeyFactor = okeyDiscard ? 2 : 1;
    if (direct) return penalty + (seat === winner ? -202 : 404) * okeyFactor;
    const factor = okeyFactor * (activity.opened[winner] === 'pairs' ? 2 : 1);
    if (seat === winner) return penalty - PENALTY * factor;
    const opened = activity.opened[seat];
    if (!opened) return penalty + (factor > 1 ? 404 : 202);
    return penalty + okey101HandValue(hand, okey) * factor * (opened === 'pairs' ? 2 : 1);
  });
}

function endHand(activity: Okey101Activity, hands: string[][], end: Pick<NonNullable<Okey101Activity['result']>, 'winner' | 'reason' | 'okeyDiscard' | 'direct'>): Okey101Activity {
  const points = handPoints(activity, hands, end.winner, end.okeyDiscard, end.direct);
  return {
    ...activity,
    hands: hands.map((h) => h.length),
    taken: null,
    result: { ...end, points, left: hands },
    sheet: [...activity.sheet, points],
    score: activity.score.map((total, seat) => total + points[seat]!),
  };
}

export type Okey101Move =
  | { do: 'draw'; from: 'pile' | 'discard' }
  | { do: 'return' }
  | { do: 'open'; melds: string[][] }
  | { do: 'meld'; tiles: string[] }
  | { do: 'add'; meld: number; tile: string }
  | { do: 'discard'; tile: string };

type Step = { activity: Okey101Activity; hidden: OkeyHidden };

// The state after the seat on turn plays `move`, or null when it isn't allowed.
export function okey101Move(activity: Okey101Activity, hidden: OkeyHidden, move: Okey101Move): Step | null {
  if (activity.result) return null;
  const seat = activity.turn;
  const okey = okeyOf(activity.indicator);
  const hand = hidden.hands[seat]!;
  const hands = hidden.hands.map((h) => [...h]);
  const discards = activity.discards.map((d) => [...d]);
  const previous = (seat + OKEY_SEATS - 1) % OKEY_SEATS;
  const opened = activity.opened[seat];

  // Takes tiles out of the rack; at least one must stay there for the discard.
  const takeOut = (tiles: string[]) => {
    if (new Set(tiles).size !== tiles.length || !tiles.every((t) => hand.includes(t)) || hand.length - tiles.length < 1) return null;
    hands[seat] = hand.filter((t) => !tiles.includes(t));
    return hands[seat]!;
  };
  const laid = (patch: Partial<Okey101Activity>, used: string[]): Step => ({
    activity: {
      ...activity,
      hands: hands.map((h) => h.length),
      taken: activity.taken && used.includes(activity.taken) ? null : activity.taken,
      laid: true,
      ...patch,
    },
    hidden: { ...hidden, hands },
  });

  switch (move.do) {
    case 'draw': {
      if (activity.phase !== 'draw') return null;
      if (move.from === 'pile') {
        // With the pile empty, declining the discard ends the hand.
        if (hidden.pile.length === 0) return { activity: endHand(activity, hands, { winner: null, reason: 'pile', okeyDiscard: false, direct: false }), hidden };
        const [tile, ...pile] = hidden.pile;
        hands[seat]!.push(tile!);
        return { activity: { ...activity, phase: 'play', pile: pile.length, hands: hands.map((h) => h.length) }, hidden: { pile, hands } };
      }
      const tile = discards[previous]!.pop();
      if (!tile) return null;
      hands[seat]!.push(tile);
      return { activity: { ...activity, phase: 'play', discards, taken: tile, hands: hands.map((h) => h.length) }, hidden: { ...hidden, hands } };
    }
    case 'return': {
      if (!activity.taken || activity.laid) return null;
      hands[seat] = hand.filter((t) => t !== activity.taken);
      discards[previous]!.push(activity.taken);
      return { activity: { ...activity, phase: 'draw', discards, taken: null, hands: hands.map((h) => h.length) }, hidden: { ...hidden, hands } };
    }
    case 'open': {
      if (activity.phase !== 'play' || opened) return null;
      const tiles = move.melds.flat();
      // A taken discard may only be kept by opening with it.
      if (activity.taken && !tiles.includes(activity.taken)) return null;
      if (!takeOut(tiles)) return null;
      const read = move.melds.map((m) => okey101Meld(m, okey));
      if (read.some((m) => !m)) return null;
      const melds = read as Omit<Okey101Meld, 'owner'>[];
      const pairs = melds.every((m) => m.kind === 'pair');
      if (!pairs && melds.some((m) => m.kind === 'pair')) return null;
      const points = pairs ? 0 : melds.reduce((sum, m) => sum + okey101Points(m, okey), 0);
      // Laying the whole rack down at once needs no minimum.
      const whole = hands[seat]!.length === 1;
      if (pairs ? melds.length < OKEY101_OPEN_PAIRS : points < OKEY101_OPEN_POINTS && !whole) return null;
      const openedNow = activity.opened.map((o, i) => (i === seat ? (pairs ? 'pairs' : 'melds') : o));
      const next = laid(
        {
          melds: [...activity.melds, ...melds.map((m) => ({ ...m, owner: seat }))],
          opened: openedNow,
          openedWith: activity.openedWith.map((n, i) => (i === seat ? (pairs ? melds.length : points) : n)),
          justOpened: true,
        },
        tiles,
      );
      // Nobody can go out when all four hold only pairs: the hand is void.
      if (openedNow.every((o) => o === 'pairs')) {
        return { activity: endHand(next.activity, hands, { winner: null, reason: 'allPairs', okeyDiscard: false, direct: false }), hidden: next.hidden };
      }
      return next;
    }
    case 'meld': {
      if (activity.phase !== 'play' || !opened) return null;
      const meld = okey101Meld(move.tiles, okey);
      if (!meld || (opened === 'pairs') !== (meld.kind === 'pair') || !takeOut(move.tiles)) return null;
      return laid({ melds: [...activity.melds, { ...meld, owner: seat }] }, move.tiles);
    }
    case 'add': {
      if (activity.phase !== 'play' || !opened) return null;
      const target = activity.melds[move.meld];
      const tiles = target && okey101Extend(target, move.tile, okey);
      if (!tiles || !takeOut([move.tile])) return null;
      return laid({ melds: activity.melds.map((m, i) => (i === move.meld ? { ...m, tiles } : m)) }, [move.tile]);
    }
    case 'discard': {
      if (activity.phase !== 'play' || activity.taken || !hand.includes(move.tile)) return null;
      hands[seat] = hand.filter((t) => t !== move.tile);
      discards[seat]!.push(move.tile);
      const wild = isWild(move.tile, okey);
      if (hands[seat]!.length === 0) {
        const direct = activity.justOpened && activity.opened.every((o, i) => i === seat || o === null);
        return { activity: endHand({ ...activity, discards }, hands, { winner: seat, reason: 'finish', okeyDiscard: wild, direct }), hidden: { ...hidden, hands } };
      }
      const fits = wild || activity.melds.some((m) => okey101Extend(m, move.tile, okey));
      return {
        activity: {
          ...activity,
          turn: (seat + 1) % OKEY_SEATS,
          phase: 'draw',
          discards,
          hands: hands.map((h) => h.length),
          laid: false,
          justOpened: false,
          penalties: fits ? activity.penalties.map((p, i) => (i === seat ? p + PENALTY : p)) : activity.penalties,
        },
        hidden: { ...hidden, hands },
      };
    }
  }
}
