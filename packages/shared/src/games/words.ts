import type { WordsActivity } from '../voice.js';
import { shuffled } from './cards.js';

// Kelime Ligi: a 15x15 board of uppercase Turkish letters; '?' is a blank tile in the bag and rack.
export const WORDS_SIZE = 15;
export const WORDS_CENTER = 112;
export const WORDS_RACK = 7;
export const WORDS_SEATS = 4;
export const WORDS_ALL_TILES_BONUS = 30;
// Turns in a row without points (passes, swaps) that end the game.
export const WORDS_SCORELESS_LIMIT = 6;

// Letter: [count in the bag, points].
export const WORDS_LETTERS: Record<string, [number, number]> = {
  A: [12, 1], B: [2, 3], C: [2, 4], Ç: [2, 4], D: [3, 3], E: [8, 1], F: [1, 7], G: [1, 5], Ğ: [1, 8], H: [1, 5],
  I: [4, 2], İ: [7, 1], J: [1, 10], K: [7, 1], L: [7, 1], M: [4, 2], N: [5, 1], O: [3, 2], Ö: [1, 7], P: [1, 5],
  R: [6, 1], S: [3, 2], Ş: [2, 4], T: [5, 1], U: [3, 2], Ü: [2, 3], V: [1, 7], Y: [2, 3], Z: [2, 4], '?': [2, 0],
};
export const letterPoints = (letter: string) => WORDS_LETTERS[letter]?.[1] ?? 0;

export type WordsPremium = 'L2' | 'L3' | 'W2' | 'W3';

// Sisoda's own layout: one quarter, mirrored across both middle lines and the diagonal.
const QUARTER: [number, number, WordsPremium][] = [
  [0, 4, 'W3'],
  [1, 1, 'L3'],
  [1, 6, 'W2'],
  [2, 5, 'L3'],
  [3, 3, 'W2'],
  [3, 7, 'L2'],
  [4, 4, 'L2'],
  [6, 3, 'L2'],
  [6, 6, 'W2'],
  [0, 7, 'L2'],
];
export const WORDS_PREMIUMS: Record<number, WordsPremium> = (() => {
  const out: Record<number, WordsPremium> = {};
  for (const [r, c, kind] of QUARTER) {
    for (const [a, b] of [
      [r, c],
      [c, r],
    ] as const) {
      for (const row of [a, 14 - a]) for (const col of [b, 14 - b]) out[row * WORDS_SIZE + col] = kind;
    }
  }
  return out;
})();

export const wordsBag = () => Object.entries(WORDS_LETTERS).flatMap(([letter, [count]]) => Array<string>(count).fill(letter));

export interface WordsHidden {
  bag: string[];
  racks: string[][];
}

export interface WordsPlacement {
  index: number;
  letter: string;
  // A blank played as `letter`.
  blank: boolean;
}

export type WordsMove = { do: 'place'; tiles: WordsPlacement[] } | { do: 'swap'; tiles: string[] } | { do: 'pass' };

const lower = (word: string) => word.toLocaleLowerCase('tr-TR');

