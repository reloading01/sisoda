import { isWild, okeyFace, okeyOf, OKEY_SEATS, type OkeyActivity, type OkeyMove } from '@sisoda/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { useCurrentUser } from '../../api';
import { font, fonts, makeStyles, radius, space, useColors } from '../../theme';
import { Button } from '../ui';
import { cardFace } from './Cards';
import { GameFrame, nameOrFree, pieceColors, SeatCards, useAct, useStyles as useGameStyles, type PersonOf } from './common';

// The same inks as the web; tile faces are light in every theme.
const ink = { r: '#ab4137', y: '#94640f', b: '#2f5f8f', k: '#1c232b' } as const;

export function Tile({ tile, width, wild, selected }: { tile: string; width: number; wild?: boolean; selected?: boolean }) {
  const colors = useColors();
  const face = okeyFace(tile);
  const color = face ? ink[face.color] : ink.k;
  return (
    <View
      style={[
        styles.tile,
        { width, height: width * 1.4, borderRadius: width * 0.18, transform: [{ translateY: selected ? -6 : 0 }] },
        wild && { borderColor: colors.accent, borderWidth: 2 },
      ]}
    >
      <Text style={{ color, fontSize: width * 0.5, fontFamily: fonts.bold, lineHeight: width * 0.6 }}>{face ? face.number : '★'}</Text>
      {face && <View style={{ width: width * 0.16, height: width * 0.16, borderRadius: width, backgroundColor: color }} />}
    </View>
  );
}

