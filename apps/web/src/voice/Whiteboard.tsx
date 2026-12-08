import { DRAW_STROKES_MAX, type WhiteboardActivity } from '@sisoda/shared';
import { useTranslation } from 'react-i18next';
import { queryClient, useCurrentUser } from '../api';
import { activityKey, applyDrawOp, socket, type ActivityData } from '../socket';
import type { Run } from './activity';
import { DrawCanvas, DrawTools, usePen, type CanvasOp } from './DrawCanvas';

export function Whiteboard({ data, activity, canControl, run }: { data: ActivityData; activity: WhiteboardActivity; canControl: boolean; run: Run }) {
  const { t } = useTranslation('voice');
  const me = useCurrentUser();
  const { channelId, startedBy } = activity;
  const pen = usePen(`${channelId}:${startedBy}`);
  const full = data.strokes.length >= DRAW_STROKES_MAX;
  const starter = startedBy === me.id;

  // Own strokes carry this user's id locally too, so undo finds them the way the API does.
  function send(op: CanvasOp) {
    const full = op.op === 'stroke' ? { channelId, op: op.op, stroke: { ...op.stroke, by: me.id } } : op.op === 'undo' ? { channelId, op: op.op, by: me.id } : { channelId, op: op.op };
    applyDrawOp(full);
    const payload = op.op === 'stroke' ? { channelId, op: op.op, stroke: op.stroke } : { channelId, op: op.op };
    void run((ack) => socket.timeout(5000).emit('activity:draw', payload, ack)).then((code) => {
      if (code) void queryClient.invalidateQueries({ queryKey: activityKey(channelId) });
    });
  }

  return (
    <div className="absolute inset-0 flex flex-col gap-2 p-3 pb-12">
      <div className="relative min-h-0 flex-1" style={{ containerType: 'size' }}>
        <div
          className="absolute top-1/2 left-1/2 aspect-[4/3] -translate-1/2 overflow-hidden rounded-lg ring-1 ring-border"
          style={{ width: 'min(100cqw, 100cqh * 4 / 3)' }}
        >
          <DrawCanvas strokes={data.strokes} pen={pen} enabled={canControl && !full} onOp={send} label={t('whiteboard.canvas')} />
        </div>
      </div>
      {canControl ? (
        <DrawTools
          pen={pen}
          canUndo={data.strokes.some((s) => s.by === me.id)}
          canClear={starter ? data.strokes.length > 0 : null}
          full={full}
          onOp={send}
        />
      ) : (
        <p className="text-center text-xs text-muted">{t('whiteboard.joinToDraw')}</p>
      )}
    </div>
  );
}
