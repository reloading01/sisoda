import type { ChessActivity, ChessResult } from '../voice.js';

// Chess rules. The board is 64 characters from a8 to h1 (row 0 is rank 8): 'PNBRQK' white,
// 'pnbrqk' black, '.' empty.
export type ChessColor = 'w' | 'b';
export type ChessPromotion = 'q' | 'r' | 'b' | 'n';

export interface ChessPosition {
  board: string;
  turn: ChessColor;
  // Castling rights still open, from 'KQkq'.
  castling: string;
  // The square a pawn just skipped with a double step, capturable en passant.
  ep: number | null;
  // Half-moves since the last capture or pawn move, for the fifty-move rule.
  halfmove: number;
}

export interface ChessMove {
  from: number;
  to: number;
  promotion?: ChessPromotion;
}

export const CHESS_START: ChessPosition = {
  board: 'rnbqkbnrpppppppp................................PPPPPPPPRNBQKBNR',
  turn: 'w',
  castling: 'KQkq',
  ep: null,
  halfmove: 0,
};

const FILES = 'abcdefgh';
export const squareName = (sq: number) => `${FILES[sq % 8]}${8 - Math.floor(sq / 8)}`;
export const squareOf = (name: string) => FILES.indexOf(name.charAt(0)) + (8 - Number(name.charAt(1))) * 8;

const colorOf = (piece: string): ChessColor | null => (piece === '.' ? null : piece === piece.toUpperCase() ? 'w' : 'b');
const enemy = (color: ChessColor): ChessColor => (color === 'w' ? 'b' : 'w');
const at = (board: string, row: number, col: number) => (row < 0 || row > 7 || col < 0 || col > 7 ? null : board.charAt(row * 8 + col));

const KNIGHT = [
  [-2, -1],
  [-2, 1],
  [-1, -2],
  [-1, 2],
  [1, -2],
  [1, 2],
  [2, -1],
  [2, 1],
];
const KING = [
  [-1, -1],
  [-1, 0],
  [-1, 1],
  [0, -1],
  [0, 1],
  [1, -1],
  [1, 0],
  [1, 1],
];
const ROOK = [
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
];
const BISHOP = [
  [-1, -1],
  [-1, 1],
  [1, -1],
  [1, 1],
];

// Whether `by` attacks square `sq`.
export function attacked(board: string, sq: number, by: ChessColor): boolean {
  const row = Math.floor(sq / 8);
  const col = sq % 8;
  const own = (p: string | null, kind: string) => p !== null && p.toLowerCase() === kind && colorOf(p) === by;
  const pawnRow = by === 'w' ? row + 1 : row - 1;
  if (own(at(board, pawnRow, col - 1), 'p') || own(at(board, pawnRow, col + 1), 'p')) return true;
  if (KNIGHT.some(([dr, dc]) => own(at(board, row + dr!, col + dc!), 'n'))) return true;
  if (KING.some(([dr, dc]) => own(at(board, row + dr!, col + dc!), 'k'))) return true;
  for (const [dirs, kinds] of [
    [ROOK, 'rq'],
    [BISHOP, 'bq'],
  ] as const) {
    for (const [dr, dc] of dirs) {
      for (let r = row + dr!, c = col + dc!; ; r += dr!, c += dc!) {
        const p = at(board, r, c);
        if (p === null) break;
        if (p === '.') continue;
        if (colorOf(p) === by && kinds.includes(p.toLowerCase())) return true;
        break;
      }
    }
  }
  return false;
}

export const inCheck = (pos: ChessPosition, color: ChessColor = pos.turn) =>
  attacked(pos.board, pos.board.indexOf(color === 'w' ? 'K' : 'k'), enemy(color));

