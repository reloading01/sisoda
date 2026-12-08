import type { OkeyActivity } from '../voice.js';
import { shuffled } from './cards.js';

// Okey tiles: color ('r' red, 'y' yellow, 'b' blue, 'k' black), number 1..13 and copy 'a' or 'b',
// as in 'r13a'; the two false jokers are 'xa' and 'xb'.
export type OkeyColor = 'r' | 'y' | 'b' | 'k';
export const OKEY_COLORS: OkeyColor[] = ['r', 'y', 'b', 'k'];
export const OKEY_SEATS = 4;

export interface OkeyFace {
  color: OkeyColor;
  number: number;
}

export const okeyFace = (tile: string): OkeyFace | null => (tile.startsWith('x') ? null : { color: tile.charAt(0) as OkeyColor, number: Number(tile.slice(1, -1)) });

export function okeyTiles() {
  const tiles = ['xa', 'xb'];
  for (const color of OKEY_COLORS) for (let n = 1; n <= 13; n++) for (const copy of ['a', 'b']) tiles.push(`${color}${n}${copy}`);
  return tiles;
}

// The okey is the tile one above the indicator in its color, 13 wrapping to 1.
export const okeyOf = (indicator: string): OkeyFace => {
  const face = okeyFace(indicator)!;
  return { color: face.color, number: face.number === 13 ? 1 : face.number + 1 };
};

const sameFace = (a: OkeyFace | null, b: OkeyFace) => a !== null && a.color === b.color && a.number === b.number;
// Real okey tiles are wild; false jokers stand for the okey's face.
export const isWild = (tile: string, okey: OkeyFace) => sameFace(okeyFace(tile), okey);
export const faceIn = (tile: string, okey: OkeyFace) => (tile.startsWith('x') ? okey : okeyFace(tile)!);

// Whether these faces plus `wilds` wild tiles split completely into sets (one number in 3 or 4
// different colors) and runs (3+ in a row of one color; 12-13-1 counts, 13-1-2 does not).
function melds(faces: OkeyFace[], wilds: number): boolean {
  if (faces.length === 0) return wilds === 0;
  const [first, ...rest] = faces;
  const { color, number } = first!;
  // Sets: one tile per other color, topped up with wilds.
  const others = OKEY_COLORS.filter((c) => c !== color).map((c) => rest.findIndex((f) => f.color === c && f.number === number));
  for (let mask = 0; mask < 8; mask++) {
    const picked = others.filter((at, i) => mask & (1 << i) && at !== -1);
    if (others.some((at, i) => mask & (1 << i) && at === -1)) continue;
    for (let w = 0; w <= wilds; w++) {
      const size = 1 + picked.length + w;
      if (size < 3 || size > 4) continue;
      if (melds(rest.filter((_, i) => !picked.includes(i)), wilds - w)) return true;
    }
  }
  // Runs through this tile; 14 stands for a 1 after 13.
  for (const position of number === 1 ? [1, 14] : [number]) {
    for (let start = Math.max(1, position - 12); start <= position; start++) {
      for (let end = Math.max(position, start + 2); end <= Math.min(14, start + 12); end++) {
        if (tryRun(rest, wilds, color, start, end, position)) return true;
      }
    }
  }
  return false;
}

function tryRun(rest: OkeyFace[], wilds: number, color: OkeyColor, start: number, end: number, skip: number): boolean {
  const fill = (value: number, pool: OkeyFace[], left: number): boolean => {
    if (value > end) return melds(pool, left);
    if (value === skip) return fill(value + 1, pool, left);
    const wanted = value === 14 ? 1 : value;
    const at = pool.findIndex((f) => f.color === color && f.number === wanted);
    if (at !== -1 && fill(value + 1, pool.filter((_, i) => i !== at), left)) return true;
    return left > 0 && fill(value + 1, pool, left - 1);
  };
  return fill(start, rest, wilds);
}

const byFace = (a: OkeyFace, b: OkeyFace) => (a.color === b.color ? a.number - b.number : a.color.localeCompare(b.color));

export function okeyMelds(tiles: string[], okey: OkeyFace) {
  const wilds = tiles.filter((t) => isWild(t, okey)).length;
  return melds(tiles.filter((t) => !isWild(t, okey)).map((t) => faceIn(t, okey)).sort(byFace), wilds);
}

