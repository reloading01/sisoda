import { damaLegalMoves, damaSeatOf, damaWhiteSeat, type DamaActivity } from '@sisoda/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { primaryButton } from '../../ui';
import { act, type Run } from '../activity';
import { DrawResign, Seat, useSeats } from './GameSeat';

const pieceClass = { w: 'bg-[#f4f6f8] ring-[#8a95a2]', b: 'bg-[#1c232b] ring-[#5b6574]' } as const;
const squareName = (sq: number) => `${'abcdefgh'[sq % 8]}${8 - Math.floor(sq / 8)}`;

export function Dama({ serverId, activity, canControl, run }: { serverId: string; activity: DamaActivity; canControl: boolean; run: Run }) {
  const { t } = useTranslation('voice');
  const { channelId, players, board, turn, lastMove, result, drawOffer, score, round } = activity;
  const { seat, full, nameOf, names, seatButton } = useSeats(serverId, activity, canControl, run);
  // The squares chosen so far: the piece, then each landing of a capture sequence.
  const [path, setPath] = useState<number[]>([]);
  const turnSeat = damaSeatOf(round, turn);
  const whiteSeat = damaWhiteSeat(round);
  const myColor = seat === -1 ? null : whiteSeat === seat ? 'w' : 'b';
  const myTurn = canControl && seat === turnSeat && !result && full;
  const legal = myTurn ? damaLegalMoves(board, turn) : [];
  const matching = legal.filter((m) => path.every((sq, i) => m.path[i] === sq));
  const next = path.length === 0 ? [] : [...new Set(matching.map((m) => m.path[path.length]).filter((sq) => sq !== undefined))];
  const mustCapture = legal.some((m) => m.captured.length > 0);
  const flipped = myColor === 'b';
  const seatName = (i: number) => nameOf(i, t(i === whiteSeat ? 'dama.white' : 'dama.black'));
  // Pieces already jumped in the sequence being built, shown faded.
  const jumped = new Set(path.length > 1 ? (matching[0]?.captured.slice(0, path.length - 1) ?? []) : []);

  function onSquare(sq: number) {
    if (path.length > 0 && next.includes(sq)) {
      const chosen = [...path, sq];
      const done = matching.find((m) => m.path.length === chosen.length && m.path.every((s, i) => s === chosen[i]));
      if (done) {
        setPath([]);
        void act({ channelId, type: 'dama', move: { do: 'move', path: chosen } }, run);
      } else setPath(chosen);
      return;
    }
    setPath(legal.some((m) => m.path[0] === sq) && path[0] !== sq ? [sq] : []);
  }

  const status = result
    ? result.winner === null
      ? t(`dama.drawBy.${result.reason as 'material'}`)
      : `${result.winner === seat ? t('game.youWon') : t('game.won', { name: seatName(result.winner) })} · ${t(`dama.winBy.${result.reason as 'blocked'}`)}`
    : players.includes(null)
      ? players.every((p) => p === null)
        ? t('game.noPlayers')
        : t('game.waiting')
      : `${turnSeat === seat ? t('game.yourTurn') : t('game.turn', { name: seatName(turnSeat) })}${myTurn && mustCapture ? ` · ${t('dama.mustCapture')}` : ''}`;

  const rows = [...Array(8).keys()].map((r) => (flipped ? 7 - r : r));
  const cols = [...Array(8).keys()].map((c) => (flipped ? 7 - c : c));
  const lastSquares = new Set(lastMove?.path ?? []);

  return (
    <div className="absolute inset-0 flex flex-col gap-2 p-3 pb-12">
      <div className="mx-auto flex w-full max-w-xl items-center gap-3">
        {([0, 1] as const).map((i) => (
          <Seat
            key={i}
            end={i === 1}
            person={names[i] ?? null}
            active={!result && full && turnSeat === i}
            ring={i === whiteSeat ? 'ring-text' : 'ring-faint'}
            mark={<span className={`block size-3 rounded-full ring-1 ${pieceClass[i === whiteSeat ? 'w' : 'b']}`} />}
            label={`${t(i === whiteSeat ? 'dama.white' : 'dama.black')} · ${t('dama.pieces', { count: [...board].filter((p) => p.toLowerCase() === (i === whiteSeat ? 'w' : 'b')).length })}`}
          >
            {seatButton(i)}
          </Seat>
        ))}
      </div>
      <p className="text-center font-mono text-sm font-semibold text-text tabular-nums">
        <span className="sr-only">{t('dama.score', { first: score[0], second: score[1] })}</span>
        <span aria-hidden>
          {score[0]} – {score[1]}
        </span>
      </p>
      <div className="flex min-h-7 flex-wrap items-center justify-center gap-x-2 gap-y-1">
        <p role="status" className={`text-sm font-semibold ${result || myTurn ? 'text-text' : 'text-muted'}`}>
          {status}
        </p>
        {result && canControl && seat !== -1 && (
          <button type="button" className={`${primaryButton} h-7 px-3`} onClick={() => void act({ channelId, type: 'reset' }, run)}>
            {t('dama.rematch')}
          </button>
        )}
        {!result && full && seat !== -1 && canControl && (
          <DrawResign
            drawOffer={drawOffer}
            seat={seat}
            onDraw={() => void act({ channelId, type: 'dama', move: { do: 'draw' } }, run)}
            onResign={() => void act({ channelId, type: 'dama', move: { do: 'resign' } }, run)}
          />
        )}
      </div>
      {drawOffer !== null && drawOffer !== seat && !result && <p className="text-center text-xs text-muted">{t('game.offerFrom', { name: seatName(drawOffer) })}</p>}
      <div className="relative min-h-0 flex-1" style={{ containerType: 'size' }}>
        <div
          role="group"
          aria-label={t('dama.board')}
          className="absolute top-1/2 left-1/2 grid -translate-1/2 grid-cols-8 grid-rows-8 gap-px overflow-hidden rounded-md bg-[#3a4f66] p-px"
          style={{ width: 'min(100cqw, 100cqh)', height: 'min(100cqw, 100cqh)' }}
        >
          {rows.map((r) =>
            cols.map((c) => {
              const sq = r * 8 + c;
              const piece = board.charAt(sq);
              const color = piece === '.' ? null : (piece.toLowerCase() as 'w' | 'b');
              const king = piece === 'W' || piece === 'B';
              const selectable = legal.some((m) => m.path[0] === sq);
              const target = next.includes(sq);
              const inPath = path.includes(sq);
              return (
                <button
                  key={sq}
                  type="button"
                  aria-label={color ? t('dama.square', { square: squareName(sq), piece: t(`dama.piece.${color}${king ? 'k' : 'm'}`) }) : squareName(sq)}
                  aria-pressed={path[0] === sq}
                  disabled={!myTurn || (!target && !selectable)}
                  onClick={() => onSquare(sq)}
                  className={`relative flex items-center justify-center outline-offset-[-2px] focus-visible:outline-2 focus-visible:outline-focus ${
                    (r + c) % 2 ? 'bg-[#8796a6]' : 'bg-[#97a5b3]'
                  }`}
                >
                  {lastSquares.has(sq) && <span aria-hidden className="absolute inset-0 bg-accent/30" />}
                  {inPath && <span aria-hidden className="absolute inset-0 bg-accent/50" />}
                  {color && (
                    <span
                      aria-hidden
                      className={`relative flex size-[76%] items-center justify-center rounded-full ring-2 ring-inset ${pieceClass[color]} ${jumped.has(sq) ? 'opacity-35' : ''} ${
                        selectable && !path.length ? 'outline-2 outline-offset-1 outline-accent/70' : ''
                      }`}
                    >
                      {king && <span className="size-[42%] rounded-full border-2 border-accent" />}
                    </span>
                  )}
                  {target && <span aria-hidden className="absolute size-[30%] rounded-full bg-accent/85" />}
                </button>
              );
            }),
          )}
        </div>
      </div>
    </div>
  );
}
