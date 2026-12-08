import { isWild, okeyFace, okeyOf, OKEY_SEATS, type OkeyActivity, type OkeyMove } from '@sisoda/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { primaryButton, secondaryButton } from '../../ui';
import { act, type Run } from '../activity';
import { Seat, useSeats } from './GameSeat';

// Tile faces are light in every theme, so the four colors are dark enough to read on them.
export const okeyInk = { r: '#ab4137', y: '#94640f', b: '#2f5f8f', k: '#1c232b' } as const;

export function useTileName() {
  const { t } = useTranslation('voice');
  return (tile: string) => {
    const face = okeyFace(tile);
    return face ? t('okey.tile', { color: t(`okey.colors.${face.color}`), number: face.number }) : t('okey.falseJoker');
  };
}

export function OkeyTile({ tile, small = false, wild = false }: { tile: string; small?: boolean; wild?: boolean }) {
  const face = okeyFace(tile);
  return (
    <span
      aria-hidden
      className={`flex shrink-0 flex-col items-center justify-center rounded-md bg-[#f4f6f8] leading-none font-bold ring-1 ring-[#8a95a2] ${
        small ? 'h-9 w-6.5 text-sm' : 'h-12 w-8.5 text-lg @md:h-14 @md:w-10 @md:text-xl'
      } ${wild ? 'outline-2 outline-offset-1 outline-accent' : ''}`}
      style={{ color: face ? okeyInk[face.color] : okeyInk.k }}
    >
      {face ? face.number : '★'}
      <span className={`mt-1 rounded-full ${small ? 'size-1' : 'size-1.5'}`} style={{ background: face ? okeyInk[face.color] : 'transparent' }} />
    </span>
  );
}

export const sortBy = {
  runs: (a: string, b: string) => (okeyFace(a)?.color ?? 'z').localeCompare(okeyFace(b)?.color ?? 'z') || (okeyFace(a)?.number ?? 99) - (okeyFace(b)?.number ?? 99),
  sets: (a: string, b: string) => (okeyFace(a)?.number ?? 99) - (okeyFace(b)?.number ?? 99) || (okeyFace(a)?.color ?? 'z').localeCompare(okeyFace(b)?.color ?? 'z'),
};

