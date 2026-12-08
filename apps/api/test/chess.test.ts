import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CHESS_START,
  chessAct,
  chessApply,
  chessEnd,
  chessFlag,
  chessLegalMoves,
  chessNewGame,
  chessNotation,
  squareName,
  squareOf,
  type ChessActivity,
  type ChessPosition,
} from '@sisoda/shared';

// A position from a board drawn rank 8 first, '.' for empty squares.
const pos = (rows: string, extra: Partial<ChessPosition> = {}): ChessPosition => ({ ...CHESS_START, board: rows.replace(/\s/g, ''), castling: '', ...extra });
const moves = (p: ChessPosition, from?: string) =>
  chessLegalMoves(p)
    .filter((m) => from === undefined || m.from === squareOf(from))
    .map((m) => `${squareName(m.from)}${squareName(m.to)}${m.promotion ?? ''}`)
    .sort();
const play = (p: ChessPosition, ...list: string[]) =>
  list.reduce((q, uci) => {
    const move = chessLegalMoves(q).find((m) => `${squareName(m.from)}${squareName(m.to)}${m.promotion ?? ''}` === uci);
    assert.ok(move, `${uci} is legal`);
    return chessApply(q, move);
  }, p);

function game(minutes = 0): ChessActivity {
  const { state } = chessNewGame(minutes);
  return { kind: 'chess', channelId: 'c', startedBy: 'a', players: ['a', 'b'], score: [0, 0], round: 1, minutes, ...state };
}

test('the opening has twenty moves', () => {
  assert.equal(chessLegalMoves(CHESS_START).length, 20);
  // Perft 2 and 3 from the start position.
  const deeper = (p: ChessPosition, depth: number): number =>
    depth === 0 ? 1 : chessLegalMoves(p).reduce((sum, m) => sum + deeper(chessApply(p, m), depth - 1), 0);
  assert.equal(deeper(CHESS_START, 2), 400);
  assert.equal(deeper(CHESS_START, 3), 8902);
});

test('castling needs the right, empty squares and no check on the way', () => {
  const base = `r...k..r
                pppppppp
                ........
                ........
                ........
                ........
                PPPPPPPP
                R...K..R`;
  assert.deepEqual(moves(pos(base, { castling: 'KQkq' }), 'e1'), ['e1c1', 'e1d1', 'e1f1', 'e1g1']);
  assert.deepEqual(moves(pos(base, { castling: 'k' }), 'e1'), ['e1d1', 'e1f1']);
  // A bishop on h3 covers f1, so the king may neither go there nor castle across it.
  const covered = pos(
    `r...k..r
     pppppppp
     ........
     ........
     ........
     .......b
     PPPPP..P
     R...K..R`,
    { castling: 'KQ' },
  );
  assert.deepEqual(moves(covered, 'e1'), ['e1c1', 'e1d1', 'e1f2']);
  const castled = play(pos(base, { castling: 'KQkq' }), 'e1g1');
  assert.equal(castled.board.slice(56), 'R....RK.');
  assert.equal(castled.castling, 'kq');
  // Moving a rook gives up its side; capturing a rook on its corner takes that side from the other player.
  const taken = play(
    pos(
      `r...k..r
       ........
       ........
       ........
       ........
       ........
       ........
       R...K...`,
      { castling: 'Qkq' },
    ),
    'a1a8',
  );
  assert.equal(taken.castling, 'k');
});

test('en passant only right after the double step, and it removes the passed pawn', () => {
  let p = play(CHESS_START, 'e2e4', 'a7a6', 'e4e5', 'd7d5');
  assert.ok(moves(p, 'e5').includes('e5d6'));
  const captured = play(p, 'e5d6');
  assert.equal(captured.board.charAt(squareOf('d5')), '.');
  assert.equal(captured.board.charAt(squareOf('d6')), 'P');
  p = play(p, 'h2h3', 'h7h6');
  assert.ok(!moves(p, 'e5').includes('e5d6'));
});

