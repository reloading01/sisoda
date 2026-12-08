import { advanceDue, chessLegalMoves, chessSeatOf, chessTimeLeft, chessWhiteSeat, inCheck, squareName, type ChessActivity, type ChessPromotion } from '@sisoda/shared';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNow } from '../../format';
import { ghostButton, primaryButton } from '../../ui';
import { act, type Run } from '../activity';
import { DrawResign, Seat, useSeats } from './GameSeat';

// Filled glyphs for both sides, told apart by fill and outline; the text variation selector keeps them out of emoji fonts.
const glyph: Record<string, string> = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
const pieceStyle = {
  w: { color: '#f4f6f8', WebkitTextStroke: '1.2px #1c232b' },
  b: { color: '#1c232b', WebkitTextStroke: '1px #8a95a2' },
} as const;
const promotions: ChessPromotion[] = ['q', 'r', 'b', 'n'];

function clockText(ms: number) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function Chess({ serverId, activity, skew, canControl, run }: { serverId: string; activity: ChessActivity; skew: number; canControl: boolean; run: Run }) {
  const { t } = useTranslation('voice');
  const { channelId, players, position, moves, lastMove, result, drawOffer, clock, score, round } = activity;
  const { seat, full, nameOf, names, seatButton } = useSeats(serverId, activity, canControl, run);
  const [selected, setSelected] = useState<number | null>(null);
  const [promoting, setPromoting] = useState<{ from: number; to: number } | null>(null);
  const now = useNow(!!clock?.since && !result) + skew;
  const turnSeat = chessSeatOf(activity, position.turn);
  const myColor = seat === -1 ? null : chessWhiteSeat(round) === seat ? 'w' : 'b';
  const myTurn = canControl && seat === turnSeat && !result && full;
  const legal = myTurn ? chessLegalMoves(position) : [];
  const targets = selected === null ? [] : legal.filter((m) => m.from === selected);
  const flipped = myColor === 'b';
  const checked = !result || result.reason === 'checkmate' ? (inCheck(position) ? position.board.indexOf(position.turn === 'w' ? 'K' : 'k') : -1) : -1;
  const seatName = (i: number) => nameOf(i, t(i === chessWhiteSeat(round) ? 'chess.white' : 'chess.black'));
  const timeLeft = (i: 0 | 1) => chessTimeLeft(activity, i, now);

  // Anyone in the room may report a flag fall; the API checks the clock itself.
  const flagSent = useRef<{ key: string; at: number } | null>(null);
  const onTurnLeft = timeLeft(turnSeat);
  useEffect(() => {
    const since = clock?.since;
    if (!canControl || onTurnLeft === null || onTurnLeft > 0 || result || !since || !advanceDue(flagSent.current, since, now)) return;
    flagSent.current = { key: since, at: now };
    void act({ channelId, type: 'advance' }, run);
  }, [canControl, onTurnLeft, result, clock?.since, now, channelId, run]);

  const send = (move: { from: number; to: number; promotion?: ChessPromotion }) => {
    setSelected(null);
    setPromoting(null);
    void act({ channelId, type: 'chess', move: { do: 'move', ...move } }, run);
  };

  function onSquare(sq: number) {
    const move = targets.filter((m) => m.to === sq);
    if (move.length > 1) return setPromoting({ from: selected!, to: sq });
    if (move.length === 1) return send(move[0]!);
    setSelected(legal.some((m) => m.from === sq) && selected !== sq ? sq : null);
  }

  const status = result
    ? result.winner === null
      ? t(`chess.drawBy.${result.reason as 'stalemate'}`)
      : `${result.winner === seat ? t('game.youWon') : t('game.won', { name: seatName(result.winner) })} · ${t(`chess.winBy.${result.reason as 'checkmate'}`)}`
    : players.includes(null)
      ? players.every((p) => p === null)
        ? t('game.noPlayers')
        : t('game.waiting')
      : `${turnSeat === seat ? t('game.yourTurn') : t('game.turn', { name: seatName(turnSeat) })}${checked !== -1 ? ` · ${t('chess.check')}` : ''}`;

  const seatView = (i: 0 | 1) => {
    const left = timeLeft(i);
    const color = chessWhiteSeat(round) === i ? 'w' : 'b';
    return (
      <Seat
        end={i === 1}
        person={names[i] ?? null}
        active={!result && full && turnSeat === i}
        ring={color === 'w' ? 'ring-text' : 'ring-faint'}
        mark={<span className="block size-3 rounded-full ring-1 ring-sunken" style={{ background: pieceStyle[color].color }} />}
        label={
          <>
            {t(color === 'w' ? 'chess.white' : 'chess.black')}
            {left !== null && (
              <span className={`font-mono font-semibold tabular-nums ${left < 20_000 && turnSeat === i && !result ? 'text-danger' : 'text-text'}`}>
                {clockText(left)}
              </span>
            )}
          </>
        }
      >
        {seatButton(i)}
      </Seat>
    );
  };

  const rows = [...Array(8).keys()].map((r) => (flipped ? 7 - r : r));
  const cols = [...Array(8).keys()].map((c) => (flipped ? 7 - c : c));

  return (
    <div className="absolute inset-0 flex flex-col gap-2 p-3 pb-12">
      <div className="mx-auto flex w-full max-w-xl items-center gap-3">
        {seatView(0)}
        <p className="shrink-0 font-mono text-lg font-semibold text-text tabular-nums @md:text-xl">
          <span className="sr-only">{t('chess.score', { first: score[0], second: score[1] })}</span>
          <span aria-hidden>
            {score[0]} – {score[1]}
          </span>
        </p>
        {seatView(1)}
      </div>
      <div className="flex min-h-7 flex-wrap items-center justify-center gap-x-2 gap-y-1">
        <p role="status" className={`text-sm font-semibold ${result || myTurn ? 'text-text' : 'text-muted'}`}>
          {status}
        </p>
        {result && canControl && seat !== -1 && (
          <button type="button" className={`${primaryButton} h-7 px-3`} onClick={() => void act({ channelId, type: 'reset' }, run)}>
            {t('chess.rematch')}
          </button>
        )}
        {!result && full && seat !== -1 && canControl && (
          <DrawResign
            drawOffer={drawOffer}
            seat={seat}
            onDraw={() => void act({ channelId, type: 'chess', move: { do: 'draw' } }, run)}
            onResign={() => void act({ channelId, type: 'chess', move: { do: 'resign' } }, run)}
          />
        )}
      </div>
      {drawOffer !== null && drawOffer !== seat && !result && <p className="text-center text-xs text-muted">{t('game.offerFrom', { name: seatName(drawOffer) })}</p>}
      <div className="flex min-h-0 flex-1 gap-3">
        <div className="relative min-h-0 min-w-0 flex-1" style={{ containerType: 'size' }}>
          <div
            role="group"
            aria-label={t('chess.board')}
            className="absolute top-1/2 left-1/2 grid -translate-1/2 grid-cols-8 grid-rows-8 overflow-hidden rounded-md"
            style={{ width: 'min(100cqw, 100cqh)', height: 'min(100cqw, 100cqh)' }}
          >
            {rows.map((r) =>
              cols.map((c) => {
                const sq = r * 8 + c;
                const piece = position.board.charAt(sq);
                const color = piece === '.' ? null : piece === piece.toUpperCase() ? 'w' : 'b';
                const target = targets.some((m) => m.to === sq);
                const dark = (r + c) % 2 === 1;
                const last = lastMove && (lastMove.from === sq || lastMove.to === sq);
                const name = squareName(sq);
                return (
                  <button
                    key={sq}
                    type="button"
                    aria-label={color ? t('chess.square', { square: name, piece: t(`chess.pieces.${color}${piece.toLowerCase() as 'p'}`) }) : name}
                    aria-pressed={selected === sq}
                    disabled={!myTurn || (!target && !legal.some((m) => m.from === sq))}
                    onClick={() => onSquare(sq)}
                    className={`relative flex items-center justify-center text-[min(9cqw,9cqh)] leading-none outline-offset-[-2px] focus-visible:outline-2 focus-visible:outline-focus ${
                      dark ? 'bg-[#4f6b8a]' : 'bg-[#a5afbb]'
                    }`}
                  >
                    {last && <span aria-hidden className="absolute inset-0 bg-accent/35" />}
                    {selected === sq && <span aria-hidden className="absolute inset-0 bg-accent/55" />}
                    {checked === sq && <span aria-hidden className="absolute inset-[6%] rounded-full ring-4 ring-danger" />}
                    {color && (
                      <span aria-hidden className="relative select-none" style={pieceStyle[color]}>
                        {`${glyph[piece.toLowerCase()]}︎`}
                      </span>
                    )}
                    {target && (
                      <span aria-hidden className={`absolute rounded-full ${color ? 'inset-[8%] ring-4 ring-accent/80' : 'size-[28%] bg-accent/80'}`} />
                    )}
                    {(flipped ? c === 7 : c === 0) && (
                      <span aria-hidden className={`absolute top-0.5 left-0.5 text-[9px] font-semibold ${dark ? 'text-[#a5afbb]' : 'text-[#4f6b8a]'}`}>
                        {name.charAt(1)}
                      </span>
                    )}
                    {(flipped ? r === 0 : r === 7) && (
                      <span aria-hidden className={`absolute right-0.5 bottom-0 text-[9px] font-semibold ${dark ? 'text-[#a5afbb]' : 'text-[#4f6b8a]'}`}>
                        {name.charAt(0)}
                      </span>
                    )}
                  </button>
                );
              }),
            )}
          </div>
          {promoting && (
            <div role="dialog" aria-label={t('chess.promote')} className="absolute inset-x-0 bottom-0 mx-auto flex w-fit gap-1 rounded-lg bg-surface p-1.5 shadow-[var(--sis-shadow)]">
              {promotions.map((p) => (
                <button
                  key={p}
                  type="button"
                  aria-label={t(`chess.pieces.${myColor ?? 'w'}${p}`)}
                  onClick={() => send({ ...promoting, promotion: p })}
                  className="flex size-11 items-center justify-center rounded-md bg-[#a5afbb] text-3xl hover:bg-[#b5bfca]"
                >
                  <span style={pieceStyle[myColor ?? 'w']}>{`${glyph[p]}︎`}</span>
                </button>
              ))}
              <button type="button" className={`${ghostButton} h-11 px-2`} onClick={() => setPromoting(null)}>
                {t('activity.cancel')}
              </button>
            </div>
          )}
        </div>
        <ol aria-label={t('chess.moves')} className="hidden w-32 shrink-0 auto-rows-min grid-cols-[auto_1fr_1fr] gap-x-2 overflow-y-auto font-mono text-xs text-muted @2xl:grid">
          {[...Array(Math.ceil(moves.length / 2)).keys()].map((i) => (
            <li key={i} className="contents">
              <span className="text-faint">{i + 1}.</span>
              <span className="text-text">{moves[i * 2]}</span>
              <span className="text-text">{moves[i * 2 + 1] ?? ''}</span>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
