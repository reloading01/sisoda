import {
  isWild,
  okey101Extend,
  okey101Meld,
  okey101Points,
  OKEY101_OPEN_PAIRS,
  OKEY101_OPEN_POINTS,
  OKEY101_ROUNDS,
  okeyFace,
  okeyOf,
  OKEY_SEATS,
  type Okey101Activity,
  type Okey101Move,
} from '@sisoda/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { useCurrentUser } from '../../api';
import { font, fonts, makeStyles, radius, space, useColors } from '../../theme';
import { Option } from '../SettingsList';
import { Button } from '../ui';
import { GameFrame, nameOrFree, SeatCards, useAct, useStyles as useGameStyles, type PersonOf } from './common';
import { Tile } from './Okey';

const RULES = ['deal', 'open', 'after', 'taken', 'penalty', 'score'] as const;

// The rules and the number of hands, shown before a 101 game starts.
export function Okey101Setup({ busy, onStart }: { busy: boolean; onStart: (rounds: (typeof OKEY101_ROUNDS)[number]) => void }) {
  const local = useStyles();
  const { t } = useTranslation();
  const [rounds, setRounds] = useState<(typeof OKEY101_ROUNDS)[number]>(11);
  return (
    <View style={local.setup}>
      <View style={{ gap: space.xs }}>
        {RULES.map((rule) => (
          <Text key={rule} style={local.rule}>
            {`• ${t(`voiceExtras.activity.okey101Rules.${rule}`)}`}
          </Text>
        ))}
      </View>
      <Text style={local.label}>{t('voiceExtras.activity.okey101Rounds')}</Text>
      <View accessibilityRole="radiogroup" style={local.options}>
        {OKEY101_ROUNDS.map((n) => (
          <Option key={n} label={t('voiceExtras.activity.hands', { count: n })} selected={rounds === n} onPress={() => setRounds(n)} />
        ))}
      </View>
      <Button title={t('voiceExtras.activity.start')} busy={busy} onPress={() => onStart(rounds)} />
    </View>
  );
}