function pseudoMoves(pos: ChessPosition): ChessMove[] {
  const { board, turn } = pos;
  const moves: ChessMove[] = [];
  const add = (from: number, to: number) => {
    const piece = board.charAt(from).toLowerCase();
    const lastRow = Math.floor(to / 8) === (turn === 'w' ? 0 : 7);
    if (piece === 'p' && lastRow) for (const promotion of ['q', 'r', 'b', 'n'] as const) moves.push({ from, to, promotion });
    else moves.push({ from, to });
  };
  for (let from = 0; from < 64; from++) {
    const piece = board.charAt(from);
    if (colorOf(piece) !== turn) continue;
    const row = Math.floor(from / 8);
    const col = from % 8;
    const kind = piece.toLowerCase();
    const free = (r: number, c: number) => at(board, r, c) === '.';
    const hostile = (r: number, c: number) => {
      const p = at(board, r, c);
      return p !== null && colorOf(p) === enemy(turn);
    };
    if (kind === 'p') {
      const dir = turn === 'w' ? -1 : 1;
      if (free(row + dir, col)) {
        add(from, (row + dir) * 8 + col);
        const startRow = turn === 'w' ? 6 : 1;
        if (row === startRow && free(row + 2 * dir, col)) add(from, (row + 2 * dir) * 8 + col);
      }
      for (const dc of [-1, 1]) {
        const target = (row + dir) * 8 + col + dc;
        if (col + dc < 0 || col + dc > 7) continue;
        if (hostile(row + dir, col + dc) || pos.ep === target) add(from, target);
      }
    } else if (kind === 'n' || kind === 'k') {
      for (const [dr, dc] of kind === 'n' ? KNIGHT : KING) {
        const r = row + dr!;
        const c = col + dc!;
        if (free(r, c) || hostile(r, c)) add(from, r * 8 + c);
      }
    } else {
      const dirs = kind === 'r' ? ROOK : kind === 'b' ? BISHOP : [...ROOK, ...BISHOP];
      for (const [dr, dc] of dirs) {
        for (let r = row + dr!, c = col + dc!; ; r += dr!, c += dc!) {
          if (free(r, c)) add(from, r * 8 + c);
          else {
            if (hostile(r, c)) add(from, r * 8 + c);
            break;
          }
        }
      }
    }
  }
  // Castling: the right still held, the squares between empty, and the king not passing through check.
  const home = turn === 'w' ? 60 : 4;
  if (board.charAt(home) === (turn === 'w' ? 'K' : 'k') && !inCheck(pos)) {
    const sides = [
      { right: turn === 'w' ? 'K' : 'k', empty: [home + 1, home + 2], pass: [home + 1, home + 2], to: home + 2 },
      { right: turn === 'w' ? 'Q' : 'q', empty: [home - 1, home - 2, home - 3], pass: [home - 1, home - 2], to: home - 2 },
    ];
    for (const side of sides) {
      if (!pos.castling.includes(side.right)) continue;
      if (side.empty.some((sq) => board.charAt(sq) !== '.')) continue;
      if (side.pass.some((sq) => attacked(board, sq, enemy(turn)))) continue;
      moves.push({ from: home, to: side.to });
    }
  }
  return moves;
}

export function chessApply(pos: ChessPosition, move: ChessMove): ChessPosition {
  const cells = pos.board.split('');
  const piece = cells[move.from]!;
  const kind = piece.toLowerCase();
  const captured = cells[move.to] !== '.' || (kind === 'p' && move.to === pos.ep);
  cells[move.to] = move.promotion ? (pos.turn === 'w' ? move.promotion.toUpperCase() : move.promotion) : piece;
  cells[move.from] = '.';
  if (kind === 'p' && move.to === pos.ep) cells[move.to + (pos.turn === 'w' ? 8 : -8)] = '.';
  if (kind === 'k' && Math.abs(move.to - move.from) === 2) {
    const kingside = move.to > move.from;
    const rookFrom = kingside ? move.from + 3 : move.from - 4;
    const rookTo = kingside ? move.from + 1 : move.from - 1;
    cells[rookTo] = cells[rookFrom]!;
    cells[rookFrom] = '.';
  }
  // Moving the king or a rook, or losing a rook on its corner, gives up that castling.
  const lost: Record<number, string> = { 60: 'KQ', 4: 'kq', 63: 'K', 56: 'Q', 7: 'k', 0: 'q' };
  const castling = [...pos.castling].filter((right) => !(lost[move.from] ?? '').includes(right) && !(lost[move.to] ?? '').includes(right)).join('');
  return {
    board: cells.join(''),
    turn: enemy(pos.turn),
    castling,
    ep: kind === 'p' && Math.abs(move.to - move.from) === 16 ? (move.from + move.to) / 2 : null,
    halfmove: kind === 'p' || captured ? 0 : pos.halfmove + 1,
  };
}

