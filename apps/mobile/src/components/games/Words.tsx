import { letterPoints, wordsLetterSchema, WORDS_CENTER, WORDS_LETTERS, WORDS_PREMIUMS, WORDS_SEATS, WORDS_SIZE, wordsScore, type WordsActivity, type WordsPlacement } from '@sisoda/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { useCurrentUser } from '../../api';
import { font, fonts, makeStyles, radius, space, useColors } from '../../theme';
import { Button } from '../ui';
import { cardFace } from './Cards';
import { GameFrame, nameOrFree, pieceColors, SeatCards, useAct, useStyles as useGameStyles, type PersonOf } from './common';

const premiumColor = { L2: 'rgba(79, 107, 138, 0.45)', L3: '#4f6b8a', W2: 'rgba(135, 80, 106, 0.45)', W3: '#87506a' } as const;
const letters = Object.keys(WORDS_LETTERS).filter((l) => l !== '?');

function Tile({ letter, size, blank, fresh }: { letter: string; size: number; blank?: boolean; fresh?: boolean }) {
  const colors = useColors();
  return (
    <View style={[styles.tile, { width: size, height: size, borderRadius: size * 0.12 }, fresh && { borderColor: colors.accent, borderWidth: 2 }]}>
      <Text style={{ color: pieceColors.dark, fontSize: size * 0.55, fontFamily: fonts.bold }}>{letter === '?' ? '' : letter}</Text>
      {!blank && letter !== '?' && <Text style={[styles.value, { fontSize: Math.max(7, size * 0.24) }]}>{letterPoints(letter)}</Text>}
    </View>
  );
}

