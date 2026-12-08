import { advanceDue, chessLegalMoves, chessSeatOf, chessTimeLeft, chessWhiteSeat, inCheck, squareName, type ChessActivity, type ChessPromotion } from '@sisoda/shared';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { useCurrentUser } from '../../api';
import { font, fonts, makeStyles, radius, space, useColors } from '../../theme';
import { Button } from '../ui';
import { DrawResign, GameFrame, nameOrFree, pieceColors, SeatCards, serverNow, useAct, useStyles as useGameStyles, useTicker, type PersonOf } from './common';

const glyph: Record<string, string> = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
const lightSquare = '#a5afbb';
const darkSquare = '#4f6b8a';
const promotions: ChessPromotion[] = ['q', 'r', 'b', 'n'];

function clockText(ms: number) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function Piece({ piece, size }: { piece: string; size: number }) {
  const white = piece === piece.toUpperCase();
  return (
    <Text
      style={{
        fontSize: size,
        lineHeight: size * 1.15,
        color: white ? '#f4f6f8' : pieceColors.dark,
        textShadowColor: white ? pieceColors.dark : pieceColors.lightEdge,
        textShadowRadius: 1.5,
        textShadowOffset: { width: 0, height: 0 },
      }}
    >
      {`${glyph[piece.toLowerCase()]}︎`}
    </Text>
  );
}

