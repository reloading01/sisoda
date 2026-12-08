import type { DamaActivity } from '../voice.js';

// Turkish draughts. 64 squares from the top-left; 'w'/'b' men, 'W'/'B' kings, '.' empty. White
// starts on rows 5 and 6 and moves up; black on rows 1 and 2 moving down.
export type DamaColor = 'w' | 'b';

export interface DamaMove {
  // The start square, then every landing square.
  path: number[];
  captured: number[];
}

export const DAMA_START = `${'.'.repeat(8)}${'b'.repeat(16)}${'.'.repeat(16)}${'w'.repeat(16)}${'.'.repeat(8)}`;

const colorOf = (piece: string): DamaColor | null => (piece === '.' ? null : piece.toLowerCase() as DamaColor);
const isKing = (piece: string) => piece === 'W' || piece === 'B';
const forward = (color: DamaColor) => (color === 'w' ? -1 : 1);
const DIRS = [
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
] as const;
const inside = (r: number, c: number) => r >= 0 && r < 8 && c >= 0 && c < 8;

// Men step and capture forward or sideways, never back; kings go any way.
function directions(piece: string) {
  if (isKing(piece)) return DIRS;
  const f = forward(colorOf(piece)!);
  return DIRS.filter(([dr]) => dr !== -f);
}

// Every capture sequence from `from`; captured pieces leave the board at once, so a square
// emptied by a capture may be crossed again. A king may not turn straight back between jumps.
function captureSequences(board: string, from: number, piece: string): DamaMove[] {
  const color = colorOf(piece)!;
  const out: DamaMove[] = [];
  const walk = (cells: string[], at: number, path: number[], captured: number[], last: readonly [number, number] | null) => {
    let extended = false;
    for (const dir of directions(piece)) {
      const [dr, dc] = dir;
      if (last && dr === -last[0] && dc === -last[1]) continue;
      let r = Math.floor(at / 8) + dr;
      let c = (at % 8) + dc;
      if (isKing(piece)) {
        while (inside(r, c) && cells[r * 8 + c] === '.') {
          r += dr;
          c += dc;
        }
      }
      if (!inside(r, c)) continue;
      const victim = r * 8 + c;
      const target = cells[victim]!;
      if (target === '.' || colorOf(target) === color) continue;
      const landings: number[] = [];
      for (let lr = r + dr, lc = c + dc; inside(lr, lc) && cells[lr * 8 + lc] === '.'; lr += dr, lc += dc) {
        landings.push(lr * 8 + lc);
        if (!isKing(piece)) break;
      }
      for (const land of landings) {
        extended = true;
        const next = [...cells];
        next[at] = '.';
        next[victim] = '.';
        next[land] = piece;
        walk(next, land, [...path, land], [...captured, victim], dir);
      }
    }
    if (!extended && captured.length > 0) out.push({ path, captured });
  };
  walk(board.split(''), from, [from], [], null);
  return out;
}

// All legal moves of `color`: when any capture exists only the sequences taking the most pieces.
export function damaLegalMoves(board: string, color: DamaColor): DamaMove[] {
  const captures: DamaMove[] = [];
  const steps: DamaMove[] = [];
  for (let from = 0; from < 64; from++) {
    const piece = board.charAt(from);
    if (colorOf(piece) !== color) continue;
    captures.push(...captureSequences(board, from, piece));
    for (const [dr, dc] of directions(piece)) {
      for (let r = Math.floor(from / 8) + dr, c = (from % 8) + dc; inside(r, c) && board.charAt(r * 8 + c) === '.'; r += dr, c += dc) {
        steps.push({ path: [from, r * 8 + c], captured: [] });
        if (!isKing(piece)) break;
      }
    }
  }
  if (captures.length === 0) return steps;
  const most = Math.max(...captures.map((m) => m.captured.length));
  return captures.filter((m) => m.captured.length === most);
}

// A man ending its move on the far row becomes a king.
export function damaApply(board: string, move: DamaMove): string {
  const cells = board.split('');
  const from = move.path[0]!;
  const to = move.path.at(-1)!;
  let piece = cells[from]!;
  for (const sq of move.captured) cells[sq] = '.';
  cells[from] = '.';
  if (!isKing(piece) && Math.floor(to / 8) === (piece === 'w' ? 0 : 7)) piece = piece.toUpperCase();
  cells[to] = piece;
  return cells.join('');
}

export const damaWhiteSeat = (round: number): 0 | 1 => (round % 2 === 1 ? 0 : 1);
export const damaSeatOf = (round: number, color: DamaColor): 0 | 1 => (color === 'w' ? damaWhiteSeat(round) : damaWhiteSeat(round) === 0 ? 1 : 0);

// Moves without a capture or a man moving before the game is drawn.
export const DAMA_QUIET_LIMIT = 100;

export type DamaAction = { do: 'move'; path: number[] } | { do: 'resign' } | { do: 'draw' };

export function damaNewGame(): Pick<DamaActivity, 'board' | 'turn' | 'lastMove' | 'result' | 'drawOffer' | 'quiet'> {
  return { board: DAMA_START, turn: 'w', lastMove: null, result: null, drawOffer: null, quiet: 0 };
}

function finish(activity: DamaActivity, winner: 0 | 1 | null, reason: NonNullable<DamaActivity['result']>['reason']): DamaActivity {
  const score: [number, number] = [...activity.score];
  if (winner === null) {
    score[0] += 0.5;
    score[1] += 0.5;
  } else score[winner] += 1;
  return { ...activity, result: { winner, reason }, drawOffer: null, score };
}

export function damaAct(activity: DamaActivity, seat: 0 | 1, action: DamaAction): DamaActivity | null {
  if (activity.result) return null;
  const other: 0 | 1 = seat === 0 ? 1 : 0;
  if (action.do === 'resign') return finish(activity, other, 'resign');
  if (action.do === 'draw') {
    if (activity.drawOffer === other) return finish(activity, null, 'agreement');
    return activity.drawOffer === seat ? null : { ...activity, drawOffer: seat };
  }
  if (damaSeatOf(activity.round, activity.turn) !== seat) return null;
  const move = damaLegalMoves(activity.board, activity.turn).find(
    (m) => m.path.length === action.path.length && m.path.every((sq, i) => sq === action.path[i]),
  );
  if (!move) return null;
  const manMoved = !isKing(activity.board.charAt(move.path[0]!));
  const board = damaApply(activity.board, move);
  const turn: DamaColor = activity.turn === 'w' ? 'b' : 'w';
  const next: DamaActivity = {
    ...activity,
    board,
    turn,
    lastMove: move,
    drawOffer: activity.drawOffer === other ? null : activity.drawOffer,
    quiet: move.captured.length > 0 || manMoved ? 0 : activity.quiet + 1,
  };
  if (damaLegalMoves(board, turn).length === 0) return finish(next, seat, 'blocked');
  const pieces = (c: DamaColor) => [...board].filter((p) => colorOf(p) === c).length;
  if (pieces('w') === 1 && pieces('b') === 1 && [...board].some(isKing)) return finish(next, null, 'material');
  if (next.quiet >= DAMA_QUIET_LIMIT) return finish(next, null, 'quiet');
  return next;
}
