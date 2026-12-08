import { tavlaLegalSteps, type TavlaActivity, type TavlaFrom, type TavlaTo } from '@sisoda/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { primaryButton } from '../../ui';
import { act, type Run } from '../activity';
import { Seat, seatedStatus, useSeats } from './GameSeat';

const checkerClass = ['bg-[#e8ecf1] ring-[#8a95a2]', 'bg-[#1c232b] ring-[#5b6574]'] as const;
const seatRing = ['ring-text', 'ring-faint'] as const;
const maxShown = 5;

// Pips left to bear everything off: the race count players compare.
function pips(activity: TavlaActivity, seat: 0 | 1) {
  const { points, bar } = activity.board;
  let total = bar[seat] * 25;
  points.forEach((n, i) => {
    if (seat === 0 && n > 0) total += n * (i + 1);
    if (seat === 1 && n < 0) total += -n * (24 - i);
  });
  return total;
}

function Checker({ seat, className = '' }: { seat: 0 | 1; className?: string }) {
  return <span className={`block aspect-square w-full rounded-full ring-1 ring-inset ${checkerClass[seat]} ${className}`} />;
}

function Die({ value, used }: { value: number; used: boolean }) {
  const dots: Record<number, number[]> = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
  return (
    <span className={`grid size-7 grid-cols-3 grid-rows-3 gap-px rounded-md bg-[#e8ecf1] p-1 @md:size-9 ${used ? 'opacity-35' : ''}`}>
      {[...Array(9).keys()].map((i) => (
        <span key={i} className={`m-auto size-1 rounded-full @md:size-1.5 ${dots[value]?.includes(i) ? 'bg-[#1c232b]' : ''}`} />
      ))}
    </span>
  );
}

