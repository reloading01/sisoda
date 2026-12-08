import { DRAW_COLORS, DRAW_SIZES, type DrawStroke } from '@sisoda/shared';
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { EraserIcon, TrashIcon, UndoIcon } from './icons';

type Color = (typeof DRAW_COLORS)[number];
type Size = (typeof DRAW_SIZES)[number];
// A canvas change without the channel: the same shape whether it goes to the API or stays local.
export type CanvasOp = { op: 'stroke'; stroke: DrawStroke } | { op: 'undo' } | { op: 'clear' };

const eraserColor: Color = '#ffffff';
const palette = DRAW_COLORS.filter((color) => color !== eraserColor);
const sizeDots: Record<Size, number> = { 3: 4, 8: 7, 18: 11, 36: 16 };
const chunkMs = 50;
const chunkPoints = 40;

function paint(ctx: CanvasRenderingContext2D, stroke: DrawStroke, width: number, height: number) {
  const p = stroke.points;
  const x = (i: number) => ((p[i] ?? 0) * width) / 1000;
  const y = (i: number) => ((p[i + 1] ?? 0) * height) / 1000;
  // A size is half the line's width in canvas units, the same on every client.
  const thickness = (2 * stroke.size * width) / 1000;
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  ctx.lineWidth = thickness;
  ctx.beginPath();
  if (p.length < 4) {
    ctx.arc(x(0), y(0), thickness / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.moveTo(x(0), y(0));
  // Curves through the midpoints between samples smooth out the pointer's corners.
  for (let i = 2; i < p.length - 2; i += 2) ctx.quadraticCurveTo(x(i), y(i), (x(i) + x(i + 2)) / 2, (y(i) + y(i + 2)) / 2);
  ctx.lineTo(x(p.length - 2), y(p.length - 2));
  ctx.stroke();
}

// The pen of one canvas: colour, size and eraser, plus how many chunks each finished pen stroke
// was sent in, so undo takes back a whole stroke. `turn` starts a fresh history.
export function usePen(turn: string) {
  const [color, setColor] = useState<Color>(palette[0]!);
  const [size, setSize] = useState<Size>(DRAW_SIZES[1]);
  const [erasing, setErasing] = useState(false);
  const history = useRef({ turn, chunks: [] as number[] });
  if (history.current.turn !== turn) history.current = { turn, chunks: [] };
  return { color, setColor, size, setSize, erasing, setErasing, tool: { color: erasing ? eraserColor : color, size }, chunks: history.current.chunks };
}
type Pen = ReturnType<typeof usePen>;

export function DrawCanvas({ strokes, pen, enabled, onOp, label }: { strokes: DrawStroke[]; pen: Pen; enabled: boolean; onOp: (op: CanvasOp) => void; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef<{ points: number[]; chunks: number; timer: ReturnType<typeof setInterval> } | null>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const tool = enabled ? pen.tool : null;

  useEffect(() => {
    const element = canvas.current!;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setBox({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  function redraw() {
    const element = canvas.current;
    const ctx = element?.getContext('2d');
    if (!element || !ctx || box.width === 0) return;
    const ratio = window.devicePixelRatio || 1;
    if (element.width !== Math.round(box.width * ratio)) element.width = Math.round(box.width * ratio);
    if (element.height !== Math.round(box.height * ratio)) element.height = Math.round(box.height * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, box.width, box.height);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const stroke of strokes) paint(ctx, stroke, box.width, box.height);
    const pending = live.current;
    if (pending && tool && pending.points.length >= 2) paint(ctx, { ...tool, points: pending.points }, box.width, box.height);
  }

  useEffect(redraw, [strokes, box]);
  useEffect(() => () => clearInterval(live.current?.timer), []);

  function flush() {
    const pending = live.current;
    if (!pending || !tool) return;
    // After the first chunk the buffer starts with the previous chunk's last point, which joins them up.
    if (pending.points.length <= 2 && pending.chunks > 0) return;
    onOp({ op: 'stroke', stroke: { ...tool, points: pending.points } });
    pending.chunks += 1;
    pending.points = pending.points.slice(-2);
  }

  function pointOf(e: { clientX: number; clientY: number }) {
    const rect = canvas.current!.getBoundingClientRect();
    const scale = (value: number, size: number) => Math.min(1000, Math.max(0, Math.round((value / size) * 1000)));
    return [scale(e.clientX - rect.left, rect.width), scale(e.clientY - rect.top, rect.height)] as const;
  }

  function onPointerDown(e: ReactPointerEvent<HTMLCanvasElement>) {
    if (!tool || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    live.current = { points: [...pointOf(e)], chunks: 0, timer: setInterval(flush, chunkMs) };
    redraw();
  }

  function onPointerMove(e: ReactPointerEvent<HTMLCanvasElement>) {
    const pending = live.current;
    if (!pending) return;
    for (const sample of e.nativeEvent.getCoalescedEvents?.() ?? [e.nativeEvent]) {
      const [x, y] = pointOf(sample);
      const lastX = pending.points[pending.points.length - 2] ?? x;
      const lastY = pending.points[pending.points.length - 1] ?? y;
      if (Math.hypot(x - lastX, y - lastY) >= 2) pending.points.push(x, y);
    }
    if (pending.points.length >= chunkPoints * 2) flush();
    else redraw();
  }

  function onPointerEnd() {
    const pending = live.current;
    if (!pending) return;
    clearInterval(pending.timer);
    flush();
    pen.chunks.push(pending.chunks);
    live.current = null;
  }

  return (
    <canvas
      ref={canvas}
      role="img"
      aria-label={label}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      style={{ touchAction: tool ? 'none' : 'auto' }}
      className={`absolute inset-0 size-full bg-white ${tool ? 'cursor-crosshair' : ''}`}
    />
  );
}

// Colours, sizes, eraser, undo and clear for a pen; canClear null hides clearing.
export function DrawTools({ pen, canUndo, canClear, full, onOp }: { pen: Pen; canUndo: boolean; canClear: boolean | null; full: boolean; onOp: (op: CanvasOp) => void }) {
  const { t } = useTranslation('voice');
  const { color, setColor, size, setSize, erasing, setErasing } = pen;
  return (
    <div role="group" aria-label={t('draw.tools')} className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5">
      <div role="group" aria-label={t('draw.color')} className="flex flex-wrap gap-1.5">
        {palette.map((swatch) => {
          const selected = !erasing && color === swatch;
          return (
            <button
              key={swatch}
              type="button"
              aria-label={t(`draw.colors.${swatch.slice(1)}` as 'draw.colors.1c232b')}
              aria-pressed={selected}
              onClick={() => {
                setColor(swatch);
                setErasing(false);
              }}
              style={{ backgroundColor: swatch }}
              className={`size-6 rounded-full ring-offset-2 ring-offset-surface ${selected ? 'ring-2 ring-text' : 'ring-1 ring-border'}`}
            />
          );
        })}
      </div>
      <div role="group" aria-label={t('draw.size')} className="flex gap-0.5">
        {DRAW_SIZES.map((option, index) => (
          <button
            key={option}
            type="button"
            aria-label={t(`draw.sizes.${index}` as 'draw.sizes.0')}
            aria-pressed={size === option}
            onClick={() => setSize(option)}
            className={`flex size-8 items-center justify-center rounded-md ${size === option ? 'bg-raised' : 'hover:bg-hover'}`}
          >
            <span className="rounded-full bg-text" style={{ width: sizeDots[option], height: sizeDots[option] }} />
          </button>
        ))}
      </div>
      {full && <p className="w-full text-center text-xs text-warning">{t('draw.canvasFull')}</p>}
      <div className="flex gap-0.5">
        <button
          type="button"
          aria-label={t('draw.eraser')}
          title={t('draw.eraser')}
          aria-pressed={erasing}
          onClick={() => setErasing((on) => !on)}
          className={`flex size-8 items-center justify-center rounded-md ${erasing ? 'bg-raised text-text' : 'text-muted hover:bg-hover hover:text-text'}`}
        >
          <EraserIcon />
        </button>
        <button
          type="button"
          aria-label={t('draw.undo')}
          title={t('draw.undo')}
          disabled={!canUndo}
          onClick={() => {
            const chunks = pen.chunks.pop() ?? 1;
            for (let i = 0; i < chunks; i++) onOp({ op: 'undo' });
          }}
          className="flex size-8 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-text disabled:opacity-50 disabled:hover:bg-transparent"
        >
          <UndoIcon />
        </button>
        {canClear !== null && (
          <button
            type="button"
            aria-label={t('draw.clear')}
            title={t('draw.clear')}
            disabled={!canClear}
            onClick={() => {
              pen.chunks.length = 0;
              onOp({ op: 'clear' });
            }}
            className="flex size-8 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-danger disabled:opacity-50 disabled:hover:bg-transparent"
          >
            <TrashIcon />
          </button>
        )}
      </div>
    </div>
  );
}
