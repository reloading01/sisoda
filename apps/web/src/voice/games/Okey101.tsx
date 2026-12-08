import {
  isWild,
  okey101Extend,
  okey101Meld,
  okey101Points,
  OKEY101_OPEN_PAIRS,
  OKEY101_OPEN_POINTS,
  okeyOf,
  OKEY_SEATS,
  type Okey101Activity,
  type Okey101Move,
} from '@sisoda/shared';
import { useState, type DragEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { primaryButton, secondaryButton } from '../../ui';
import { act, type Run } from '../activity';
import { Seat, useSeats } from './GameSeat';
import { OkeyTile, sortBy, useTileName } from './Okey';

export function Okey101({ serverId, activity, hand, canControl, run }: { serverId: string; activity: Okey101Activity; hand: string[] | null; canControl: boolean; run: Run }) {
  const { t } = useTranslation('voice');
  const tileName = useTileName();
  const { channelId, players, turn, phase, indicator, discards, pile, hands, melds, opened, openedWith, taken, laid, penalties, result, rounds, round, sheet, score } = activity;
  const { seat, full, nameOf, names, seatButton } = useSeats(serverId, activity, canControl, run);
  const [order, setOrder] = useState<string[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [staged, setStaged] = useState<string[][]>([]);
  const [dragged, setDragged] = useState<string | null>(null);
  const okey = okeyOf(indicator);
  const myTurn = canControl && seat === turn && !result && full;
  const playing = myTurn && phase === 'play';
  const mine = seat === -1 ? null : opened[seat];
  const previous = (turn + OKEY_SEATS - 1) % OKEY_SEATS;
  const takeable = discards[previous]?.at(-1) ?? null;
  const seatName = (i: number) => nameOf(i, t('okey.seat', { n: i + 1 }));
  const groups = playing ? staged.filter((g) => g.every((tile) => hand?.includes(tile))) : [];
  const grouped = groups.flat();
  // Keep the player's own arrangement; new tiles go to the end.
  const all = hand ? [...order.filter((tile) => hand.includes(tile)), ...hand.filter((tile) => !order.includes(tile))] : [];
  const rack = all.filter((tile) => !grouped.includes(tile));
  const chosen = selected.filter((tile) => rack.includes(tile));
  const picked = chosen.length > 0 ? okey101Meld(chosen, okey) : null;
  const read = groups.map((g) => okey101Meld(g, okey)!);
  const pairsRoute = read.length > 0 && read.every((m) => m.kind === 'pair');
  const total = pairsRoute ? read.length : read.reduce((sum, m) => sum + okey101Points(m, okey), 0);
  const whole = rack.length === 1 && read.length > 0 && !pairsRoute;
  const canOpen =
    playing && !mine && read.length > 0 && rack.length >= 1 && (!taken || grouped.includes(taken)) && (pairsRoute ? total >= OKEY101_OPEN_PAIRS : total >= OKEY101_OPEN_POINTS || whole) && (pairsRoute || read.every((m) => m.kind !== 'pair'));
  const over = result !== null && round >= rounds;
  const best = Math.min(...score);

  const send = (move: Okey101Move) => {
    setSelected([]);
    void act({ channelId, type: 'okey101', move }, run);
  };

  function moveTile(tile: string, to: number) {
    const next = all.filter((t) => t !== tile);
    next.splice(to, 0, tile);
    setOrder(next);
  }

  function onDrop(e: DragEvent, target: string) {
    e.preventDefault();
    if (dragged && dragged !== target) moveTile(dragged, all.indexOf(target));
    setDragged(null);
  }

  const toggle = (tile: string) => setSelected(chosen.includes(tile) ? chosen.filter((t) => t !== tile) : [...chosen, tile]);

  const reason = result
    ? result.winner === null
      ? t(result.reason === 'pile' ? 'okey.pileEmpty' : 'okey101.allPairs')
      : [
          result.winner === seat ? t('game.youWon') : t('game.won', { name: seatName(result.winner) }),
          result.direct ? t('okey101.direct') : null,
          opened[result.winner] === 'pairs' ? t('okey.pairs') : null,
          result.okeyDiscard ? t('okey.okeyDiscard') : null,
        ]
          .filter(Boolean)
          .join(' · ')
    : null;
  const status = result
    ? over
      ? `${reason} · ${t('okey101.gameOver', { name: score.flatMap((s, i) => (s === best ? [seatName(i)] : [])).join(', ') })}`
      : reason
    : players.includes(null)
      ? t('okey.waiting', { count: players.filter((p) => p === null).length })
      : myTurn
        ? phase === 'draw'
          ? t('okey.yourDraw')
          : taken
            ? t('okey101.useTaken', { tile: tileName(taken) })
            : t(mine ? 'okey101.yourPlay' : 'okey101.yourOpen')
        : t('game.turn', { name: seatName(turn) });

  const openedLabel = (i: number) =>
    opened[i] === 'pairs' ? t('okey101.openedPairs', { count: openedWith[i] }) : opened[i] ? t('okey101.openedMelds', { count: openedWith[i] }) : t('okey101.notOpened');

  // Clockwise from the viewer, so the previous seat (whose discard you may take) is last.
  const around = [...Array(OKEY_SEATS).keys()].map((i) => (Math.max(seat, 0) + i) % OKEY_SEATS).filter((i) => i !== seat);
  const single = chosen.length === 1 ? chosen[0]! : null;

  return (
    <div className="absolute inset-0 flex flex-col gap-2 overflow-y-auto p-3 pb-12">
      <p className="text-center text-xs text-muted">{t('okey101.round', { round, rounds })}</p>
      <div className="mx-auto grid w-full max-w-2xl grid-cols-1 gap-x-4 gap-y-2 @sm:grid-cols-2">
        {(seat === -1 ? [...Array(OKEY_SEATS).keys()] : [seat, ...around]).map((i) => (
          <div key={i} className="flex min-w-0 items-center gap-2">
            <Seat
              person={names[i] ?? null}
              active={!result && full && turn === i}
              ring="ring-accent"
              label={`${t('okey.tiles', { count: hands[i] ?? 0 })} · ${openedLabel(i)}${penalties[i] ? ` · ${t('okey101.penalty', { count: penalties[i] })}` : ''}`}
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
      {!result && (
        <div className="flex flex-wrap items-center justify-center gap-4">
          <div className="flex items-center gap-2 text-xs text-muted">
            <span>{t('okey.indicator')}</span>
            <OkeyTile tile={indicator} small />
            <span className="sr-only">{tileName(indicator)}</span>
          </div>
          <button type="button" className={`${secondaryButton} h-9`} disabled={!myTurn || phase !== 'draw'} onClick={() => send({ do: 'draw', from: 'pile' })}>
            {pile > 0 ? t('okey.drawPile', { count: pile }) : t('okey101.closeHand')}
          </button>
          {taken && myTurn ? (
            <button type="button" className={`${secondaryButton} h-9 gap-2`} disabled={laid} onClick={() => send({ do: 'return' })}>
              {t('okey101.putBack')}
              <OkeyTile tile={taken} small wild={isWild(taken, okey)} />
            </button>
          ) : (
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
          )}
        </div>
      )}

      <section aria-label={t('okey101.table')} className="mx-auto flex w-full max-w-2xl flex-col gap-1.5">
        {[...Array(OKEY_SEATS).keys()]
          .filter((i) => melds.some((m) => m.owner === i))
          .map((i) => (
            <div key={i} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <span className="w-full truncate text-xs font-medium text-muted @sm:w-24">{seatName(i)}</span>
              {melds.map((meld, index) =>
                meld.owner !== i ? null : (
                  <button
                    key={index}
                    type="button"
                    disabled={!playing || !mine || !single || !okey101Extend(meld, single, okey)}
                    onClick={() => single && send({ do: 'add', meld: index, tile: single })}
                    aria-label={t('okey101.meldOf', { tiles: meld.tiles.map(tileName).join(', ') })}
                    className="flex gap-0.5 rounded-md p-0.5 enabled:bg-[var(--sis-tint-3)]/40 enabled:outline-1 enabled:outline-accent enabled:hover:bg-hover disabled:cursor-default"
                  >
                    {meld.tiles.map((tile) => (
                      <OkeyTile key={tile} tile={tile} small wild={isWild(tile, okey)} />
                    ))}
                  </button>
                ),
              )}
            </div>
          ))}
      </section>

      {result && (
        <div className="mx-auto flex w-full max-w-md flex-col gap-3">
          <table className="w-full text-sm">
            <caption className="pb-1 text-left text-xs font-medium text-muted">{t('okey101.sheet')}</caption>
            <thead>
              <tr className="text-xs text-muted">
                <th scope="col" className="text-left font-medium">
                  {t('okey101.hand')}
                </th>
                {players.map((_, i) => (
                  <th key={i} scope="col" className="max-w-20 truncate px-1.5 text-right font-medium">
                    {seatName(i)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sheet.map((row, r) => (
                <tr key={r} className="text-muted">
                  <th scope="row" className="py-0.5 text-left font-normal tabular-nums">
                    {r + 1}
                  </th>
                  {row.map((n, i) => (
                    <td key={i} className="px-1.5 text-right tabular-nums">
                      {n}
                    </td>
                  ))}
                </tr>
              ))}
              <tr className="border-t border-border font-semibold text-text">
                <th scope="row" className="py-0.5 text-left">
                  {t('okey101.total')}
                </th>
                {score.map((n, i) => (
                  <td key={i} className={`px-1.5 text-right tabular-nums ${n === best ? 'text-accent' : ''}`}>
                    {n}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
          {canControl && seat !== -1 && (
            <button type="button" className={`${primaryButton} self-center`} onClick={() => void act({ channelId, type: 'reset' }, run)}>
              {over ? t('okey101.newGame') : t('okey.nextHand')}
            </button>
          )}
        </div>
      )}

      {hand && !result && (
        <div className="mt-auto flex flex-col items-center gap-2">
          {groups.length > 0 && (
            <div role="group" aria-label={t('okey101.staged')} className="flex max-w-xl flex-wrap items-center justify-center gap-2">
              {groups.map((g, i) => (
                <button
                  key={g.join()}
                  type="button"
                  aria-label={t('okey101.unstage', { tiles: g.map(tileName).join(', ') })}
                  onClick={() => setStaged(groups.filter((_, j) => j !== i))}
                  className="flex items-center gap-0.5 rounded-md p-0.5 hover:bg-hover"
                >
                  {read[i]!.tiles.map((tile) => (
                    <OkeyTile key={tile} tile={tile} small wild={isWild(tile, okey)} />
                  ))}
                  {read[i]!.kind !== 'pair' && <span className="px-1 text-xs text-muted tabular-nums">{okey101Points(read[i]!, okey)}</span>}
                </button>
              ))}
            </div>
          )}
          {groups.length > 0 && !mine && (
            <p className={`text-sm font-semibold tabular-nums ${canOpen ? 'text-accent' : 'text-muted'}`}>
              {pairsRoute ? t('okey101.pairsTotal', { count: total, need: OKEY101_OPEN_PAIRS }) : t('okey101.pointsTotal', { count: total, need: OKEY101_OPEN_POINTS })}
            </p>
          )}
          <div role="group" aria-label={t('okey.rack')} className="flex max-w-xl flex-wrap justify-center gap-1 rounded-lg bg-[var(--sis-tint-3)]/40 p-1.5">
            {rack.map((tile) => (
              <button
                key={tile}
                type="button"
                draggable
                onDragStart={() => setDragged(tile)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => onDrop(e, tile)}
                aria-label={`${tileName(tile)}${isWild(tile, okey) ? `, ${t('okey.wild')}` : ''}`}
                aria-pressed={chosen.includes(tile)}
                onClick={() => toggle(tile)}
                className={`rounded-md outline-offset-2 focus-visible:outline-2 focus-visible:outline-focus ${chosen.includes(tile) ? '-translate-y-1.5' : ''}`}
              >
                <OkeyTile tile={tile} wild={isWild(tile, okey)} />
              </button>
            ))}
          </div>
          <div className="flex flex-wrap justify-center gap-1.5">
            <button type="button" className={`${secondaryButton} h-8 px-2.5`} onClick={() => setOrder([...all].sort(sortBy.runs))}>
              {t('okey.sortRuns')}
            </button>
            <button type="button" className={`${secondaryButton} h-8 px-2.5`} onClick={() => setOrder([...all].sort(sortBy.sets))}>
              {t('okey.sortSets')}
            </button>
            <button type="button" className={`${secondaryButton} h-8 px-2.5`} disabled={!single} aria-label={t('okey.moveLeft')} onClick={() => single && moveTile(single, Math.max(0, all.indexOf(single) - 1))}>
              ←
            </button>
            <button type="button" className={`${secondaryButton} h-8 px-2.5`} disabled={!single} aria-label={t('okey.moveRight')} onClick={() => single && moveTile(single, all.indexOf(single) + 1)}>
              →
            </button>
          </div>
          <div className="flex flex-wrap justify-center gap-1.5">
            {mine ? (
              <button
                type="button"
                className={`${secondaryButton} h-8 px-3`}
                disabled={!playing || !picked || (mine === 'pairs') !== (picked.kind === 'pair') || chosen.length >= rack.length}
                onClick={() => send({ do: 'meld', tiles: chosen })}
              >
                {t('okey101.layDown')}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className={`${secondaryButton} h-8 px-3`}
                  disabled={!playing || !picked}
                  onClick={() => {
                    setStaged([...groups, chosen]);
                    setSelected([]);
                  }}
                >
                  {t('okey101.stage')}
                </button>
                <button
                  type="button"
                  className={`${primaryButton} h-8 px-3`}
                  disabled={!canOpen}
                  onClick={() => {
                    setStaged([]);
                    send({ do: 'open', melds: groups });
                  }}
                >
                  {t('okey101.open')}
                </button>
              </>
            )}
            <button
              type="button"
              className={`${mine ? primaryButton : secondaryButton} h-8 px-3`}
              disabled={!playing || !single || !!taken || groups.length > 0}
              onClick={() => single && send({ do: 'discard', tile: single })}
            >
              {rack.length === 1 ? t('okey.finish') : t('okey.discard')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