test('promotion offers four pieces, and pinned pieces cannot move', () => {
  const p = pos(`....k...
                 .P......
                 ........
                 ........
                 ........
                 ........
                 .......r
                 ....K...`);
  assert.deepEqual(moves(p, 'b7'), ['b7b8b', 'b7b8n', 'b7b8q', 'b7b8r']);
  const pinned = pos(`....r..k
                      ........
                      ........
                      ........
                      ........
                      ........
                      ....N...
                      ....K...`);
  assert.deepEqual(moves(pinned, 'e2'), []);
});

test('checkmate, stalemate, bare kings and notation', () => {
  const mated = play(CHESS_START, 'f2f3', 'e7e5', 'g2g4');
  const mate = chessLegalMoves(mated).find((m) => squareName(m.from) === 'd8' && squareName(m.to) === 'h4')!;
  assert.equal(chessNotation(mated, mate), '♕h4#');
  assert.equal(chessEnd(chessApply(mated, mate), 1), 'checkmate');
  const stale = pos(`.......k
                     .....Q..
                     ......K.
                     ........
                     ........
                     ........
                     ........
                     ........`, { turn: 'b' });
  assert.equal(chessEnd(stale, 1), 'stalemate');
  assert.equal(chessEnd(pos('k' + '.'.repeat(62) + 'K'), 1), 'material');
  assert.equal(chessEnd(pos('k' + '.'.repeat(61) + 'NK'), 1), 'material');
  assert.equal(chessEnd(pos('k' + '.'.repeat(61) + 'RK'), 1), null);
  assert.equal(chessEnd(pos('k' + '.'.repeat(61) + 'RK', { halfmove: 100 }), 1), 'fifty');
  // Two knights that can both reach d2 name their file.
  const twins = pos(`....k...
                     ........
                     ........
                     ........
                     ........
                     .....N..
                     ........
                     .N..K...`);
  const nd2 = chessLegalMoves(twins).find((m) => squareName(m.from) === 'b1' && squareName(m.to) === 'd2')!;
  assert.equal(chessNotation(twins, nd2), '♘bd2');
});

test('a position seen three times draws, and draw offers, resigning and the clock end the game', () => {
  let a = game();
  let seen = chessNewGame(0).seen;
  const step = (seat: 0 | 1, from: string, to: string) => {
    const next = chessAct(a, seen, seat, { do: 'move', from: squareOf(from), to: squareOf(to) }, Date.now())!;
    assert.ok(next, `${from}${to}`);
    ({ activity: a, seen } = next);
  };
  for (let i = 0; i < 2; i++) {
    step(0, 'g1', 'f3');
    step(1, 'g8', 'f6');
    step(0, 'f3', 'g1');
    step(1, 'f6', 'g8');
  }
  assert.deepEqual(a.result, { winner: null, reason: 'repetition' });
  assert.deepEqual(a.score, [0.5, 0.5]);

  let b = game();
  const s = chessNewGame(0).seen;
  assert.equal(chessAct(b, s, 1, { do: 'move', from: squareOf('e7'), to: squareOf('e5') }, 0), null);
  b = chessAct(b, s, 1, { do: 'draw' }, 0)!.activity;
  assert.equal(b.drawOffer, 1);
  b = chessAct(b, s, 0, { do: 'draw' }, 0)!.activity;
  assert.deepEqual(b.result, { winner: null, reason: 'agreement' });
  const resigned = chessAct(game(), s, 0, { do: 'resign' }, 0)!.activity;
  assert.deepEqual(resigned.result, { winner: 1, reason: 'resign' });

  // Five minutes each; white's first move starts the clocks, black then runs out.
  let c = game(5);
  c = chessAct(c, s, 0, { do: 'move', from: squareOf('e2'), to: squareOf('e4') }, 1_000)!.activity;
  assert.equal(chessFlag(c, 1_000 + 299_000), null);
  const flagged = chessFlag(c, 1_000 + 300_001)!;
  assert.deepEqual(flagged.result, { winner: 0, reason: 'time' });
});