export function Okey101Stage({
  activity,
  hand,
  focused,
  canControl,
  personOf,
  onUnfocus,
}: {
  activity: Okey101Activity;
  hand: string[] | null;
  focused: boolean;
  canControl: boolean;
  personOf: PersonOf;
  onUnfocus: () => void;
}) {
  const local = useStyles();
  const game = useGameStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const { error, act } = useAct();
  const [width, setWidth] = useState(0);
  const [order, setOrder] = useState<string[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [staged, setStaged] = useState<string[][]>([]);
  const { channelId, players, turn, phase, indicator, discards, pile, hands, melds, opened, openedWith, taken, laid, penalties, result, rounds, round, sheet, score } = activity;
  const seat = players.indexOf(me.id);
  const full = !players.includes(null);
  const okey = okeyOf(indicator);
  const myTurn = focused && canControl && seat === turn && !result && full;
  const playing = myTurn && phase === 'play';
  const mine = seat === -1 ? null : opened[seat];
  const takeable = discards[(turn + OKEY_SEATS - 1) % OKEY_SEATS]?.at(-1) ?? null;
  const groups = playing ? staged.filter((g) => g.every((tile) => hand?.includes(tile))) : [];
  const grouped = groups.flat();
  const all = hand ? [...order.filter((tile) => hand.includes(tile)), ...hand.filter((tile) => !order.includes(tile))] : [];
  const rack = all.filter((tile) => !grouped.includes(tile));
  const chosen = selected.filter((tile) => rack.includes(tile));
  const single = chosen.length === 1 ? chosen[0]! : null;
  const picked = chosen.length > 0 ? okey101Meld(chosen, okey) : null;
  const read = groups.map((g) => okey101Meld(g, okey)!);
  const pairsRoute = read.length > 0 && read.every((m) => m.kind === 'pair');
  const total = pairsRoute ? read.length : read.reduce((sum, m) => sum + okey101Points(m, okey), 0);
  const whole = rack.length === 1 && read.length > 0 && !pairsRoute;
  const canOpen =
    playing && !mine && read.length > 0 && (!taken || grouped.includes(taken)) && (pairsRoute || read.every((m) => m.kind !== 'pair')) && (pairsRoute ? total >= OKEY101_OPEN_PAIRS : total >= OKEY101_OPEN_POINTS || whole);
  const over = result !== null && round >= rounds;
  const best = Math.min(...score);
  const nameOf = (i: number) => nameOrFree(t, personOf, players[i] ?? null);
  const tileName = (tile: string) => {
    const face = okeyFace(tile);
    return face ? t('voiceExtras.okey.tile', { color: t(`voiceExtras.okey.colors.${face.color}`), number: face.number }) : t('voiceExtras.okey.falseJoker');
  };
  const tileWidth = Math.max(22, Math.min(40, (width - 8 * 3) / 8.2));

  const send = (move: Okey101Move) => {
    setSelected([]);
    void act({ channelId, type: 'okey101', move });
  };
  const toggle = (tile: string) => setSelected(chosen.includes(tile) ? chosen.filter((x) => x !== tile) : [...chosen, tile]);
  const shift = (step: -1 | 1) => {
    if (!single) return;
    const next = all.filter((x) => x !== single);
    next.splice(Math.max(0, all.indexOf(single) + step), 0, single);
    setOrder(next);
  };
  const sortRack = (by: 'color' | 'number') =>
    setOrder(
      [...all].sort((a, b) => {
        const fa = okeyFace(a);
        const fb = okeyFace(b);
        const color = (fa?.color ?? 'z').localeCompare(fb?.color ?? 'z');
        const number = (fa?.number ?? 99) - (fb?.number ?? 99);
        return by === 'color' ? color || number : number || color;
      }),
    );
  const openedLabel = (i: number) =>
    opened[i] === 'pairs'
      ? t('voiceExtras.okey101.openedPairs', { count: openedWith[i] })
      : opened[i]
        ? t('voiceExtras.okey101.openedMelds', { count: openedWith[i] })
        : t('voiceExtras.okey101.notOpened');

  const reason = result
    ? result.winner === null
      ? t(result.reason === 'pile' ? 'voiceExtras.okey.pileEmpty' : 'voiceExtras.okey101.allPairs')
      : [
          result.winner === seat ? t('voiceExtras.activity.youWon') : t('voiceExtras.activity.won', { name: nameOf(result.winner) }),
          result.direct ? t('voiceExtras.okey101.direct') : null,
          opened[result.winner] === 'pairs' ? t('voiceExtras.okey.pairs') : null,
          result.okeyDiscard ? t('voiceExtras.okey.okeyDiscard') : null,
        ]
          .filter(Boolean)
          .join(' · ')
    : null;
  const status = result
    ? over
      ? `${reason} · ${t('voiceExtras.okey101.gameOver', { name: score.flatMap((s, i) => (s === best ? [nameOf(i)] : [])).join(', ') })}`
      : reason
    : !full
      ? t('voiceExtras.okey.waiting', { count: players.filter((p) => p === null).length })
      : myTurn
        ? phase === 'draw'
          ? t('voiceExtras.okey.yourDraw')
          : taken
            ? t('voiceExtras.okey101.useTaken', { tile: tileName(taken) })
            : t(mine ? 'voiceExtras.okey101.yourPlay' : 'voiceExtras.okey101.yourOpen')
        : t('voiceExtras.activity.turn', { name: nameOf(turn) });

  return (
    <GameFrame
      title={t('voiceExtras.activity.okey101')}
      meta={t('voiceExtras.okey101.round', { round, rounds })}
      channelId={channelId}
      focused={focused}
      canControl={canControl}
      act={act}
      onUnfocus={onUnfocus}
      result={result ? status : null}
      onNext={seat === -1 ? undefined : () => void act({ channelId, type: 'reset' })}
      nextLabel={over ? t('voiceExtras.okey101.newGame') : t('voiceExtras.okey.nextHand')}
      error={error}
    >
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: space.sm }} onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}>
        {[0, 2].map((first) => (
          <SeatCards
            key={first}
            channelId={channelId}
            players={players}
            seats={[0, 1, 2, 3].map((i) => {
              const last = discards[i]?.at(-1);
              return {
                color: colors.accent,
                label: `${t('voiceExtras.okey.tiles', { count: hands[i] ?? 0 })} · ${openedLabel(i)}${penalties[i] ? ` · ${t('voiceExtras.okey101.penalty', { count: penalties[i] })}` : ''}`,
                mark: last ? <Tile tile={last} width={10} /> : null,
                score: score[i] ?? 0,
                scoreLabel: t('voiceExtras.okey.points', { count: score[i] ?? 0 }),
              };
            })}
            visible={[first, first + 1]}
            active={!result && full ? turn : null}
            focused={focused}
            canControl={canControl}
            personOf={personOf}
            act={act}
          />
        ))}
        {!result && (
          <Text accessibilityLiveRegion="polite" style={game.status}>
            {status}
          </Text>
        )}
        {!result && (
          <View style={local.middle}>
            <View accessible accessibilityLabel={`${t('voiceExtras.okey.indicator')}: ${tileName(indicator)}`} style={{ alignItems: 'center', gap: 2 }}>
              <Tile tile={indicator} width={26} />
              <Text style={local.small}>{t('voiceExtras.okey.indicator')}</Text>
            </View>
            {focused && seat !== -1 && (
              <>
                <Pressable
                  accessibilityRole="button"
                  disabled={!myTurn || phase !== 'draw'}
                  onPress={() => send({ do: 'draw', from: 'pile' })}
                  style={[local.chip, (!myTurn || phase !== 'draw') && { opacity: 0.5 }]}
                >
                  <Text style={local.chipText}>{pile > 0 ? t('voiceExtras.okey.drawPile', { count: pile }) : t('voiceExtras.okey101.closeHand')}</Text>
                </Pressable>
                {taken && myTurn ? (
                  <Pressable accessibilityRole="button" disabled={laid} onPress={() => send({ do: 'return' })} style={[local.chip, laid && { opacity: 0.5 }]}>
                    <Text style={local.chipText}>{t('voiceExtras.okey101.putBack')}</Text>
                    <Tile tile={taken} width={18} wild={isWild(taken, okey)} />
                  </Pressable>
                ) : (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={takeable ? `${t('voiceExtras.okey.take')}: ${tileName(takeable)}` : t('voiceExtras.okey.take')}
                    disabled={!myTurn || phase !== 'draw' || !takeable}
                    onPress={() => send({ do: 'draw', from: 'discard' })}
                    style={[local.chip, (!myTurn || phase !== 'draw' || !takeable) && { opacity: 0.5 }]}
                  >
                    <Text style={local.chipText}>{t('voiceExtras.okey.take')}</Text>
                    {takeable && <Tile tile={takeable} width={18} wild={isWild(takeable, okey)} />}
                  </Pressable>
                )}
              </>
            )}
          </View>
        )}
        {melds.length > 0 && (
          <View accessibilityLabel={t('voiceExtras.okey101.table')} style={{ gap: space.xs }}>
            {[0, 1, 2, 3]
              .filter((i) => melds.some((m) => m.owner === i))
              .map((i) => (
                <View key={i} style={{ gap: 4 }}>
                  <Text numberOfLines={1} style={local.small}>
                    {nameOf(i)}
                  </Text>
                  <View style={local.melds}>
                    {melds.map((meld, index) => {
                      if (meld.owner !== i) return null;
                      const fits = playing && !!mine && !!single && !!okey101Extend(meld, single, okey);
                      return (
                        <Pressable
                          key={index}
                          accessibilityRole="button"
                          accessibilityLabel={t('voiceExtras.okey101.meldOf', { tiles: meld.tiles.map(tileName).join(', ') })}
                          disabled={!fits}
                          onPress={() => single && send({ do: 'add', meld: index, tile: single })}
                          style={[local.meld, fits && { borderColor: colors.accent }]}
                        >
                          {meld.tiles.map((tile) => (
                            <Tile key={tile} tile={tile} width={16} wild={isWild(tile, okey)} />
                          ))}
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              ))}
          </View>
        )}
        {result && (
          <View accessibilityLabel={t('voiceExtras.okey101.sheet')} style={local.sheet}>
            <Text style={local.label}>{t('voiceExtras.okey101.sheet')}</Text>
            {[
              [t('voiceExtras.okey101.hand'), ...players.map((_, i) => nameOf(i))],
              ...sheet.map((row, r) => [String(r + 1), ...row.map(String)]),
              [t('voiceExtras.okey101.total'), ...score.map(String)],
            ].map((cells, r, rows) => (
              <View key={r} style={[local.sheetRow, r === rows.length - 1 && local.sheetTotal]}>
                {cells.map((cell, c) => (
                  <Text
                    key={c}
                    numberOfLines={1}
                    style={[
                      local.cell,
                      c === 0 ? { flex: 0.7, textAlign: 'left' } : null,
                      r === 0 || r === rows.length - 1 ? { color: colors.text, fontFamily: fonts.semibold } : null,
                      r === rows.length - 1 && c > 0 && score[c - 1] === best ? { color: colors.accent } : null,
                    ]}
                  >
                    {cell}
                  </Text>
                ))}
              </View>
            ))}
          </View>
        )}
        {focused && hand && !result && width > 0 && (
          <>
            {groups.length > 0 && (
              <View style={local.melds}>
                {groups.map((g, i) => (
                  <Pressable
                    key={g.join()}
                    accessibilityRole="button"
                    accessibilityLabel={t('voiceExtras.okey101.unstage', { tiles: g.map(tileName).join(', ') })}
                    onPress={() => setStaged(groups.filter((_, j) => j !== i))}
                    style={local.meld}
                  >
                    {read[i]!.tiles.map((tile) => (
                      <Tile key={tile} tile={tile} width={18} wild={isWild(tile, okey)} />
                    ))}
                  </Pressable>
                ))}
              </View>
            )}
            {groups.length > 0 && !mine && (
              <Text style={[game.status, { color: canOpen ? colors.accent : colors.muted }]}>
                {pairsRoute
                  ? t('voiceExtras.okey101.pairsTotal', { count: total, need: OKEY101_OPEN_PAIRS })
                  : t('voiceExtras.okey101.pointsTotal', { count: total, need: OKEY101_OPEN_POINTS })}
              </Text>
            )}
            <View accessibilityLabel={t('voiceExtras.okey.rack')} style={[local.rack, local.rackWood]}>
              {rack.map((tile) => (
                <Pressable
                  key={tile}
                  accessibilityRole="button"
                  accessibilityLabel={`${tileName(tile)}${isWild(tile, okey) ? `, ${t('voiceExtras.okey.wild')}` : ''}`}
                  accessibilityState={{ selected: chosen.includes(tile) }}
                  onPress={() => toggle(tile)}
                >
                  <Tile tile={tile} width={tileWidth} wild={isWild(tile, okey)} selected={chosen.includes(tile)} />
                </Pressable>
              ))}
            </View>
            <View style={local.actions}>
              <Pressable accessibilityRole="button" onPress={() => sortRack('color')} style={local.chip}>
                <Text style={local.chipText}>{t('voiceExtras.okey.sortRuns')}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" onPress={() => sortRack('number')} style={local.chip}>
                <Text style={local.chipText}>{t('voiceExtras.okey.sortSets')}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel={t('voiceExtras.okey101.moveLeft')} disabled={!single} onPress={() => shift(-1)} style={[local.chip, !single && { opacity: 0.5 }]}>
                <Text style={local.chipText}>←</Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel={t('voiceExtras.okey101.moveRight')} disabled={!single} onPress={() => shift(1)} style={[local.chip, !single && { opacity: 0.5 }]}>
                <Text style={local.chipText}>→</Text>
              </Pressable>
            </View>
            <View style={local.actions}>
              {mine ? (
                <Button
                  title={t('voiceExtras.okey101.layDown')}
                  variant="secondary"
                  disabled={!playing || !picked || (mine === 'pairs') !== (picked.kind === 'pair') || chosen.length >= rack.length}
                  onPress={() => send({ do: 'meld', tiles: chosen })}
                />
              ) : (
                <>
                  <Button
                    title={t('voiceExtras.okey101.stage')}
                    variant="secondary"
                    disabled={!playing || !picked}
                    onPress={() => {
                      setStaged([...groups, chosen]);
                      setSelected([]);
                    }}
                  />
                  <Button
                    title={t('voiceExtras.okey101.open')}
                    disabled={!canOpen}
                    onPress={() => {
                      setStaged([]);
                      send({ do: 'open', melds: groups });
                    }}
                  />
                </>
              )}
              <Button
                title={rack.length === 1 ? t('voiceExtras.okey.finish') : t('voiceExtras.okey.discard')}
                variant={mine ? 'primary' : 'secondary'}
                disabled={!playing || !single || !!taken || groups.length > 0}
                onPress={() => single && send({ do: 'discard', tile: single })}
              />
            </View>
          </>
        )}
      </ScrollView>
    </GameFrame>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    setup: { paddingHorizontal: space.lg, paddingTop: space.sm, gap: space.md },
    rule: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular },
    label: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5 },
    options: { backgroundColor: colors.base, borderRadius: radius.xl, overflow: 'hidden' },
    middle: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap', gap: space.md },
    small: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.medium },
    chip: { flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingHorizontal: space.md, paddingVertical: 6, borderRadius: radius.lg, backgroundColor: colors.raised },
    chipText: { color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold },
    melds: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
    meld: { flexDirection: 'row', gap: 1, padding: 2, borderRadius: radius.md, borderWidth: 1, borderColor: 'transparent' },
    rack: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 3, paddingTop: 8 },
    rackWood: { backgroundColor: 'rgba(148, 100, 58, 0.4)', borderRadius: radius.lg, padding: space.xs, paddingTop: space.sm },
    actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: space.sm },
    sheet: { backgroundColor: colors.base, borderRadius: radius.lg, padding: space.sm, gap: 2 },
    sheetRow: { flexDirection: 'row', gap: space.xs },
    sheetTotal: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, paddingTop: 2 },
    cell: { flex: 1, color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular, textAlign: 'right', fontVariant: ['tabular-nums'] },
  }),
);