// Seven pairs of the same face; wilds pair with anything.
export function okeyPairs(tiles: string[], okey: OkeyFace) {
  const counts = new Map<string, number>();
  let wilds = 0;
  for (const tile of tiles) {
    if (isWild(tile, okey)) wilds++;
    else {
      const face = faceIn(tile, okey);
      const key = `${face.color}${face.number}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const singles = [...counts.values()].reduce((sum, n) => sum + (n % 2), 0);
  return tiles.length === 14 && wilds >= singles && (wilds - singles) % 2 === 0;
}

// What only the API knows: the face-down pile and each seat's tiles.
export interface OkeyHidden {
  pile: string[];
  hands: string[][];
}

type RoundState = Pick<OkeyActivity, 'dealer' | 'turn' | 'phase' | 'indicator' | 'discards' | 'pile' | 'hands' | 'result'>;

// Shuffles the set, turns up an indicator that is never a false joker, and deals each seat its
// tiles; the seat after the dealer gets one more and discards first.
export function okeyShuffle(dealer: number, size: number, random: () => number): OkeyHidden & { indicator: string } {
  let pile = shuffled(okeyTiles(), random);
  const at = pile.findIndex((t) => !t.startsWith('x'));
  const indicator = pile[at]!;
  pile = pile.filter((_, i) => i !== at);
  const first = (dealer + 1) % OKEY_SEATS;
  const hands = [...Array(OKEY_SEATS).keys()].map((seat) => pile.splice(0, seat === first ? size + 1 : size));
  return { indicator, pile, hands };
}

export function okeyDeal(round: number, random: () => number): { state: RoundState; hidden: OkeyHidden } {
  const dealer = (round - 1) % OKEY_SEATS;
  const first = (dealer + 1) % OKEY_SEATS;
  const { indicator, pile, hands } = okeyShuffle(dealer, 14, random);
  return {
    state: { dealer, turn: first, phase: 'discard', indicator, discards: [[], [], [], []], pile: pile.length, hands: hands.map((h) => h.length), result: null },
    hidden: { pile, hands },
  };
}

export type OkeyMove = { do: 'draw'; from: 'pile' | 'discard' } | { do: 'discard'; tile: string } | { do: 'finish'; tile: string };

// The state after the seat on turn plays `move`, or null when it isn't allowed.
export function okeyMove(activity: OkeyActivity, hidden: OkeyHidden, move: OkeyMove): { activity: OkeyActivity; hidden: OkeyHidden } | null {
  if (activity.result) return null;
  const seat = activity.turn;
  const hand = hidden.hands[seat]!;
  const hands = hidden.hands.map((h) => [...h]);
  const discards = activity.discards.map((d) => [...d]);
  if (move.do === 'draw') {
    if (activity.phase !== 'draw') return null;
    const previous = (seat + OKEY_SEATS - 1) % OKEY_SEATS;
    let pile = hidden.pile;
    let tile: string | undefined;
    if (move.from === 'discard') tile = discards[previous]!.pop();
    else [tile, ...pile] = pile;
    if (!tile) return null;
    hands[seat]!.push(tile);
    return {
      activity: { ...activity, phase: 'discard', discards, pile: pile.length, hands: hands.map((h) => h.length) },
      hidden: { pile, hands },
    };
  }
  if (activity.phase !== 'discard' || !hand.includes(move.tile)) return null;
  hands[seat] = hand.filter((t) => t !== move.tile);
  discards[seat]!.push(move.tile);
  const counts = hands.map((h) => h.length);
  const okey = okeyOf(activity.indicator);
  if (move.do === 'finish') {
    const rest = hands[seat]!;
    const pairs = !okeyMelds(rest, okey) && okeyPairs(rest, okey);
    if (!pairs && !okeyMelds(rest, okey)) return null;
    const okeyDiscard = isWild(move.tile, okey);
    const points = 2 * (pairs ? 2 : 1) * (okeyDiscard ? 2 : 1);
    const score = [...activity.score];
    score[seat]! += points;
    return {
      activity: { ...activity, discards, hands: counts, score, result: { winner: seat, points, pairs, okeyDiscard, tiles: rest } },
      hidden: { ...hidden, hands },
    };
  }
  const next = (seat + 1) % OKEY_SEATS;
  // No tile left to draw: the hand ends without a winner.
  if (hidden.pile.length === 0) {
    return { activity: { ...activity, discards, hands: counts, result: { winner: null, points: 0, pairs: false, okeyDiscard: false, tiles: [] } }, hidden: { ...hidden, hands } };
  }
  return { activity: { ...activity, turn: next, phase: 'draw', discards, hands: counts }, hidden: { ...hidden, hands } };
}