export function WordsStage({
  activity,
  rack,
  focused,
  canControl,
  personOf,
  onUnfocus,
}: {
  activity: WordsActivity;
  rack: string[] | null;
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
  const [pending, setPending] = useState<(WordsPlacement & { from: number })[]>([]);
  const [picked, setPicked] = useState<number | null>(null);
  const [blankFor, setBlankFor] = useState<{ from: number; index: number } | null>(null);
  const [swapping, setSwapping] = useState<number[] | null>(null);
  const { channelId, players, phase, board, blanks, inGame, turn, bag, racks, points, lastMove, result, score, round } = activity;
  const seat = players.indexOf(me.id);
  const myTurn = focused && canControl && phase === 'playing' && seat === turn && !!inGame[seat];
  const tiles = rack ?? [];
  const used = new Set(pending.map((p) => p.from));
  const preview = pending.length ? wordsScore(board, blanks, pending) : null;
  const seated = players.filter(Boolean).length;
  const fresh = new Set(lastMove?.cells ?? []);
  const nameOf = (i: number) => nameOrFree(t, personOf, players[i] ?? null);
  const cell = Math.floor((width - 2) / WORDS_SIZE);

  const clear = () => {
    setPending([]);
    setPicked(null);
    setBlankFor(null);
  };

  function onCell(index: number) {
    const placed = pending.find((p) => p.index === index);
    if (placed) return setPending(pending.filter((p) => p !== placed));
    if (picked === null || board[index] !== '') return;
    if (tiles[picked] === '?') return setBlankFor({ from: picked, index });
    setPending([...pending, { from: picked, index, letter: tiles[picked]!, blank: false }]);
    setPicked(null);
  }

  const status =
    phase === 'lobby'
      ? seated < 2
        ? t('voiceExtras.words.needPlayers')
        : t('voiceExtras.words.ready')
      : phase === 'over'
        ? result && result.winners.length === 1
          ? result.winners[0] === seat
            ? t('voiceExtras.activity.youWon')
            : t('voiceExtras.activity.won', { name: nameOf(result.winners[0]!) })
          : t('voiceExtras.activity.draw4')
        : myTurn
          ? t('voiceExtras.activity.yourTurn')
          : t('voiceExtras.activity.turn', { name: nameOf(turn) });

  return (
    <GameFrame
      title={t('voiceExtras.activity.words')}
      meta={t('voiceExtras.activity.round', { count: round })}
      channelId={channelId}
      focused={focused}
      canControl={canControl}
      act={act}
      onUnfocus={onUnfocus}
      error={error}
    >
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: space.sm }} onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}>
        {[0, 2].map((first) => (
          <SeatCards
            key={first}
            channelId={channelId}
            players={players}
            seats={[...Array(WORDS_SEATS).keys()].map((i) => ({
              color: colors.accent,
              label: phase === 'lobby' ? t('voiceExtras.words.wins', { count: score[i] ?? 0 }) : t('voiceExtras.words.points', { count: points[i] ?? 0 }),
              mark: null,
              score: phase === 'lobby' ? undefined : (racks[i] ?? 0),
              scoreLabel: t('voiceExtras.words.tiles', { count: racks[i] ?? 0 }),
            }))}
            visible={[first, first + 1]}
            active={phase === 'playing' ? turn : null}
            focused={focused}
            canControl={canControl}
            personOf={personOf}
            act={act}
          />
        ))}
        <Text accessibilityLiveRegion="polite" style={game.status}>
          {status}
        </Text>
        {lastMove && (
          <Text style={game.note}>
            {lastMove.kind === 'place'
              ? `${nameOf(lastMove.seat)}: ${lastMove.words.join(', ')} (+${lastMove.points})`
              : t(lastMove.kind === 'pass' ? 'voiceExtras.words.passed' : 'voiceExtras.words.swapped', { name: nameOf(lastMove.seat) })}
          </Text>
        )}
        {phase !== 'lobby' && <Text style={game.note}>{t('voiceExtras.words.bag', { count: bag })}</Text>}
        {focused && phase !== 'playing' && canControl && seat !== -1 && (
          <Button
            title={phase === 'over' ? t('voiceExtras.words.again') : t('voiceExtras.words.begin')}
            disabled={seated < 2}
            onPress={() => void act({ channelId, type: 'begin' })}
          />
        )}
        {phase === 'lobby' && <Text style={game.note}>{t('voiceExtras.words.rules')}</Text>}
        {cell > 0 && phase !== 'lobby' && (
          <View accessibilityLabel={t('voiceExtras.words.board')} style={[local.board, { width: cell * WORDS_SIZE + 2 }]}>
            {board.map((letter, index) => {
              const placed = pending.find((p) => p.index === index);
              const premium = WORDS_PREMIUMS[index];
              return (
                <Pressable
                  key={index}
                  accessibilityLabel={letter || placed?.letter || (premium ? t(`voiceExtras.words.premium.${premium}`) : undefined)}
                  disabled={!myTurn || (letter !== '' && !placed) || (!placed && picked === null)}
                  onPress={() => onCell(index)}
                  style={[
                    local.cell,
                    { width: cell, height: cell },
                    { backgroundColor: premium ? premiumColor[premium] : index === WORDS_CENTER ? colors.accentSoft : colors.sunken },
                  ]}
                >
                  {letter ? (
                    <Tile letter={letter} size={cell - 2} blank={blanks.includes(index)} fresh={fresh.has(index)} />
                  ) : placed ? (
                    <Tile letter={placed.letter} size={cell - 2} blank={placed.blank} fresh />
                  ) : premium ? (
                    <Text style={[local.premium, { fontSize: Math.max(7, cell * 0.32) }]}>{t(`voiceExtras.words.premiumShort.${premium}`)}</Text>
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        )}
        {blankFor && (
          <View style={local.letters}>
            {letters.map((letter) => (
              <Pressable
                key={letter}
                accessibilityRole="button"
                onPress={() => {
                  setPending([...pending, { from: blankFor.from, index: blankFor.index, letter, blank: true }]);
                  setBlankFor(null);
                  setPicked(null);
                }}
                style={local.letter}
              >
                <Text style={local.letterText}>{letter}</Text>
              </Pressable>
            ))}
          </View>
        )}
        {focused && rack && inGame[seat] && phase === 'playing' && (
          <>
            {preview && (
              <Text style={game.note}>
                {typeof preview === 'string'
                  ? t(`voiceExtras.words.problems.${preview}`)
                  : `${preview.words.map((w) => w.word).join(', ')}: ${t('voiceExtras.words.points', { count: preview.points })}`}
              </Text>
            )}
            <View accessibilityLabel={t('voiceExtras.words.rack')} style={local.rack}>
              {tiles.map((letter, i) => {
                const chosen = swapping ? swapping.includes(i) : picked === i;
                return (
                  <Pressable
                    key={i}
                    accessibilityRole="button"
                    accessibilityLabel={letter === '?' ? t('voiceExtras.words.blank') : letter}
                    accessibilityState={{ selected: chosen }}
                    disabled={used.has(i) || (!myTurn && !swapping)}
                    onPress={() => (swapping ? setSwapping(chosen ? swapping.filter((s) => s !== i) : [...swapping, i]) : setPicked(picked === i ? null : i))}
                    style={[{ opacity: used.has(i) ? 0.3 : 1 }, chosen && { transform: [{ translateY: -5 }] }]}
                  >
                    <Tile letter={letter} size={40} fresh={chosen} />
                  </Pressable>
                );
              })}
            </View>
            {myTurn && (
              <View style={local.actions}>
                {swapping ? (
                  <>
                    <Button
                      title={t('voiceExtras.words.swapConfirm', { count: swapping.length })}
                      disabled={swapping.length === 0 || bag < 7}
                      onPress={() =>
                        void act({
                          channelId,
                          type: 'words',
                          move: { do: 'swap', tiles: swapping.map((i) => (tiles[i] === '?' ? '?' : wordsLetterSchema.parse(tiles[i]))) },
                        }).then((code) => !code && setSwapping(null))
                      }
                    />
                    <Button title={t('voiceExtras.chess.cancel')} variant="secondary" onPress={() => setSwapping(null)} />
                  </>
                ) : (
                  <>
                    <Button
                      title={t('voiceExtras.words.play')}
                      disabled={!preview || typeof preview === 'string'}
                      onPress={() =>
                        void act({
                          channelId,
                          type: 'words',
                          move: { do: 'place', tiles: pending.map(({ index, letter, blank }) => ({ index, letter: wordsLetterSchema.parse(letter), blank })) },
                        }).then((code) => !code && clear())
                      }
                    />
                    <Button title={t('voiceExtras.words.takeBack')} variant="secondary" disabled={pending.length === 0} onPress={clear} />
                    <Button
                      title={t('voiceExtras.words.swap')}
                      variant="secondary"
                      disabled={bag < 7}
                      onPress={() => {
                        clear();
                        setSwapping([]);
                      }}
                    />
                    <Button title={t('voiceExtras.words.pass')} variant="secondary" onPress={() => void act({ channelId, type: 'words', move: { do: 'pass' } })} />
                  </>
                )}
              </View>
            )}
          </>
        )}
      </ScrollView>
    </GameFrame>
  );
}

const styles = StyleSheet.create({
  tile: { backgroundColor: cardFace, borderWidth: StyleSheet.hairlineWidth, borderColor: pieceColors.lightEdge, alignItems: 'center', justifyContent: 'center' },
  value: { position: 'absolute', right: 2, bottom: 0, color: pieceColors.dark, fontFamily: fonts.semibold },
});

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    board: { flexDirection: 'row', flexWrap: 'wrap', alignSelf: 'center', padding: 1, borderRadius: radius.md, backgroundColor: colors.border, overflow: 'hidden' },
    cell: { alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
    premium: { color: colors.white, fontFamily: fonts.bold },
    letters: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: space.xs },
    letter: { width: 36, height: 36, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.raised },
    letterText: { color: colors.text, fontSize: font.base, fontFamily: fonts.bold },
    rack: { flexDirection: 'row', justifyContent: 'center', gap: 4, paddingTop: 6 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: space.sm },
  }),
);