// The words a placement forms and their points, or why it can't be played.
export function wordsScore(
  board: string[],
  blanks: number[],
  tiles: WordsPlacement[],
): { words: { word: string; points: number }[]; points: number } | 'LINE' | 'GAP' | 'DETACHED' | 'CENTER' | 'TAKEN' {
  if (tiles.length === 0) return 'LINE';
  const placed = new Map(tiles.map((t) => [t.index, t]));
  if (placed.size !== tiles.length || tiles.some((t) => board[t.index] !== '')) return 'TAKEN';
  const rows = new Set(tiles.map((t) => Math.floor(t.index / WORDS_SIZE)));
  const cols = new Set(tiles.map((t) => t.index % WORDS_SIZE));
  if (rows.size > 1 && cols.size > 1) return 'LINE';
  const letterAt = (i: number) => placed.get(i)?.letter ?? board[i] ?? '';
  const blankAt = (i: number) => placed.get(i)?.blank ?? blanks.includes(i);
  const first = board.every((cell) => cell === '');
  if (first && !placed.has(WORDS_CENTER)) return 'CENTER';
  // Along the line, from the first placed tile to the last, nothing may be empty.
  const horizontal = rows.size === 1 && (tiles.length > 1 || cols.size === 1);
  const step = horizontal ? 1 : WORDS_SIZE;
  const sorted = [...placed.keys()].sort((a, b) => a - b);
  for (let i = sorted[0]!; i <= sorted.at(-1)!; i += step) if (letterAt(i) === '') return 'GAP';

  const wordThrough = (index: number, dir: 1 | 15) => {
    const sameLine = (a: number, b: number) => (dir === 1 ? Math.floor(a / WORDS_SIZE) === Math.floor(b / WORDS_SIZE) : true);
    let start = index;
    while (start - dir >= 0 && sameLine(start - dir, index) && letterAt(start - dir) !== '') start -= dir;
    const cells: number[] = [];
    for (let i = start; i < WORDS_SIZE * WORDS_SIZE && sameLine(i, index) && letterAt(i) !== ''; i += dir) cells.push(i);
    return cells;
  };
  const scoreOf = (cells: number[]) => {
    let sum = 0;
    let factor = 1;
    for (const i of cells) {
      const value = blankAt(i) ? 0 : letterPoints(letterAt(i));
      const premium = placed.has(i) ? WORDS_PREMIUMS[i] : undefined;
      sum += value * (premium === 'L2' ? 2 : premium === 'L3' ? 3 : 1);
      if (premium === 'W2') factor *= 2;
      if (premium === 'W3') factor *= 3;
    }
    return sum * factor;
  };
  const lines = [wordThrough(sorted[0]!, horizontal ? 1 : 15)];
  for (const i of sorted) lines.push(wordThrough(i, horizontal ? 15 : 1));
  const formed = lines.filter((cells) => cells.length > 1);
  if (formed.length === 0) return first ? 'LINE' : 'DETACHED';
  if (!first && formed.every((cells) => cells.every((i) => placed.has(i)))) return 'DETACHED';
  const words = formed.map((cells) => ({ word: cells.map(letterAt).join(''), points: scoreOf(cells) }));
  const points = words.reduce((s, w) => s + w.points, 0) + (tiles.length === WORDS_RACK ? WORDS_ALL_TILES_BONUS : 0);
  return { words, points };
}

const nextSeat = (a: WordsActivity, from: number) => {
  for (let i = 1; i <= WORDS_SEATS; i++) {
    const seat = (from + i) % WORDS_SEATS;
    if (a.inGame[seat]) return seat;
  }
  return from;
};

export function wordsStart(activity: WordsActivity, random: () => number): { activity: WordsActivity; hidden: WordsHidden } | null {
  const inGame = activity.players.map((p) => p !== null);
  if (inGame.filter(Boolean).length < 2) return null;
  const bag = shuffled(wordsBag(), random);
  const racks = inGame.map((playing) => (playing ? bag.splice(0, WORDS_RACK) : []));
  const turn = inGame.indexOf(true);
  return {
    activity: {
      ...activity,
      phase: 'playing',
      board: Array<string>(WORDS_SIZE * WORDS_SIZE).fill(''),
      blanks: [],
      inGame,
      turn,
      bag: bag.length,
      racks: racks.map((r) => r.length),
      points: inGame.map(() => 0),
      lastMove: null,
      scoreless: 0,
      result: null,
    },
    hidden: { bag, racks },
  };
}

// Ends the game: unplayed tiles count against their holder, and whoever went out gains them.
function finish(a: WordsActivity, hidden: WordsHidden, outSeat: number | null): WordsActivity {
  const left = hidden.racks.map((rack) => rack.reduce((s, l) => s + letterPoints(l), 0));
  const points = a.points.map((p, seat) => (a.inGame[seat] ? p - left[seat]! : p));
  if (outSeat !== null) points[outSeat]! += left.reduce((s, v) => s + v, 0);
  const best = Math.max(...points.filter((_, seat) => a.inGame[seat]));
  const winners = points.flatMap((p, seat) => (a.inGame[seat] && p === best ? [seat] : []));
  const score = a.score.map((s, seat) => (winners.length === 1 && winners[0] === seat ? s + 1 : s));
  return { ...a, phase: 'over', points, score, result: { winners } };
}

