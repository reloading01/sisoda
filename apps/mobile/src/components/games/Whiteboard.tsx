import { DRAW_STROKES_MAX, type WhiteboardActivity } from '@sisoda/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View, type LayoutChangeEvent } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import { useCurrentUser } from '../../api';
import { space } from '../../theme';
import { patchDraw, useDrawLocal, withoutLast } from '../Activities';
import { canvasHeight, DrawToolbar, Paper, useDrawing, type CanvasOp } from './canvas';
import { GameFrame, useAct, useStyles as useGameStyles } from './common';

export function WhiteboardStage({ activity, focused, canControl, onUnfocus }: { activity: WhiteboardActivity; focused: boolean; canControl: boolean; onUnfocus: () => void }) {
  const game = useGameStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const { error, act, draw } = useAct();
  const { strokes } = useDrawLocal(activity.channelId);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const { channelId, startedBy } = activity;
  const width = Math.max(0, Math.min(size.width, ((size.height - (focused && canControl ? 52 : 0)) * 1000) / canvasHeight));
  const enabled = focused && canControl && strokes.length < DRAW_STROKES_MAX;

  // Own strokes carry this user's id locally too, so undo finds them the way the API does.
  function onOp(op: CanvasOp) {
    patchDraw(channelId, (local) => ({
      strokes: op.op === 'stroke' ? [...local.strokes, { ...op.stroke, by: me.id }] : op.op === 'undo' ? withoutLast(local.strokes, me.id) : [],
    }));
    void draw({ channelId, ...op });
  }
  const pen = useDrawing({ width, enabled, turn: `${channelId}:${startedBy}`, onOp });
  const paper = <Paper strokes={strokes} live={pen.live} width={width} />;

  return (
    <GameFrame title={t('voiceExtras.activity.whiteboard')} channelId={channelId} focused={focused} canControl={canControl} act={act} onUnfocus={onUnfocus} error={error}>
      <View style={{ flex: 1, alignItems: 'center', gap: space.sm }} onLayout={(e: LayoutChangeEvent) => setSize(e.nativeEvent.layout)}>
        {width > 0 && (enabled ? <GestureDetector gesture={pen.gesture}>{paper}</GestureDetector> : paper)}
        {focused && (canControl ? <DrawToolbar pen={pen} canClear={startedBy === me.id} /> : <Text style={game.note}>{t('voiceExtras.whiteboard.joinToDraw')}</Text>)}
      </View>
    </GameFrame>
  );
}
