import type { ActivityAction, DrawOp, PublicUser } from '@sisoda/shared';
import type { TFunction } from 'i18next';
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useCurrentUser } from '../../api';
import { socket } from '../../socket';
import { font, fonts, makeStyles, radius, space, useColors } from '../../theme';
import { Avatar, Button, ErrorText, IconButton } from '../ui';

export interface Person {
  user: Pick<PublicUser, 'username' | 'avatarUrl'>;
  name: string;
  // In the voice room now; the API counts a seat as free once its holder left.
  present: boolean;
}
export type PersonOf = (userId: string) => Person | null;

// Server time minus ours, from the last activity GET; game deadlines and clocks are read against it.
let clockOffset = 0;
export const setClockOffset = (ms: number) => {
  clockOffset = ms;
};
export const serverNow = (now = Date.now()) => now + clockOffset;

export function useTicker(active: boolean, ms = 1000) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [active, ms]);
  return now;
}

export function withAck(send: (ack: (err: Error | null, error: string | null) => void) => void) {
  return new Promise<string | null>((resolve) => send((err, error) => resolve(err ? 'timeout' : error)));
}

export function useAct() {
  const { t } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  async function run(send: Parameters<typeof withAck>[0]) {
    setError(null);
    const code = await withAck(send);
    if (code) setError(t(`voiceExtras.activity.errors.${code}`, { defaultValue: t('voiceExtras.activity.errors.INTERNAL') }));
    return code;
  }
  const act = (action: ActivityAction) => run((ack) => socket.timeout(5000).emit('activity:action', action, ack));
  const draw = (op: DrawOp) => run((ack) => socket.timeout(5000).emit('activity:draw', op, ack));
  return { error, run, act, draw };
}

type Act = ReturnType<typeof useAct>['act'];

// Light and dark game pieces, the same in both themes (the web uses the same two).
export const pieceColors = { light: '#e8ecf1', lightEdge: '#8a95a2', dark: '#1c232b', darkEdge: '#5b6574' };

export const nameOrFree = (t: TFunction, personOf: PersonOf, id: string | null) =>
  id ? (personOf(id)?.name ?? t('voiceExtras.activity.someone')) : t('voiceExtras.activity.free');

// The one-line state of a seated game for two: a result, a missing player, or whose turn it is.
export function seatedStatus(
  t: TFunction,
  personOf: PersonOf,
  { winner, seat, turn, players }: { winner: number | 'draw' | null; seat: number; turn: number; players: (string | null)[] },
) {
  if (winner === 'draw') return t('voiceExtras.activity.draw4');
  if (winner !== null) return winner === seat ? t('voiceExtras.activity.youWon') : t('voiceExtras.activity.won', { name: nameOrFree(t, personOf, players[winner] ?? null) });
  if (players.includes(null)) return t('voiceExtras.activity.waiting');
  return turn === seat ? t('voiceExtras.activity.yourTurn') : t('voiceExtras.activity.turn', { name: nameOrFree(t, personOf, players[turn] ?? null) });
}

interface SeatInfo {
  mark: ReactNode;
  label: string;
  score?: number;
  scoreLabel?: string;
  color: string;
}