export function Okey({ serverId, activity, hand, canControl, run }: { serverId: string; activity: OkeyActivity; hand: string[] | null; canControl: boolean; run: Run }) {
  const { t } = useTranslation('voice');
  const tileName = useTileName();
  const { channelId, players, turn, phase, indicator, discards, pile, hands, result, score } = activity;
  const { seat, full, nameOf, names, seatButton } = useSeats(serverId, activity, canControl, run);
  const [order, setOrder] = useState<string[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const okey = okeyOf(indicator);
  const myTurn = canControl && seat === turn && !result && full;
  const previous = (turn + OKEY_SEATS - 1) % OKEY_SEATS;
  const takeable = discards[previous]?.at(-1) ?? null;
  const seatName = (i: number) => nameOf(i, t('okey.seat', { n: i + 1 }));
  // Keep the player's own arrangement; new tiles go to the end.
  const rack = hand ? [...order.filter((tile) => hand.includes(tile)), ...hand.filter((tile) => !order.includes(tile))] : [];
  const chosen = selected && rack.includes(selected) ? selected : null;

  const send = (move: OkeyMove) => {
    setSelected(null);
    void act({ channelId, type: 'okey', move }, run);
  };

  function moveTile(step: -1 | 1) {
    if (!chosen) return;
    const at = rack.indexOf(chosen);
    const to = at + step;
    if (to < 0 || to >= rack.length) return;
    const next = [...rack];
    [next[at], next[to]] = [next[to]!, next[at]!];
    setOrder(next);
  }

  const status = result
    ? result.winner === null
      ? t('okey.pileEmpty')
      : `${result.winner === seat ? t('game.youWon') : t('game.won', { name: seatName(result.winner) })} · ${t('okey.points', { count: result.points })}${
          result.pairs ? ` · ${t('okey.pairs')}` : ''
        }${result.okeyDiscard ? ` · ${t('okey.okeyDiscard')}` : ''}`
    : players.includes(null)
      ? t('okey.waiting', { count: players.filter((p) => p === null).length })
      : myTurn
        ? t(phase === 'draw' ? 'okey.yourDraw' : 'okey.yourDiscard')
        : t('game.turn', { name: seatName(turn) });

  // Clockwise from the viewer, so the previous seat (whose discard you may take) is last.
  const around = [...Array(OKEY_SEATS).keys()].map((i) => (Math.max(seat, 0) + i) % OKEY_SEATS).filter((i) => i !== seat);

  return (
    <div className="absolute inset-0 flex flex-col gap-2 overflow-y-auto p-3 pb-12">
      <div className="mx-auto grid w-full max-w-2xl grid-cols-1 gap-x-4 gap-y-2 @sm:grid-cols-2">
        {(seat === -1 ? [...Array(OKEY_SEATS).keys()] : [seat, ...around]).map((i) => (
          <div key={i} className="flex min-w-0 items-center gap-2">
            <Seat
              person={names[i] ?? null}
              active={!result && full && turn === i}
              ring="ring-accent"
              label={`${t('okey.tiles', { count: hands[i] ?? 0 })} · ${t('okey.score', { count: score[i] ?? 0 })}`}
            >
              {seatButton(i)}
            </Seat>
            {discards[i]?.length ? (
              <span className="flex items-center gap-1" title={t('okey.lastDiscard')}>
                <span className="sr-only">{t('okey.discardOf', { name: seatName(i), tile: tileName(discards[i].at(-1)!) })}</span>
                <OkeyTile tile={discards[i].at(-1)!} small wild={isWild(discards[i].at(-1)!, okey)} />
              </span>
            ) : null}
          </div>
        ))}
      </div>
      <p role="status" className={`text-center text-sm font-semibold ${result || myTurn ? 'text-text' : 'text-muted'}`}>
        {status}
      </p>
      <div className="flex flex-wrap items-center justify-center gap-4">
        <div className="flex items-center gap-2 text-xs text-muted">
          <span>{t('okey.indicator')}</span>
          <OkeyTile tile={indicator} small />
          <span className="sr-only">{tileName(indicator)}</span>
        </div>
        <button
          type="button"
          className={`${secondaryButton} h-9`}
          disabled={!myTurn || phase !== 'draw' || pile === 0}
          onClick={() => send({ do: 'draw', from: 'pile' })}
        >
          {t('okey.drawPile', { count: pile })}
        </button>
        <button
          type="button"
          className={`${secondaryButton} h-9 gap-2`}
          disabled={!myTurn || phase !== 'draw' || !takeable}
          onClick={() => send({ do: 'draw', from: 'discard' })}
          aria-label={takeable ? t('okey.takeDiscard', { tile: tileName(takeable) }) : t('okey.noDiscard')}
        >
          {t('okey.take')}
          {takeable && <OkeyTile tile={takeable} small wild={isWild(takeable, okey)} />}
        </button>
      </div>
      {result?.tiles.length ? (
        <div role="group" aria-label={t('okey.winningRack')} className="flex flex-wrap justify-center gap-1">
          {result.tiles.map((tile) => (
            <OkeyTile key={tile} tile={tile} small wild={isWild(tile, okey)} />
          ))}
        </div>
      ) : null}
      {result && canControl && seat !== -1 && (
        <button type="button" className={`${primaryButton} self-center`} onClick={() => void act({ channelId, type: 'reset' }, run)}>
          {t('okey.nextHand')}
        </button>
      )}
      {hand && !result && (
        <div className="mt-auto flex flex-col items-center gap-2">
          <div role="group" aria-label={t('okey.rack')} className="flex max-w-xl flex-wrap justify-center gap-1 rounded-lg bg-[var(--sis-tint-3)]/40 p-1.5">
            {rack.map((tile) => (
              <button
                key={tile}
                type="button"
                aria-label={`${tileName(tile)}${isWild(tile, okey) ? `, ${t('okey.wild')}` : ''}`}
                aria-pressed={chosen === tile}
                onClick={() => setSelected(chosen === tile ? null : tile)}
                className={`rounded-md outline-offset-2 focus-visible:outline-2 focus-visible:outline-focus ${chosen === tile ? '-translate-y-1.5' : ''}`}
              >
                <OkeyTile tile={tile} wild={isWild(tile, okey)} />
              </button>
            ))}
          </div>
          <div className="flex flex-wrap justify-center gap-1.5">
            <button type="button" className={`${secondaryButton} h-8 px-2.5`} onClick={() => setOrder([...rack].sort(sortBy.runs))}>
              {t('okey.sortRuns')}
            </button>
            <button type="button" className={`${secondaryButton} h-8 px-2.5`} onClick={() => setOrder([...rack].sort(sortBy.sets))}>
              {t('okey.sortSets')}
            </button>
            <button type="button" className={`${secondaryButton} h-8 px-2.5`} disabled={!chosen} aria-label={t('okey.moveLeft')} onClick={() => moveTile(-1)}>
              ←
            </button>
            <button type="button" className={`${secondaryButton} h-8 px-2.5`} disabled={!chosen} aria-label={t('okey.moveRight')} onClick={() => moveTile(1)}>
              →
            </button>
            <button
              type="button"
              className={`${primaryButton} h-8 px-3`}
              disabled={!myTurn || phase !== 'discard' || !chosen}
              onClick={() => chosen && send({ do: 'discard', tile: chosen })}
            >
              {t('okey.discard')}
            </button>
            <button
              type="button"
              className={`${secondaryButton} h-8 px-3`}
              disabled={!myTurn || phase !== 'discard' || !chosen}
              onClick={() => chosen && send({ do: 'finish', tile: chosen })}
            >
              {t('okey.finish')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