export function wordsMove(
  a: WordsActivity,
  hidden: WordsHidden,
  move: WordsMove,
  isWord: (word: string) => boolean,
  random: () => number,
): { activity: WordsActivity; hidden: WordsHidden } | 'INVALID_MOVE' | { invalid: string[] } {
  if (a.phase !== 'playing') return 'INVALID_MOVE';
  const seat = a.turn;
  const rack = [...hidden.racks[seat]!];
  const racks = hidden.racks.map((r) => [...r]);
  let bag = [...hidden.bag];
  const take = (letters: string[]) => {
    for (const letter of letters) {
      const at = rack.indexOf(letter);
      if (at === -1) return false;
      rack.splice(at, 1);
    }
    return true;
  };
  const scoreless = (lastMove: WordsActivity['lastMove']) => {
    const next = { ...a, turn: nextSeat(a, seat), lastMove, scoreless: a.scoreless + 1 };
    const h = { bag, racks };
    return next.scoreless >= WORDS_SCORELESS_LIMIT ? { activity: finish(next, h, null), hidden: h } : { activity: next, hidden: h };
  };
  if (move.do === 'pass') return scoreless({ seat, kind: 'pass', words: [], points: 0, cells: [] });
  if (move.do === 'swap') {
    if (bag.length < WORDS_RACK || move.tiles.length === 0 || !take(move.tiles)) return 'INVALID_MOVE';
    bag = shuffled([...bag, ...move.tiles], random);
    racks[seat] = [...rack, ...bag.splice(0, move.tiles.length)];
    return scoreless({ seat, kind: 'swap', words: [], points: 0, cells: [] });
  }
  if (!take(move.tiles.map((t) => (t.blank ? '?' : t.letter))) || move.tiles.some((t) => !(t.letter in WORDS_LETTERS) || t.letter === '?')) return 'INVALID_MOVE';
  const scored = wordsScore(a.board, a.blanks, move.tiles);
  if (typeof scored === 'string') return 'INVALID_MOVE';
  const invalid = scored.words.filter((w) => !isWord(lower(w.word))).map((w) => w.word);
  if (invalid.length > 0) return { invalid };
  const board = [...a.board];
  for (const t of move.tiles) board[t.index] = t.letter;
  racks[seat] = [...rack, ...bag.splice(0, WORDS_RACK - rack.length)];
  const points = [...a.points];
  points[seat]! += scored.points;
  const next: WordsActivity = {
    ...a,
    board,
    blanks: [...a.blanks, ...move.tiles.filter((t) => t.blank).map((t) => t.index)],
    points,
    bag: bag.length,
    racks: racks.map((r) => r.length),
    turn: nextSeat(a, seat),
    scoreless: 0,
    lastMove: { seat, kind: 'place', words: scored.words.map((w) => w.word), points: scored.points, cells: move.tiles.map((t) => t.index) },
  };
  const h = { bag, racks };
  if (racks[seat]!.length === 0 && bag.length === 0) return { activity: finish(next, h, seat), hidden: h };
  return { activity: next, hidden: h };
}

export function wordsLobby(): Pick<WordsActivity, 'phase' | 'board' | 'blanks' | 'inGame' | 'turn' | 'bag' | 'racks' | 'points' | 'lastMove' | 'scoreless' | 'result'> {
  return {
    phase: 'lobby',
    board: Array<string>(WORDS_SIZE * WORDS_SIZE).fill(''),
    blanks: [],
    inGame: Array<boolean>(WORDS_SEATS).fill(false),
    turn: 0,
    bag: 0,
    racks: Array<number>(WORDS_SEATS).fill(0),
    points: Array<number>(WORDS_SEATS).fill(0),
    lastMove: null,
    scoreless: 0,
    result: null,
  };
}
