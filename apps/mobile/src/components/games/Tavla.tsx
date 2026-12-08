import { tavlaLegalSteps, type TavlaActivity, type TavlaFrom, type TavlaTo } from '@sisoda/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { useCurrentUser } from '../../api';
import { font, fonts, makeStyles, radius, space, useColors } from '../../theme';
import { Button } from '../ui';
import { GameFrame, nameOrFree, pieceColors, SeatCards, seatedStatus, useAct, useStyles as useGameStyles, type PersonOf } from './common';

const maxShown = 5;
const fill = [pieceColors.light, pieceColors.dark] as const;
const edge = [pieceColors.lightEdge, pieceColors.darkEdge] as const;

function pips(activity: TavlaActivity, seat: 0 | 1) {
  let total = activity.board.bar[seat] * 25;
  activity.board.points.forEach((n, i) => {
    if (seat === 0 && n > 0) total += n * (i + 1);
    if (seat === 1 && n < 0) total += -n * (24 - i);
  });
  return total;
}

function Checker({ seat, size, ring }: { seat: 0 | 1; size: number; ring?: string }) {
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: fill[seat],
        borderWidth: ring ? 2 : 1,
        borderColor: ring ?? edge[seat],
      }}
    />
  );
}

function Die({ value, used, size }: { value: number; used: boolean; size: number }) {
  const dots: Record<number, number[]> = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
  const dot = Math.max(3, size / 6);
  return (
    <View style={{ width: size, height: size, borderRadius: size / 5, backgroundColor: pieceColors.light, padding: size / 8, flexDirection: 'row', flexWrap: 'wrap', opacity: used ? 0.35 : 1 }}>
      {[...Array(9).keys()].map((i) => (
        <View key={i} style={{ width: '33.3%', height: '33.3%', alignItems: 'center', justifyContent: 'center' }}>
          {dots[value]?.includes(i) && <View style={{ width: dot, height: dot, borderRadius: dot / 2, backgroundColor: pieceColors.dark }} />}
        </View>
      ))}
    </View>
  );
}