export function chessLegalMoves(pos: ChessPosition): ChessMove[] {
  return pseudoMoves(pos).filter((move) => !inCheck(chessApply(pos, move), pos.turn));
}

// The same position for repetition: pieces, side to move, castling rights and a usable en passant square.
export function positionKey(pos: ChessPosition) {
  const ep = pos.ep !== null && chessLegalMoves(pos).some((m) => m.to === pos.ep && pos.board.charAt(m.from).toLowerCase() === 'p') ? pos.ep : '-';
  return `${pos.board} ${pos.turn} ${pos.castling || '-'} ${ep}`;
}

// Neither side can mate: bare kings, or a king with one bishop or knight against a bare king.
export function insufficientMaterial(board: string) {
  const rest = board.replace(/[.kK]/g, '');
  return rest === '' || (rest.length === 1 && 'nNbB'.includes(rest));
}

export type ChessEnd = 'checkmate' | 'stalemate' | 'repetition' | 'fifty' | 'material';

// How the game ends in this position, if it does; `seen` is how often it occurred before, this time included.
export function chessEnd(pos: ChessPosition, seen: number): ChessEnd | null {
  if (chessLegalMoves(pos).length === 0) return inCheck(pos) ? 'checkmate' : 'stalemate';
  if (insufficientMaterial(pos.board)) return 'material';
  if (seen >= 3) return 'repetition';
  if (pos.halfmove >= 100) return 'fifty';
  return null;
}

// Seat 0 plays white in odd rounds, so colors alternate from game to game.
export const chessWhiteSeat = (round: number): 0 | 1 => (round % 2 === 1 ? 0 : 1);
export const chessSeatOf = (activity: Pick<ChessActivity, 'round'>, color: ChessColor): 0 | 1 =>
  color === 'w' ? chessWhiteSeat(activity.round) : chessWhiteSeat(activity.round) === 0 ? 1 : 0;

// How often each position occurred, kept by the API for the repetition rule.
export type ChessSeen = Record<string, number>;

export type ChessMoveAction = { do: 'move'; from: number; to: number; promotion?: ChessPromotion } | { do: 'resign' } | { do: 'draw' };

export function chessNewGame(minutes: number): { state: Pick<ChessActivity, 'position' | 'moves' | 'lastMove' | 'result' | 'drawOffer' | 'clock'>; seen: ChessSeen } {
  return {
    state: {
      position: CHESS_START,
      moves: [],
      lastMove: null,
      result: null,
      drawOffer: null,
      clock: minutes > 0 ? { ms: [minutes * 60_000, minutes * 60_000], since: null } : null,
    },
    seen: { [positionKey(CHESS_START)]: 1 },
  };
}

function finish(activity: ChessActivity, winner: 0 | 1 | null, reason: ChessResult['reason']): ChessActivity {
  const score: [number, number] = [...activity.score];
  if (winner === null) {
    score[0] += 0.5;
    score[1] += 0.5;
  } else score[winner] += 1;
  return { ...activity, result: { winner, reason }, drawOffer: null, score };
}

// Running out of time loses, unless the opponent has nothing left to mate with.
function flagged(activity: ChessActivity, seat: 0 | 1): ChessActivity {
  const other = seat === 0 ? 1 : 0;
  const winnerColor = chessSeatOf(activity, 'w') === other ? 'w' : 'b';
  const material = activity.position.board.replace(/[^A-Za-z]/g, '').split('').filter((p) => colorOf(p) === winnerColor && p.toLowerCase() !== 'k');
  const canMate = !(material.length === 0 || (material.length === 1 && 'nb'.includes(material[0]!.toLowerCase())));
  return finish(activity, canMate ? other : null, 'time');
}

// The time left on the clock of the seat on turn at `now`.
export function chessTimeLeft(activity: ChessActivity, seat: 0 | 1, now: number) {
  const { clock } = activity;
  if (!clock) return null;
  const running = clock.since !== null && activity.result === null && chessSeatOf(activity, activity.position.turn) === seat;
  return clock.ms[seat] - (running ? now - Date.parse(clock.since!) : 0);
}

