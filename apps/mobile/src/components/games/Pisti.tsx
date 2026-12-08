import type { PistiActivity } from '@sisoda/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { useCurrentUser } from '../../api';
import { font, fonts, makeStyles, space, useColors } from '../../theme';
import { CardBack, PlayingCard, useCardName } from './Cards';
import { GameFrame, nameOrFree, SeatCards, seatedStatus, useAct, useStyles as useGameStyles, type PersonOf } from './common';

const pileShown = 5;

export function PistiStage({
  activity,
  hand,
  focused,
  canControl,
  personOf,
  onUnfocus,
}: {
  activity: PistiActivity;
  hand: string[] | null;
  focused: boolean;
  canControl: boolean;
  personOf: PersonOf;
  onUnfocus: () => void;
}) {
  const styles = useStyles();
  const game = useGameStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const cardName = useCardName();
  const { error, act } = useAct();
  const [width, setWidth] = useState(0);
  const { channelId, players, turn, pile, faceDown, deck, hands, taken, pisti, lastTake, result, winner, score, round } = activity;
  const seat = players.indexOf(me.id);
  const full = !players.includes(null);
  const myTurn = focused && canControl && seat === turn && winner === null && full;
  const nameOf = (i: number) => nameOrFree(t, personOf, players[i] ?? null);
  const status = seatedStatus(t, personOf, { winner, seat, turn, players });
  const bottom: 0 | 1 = seat === 1 ? 1 : 0;
  const top: 0 | 1 = bottom === 0 ? 1 : 0;
  const card = Math.max(28, Math.min(64, (width - space.sm * 3) / 4.4));
  const small = card * 0.6;
  const shown = pile.slice(-pileShown);

  const backs = (count: number, label: string) => (
    <View accessible accessibilityLabel={label} style={styles.backs}>
      {[...Array(count).keys()].map((i) => (
        <View key={i} style={{ marginLeft: i === 0 ? 0 : -small * 0.55 }}>
          <CardBack width={small} />
        </View>
      ))}
    </View>
  );

  return (
    <GameFrame
      title={t('voiceExtras.activity.pisti')}
      meta={t('voiceExtras.activity.round', { count: round })}
      channelId={channelId}
      focused={focused}
      canControl={canControl}
      act={act}
      onUnfocus={onUnfocus}
      result={winner !== null ? status : null}
      onNext={seat === -1 ? undefined : () => void act({ channelId, type: 'reset' })}
      nextLabel={t('voiceExtras.pisti.nextHand')}
      error={error}
    >
      <SeatCards
        channelId={channelId}
        players={players}
        seats={([0, 1] as const).map((i) => ({
          color: i === 0 ? colors.accent : colors.muted,
          label: t('voiceExtras.pisti.taken', { count: taken[i], pisti: pisti[i] }),
          mark: null,
          score: score[i],
          scoreLabel: t('voiceExtras.pisti.points', { count: score[i] }),
        }))}
        active={winner === null && full ? turn : null}
        focused={focused}
        canControl={canControl}
        personOf={personOf}
        act={act}
      />
      {winner === null && (
        <Text accessibilityLiveRegion="polite" style={game.status}>
          {status}
        </Text>
      )}
      <View style={styles.table} onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}>
        {result ? (
          <View style={styles.result}>
            <View style={styles.resultRow}>
              <Text style={[styles.resultLabel, { flex: 2 }]} />
              {([0, 1] as const).map((i) => (
                <Text key={i} numberOfLines={1} style={styles.resultHead}>
                  {nameOf(i)}
                </Text>
              ))}
            </View>
            {(['cards', 'pisti', 'special', 'most', 'total'] as const).map((row) => (
              <View key={row} style={[styles.resultRow, row === 'total' && styles.totalRow]}>
                <Text style={[styles.resultLabel, row === 'total' && styles.total]}>{t(`voiceExtras.pisti.rows.${row}`)}</Text>
                {result.map((tally, i) => (
                  <Text key={i} style={[styles.resultValue, row === 'total' && styles.total]}>
                    {tally[row]}
                  </Text>
                ))}
              </View>
            ))}
          </View>
        ) : (
          width > 0 && (
            <>
              {backs(hands[top], t('voiceExtras.pisti.handOf', { name: nameOf(top), count: hands[top] }))}
              <View style={styles.middle}>
                <View accessible accessibilityLabel={t('voiceExtras.pisti.deck', { count: deck })} style={{ alignItems: 'center', gap: 2 }}>
                  {deck > 0 ? <CardBack width={card * 0.8} /> : <View style={{ width: card * 0.8, height: card * 1.16 }} />}
                  <Text style={styles.count}>{deck}</Text>
                </View>
                <View
                  accessible
                  accessibilityLabel={[
                    t('voiceExtras.pisti.table', { count: pile.length + faceDown }),
                    pile.length ? t('voiceExtras.pisti.top', { card: cardName(pile.at(-1)!) }) : '',
                  ].join('. ')}
                  style={{ width: card * 2.2, height: card * 1.6, alignItems: 'center', justifyContent: 'center' }}
                >
                  {faceDown > 0 && (
                    <View style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center', transform: [{ rotate: '-6deg' }] }]}>
                      <CardBack width={card} />
                    </View>
                  )}
                  {shown.map((c, i) => (
                    <View
                      key={`${c}-${i}`}
                      style={{
                        position: 'absolute',
                        transform: [{ translateX: (i - (shown.length - 1)) * card * 0.2 }, { rotate: `${(i - (shown.length - 1)) * 4}deg` }],
                      }}
                    >
                      <PlayingCard card={c} width={card} />
                    </View>
                  ))}
                  {pile.length === 0 && faceDown === 0 && <Text style={styles.count}>{t('voiceExtras.pisti.empty')}</Text>}
                </View>
              </View>
              <Text style={styles.count}>
                {lastTake
                  ? lastTake.pisti
                    ? t('voiceExtras.pisti.pistiBy', { name: nameOf(lastTake.seat), points: lastTake.pisti })
                    : t('voiceExtras.pisti.takeBy', { name: nameOf(lastTake.seat), count: lastTake.cards })
                  : ' '}
              </Text>
              {seat === -1 || !hand ? (
                backs(hands[bottom], t('voiceExtras.pisti.handOf', { name: nameOf(bottom), count: hands[bottom] }))
              ) : (
                <View accessibilityLabel={t('voiceExtras.pisti.yourHand')} style={styles.hand}>
                  {hand.map((c) => (
                    <Pressable
                      key={c}
                      accessibilityRole="button"
                      accessibilityLabel={cardName(c)}
                      accessibilityState={{ disabled: !myTurn }}
                      disabled={!myTurn}
                      onPress={() => void act({ channelId, type: 'pisti', card: c })}
                      style={({ pressed }) => [{ opacity: myTurn ? (pressed ? 0.7 : 1) : 0.8 }]}
                    >
                      <PlayingCard card={c} width={card} />
                    </Pressable>
                  ))}
                </View>
              )}
            </>
          )
        )}
      </View>
    </GameFrame>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    table: { flex: 1, alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
    backs: { flexDirection: 'row', justifyContent: 'center', minHeight: 20 },
    middle: { flexDirection: 'row', alignItems: 'center', gap: space.xl },
    count: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.medium, fontVariant: ['tabular-nums'] },
    hand: { flexDirection: 'row', justifyContent: 'center', gap: space.sm },
    result: { alignSelf: 'stretch', gap: 2, paddingHorizontal: space.sm },
    resultRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 3 },
    totalRow: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
    resultLabel: { flex: 2, color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular },
    resultHead: { flex: 1, color: colors.muted, fontSize: font.xs, fontFamily: fonts.semibold, textAlign: 'right' },
    resultValue: { flex: 1, color: colors.muted, fontSize: font.sm, fontFamily: fonts.medium, textAlign: 'right', fontVariant: ['tabular-nums'] },
    total: { color: colors.text, fontFamily: fonts.bold },
  }),
);