// The seats of a seated game, with sit and leave buttons while the stage is focused; `visible`
// limits the row to some seats when a game has more than fit side by side.
export function SeatCards({
  channelId,
  players,
  seats,
  active,
  focused,
  canControl,
  personOf,
  act,
  column = false,
  visible,
}: {
  channelId: string;
  players: (string | null)[];
  seats: SeatInfo[];
  active: number | null;
  focused: boolean;
  canControl: boolean;
  personOf: PersonOf;
  act: Act;
  column?: boolean;
  visible?: number[];
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const mine = players.indexOf(me.id);
  const firstFree = players.findIndex((id) => id === null || (id !== me.id && !personOf(id)?.present));
  return (
    <View style={column ? styles.column : styles.row}>
      {seats.map((info, i) => {
        if (visible && !visible.includes(i)) return null;
        const userId = players[i] ?? null;
        const person = userId ? personOf(userId) : null;
        return (
          <View key={i} style={[styles.seat, !column && { flex: 1 }]}>
            <View style={styles.top}>
              {person ? <Avatar user={person.user} size={28} /> : <View style={[styles.empty, { borderColor: info.color }]} />}
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={styles.name}>
                  {nameOrFree(t, personOf, userId)}
                </Text>
                <View style={styles.meta}>
                  {info.mark}
                  <Text numberOfLines={1} style={styles.metaText}>
                    {info.label}
                  </Text>
                </View>
              </View>
              {info.score !== undefined && (
                <Text accessibilityLabel={info.scoreLabel} style={styles.score}>
                  {info.score}
                </Text>
              )}
            </View>
            {focused && canControl && (mine === -1 && firstFree === i ? (
              <Pressable accessibilityRole="button" onPress={() => void act({ channelId, type: 'seat', take: true })} style={styles.button}>
                <Text style={styles.buttonText}>{t('voiceExtras.activity.takeSeat')}</Text>
              </Pressable>
            ) : userId === me.id ? (
              <Pressable accessibilityRole="button" onPress={() => void act({ channelId, type: 'seat', take: false })} style={styles.button}>
                <Text style={styles.buttonText}>{t('voiceExtras.activity.leaveSeat')}</Text>
              </Pressable>
            ) : null)}
            <View style={[styles.turnBar, { backgroundColor: active === i ? info.color : 'transparent' }]} />
          </View>
        );
      })}
    </View>
  );
}

// The frame of a focused game: title row with stop and close, then the game, then its result row.
export function GameFrame({
  title,
  meta,
  channelId,
  focused,
  canControl,
  act,
  onUnfocus,
  result,
  onNext,
  nextLabel,
  error,
  children,
}: {
  title: string;
  meta?: string;
  channelId: string;
  focused: boolean;
  canControl: boolean;
  act: Act;
  onUnfocus: () => void;
  result?: string | null;
  onNext?: () => void;
  nextLabel?: string;
  error: string | null;
  children: ReactNode;
}) {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  return (
    <View style={styles.frame}>
      {focused && (
        <View style={styles.head}>
          <Text style={styles.title}>{title}</Text>
          {meta && <Text style={styles.headMeta}>{meta}</Text>}
          <View style={{ flex: 1 }} />
          {canControl && <IconButton icon="stop" size={18} label={t('voiceExtras.activity.stop')} color={colors.muted} onPress={() => void act({ channelId, type: 'stop' })} />}
          <IconButton icon="close" size={18} label={t('voice.unfocus')} color={colors.muted} onPress={onUnfocus} />
        </View>
      )}
      {children}
      {focused && result && (
        <View style={styles.result}>
          <Text style={styles.resultText}>{result}</Text>
          {canControl && onNext && <Button title={nextLabel ?? t('voiceExtras.activity.nextRound')} onPress={onNext} />}
        </View>
      )}
      {focused && error && <ErrorText>{error}</ErrorText>}
    </View>
  );
}

// Offering or accepting a draw, and resigning after a second press, in two-player board games.
export function DrawResign({ drawOffer, seat, onDraw, onResign }: { drawOffer: number | null; seat: number; onDraw: () => void; onResign: () => void }) {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  const offered = drawOffer !== null && drawOffer !== seat;
  return (
    <View style={styles.chips}>
      <Pressable accessibilityRole="button" disabled={drawOffer === seat} onPress={onDraw} style={[styles.chip, offered && { backgroundColor: colors.accent }]}>
        <Text style={[styles.chipText, offered && { color: colors.accentFg }]}>
          {drawOffer === seat ? t('voiceExtras.chess.drawOffered') : offered ? t('voiceExtras.chess.acceptDraw') : t('voiceExtras.chess.offerDraw')}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        onPress={() => (confirming ? onResign() : setConfirming(true))}
        style={[styles.chip, confirming && { backgroundColor: colors.danger }]}
      >
        <Text style={[styles.chipText, confirming && { color: colors.white }]}>{confirming ? t('voiceExtras.chess.resignConfirm') : t('voiceExtras.chess.resign')}</Text>
      </Pressable>
    </View>
  );
}

export const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    frame: { flex: 1, backgroundColor: colors.surface, padding: space.md, gap: space.sm },
    head: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: -space.xs },
    title: { color: colors.text, fontSize: font.base, fontFamily: fonts.bold },
    headMeta: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.medium, fontVariant: ['tabular-nums'] },
    row: { flexDirection: 'row', gap: space.sm },
    column: { gap: space.sm },
    seat: { backgroundColor: colors.base, borderRadius: radius.lg, paddingHorizontal: space.sm, paddingTop: space.sm, gap: space.sm, overflow: 'hidden' },
    top: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
    meta: { flexDirection: 'row', alignItems: 'center', gap: 4 },
    name: { color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold },
    metaText: { flexShrink: 1, color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular },
    score: { color: colors.text, fontSize: font.xl, fontFamily: fonts.bold, fontVariant: ['tabular-nums'] },
    empty: { width: 28, height: 28, borderRadius: 14, borderWidth: 2, borderStyle: 'dashed' },
    turnBar: { height: 3, marginHorizontal: -space.sm },
    button: { alignSelf: 'flex-start', paddingHorizontal: space.sm, paddingVertical: 4, borderRadius: radius.md, backgroundColor: colors.raised },
    buttonText: { color: colors.text, fontSize: font.xs, fontFamily: fonts.semibold },
    status: { color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold, textAlign: 'center' },
    note: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular, textAlign: 'center' },
    result: { flexDirection: 'row', alignItems: 'center', gap: space.md, justifyContent: 'space-between' },
    resultText: { flex: 1, color: colors.text, fontSize: font.base, fontFamily: fonts.bold },
    dot: { width: 8, height: 8, borderRadius: 4 },
    chips: { flexDirection: 'row', justifyContent: 'center', gap: space.sm },
    chip: { paddingHorizontal: space.md, paddingVertical: 6, borderRadius: radius.lg, backgroundColor: colors.raised },
    chipText: { color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold },
  }),
);