export function ChessStage({
  activity,
  focused,
  canControl,
  personOf,
  onUnfocus,
}: {
  activity: ChessActivity;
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
  const [selected, setSelected] = useState<number | null>(null);
  const [promoting, setPromoting] = useState<{ from: number; to: number } | null>(null);
  const { channelId, players, position, moves, lastMove, result, drawOffer, clock, score, round } = activity;
  const now = serverNow(useTicker(!!clock?.since && !result, 500));
  const seat = players.indexOf(me.id);
  const full = !players.includes(null);
  const turnSeat = chessSeatOf(activity, position.turn);
  const whiteSeat = chessWhiteSeat(round);
  const myColor = seat === -1 ? null : whiteSeat === seat ? 'w' : 'b';
  const myTurn = focused && canControl && seat === turnSeat && !result && full;
  const legal = myTurn ? chessLegalMoves(position) : [];
  const targets = selected === null ? [] : legal.filter((m) => m.from === selected);
  const flipped = myColor === 'b';
  const checked = !result || result.reason === 'checkmate' ? (inCheck(position) ? position.board.indexOf(position.turn === 'w' ? 'K' : 'k') : -1) : -1;
  const nameOf = (i: number) => nameOrFree(t, personOf, players[i] ?? null);

  const flagSent = useRef<{ key: string; at: number } | null>(null);
  const onTurnLeft = chessTimeLeft(activity, turnSeat, now);
  useEffect(() => {
    const since = clock?.since;
    if (!canControl || onTurnLeft === null || onTurnLeft > 0 || result || !since || !advanceDue(flagSent.current, since, now)) return;
    flagSent.current = { key: since, at: now };
    void act({ channelId, type: 'advance' });
  }, [canControl, onTurnLeft, result, clock?.since, now, channelId, act]);

  const send = (move: { from: number; to: number; promotion?: ChessPromotion }) => {
    setSelected(null);
    setPromoting(null);
    void act({ channelId, type: 'chess', move: { do: 'move', ...move } });
  };

  function onSquare(sq: number) {
    const options = targets.filter((m) => m.to === sq);
    if (options.length > 1) return setPromoting({ from: selected!, to: sq });
    if (options.length === 1) return send(options[0]!);
    setSelected(legal.some((m) => m.from === sq) && selected !== sq ? sq : null);
  }

  const status = result
    ? result.winner === null
      ? t(`voiceExtras.chess.drawBy.${result.reason}`)
      : `${result.winner === seat ? t('voiceExtras.activity.youWon') : t('voiceExtras.activity.won', { name: nameOf(result.winner) })} · ${t(`voiceExtras.chess.winBy.${result.reason}`)}`
    : !full
      ? t('voiceExtras.activity.waiting')
      : `${turnSeat === seat ? t('voiceExtras.activity.yourTurn') : t('voiceExtras.activity.turn', { name: nameOf(turnSeat) })}${checked !== -1 ? ` · ${t('voiceExtras.chess.check')}` : ''}`;

  const headerHeight = focused ? 190 : 110;
  const boardSize = Math.max(0, Math.min(size.width, size.height - headerHeight));
  const cell = boardSize / 8;
  const rows = [...Array(8).keys()].map((r) => (flipped ? 7 - r : r));
  const cols = [...Array(8).keys()].map((c) => (flipped ? 7 - c : c));

  return (
    <GameFrame
      title={t('voiceExtras.activity.chess')}
      meta={t('voiceExtras.activity.round', { count: round })}
      channelId={channelId}
      focused={focused}
      canControl={canControl}
      act={act}
      onUnfocus={onUnfocus}
      result={result ? status : null}
      onNext={seat === -1 ? undefined : () => void act({ channelId, type: 'reset' })}
      nextLabel={t('voiceExtras.chess.rematch')}
      error={error}
    >
      <View style={{ flex: 1, gap: space.sm }} onLayout={(e: LayoutChangeEvent) => setSize(e.nativeEvent.layout)}>
        <SeatCards
          channelId={channelId}
          players={players}
          seats={([0, 1] as const).map((i) => {
            const left = chessTimeLeft(activity, i, now);
            const white = whiteSeat === i;
            return {
              color: white ? colors.text : colors.faint,
              label: `${t(white ? 'voiceExtras.chess.white' : 'voiceExtras.chess.black')}${left !== null ? ` · ${clockText(left)}` : ''}`,
              mark: <View style={[game.dot, { backgroundColor: white ? '#f4f6f8' : pieceColors.dark, borderWidth: 1, borderColor: pieceColors.lightEdge }]} />,
              score: score[i],
              scoreLabel: t('voiceExtras.chess.points', { count: score[i] }),
            };
          })}
          active={!result && full ? turnSeat : null}
          focused={focused}
          canControl={canControl}
          personOf={personOf}
          act={act}
        />
        {!result && (
          <Text accessibilityLiveRegion="polite" style={game.status}>
            {status}
          </Text>
        )}
        {focused && !result && full && seat !== -1 && canControl && (
          <DrawResign
            drawOffer={drawOffer}
            seat={seat}
            onDraw={() => void act({ channelId, type: 'chess', move: { do: 'draw' } })}
            onResign={() => void act({ channelId, type: 'chess', move: { do: 'resign' } })}
          />
        )}
        {boardSize > 0 && (
          <View style={{ alignItems: 'center' }}>
            <View accessibilityLabel={t('voiceExtras.chess.board')} style={[styles.board, { width: boardSize, height: boardSize }]}>
              {rows.map((r) => (
                <View key={r} style={{ flexDirection: 'row' }}>
                  {cols.map((c) => {
                    const sq = r * 8 + c;
                    const piece = position.board.charAt(sq);
                    const target = targets.some((m) => m.to === sq);
                    const dark = (r + c) % 2 === 1;
                    const last = lastMove && (lastMove.from === sq || lastMove.to === sq);
                    const name = squareName(sq);
                    const pieceName =
                      piece === '.' ? '' : t(`voiceExtras.chess.pieces.${piece === piece.toUpperCase() ? 'w' : 'b'}${piece.toLowerCase()}`);
                    return (
                      <Pressable
                        key={sq}
                        accessibilityRole="button"
                        accessibilityLabel={pieceName ? `${name}, ${pieceName}` : name}
                        accessibilityState={{ selected: selected === sq }}
                        disabled={!target && !legal.some((m) => m.from === sq)}
                        onPress={() => onSquare(sq)}
                        style={{ width: cell, height: cell, alignItems: 'center', justifyContent: 'center', backgroundColor: dark ? darkSquare : lightSquare }}
                      >
                        {(last || selected === sq) && <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.accent, opacity: selected === sq ? 0.55 : 0.35 }]} />}
                        {checked === sq && <View style={[StyleSheet.absoluteFill, { borderRadius: cell / 2, borderWidth: 3, borderColor: colors.danger }]} />}
                        {piece !== '.' && <Piece piece={piece} size={cell * 0.78} />}
                        {target && (
                          <View
                            style={
                              piece === '.'
                                ? { position: 'absolute', width: cell * 0.28, height: cell * 0.28, borderRadius: cell, backgroundColor: colors.accent, opacity: 0.85 }
                                : [StyleSheet.absoluteFill, { borderRadius: cell / 2, borderWidth: 3, borderColor: colors.accent }]
                            }
                          />
                        )}
                      </Pressable>
                    );
                  })}
                </View>
              ))}
            </View>
          </View>
        )}
        {focused && moves.length > 0 && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.moves}>
            {[...Array(Math.ceil(moves.length / 2)).keys()].map((i) => (
              <Text key={i} style={styles.move}>
                <Text style={{ color: colors.faint }}>{i + 1}. </Text>
                {moves[i * 2]} {moves[i * 2 + 1] ?? ''}
              </Text>
            ))}
          </ScrollView>
        )}
      </View>
      {promoting && (
        <View accessibilityLabel={t('voiceExtras.chess.promote')} style={styles.promote}>
          <Text style={game.status}>{t('voiceExtras.chess.promote')}</Text>
          <View style={styles.actions}>
            {promotions.map((p) => (
              <Pressable
                key={p}
                accessibilityRole="button"
                accessibilityLabel={t(`voiceExtras.chess.pieces.${myColor ?? 'w'}${p}`)}
                onPress={() => send({ ...promoting, promotion: p })}
                style={styles.promoteButton}
              >
                <Piece piece={myColor === 'b' ? p : p.toUpperCase()} size={30} />
              </Pressable>
            ))}
          </View>
          <Button title={t('voiceExtras.chess.cancel')} variant="secondary" onPress={() => setPromoting(null)} />
        </View>
      )}
    </GameFrame>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    board: { borderRadius: radius.md, overflow: 'hidden' },
    actions: { flexDirection: 'row', justifyContent: 'center', gap: space.sm },
    moves: { gap: space.md, paddingHorizontal: space.xs },
    move: { color: colors.text, fontSize: font.sm, fontFamily: fonts.mono },
    promote: { ...StyleSheet.absoluteFill, backgroundColor: colors.backdrop, alignItems: 'center', justifyContent: 'center', gap: space.md, padding: space.lg },
    promoteButton: { width: 48, height: 48, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center', backgroundColor: lightSquare },
  }),
);
