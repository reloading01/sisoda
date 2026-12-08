import type { PistiActivity } from '@sisoda/shared';
import { useTranslation } from 'react-i18next';
import { primaryButton } from '../../ui';
import { act, type Run } from '../activity';
import { CardBack, PlayingCard, useCardName } from './Cards';
import { Seat, seatedStatus, useSeats } from './GameSeat';

const seatRing = ['ring-accent', 'ring-[var(--sis-tint-0)]'] as const;
const pileShown = 5;

export function Pisti({
  serverId,
  activity,
  hand,
  canControl,
  run,
}: {
  serverId: string;
  activity: PistiActivity;
  hand: string[] | null;
  canControl: boolean;
  run: Run;
}) {
  const { t } = useTranslation('voice');
  const cardName = useCardName();
  const { channelId, players, turn, pile, faceDown, deck, hands, taken, pisti, lastTake, result, winner, score } = activity;
  const { seat, full, nameOf, names, seatButton } = useSeats(serverId, activity, canControl, run);
  const myTurn = canControl && seat === turn && winner === null && full;
  const seatName = (i: number) => nameOf(i, t(`pisti.seat${i as 0 | 1}`));
  const status = seatedStatus(t, { winner, seat, turn, players, nameOf: seatName });
  // Players see their own hand at the bottom; viewers see seat 0 there.
  const bottom: 0 | 1 = seat === 1 ? 1 : 0;
  const top: 0 | 1 = bottom === 0 ? 1 : 0;
  const shown = pile.slice(-pileShown);

  const backs = (count: number, label: string) => (
    <div role="img" aria-label={label} className="flex justify-center -space-x-6 @md:-space-x-8">
      {[...Array(count).keys()].map((i) => (
        <CardBack key={i} size="sm" />
      ))}
    </div>
  );

  return (
    <div className="absolute inset-0 flex flex-col gap-2 overflow-y-auto p-3 pb-12">
      <div className="mx-auto flex w-full max-w-xl items-center gap-3">
        {([0, 1] as const).map((i) => (
          <Seat
            key={i}
            end={i === 1}
            person={names[i] ?? null}
            active={winner === null && full && turn === i}
            ring={seatRing[i]}
            label={t('pisti.taken', { count: taken[i], pisti: pisti[i] })}
          >
            {seatButton(i)}
          </Seat>
        ))}
      </div>
      <p className="text-center font-mono text-sm font-semibold text-text tabular-nums">
        <span className="sr-only">{t('pisti.score', { first: score[0], second: score[1] })}</span>
        <span aria-hidden>
          {score[0]} – {score[1]}
        </span>
      </p>
      <p role="status" className={`text-center text-sm font-semibold ${winner !== null || myTurn ? 'text-text' : 'text-muted'}`}>
        {status}
      </p>

      {result ? (
        <div className="mx-auto flex w-full max-w-sm flex-col gap-3">
          <table className="w-full text-sm">
            <caption className="sr-only">{t('pisti.resultTitle')}</caption>
            <thead>
              <tr className="text-xs text-muted">
                <th scope="col" className="text-left font-medium" />
                {([0, 1] as const).map((i) => (
                  <th key={i} scope="col" className="max-w-24 truncate px-2 text-right font-medium">
                    {seatName(i)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(['cards', 'pisti', 'special', 'most', 'total'] as const).map((row) => (
                <tr key={row} className={row === 'total' ? 'border-t border-border font-semibold text-text' : 'text-muted'}>
                  <th scope="row" className="py-0.5 text-left font-normal">
                    {t(`pisti.rows.${row}`)}
                  </th>
                  {result.map((tally, i) => (
                    <td key={i} className="px-2 text-right tabular-nums">
                      {tally[row]}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {canControl && seat !== -1 && (
            <button type="button" className={`${primaryButton} self-center`} onClick={() => void act({ channelId, type: 'reset' }, run)}>
              {t('pisti.nextHand')}
            </button>
          )}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-between gap-3">
          {backs(hands[top], t('pisti.handOf', { name: seatName(top), count: hands[top] }))}
          <div className="flex items-center gap-6">
            <div className="flex flex-col items-center gap-1" aria-label={t('pisti.deck', { count: deck })} role="img">
              {deck > 0 ? <CardBack /> : <span className="h-16 w-11 rounded-md border border-dashed border-border @md:h-20 @md:w-14" />}
              <span className="text-xs text-muted tabular-nums">{deck}</span>
            </div>
            <div
              role="group"
              aria-label={t('pisti.table', { count: pile.length + faceDown })}
              className="relative flex h-20 min-w-24 items-center justify-center @md:h-24"
            >
              {faceDown > 0 && <CardBack className="absolute -rotate-6" />}
              {shown.map((card, i) => (
                <span
                  key={`${card}-${i}`}
                  className="absolute"
                  style={{ transform: `translateX(${(i - (shown.length - 1)) * 10}px) rotate(${(i - (shown.length - 1)) * 4}deg)` }}
                >
                  <PlayingCard card={card} />
                </span>
              ))}
              {pile.length > 0 && <span className="sr-only">{t('pisti.top', { card: cardName(pile.at(-1)!) })}</span>}
              {pile.length === 0 && faceDown === 0 && <span className="text-xs text-faint">{t('pisti.empty')}</span>}
            </div>
          </div>
          <p className="min-h-5 text-xs text-muted" aria-live="polite">
            {lastTake &&
              (lastTake.pisti
                ? t('pisti.pistiBy', { name: seatName(lastTake.seat), points: lastTake.pisti })
                : t('pisti.takeBy', { name: seatName(lastTake.seat), count: lastTake.cards }))}
          </p>
          {seat === -1 || !hand ? (
            backs(hands[bottom], t('pisti.handOf', { name: seatName(bottom), count: hands[bottom] }))
          ) : (
            <div role="group" aria-label={t('pisti.yourHand')} className="flex justify-center gap-1.5">
              {hand.map((card) => (
                <button
                  key={card}
                  type="button"
                  aria-label={cardName(card)}
                  disabled={!myTurn}
                  onClick={() => void act({ channelId, type: 'pisti', card }, run)}
                  className={`rounded-md outline-offset-2 transition-transform focus-visible:outline-2 focus-visible:outline-focus ${
                    myTurn ? 'cursor-pointer hover:ring-2 hover:ring-accent' : 'opacity-80'
                  }`}
                >
                  <PlayingCard card={card} />
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
