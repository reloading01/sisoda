import { damaLegalMoves, damaSeatOf, damaWhiteSeat, type DamaActivity } from '@sisoda/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { useCurrentUser } from '../../api';
import { radius, space, useColors } from '../../theme';
import { DrawResign, GameFrame, nameOrFree, pieceColors, SeatCards, useAct, useStyles as useGameStyles, type PersonOf } from './common';

const squareName = (sq: number) => `${'abcdefgh'[sq % 8]}${8 - Math.floor(sq / 8)}`;
const fill = { w: pieceColors.light, b: pieceColors.dark } as const;
const edge = { w: pieceColors.lightEdge, b: pieceColors.darkEdge } as const;

export function DamaStage({
  activity,
  focused,
  canControl,
  personOf,
  onUnfocus,
}: {
  activity: DamaActivity;
  focused: boolean;
  canControl: boolean;
  personOf: PersonOf;
  onUnfocus: () => void;
}) {
  const game = useGameStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const { error, act } = useAct();
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [path, setPath] = useState<number[]>([]);
  const { channelId, players, board, turn, lastMove, result, drawOffer, score, round } = activity;
  const seat = players.indexOf(me.id);
  const full = !players.includes(null);
  const turnSeat = damaSeatOf(round, turn);
  const whiteSeat = damaWhiteSeat(round);
  const myColor = seat === -1 ? null : whiteSeat === seat ? 'w' : 'b';
  const myTurn = focused && canControl && seat === turnSeat && !result && full;
  const legal = myTurn ? damaLegalMoves(board, turn) : [];
  const matching = legal.filter((m) => path.every((sq, i) => m.path[i] === sq));
  const next = path.length === 0 ? [] : [...new Set(matching.map((m) => m.path[path.length]).filter((sq) => sq !== undefined))];
  const jumped = new Set(path.length > 1 ? (matching[0]?.captured.slice(0, path.length - 1) ?? []) : []);
  const mustCapture = legal.some((m) => m.captured.length > 0);
  const flipped = myColor === 'b';
  const nameOf = (i: number) => nameOrFree(t, personOf, players[i] ?? null);

  function onSquare(sq: number) {
    if (path.length > 0 && next.includes(sq)) {
      const chosen = [...path, sq];
      const done = matching.find((m) => m.path.length === chosen.length && m.path.every((s, i) => s === chosen[i]));
      if (done) {
        setPath([]);
        void act({ channelId, type: 'dama', move: { do: 'move', path: chosen } });
      } else setPath(chosen);
      return;
    }
    setPath(legal.some((m) => m.path[0] === sq) && path[0] !== sq ? [sq] : []);
  }

  const status = result
    ? result.winner === null
      ? t(`voiceExtras.dama.drawBy.${result.reason}`)
      : `${result.winner === seat ? t('voiceExtras.activity.youWon') : t('voiceExtras.activity.won', { name: nameOf(result.winner) })} · ${t(`voiceExtras.dama.winBy.${result.reason}`)}`
    : !full
      ? t('voiceExtras.activity.waiting')
      : `${turnSeat === seat ? t('voiceExtras.activity.yourTurn') : t('voiceExtras.activity.turn', { name: nameOf(turnSeat) })}${myTurn && mustCapture ? ` · ${t('voiceExtras.dama.mustCapture')}` : ''}`;

  const boardSize = Math.max(0, Math.min(size.width, size.height - (focused ? 170 : 100)));
  const cell = (boardSize - 2) / 8;
  const rows = [...Array(8).keys()].map((r) => (flipped ? 7 - r : r));
  const cols = [...Array(8).keys()].map((c) => (flipped ? 7 - c : c));
  const lastSquares = new Set(lastMove?.path ?? []);

  return (
    <GameFrame
      title={t('voiceExtras.activity.dama')}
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
            const color = i === whiteSeat ? 'w' : 'b';
            return {
              color: color === 'w' ? colors.text : colors.faint,
              label: `${t(color === 'w' ? 'voiceExtras.dama.white' : 'voiceExtras.dama.black')} · ${t('voiceExtras.dama.pieces', { count: [...board].filter((p) => p.toLowerCase() === color).length })}`,
              mark: <View style={[game.dot, { backgroundColor: fill[color], borderWidth: 1, borderColor: edge[color] }]} />,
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
            onDraw={() => void act({ channelId, type: 'dama', move: { do: 'draw' } })}
            onResign={() => void act({ channelId, type: 'dama', move: { do: 'resign' } })}
          />
        )}
        {boardSize > 0 && (
          <View style={{ alignItems: 'center' }}>
            <View accessibilityLabel={t('voiceExtras.dama.board')} style={[styles.board, { width: boardSize, height: boardSize }]}>
              {rows.map((r) => (
                <View key={r} style={{ flexDirection: 'row' }}>
                  {cols.map((c) => {
                    const sq = r * 8 + c;
                    const piece = board.charAt(sq);
                    const color = piece === '.' ? null : (piece.toLowerCase() as 'w' | 'b');
                    const king = piece === 'W' || piece === 'B';
                    const selectable = legal.some((m) => m.path[0] === sq);
                    const target = next.includes(sq);
                    const disc = cell * 0.76;
                    return (
                      <Pressable
                        key={sq}
                        accessibilityRole="button"
                        accessibilityLabel={color ? `${squareName(sq)}, ${t(`voiceExtras.dama.piece.${color}${king ? 'k' : 'm'}`)}` : squareName(sq)}
                        accessibilityState={{ selected: path[0] === sq }}
                        disabled={!target && !selectable}
                        onPress={() => onSquare(sq)}
                        style={[styles.square, { width: cell, height: cell, backgroundColor: (r + c) % 2 ? '#8796a6' : '#97a5b3' }]}
                      >
                        {(lastSquares.has(sq) || path.includes(sq)) && (
                          <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.accent, opacity: path.includes(sq) ? 0.5 : 0.3 }]} />
                        )}
                        {color && (
                          <View
                            style={[
                              styles.disc,
                              { width: disc, height: disc, borderRadius: disc / 2, backgroundColor: fill[color], borderColor: edge[color] },
                              jumped.has(sq) && { opacity: 0.35 },
                              selectable && path.length === 0 && { borderColor: colors.accent },
                            ]}
                          >
                            {king && <View style={{ width: disc * 0.42, height: disc * 0.42, borderRadius: disc, borderWidth: 2, borderColor: colors.accent }} />}
                          </View>
                        )}
                        {target && <View style={{ position: 'absolute', width: cell * 0.3, height: cell * 0.3, borderRadius: cell, backgroundColor: colors.accent, opacity: 0.85 }} />}
                      </Pressable>
                    );
                  })}
                </View>
              ))}
            </View>
          </View>
        )}
      </View>
    </GameFrame>
  );
}

const styles = StyleSheet.create({
  board: { borderRadius: radius.md, overflow: 'hidden', padding: 1, backgroundColor: '#3a4f66' },
  square: { alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth, borderColor: '#3a4f66' },
  disc: { alignItems: 'center', justifyContent: 'center', borderWidth: 2 },
});