export function OkeyStage({
  activity,
  hand,
  focused,
  canControl,
  personOf,
  onUnfocus,
}: {
  activity: OkeyActivity;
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
  const [selected, setSelected] = useState<string | null>(null);
  const { channelId, players, turn, phase, indicator, discards, pile, hands, result, score, round } = activity;
  const seat = players.indexOf(me.id);
  const full = !players.includes(null);
  const okey = okeyOf(indicator);
  const myTurn = focused && canControl && seat === turn && !result && full;
  const takeable = discards[(turn + OKEY_SEATS - 1) % OKEY_SEATS]?.at(-1) ?? null;
  const rack = hand ? [...order.filter((tile) => hand.includes(tile)), ...hand.filter((tile) => !order.includes(tile))] : [];
  const chosen = selected && rack.includes(selected) ? selected : null;
  const nameOf = (i: number) => nameOrFree(t, personOf, players[i] ?? null);
  const tileName = (tile: string) => {
    const face = okeyFace(tile);
    return face ? t('voiceExtras.okey.tile', { color: t(`voiceExtras.okey.colors.${face.color}`), number: face.number }) : t('voiceExtras.okey.falseJoker');
  };
  const tileWidth = Math.max(22, Math.min(40, (width - 8 * 3) / 8.2));

  const send = (move: OkeyMove) => {
    setSelected(null);
    void act({ channelId, type: 'okey', move });
  };
  const sortRack = (by: 'color' | 'number') =>
    setOrder(
      [...rack].sort((a, b) => {
        const fa = okeyFace(a);
        const fb = okeyFace(b);
        const color = (fa?.color ?? 'z').localeCompare(fb?.color ?? 'z');
        const number = (fa?.number ?? 99) - (fb?.number ?? 99);
        return by === 'color' ? color || number : number || color;
      }),
    );

  const status = result
    ? result.winner === null
      ? t('voiceExtras.okey.pileEmpty')
      : `${result.winner === seat ? t('voiceExtras.activity.youWon') : t('voiceExtras.activity.won', { name: nameOf(result.winner) })} · ${t('voiceExtras.okey.gained', { count: result.points })}${
          result.pairs ? ` · ${t('voiceExtras.okey.pairs')}` : ''
        }${result.okeyDiscard ? ` · ${t('voiceExtras.okey.okeyDiscard')}` : ''}`
    : !full
      ? t('voiceExtras.okey.waiting', { count: players.filter((p) => p === null).length })
      : myTurn
        ? t(phase === 'draw' ? 'voiceExtras.okey.yourDraw' : 'voiceExtras.okey.yourDiscard')
        : t('voiceExtras.activity.turn', { name: nameOf(turn) });

  return (
    <GameFrame
      title={t('voiceExtras.activity.okey')}
      meta={t('voiceExtras.activity.round', { count: round })}
      channelId={channelId}
      focused={focused}
      canControl={canControl}
      act={act}
      onUnfocus={onUnfocus}
      result={result ? status : null}
      onNext={seat === -1 ? undefined : () => void act({ channelId, type: 'reset' })}
      nextLabel={t('voiceExtras.okey.nextHand')}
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
                label: `${t('voiceExtras.okey.tiles', { count: hands[i] ?? 0 })}${last ? ` · ${tileName(last)}` : ''}`,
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
        <View style={local.middle}>
          <View accessible accessibilityLabel={`${t('voiceExtras.okey.indicator')}: ${tileName(indicator)}`} style={{ alignItems: 'center', gap: 2 }}>
            <Tile tile={indicator} width={26} />
            <Text style={local.small}>{t('voiceExtras.okey.indicator')}</Text>
          </View>
          {focused && seat !== -1 && !result && (
            <>
              <Pressable
                accessibilityRole="button"
                disabled={!myTurn || phase !== 'draw' || pile === 0}
                onPress={() => send({ do: 'draw', from: 'pile' })}
                style={[local.chip, (!myTurn || phase !== 'draw') && { opacity: 0.5 }]}
              >
                <Text style={local.chipText}>{t('voiceExtras.okey.drawPile', { count: pile })}</Text>
              </Pressable>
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
            </>
          )}
        </View>
        {result?.tiles.length ? (
          <View style={local.rack}>
            {result.tiles.map((tile) => (
              <Tile key={tile} tile={tile} width={tileWidth * 0.8} wild={isWild(tile, okey)} />
            ))}
          </View>
        ) : null}
        {focused && hand && !result && width > 0 && (
          <>
            <View accessibilityLabel={t('voiceExtras.okey.rack')} style={[local.rack, local.rackWood]}>
              {rack.map((tile) => (
                <Pressable
                  key={tile}
                  accessibilityRole="button"
                  accessibilityLabel={`${tileName(tile)}${isWild(tile, okey) ? `, ${t('voiceExtras.okey.wild')}` : ''}`}
                  accessibilityState={{ selected: chosen === tile }}
                  onPress={() => setSelected(chosen === tile ? null : tile)}
                >
                  <Tile tile={tile} width={tileWidth} wild={isWild(tile, okey)} selected={chosen === tile} />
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
              <Button title={t('voiceExtras.okey.discard')} disabled={!myTurn || phase !== 'discard' || !chosen} onPress={() => chosen && send({ do: 'discard', tile: chosen })} />
              <Button
                title={t('voiceExtras.okey.finish')}
                variant="secondary"
                disabled={!myTurn || phase !== 'discard' || !chosen}
                onPress={() => chosen && send({ do: 'finish', tile: chosen })}
              />
            </View>
          </>
        )}
      </ScrollView>
    </GameFrame>
  );
}

const styles = StyleSheet.create({
  tile: { backgroundColor: cardFace, borderWidth: StyleSheet.hairlineWidth, borderColor: pieceColors.lightEdge, alignItems: 'center', justifyContent: 'center', gap: 2 },
});

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    middle: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap', gap: space.md },
    small: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.medium },
    chip: { flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingHorizontal: space.md, paddingVertical: 6, borderRadius: radius.lg, backgroundColor: colors.raised },
    chipText: { color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold },
    rack: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 3, paddingTop: 8 },
    rackWood: { backgroundColor: 'rgba(148, 100, 58, 0.4)', borderRadius: radius.lg, padding: space.xs, paddingTop: space.sm },
    actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: space.sm },
  }),
);
