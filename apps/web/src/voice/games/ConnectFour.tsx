import { CONNECT_FOUR_COLUMNS, CONNECT_FOUR_ROWS, type ConnectFourActivity } from '@sisoda/shared';
import { useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { primaryButton } from '../../ui';
import { act, type Run } from '../activity';
import { Seat, seatedStatus, useSeats } from './GameSeat';

const columns = [...Array(CONNECT_FOUR_COLUMNS).keys()];
const rows = [...Array(CONNECT_FOUR_ROWS).keys()];
const discColor = { R: 'bg-danger', Y: 'bg-accent' } as const;
const seatDisc = ['R', 'Y'] as const;
const seatRing = ['ring-danger', 'ring-accent'] as const;

function Disc({ disc, className = '', style }: { disc: 'R' | 'Y'; className?: string; style?: CSSProperties }) {
  return <span style={style} className={`block size-full rounded-full ring-2 ring-sunken/25 ring-inset ${discColor[disc]} ${className}`} />;
}

export function ConnectFour({ serverId, activity, canControl, run }: { serverId: string; activity: ConnectFourActivity; canControl: boolean; run: Run }) {
  const { t } = useTranslation('voice');
  const { channelId, players, board, turn, winner, winLine, lastMove, score, round } = activity;
  const { seat, full, nameOf, names, seatButton } = useSeats(serverId, activity, canControl, run);
  const myTurn = canControl && seat === turn && winner === null && full;
  const [hover, setHover] = useState<number | null>(null);
  const [focusColumn, setFocusColumn] = useState(Math.floor(CONNECT_FOUR_COLUMNS / 2));
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  // The disc already on the board when this view mounted doesn't fall again (a tile moving to the spotlight remounts).
  const moveKey = lastMove === null ? null : `${round}:${lastMove}:${board}`;
  const [mountedMove] = useState(moveKey);
  const canDrop = (column: number) => myTurn && board[column] === '-';

  const status = seatedStatus(t, { winner, seat, turn, players, nameOf: (i) => nameOf(i, t(`connect4.seat${i as 0 | 1}`)) });

  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>, column: number) {
    const next =
      e.key === 'ArrowLeft' ? column - 1 : e.key === 'ArrowRight' ? column + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? CONNECT_FOUR_COLUMNS - 1 : null;
    if (next === null) return;
    e.preventDefault();
    const target = Math.min(CONNECT_FOUR_COLUMNS - 1, Math.max(0, next));
    setFocusColumn(target);
    buttons.current[target]?.focus();
  }

  return (
    <div className="absolute inset-0 flex flex-col gap-2 p-3 pb-12">
      <div className="mx-auto flex w-full max-w-lg items-center gap-3">
        <Seat
          person={names[0] ?? null}
          active={winner === null && full && turn === 0}
          end={false}
          ring={seatRing[0]}
          label={t('connect4.seat0')}
          mark={<span className={`block size-3 rounded-full ring-2 ring-surface ${discColor[seatDisc[0]]}`} />}
        >
          {seatButton(0)}
        </Seat>
        <p className="shrink-0 font-mono text-lg font-semibold text-text tabular-nums @md:text-xl">
          <span className="sr-only">{t('connect4.score', { red: score[0], yellow: score[1] })}</span>
          <span aria-hidden>
            {score[0]} – {score[1]}
          </span>
        </p>
        <Seat
          person={names[1] ?? null}
          active={winner === null && full && turn === 1}
          end={true}
          ring={seatRing[1]}
          label={t('connect4.seat1')}
          mark={<span className={`block size-3 rounded-full ring-2 ring-surface ${discColor[seatDisc[1]]}`} />}
        >
          {seatButton(1)}
        </Seat>
      </div>
      <div className="flex min-h-7 items-center justify-center gap-3">
        <p role="status" className={`text-sm font-semibold ${winner !== null ? 'text-text' : 'text-muted'}`}>
          {status}
        </p>
        {winner !== null && canControl && seat !== -1 && (
          <button type="button" className={`${primaryButton} h-7 px-3`} onClick={() => void act({ channelId, type: 'reset' }, run)}>
            {t('game.nextRound')}
          </button>
        )}
      </div>
      <div className="relative min-h-0 flex-1" style={{ containerType: 'size' }}>
        <div
          role="group"
          aria-label={t('connect4.board')}
          onMouseLeave={() => setHover(null)}
          className="absolute top-1/2 left-1/2 aspect-square -translate-1/2"
          style={{ width: 'min(100cqw, 100cqh)' }}
        >
          <div aria-hidden className="absolute inset-x-0 top-[calc(100%/7)] bottom-0 rounded-[4%] bg-[var(--sis-tint-0)]" />
          <div className="relative grid size-full grid-cols-7 px-[1.5%] pb-[1.5%]">
            {columns.map((column) => {
              const droppable = canDrop(column);
              const previewing = hover === column && droppable;
              return (
                <button
                  key={column}
                  ref={(element) => {
                    buttons.current[column] = element;
                  }}
                  type="button"
                  tabIndex={column === focusColumn ? 0 : -1}
                  aria-label={t('connect4.column', { n: column + 1 })}
                  aria-disabled={!droppable}
                  onClick={() => droppable && void act({ channelId, type: 'drop', column }, run)}
                  onMouseEnter={() => setHover(column)}
                  onFocus={() => {
                    setFocusColumn(column);
                    setHover(column);
                  }}
                  onBlur={() => setHover(null)}
                  onKeyDown={(e) => onKeyDown(e, column)}
                  className={`grid grid-rows-7 rounded-md outline-offset-2 focus-visible:outline-2 focus-visible:outline-focus ${
                    droppable ? 'cursor-pointer' : 'cursor-default'
                  }`}
                >
                  <span className="p-[14%]">{previewing && <Disc disc={seatDisc[seat as 0 | 1]} className="opacity-80" />}</span>
                  {rows.map((row) => {
                    const index = row * CONNECT_FOUR_COLUMNS + column;
                    const cell = board[index];
                    const winning = winLine?.includes(index) ?? false;
                    const falling = index === lastMove && moveKey !== mountedMove;
                    return (
                      <span key={row} className="p-[11%]">
                        {cell === 'R' || cell === 'Y' ? (
                          <Disc
                            disc={cell}
                            style={falling ? ({ '--sis-drop-rows': row + 1 } as CSSProperties) : undefined}
                            className={`${falling ? 'sis-drop' : ''} ${
                              winning ? 'outline-3 outline-offset-2 outline-text' : winLine ? 'opacity-45' : ''
                            }`}
                          />
                        ) : (
                          <span className="block size-full rounded-full bg-sunken" />
                        )}
                      </span>
                    );
                  })}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