export function Tavla({ serverId, activity, canControl, run }: { serverId: string; activity: TavlaActivity; canControl: boolean; run: Run }) {
  const { t } = useTranslation('voice');
  const { channelId, players, board, turn, dice, left, moved, passed, winner, points: won, score } = activity;
  const { seat, full, nameOf, names, seatButton } = useSeats(serverId, activity, canControl, run);
  const [selected, setSelected] = useState<TavlaFrom | null>(null);
  const myTurn = canControl && seat === turn && winner === null && full;
  const legal = myTurn && dice ? tavlaLegalSteps(board, turn, left) : [];
  const from = selected !== null && legal.some((s) => s.from === selected) ? selected : board.bar[turn] > 0 && legal.length ? 'bar' : null;
  const targets = legal.filter((s) => s.from === from);
  const viewer: 0 | 1 = seat === 1 ? 1 : 0;
  const seatName = (i: number) => nameOf(i, t(`tavla.seat${i as 0 | 1}`));

  let status = seatedStatus(t, { winner, seat, turn, players, nameOf: seatName });
  if (winner !== null) status = `${status} · ${t(won === 2 ? 'tavla.mars' : 'tavla.single')}`;
  else if (full && !dice) status = myTurn ? t('tavla.roll') : t('tavla.rolling', { name: seatName(turn) });
  const passNote = passed && winner === null ? t('tavla.passed', { name: seatName(passed.seat), dice: passed.dice.join('-') }) : null;

  // Bearing off can take any die at least as high; the smallest such die is the one used.
  function play(to: TavlaTo) {
    const step = targets.filter((s) => s.to === to).sort((a, b) => a.die - b.die)[0];
    if (!step || from === null) return;
    setSelected(null);
    void act({ channelId, type: 'tavla', move: { do: 'step', from: step.from, to: step.to, die: step.die } }, run);
  }

  function onPoint(point: number) {
    if (targets.some((s) => s.to === point)) return play(point);
    setSelected(legal.some((s) => s.from === point) && selected !== point ? point : null);
  }

  // Viewer's own home at the bottom right; the top row runs the other way.
  const quarter = (start: number, step: 1 | -1) => [...Array(6).keys()].map((i) => start + i * step);
  const rows =
    viewer === 0
      ? { top: [quarter(12, 1), quarter(18, 1)], bottom: [quarter(11, -1), quarter(5, -1)] }
      : { top: [quarter(11, -1), quarter(5, -1)], bottom: [quarter(12, 1), quarter(18, 1)] };
  const lastTo = new Set(moved.flatMap((s) => (typeof s.to === 'number' ? [s.to] : [])));

  function pointButton(point: number, top: boolean, shade: boolean) {
    const n = board.points[point]!;
    const owner = n > 0 ? 0 : 1;
    const count = Math.abs(n);
    const target = targets.some((s) => s.to === point);
    const movable = legal.some((s) => s.from === point);
    const number = viewer === 0 ? point + 1 : 24 - point;
    return (
      <button
        key={point}
        type="button"
        aria-label={t('tavla.point', { n: number, count, side: count ? t(`tavla.seat${owner}`) : '' })}
        aria-pressed={from === point}
        onClick={() => onPoint(point)}
        disabled={!myTurn || (!target && !movable)}
        className={`relative flex min-h-0 min-w-0 flex-col items-center gap-px overflow-hidden px-[6%] outline-offset-1 focus-visible:outline-2 focus-visible:outline-focus ${top ? '' : 'flex-col-reverse'}`}
      >
        <span
          aria-hidden
          className={`absolute inset-x-[4%] ${top ? 'top-0' : 'bottom-0'} h-[88%] ${shade ? 'bg-[var(--sis-tint-3)]' : 'bg-[var(--sis-tint-0)]'} ${target ? 'opacity-100' : 'opacity-70'}`}
          style={{ clipPath: top ? 'polygon(0 0, 100% 0, 50% 100%)' : 'polygon(0 100%, 100% 100%, 50% 0)' }}
        />
        {target && <span aria-hidden className={`absolute inset-x-[30%] ${top ? 'bottom-[4%]' : 'top-[4%]'} aspect-square rounded-full bg-accent`} />}
        {[...Array(Math.min(count, maxShown)).keys()].map((i) => (
          <span key={i} className="relative w-full">
            <Checker
              seat={owner}
              className={`${from === point && i === Math.min(count, maxShown) - 1 ? 'outline-2 outline-offset-1 outline-accent' : ''} ${
                lastTo.has(point) && i === Math.min(count, maxShown) - 1 ? 'ring-2 ring-accent' : ''
              }`}
            />
            {count > maxShown && i === maxShown - 1 && (
              <span className={`absolute inset-0 flex items-center justify-center text-[10px] font-bold @md:text-xs ${owner === 0 ? 'text-[#1c232b]' : 'text-[#e8ecf1]'}`}>
                {count}
              </span>
            )}
          </span>
        ))}
      </button>
    );
  }

  const half = (points: number[], top: boolean, first: boolean) => (
    <div className="grid min-h-0 grid-cols-6">
      {points.map((point, i) => (
        pointButton(point, top, (i + (first ? 0 : 1) + (top ? 0 : 1)) % 2 === 0)
      ))}
    </div>
  );

  const barSeat = (s: 0 | 1) => (
    <button
      type="button"
      aria-label={t('tavla.bar', { count: board.bar[s], side: t(`tavla.seat${s}`) })}
      disabled={!myTurn || s !== turn || !legal.some((st) => st.from === 'bar')}
      onClick={() => setSelected('bar')}
      className="flex w-full flex-col items-center gap-px"
    >
      {[...Array(Math.min(board.bar[s], 3)).keys()].map((i) => (
        <Checker key={i} seat={s} className={from === 'bar' && s === turn ? 'outline-2 outline-accent' : ''} />
      ))}
      {board.bar[s] > 3 && <span className="text-[10px] font-bold text-text">{board.bar[s]}</span>}
    </button>
  );

  const offTarget = targets.some((s) => s.to === 'off');
  const tray = (s: 0 | 1, top: boolean) => (
    <div className={`flex flex-1 flex-col gap-[2px] ${top ? 'justify-start' : 'justify-end'}`} aria-label={t('tavla.off', { count: board.off[s], side: t(`tavla.seat${s}`) })}>
      {[...Array(board.off[s]).keys()].map((i) => (
        <span key={i} className={`block h-[3px] w-full rounded-sm @md:h-1 ${s === 0 ? 'bg-[#e8ecf1]' : 'bg-[#1c232b] ring-1 ring-[#5b6574]'}`} />
      ))}
    </div>
  );

  const seatProps = (i: 0 | 1) => ({
    person: names[i] ?? null,
    active: winner === null && full && turn === i,
    ring: seatRing[i],
    label: `${t(`tavla.seat${i}`)} · ${t('tavla.pips', { count: pips(activity, i) })}`,
    mark: <Checker seat={i} className="size-3" />,
  });

  return (
    <div className="absolute inset-0 flex flex-col gap-2 p-3 pb-12">
      <div className="mx-auto flex w-full max-w-xl items-center gap-3">
        <Seat {...seatProps(0)}>{seatButton(0)}</Seat>
        <p className="shrink-0 font-mono text-lg font-semibold text-text tabular-nums @md:text-xl">
          <span className="sr-only">{t('tavla.score', { white: score[0], black: score[1] })}</span>
          <span aria-hidden>
            {score[0]} – {score[1]}
          </span>
        </p>
        <Seat {...seatProps(1)} end>
          {seatButton(1)}
        </Seat>
      </div>
      <div className="flex min-h-7 flex-wrap items-center justify-center gap-x-3 gap-y-1">
        <p role="status" className={`text-sm font-semibold ${winner !== null || myTurn ? 'text-text' : 'text-muted'}`}>
          {status}
        </p>
        {passNote && <p className="text-xs text-muted">{passNote}</p>}
        {myTurn && !dice && (
          <button type="button" className={`${primaryButton} h-7 px-3`} onClick={() => void act({ channelId, type: 'tavla', move: { do: 'roll' } }, run)}>
            {t('tavla.rollButton')}
          </button>
        )}
        {winner !== null && canControl && seat !== -1 && (
          <button type="button" className={`${primaryButton} h-7 px-3`} onClick={() => void act({ channelId, type: 'reset' }, run)}>
            {t('game.nextRound')}
          </button>
        )}
      </div>
      <div className="relative min-h-0 flex-1" style={{ containerType: 'size' }}>
        <div
          role="group"
          aria-label={t('tavla.board')}
          className="absolute top-1/2 left-1/2 flex -translate-1/2 gap-[1%] rounded-[2%] bg-raised p-[1.2%]"
          style={{ width: 'min(100cqw, 128cqh)', aspectRatio: '1.28' }}
        >
          {([0, 1] as const).map((side) => (
            <div key={side} className="contents">
              <div className="grid min-w-0 flex-1 grid-rows-[1fr_8%_1fr] rounded-[1.5%] bg-sunken px-[1%]">
                {half(rows.top[side]!, true, side === 0)}
                <div className="flex items-center justify-center gap-1.5">
                  {side === 1 &&
                    dice &&
                    (() => {
                      const all = dice[0] === dice[1] ? [dice[0], dice[0], dice[0], dice[0]] : [...dice];
                      const remaining = [...left];
                      return all.map((value, i) => {
                        const at = remaining.indexOf(value);
                        if (at !== -1) remaining.splice(at, 1);
                        return <Die key={i} value={value} used={at === -1} />;
                      });
                    })()}
                </div>
                {half(rows.bottom[side]!, false, side === 0)}
              </div>
              {side === 0 && (
                <div className="flex w-[6%] flex-col justify-between rounded-[1.5%] bg-base py-[1%]" aria-label={t('tavla.barLabel')}>
                  {barSeat(viewer === 0 ? 1 : 0)}
                  {barSeat(viewer)}
                </div>
              )}
            </div>
          ))}
          <button
            type="button"
            aria-label={t('tavla.bearOff')}
            disabled={!offTarget}
            onClick={() => play('off')}
            className={`flex w-[6%] flex-col gap-[4%] rounded-[1.5%] p-[0.8%] ${offTarget ? 'bg-accent-soft outline-2 outline-accent' : 'bg-base'}`}
          >
            {tray(viewer === 0 ? 1 : 0, true)}
            <span className="h-[4%]" />
            {tray(viewer, false)}
          </button>
        </div>
      </div>
    </div>
  );
}