export function chessFlag(activity: ChessActivity, now: number): ChessActivity | null {
  const seat = chessSeatOf(activity, activity.position.turn);
  const left = chessTimeLeft(activity, seat, now);
  return activity.result === null && left !== null && left <= 0 ? flagged(activity, seat) : null;
}

// The state after `seat` acts, or null when it isn't allowed.
export function chessAct(activity: ChessActivity, seen: ChessSeen, seat: 0 | 1, action: ChessMoveAction, now: number): { activity: ChessActivity; seen: ChessSeen } | null {
  if (activity.result) return null;
  const other: 0 | 1 = seat === 0 ? 1 : 0;
  if (action.do === 'resign') return { activity: finish(activity, other, 'resign'), seen };
  if (action.do === 'draw') {
    if (activity.drawOffer === other) return { activity: finish(activity, null, 'agreement'), seen };
    return activity.drawOffer === seat ? null : { activity: { ...activity, drawOffer: seat }, seen };
  }
  const pos = activity.position;
  if (chessSeatOf(activity, pos.turn) !== seat) return null;
  const move = chessLegalMoves(pos).find((m) => m.from === action.from && m.to === action.to && m.promotion === action.promotion);
  if (!move) return null;
  let clock = activity.clock;
  if (clock) {
    const ms: [number, number] = [...clock.ms];
    if (clock.since !== null) ms[seat] -= now - Date.parse(clock.since);
    if (ms[seat] <= 0) return { activity: flagged({ ...activity, clock: { ms, since: clock.since } }, seat), seen };
    clock = { ms, since: new Date(now).toISOString() };
  }
  const position = chessApply(pos, move);
  const key = positionKey(position);
  const nextSeen = { ...(position.halfmove === 0 ? {} : seen), [key]: ((position.halfmove === 0 ? 0 : seen[key]) ?? 0) + 1 };
  const next: ChessActivity = {
    ...activity,
    position,
    moves: [...activity.moves, chessNotation(pos, move)],
    lastMove: { from: move.from, to: move.to },
    drawOffer: activity.drawOffer === other ? null : activity.drawOffer,
    clock,
  };
  const end = chessEnd(position, nextSeen[key]!);
  if (!end) return { activity: next, seen: nextSeen };
  return { activity: finish(next, end === 'checkmate' ? seat : null, end), seen: nextSeen };
}

const FIGURINE: Record<string, string> = { n: '♘', b: '♗', r: '♖', q: '♕', k: '♔' };

// Standard algebraic notation with figurines for pieces, so it reads the same in any language.
export function chessNotation(pos: ChessPosition, move: ChessMove): string {
  const piece = pos.board.charAt(move.from).toLowerCase();
  let text: string;
  if (piece === 'k' && Math.abs(move.to - move.from) === 2) text = move.to > move.from ? 'O-O' : 'O-O-O';
  else {
    const capture = pos.board.charAt(move.to) !== '.' || (piece === 'p' && move.to === pos.ep);
    if (piece === 'p') text = `${capture ? `${squareName(move.from).charAt(0)}x` : ''}${squareName(move.to)}${move.promotion ? `=${FIGURINE[move.promotion]}` : ''}`;
    else {
      const rivals = chessLegalMoves(pos).filter((m) => m.to === move.to && m.from !== move.from && pos.board.charAt(m.from) === pos.board.charAt(move.from));
      let from = '';
      if (rivals.length > 0) {
        const name = squareName(move.from);
        if (rivals.every((m) => m.from % 8 !== move.from % 8)) from = name.charAt(0);
        else if (rivals.every((m) => Math.floor(m.from / 8) !== Math.floor(move.from / 8))) from = name.charAt(1);
        else from = name;
      }
      text = `${FIGURINE[piece]}${from}${capture ? 'x' : ''}${squareName(move.to)}`;
    }
  }
  const after = chessApply(pos, move);
  if (inCheck(after)) text += chessLegalMoves(after).length === 0 ? '#' : '+';
  return text;
}