export function TavlaStage({
  activity,
  focused,
  canControl,
  personOf,
  onUnfocus,
}: {
  activity: TavlaActivity;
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
  const { error, act } = useAct();
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [selected, setSelected] = useState<TavlaFrom | null>(null);
  const { channelId, players, board, turn, dice, left, moved, passed, winner, points: won, score, round } = activity;
  const seat = players.indexOf(me.id);
  const full = !players.includes(null);
  const myTurn = focused && canControl && seat === turn && winner === null && full;
  const legal = myTurn && dice ? tavlaLegalSteps(board, turn, left) : [];
  const from = selected !== null && legal.some((s) => s.from === selected) ? selected : board.bar[turn] > 0 && legal.length ? 'bar' : null;
  const targets = legal.filter((s) => s.from === from);
  const viewer: 0 | 1 = seat === 1 ? 1 : 0;
  const nameOf = (i: number) => nameOrFree(t, personOf, players[i] ?? null);

  let status = seatedStatus(t, personOf, { winner, seat, turn, players });
  if (winner !== null) status = `${status} · ${t(won === 2 ? 'voiceExtras.tavla.mars' : 'voiceExtras.tavla.single')}`;
  else if (full && !dice) status = seat === turn ? t('voiceExtras.tavla.roll') : t('voiceExtras.tavla.rolling', { name: nameOf(turn) });
  const passNote = passed && winner === null ? t('voiceExtras.tavla.passed', { name: nameOf(passed.seat), dice: passed.dice.join('-') }) : null;

  function play(to: TavlaTo) {
    const step = targets.filter((s) => s.to === to).sort((a, b) => a.die - b.die)[0];
    if (!step) return;
    setSelected(null);
    void act({ channelId, type: 'tavla', move: { do: 'step', from: step.from, to: step.to, die: step.die } });
  }

  function onPoint(point: number) {
    if (targets.some((s) => s.to === point)) return play(point);
    setSelected(legal.some((s) => s.from === point) && selected !== point ? point : null);
  }

  const quarter = (start: number, step: 1 | -1) => [...Array(6).keys()].map((i) => start + i * step);
  const rows =
    viewer === 0
      ? { top: [quarter(12, 1), quarter(18, 1)], bottom: [quarter(11, -1), quarter(5, -1)] }
      : { top: [quarter(11, -1), quarter(5, -1)], bottom: [quarter(12, 1), quarter(18, 1)] };
  const lastTo = new Set(moved.flatMap((s) => (typeof s.to === 'number' ? [s.to] : [])));

  const seatsHeight = focused ? 132 : 92;
  const boardWidth = Math.max(0, Math.min(size.width, (size.height - seatsHeight) * 1.28));
  const side = boardWidth * 0.06;
  const pointWidth = (boardWidth - side * 2 - 12) / 12;
  const boardHeight = boardWidth / 1.28;
  const half = (boardHeight - 8) * 0.46;
  const checker = Math.min(pointWidth * 0.9, half / maxShown);

  const pointView = (point: number, top: boolean, shade: boolean) => {
    const n = board.points[point]!;
    const owner = n > 0 ? 0 : 1;
    const count = Math.abs(n);
    const target = targets.some((s) => s.to === point);
    const movable = legal.some((s) => s.from === point);
    const number = viewer === 0 ? point + 1 : 24 - point;
    return (
      <Pressable
        key={point}
        accessibilityRole="button"
        accessibilityLabel={t('voiceExtras.tavla.point', { n: number, count, side: count ? t(`voiceExtras.tavla.seat${owner}`) : '' })}
        accessibilityState={{ disabled: !target && !movable, selected: from === point }}
        disabled={!target && !movable}
        onPress={() => onPoint(point)}
        style={{ width: pointWidth, height: half, alignItems: 'center', justifyContent: top ? 'flex-start' : 'flex-end' }}
      >
        <Svg width={pointWidth} height={half * 0.92} style={[StyleSheet.absoluteFill, top ? { top: 0 } : { top: half * 0.08 }]}>
          <Path
            d={top ? `M1 0H${pointWidth - 1}L${pointWidth / 2} ${half * 0.92}Z` : `M1 ${half * 0.92}H${pointWidth - 1}L${pointWidth / 2} 0Z`}
            fill={shade ? '#94643a' : '#4f6b8a'}
            opacity={target ? 1 : 0.7}
          />
        </Svg>
        <View style={{ gap: 1, flexDirection: top ? 'column' : 'column-reverse', alignItems: 'center' }}>
          {[...Array(Math.min(count, maxShown)).keys()].map((i) => {
            const last = i === Math.min(count, maxShown) - 1;
            return (
              <View key={i}>
                <Checker seat={owner} size={checker} ring={last && from === point ? colors.accent : last && lastTo.has(point) ? colors.accent : undefined} />
                {count > maxShown && i === maxShown - 1 && (
                  <Text style={[StyleSheet.absoluteFill, styles.count, { color: fill[owner === 0 ? 1 : 0], lineHeight: checker }]}>{count}</Text>
                )}
              </View>
            );
          })}
        </View>
        {target && <View style={[styles.target, { width: checker * 0.5, height: checker * 0.5, borderRadius: checker }, top ? { bottom: 2 } : { top: 2 }]} />}
      </Pressable>
    );
  };

  const halfRow = (points: number[], top: boolean, first: boolean) => (
    <View style={{ flexDirection: 'row' }}>{points.map((p, i) => pointView(p, top, (i + (first ? 0 : 1) + (top ? 0 : 1)) % 2 === 0))}</View>
  );

  const bar = (s: 0 | 1) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('voiceExtras.tavla.bar', { count: board.bar[s], side: t(`voiceExtras.tavla.seat${s}`) })}
      disabled={s !== turn || !legal.some((st) => st.from === 'bar')}
      onPress={() => setSelected('bar')}
      style={{ alignItems: 'center', gap: 1 }}
    >
      {[...Array(Math.min(board.bar[s], 3)).keys()].map((i) => (
        <Checker key={i} seat={s} size={Math.min(side * 0.8, checker)} ring={from === 'bar' && s === turn ? colors.accent : undefined} />
      ))}
      {board.bar[s] > 3 && <Text style={styles.small}>{board.bar[s]}</Text>}
    </Pressable>
  );

  const offTarget = targets.some((s) => s.to === 'off');
  const tray = (s: 0 | 1, top: boolean) => (
    <View style={{ flex: 1, gap: 2, justifyContent: top ? 'flex-start' : 'flex-end' }}>
      {[...Array(board.off[s]).keys()].map((i) => (
        <View key={i} style={{ height: 3, borderRadius: 1, backgroundColor: fill[s], borderWidth: s === 1 ? StyleSheet.hairlineWidth : 0, borderColor: edge[1] }} />
      ))}
    </View>
  );

  const allDice = dice ? (dice[0] === dice[1] ? [dice[0], dice[0], dice[0], dice[0]] : [...dice]) : [];
  const remaining = [...left];
  const diceViews = allDice.map((value, i) => {
    const at = remaining.indexOf(value);
    if (at !== -1) remaining.splice(at, 1);
    return <Die key={i} value={value} used={at === -1} size={Math.max(18, pointWidth * 0.9)} />;
  });

  return (
    <GameFrame
      title={t('voiceExtras.activity.tavla')}
      meta={t('voiceExtras.activity.round', { count: round })}
      channelId={channelId}
      focused={focused}
      canControl={canControl}
      act={act}
      onUnfocus={onUnfocus}
      result={winner !== null ? status : null}
      onNext={seat === -1 ? undefined : () => void act({ channelId, type: 'reset' })}
      error={error}
    >
      <SeatCards
        channelId={channelId}
        players={players}
        seats={([0, 1] as const).map((i) => ({
          color: i === 0 ? colors.text : colors.faint,
          label: `${t(`voiceExtras.tavla.seat${i}`)} · ${t('voiceExtras.tavla.pips', { count: pips(activity, i) })}`,
          mark: <Checker seat={i} size={10} />,
          score: score[i],
          scoreLabel: t('voiceExtras.tavla.points', { count: score[i] }),
        }))}
        active={winner === null && full ? turn : null}
        focused={focused}
        canControl={canControl}
        personOf={personOf}
        act={act}
      />
      <View style={styles.statusRow}>
        <Text accessibilityLiveRegion="polite" style={game.status}>
          {status}
        </Text>
        {myTurn && !dice && <Button title={t('voiceExtras.tavla.rollButton')} onPress={() => void act({ channelId, type: 'tavla', move: { do: 'roll' } })} />}
      </View>
      {passNote && <Text style={game.note}>{passNote}</Text>}
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }} onLayout={(e: LayoutChangeEvent) => setSize(e.nativeEvent.layout)}>
        {boardWidth > 0 && (
          <View accessibilityLabel={t('voiceExtras.tavla.board')} style={[styles.board, { width: boardWidth, height: boardHeight }]}>
            {([0, 1] as const).map((s) => (
              <View key={s} style={{ flexDirection: 'row' }}>
                <View style={styles.half}>
                  {halfRow(rows.top[s]!, true, s === 0)}
                  <View style={styles.diceRow}>{s === 1 && diceViews}</View>
                  {halfRow(rows.bottom[s]!, false, s === 0)}
                </View>
                {s === 0 && (
                  <View accessibilityLabel={t('voiceExtras.tavla.barLabel')} style={[styles.bar, { width: side }]}>
                    {bar(viewer === 0 ? 1 : 0)}
                    {bar(viewer)}
                  </View>
                )}
              </View>
            ))}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('voiceExtras.tavla.bearOff')}
              disabled={!offTarget}
              onPress={() => play('off')}
              style={[styles.tray, { width: side }, offTarget && { borderColor: colors.accent, backgroundColor: colors.accentSoft }]}
            >
              {tray(viewer === 0 ? 1 : 0, true)}
              {tray(viewer, false)}
            </Pressable>
          </View>
        )}
      </View>
    </GameFrame>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    board: { flexDirection: 'row', gap: 4, padding: 4, borderRadius: radius.md, backgroundColor: colors.raised },
    half: { justifyContent: 'space-between', backgroundColor: colors.sunken, borderRadius: radius.sm },
    diceRow: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4 },
    bar: { justifyContent: 'space-between', paddingVertical: 4, backgroundColor: colors.base, borderRadius: radius.sm },
    tray: { gap: 6, padding: 2, backgroundColor: colors.base, borderRadius: radius.sm, borderWidth: 1, borderColor: 'transparent' },
    target: { position: 'absolute', backgroundColor: colors.accent },
    count: { textAlign: 'center', fontSize: font.xs, fontFamily: fonts.bold },
    small: { color: colors.text, fontSize: font.xs, fontFamily: fonts.bold },
    statusRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.md, minHeight: 36 },
  }),
);
