import { DRAW_COLORS, DRAW_SIZES, type DrawStroke } from '@sisoda/shared';
import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { usePanGesture } from 'react-native-gesture-handler';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { makeStyles, radius, space, useColors } from '../../theme';
import { IconButton } from '../ui';

// Canvas space is 1000 wide and 750 tall; stroke points are 0..1000 on both axes.
export const canvasHeight = 750;
const strokeWidth = (size: number) => size * 2;

// A canvas change without the channel: the same shape whether it goes to the API or stays local.
export type CanvasOp = { op: 'stroke'; stroke: DrawStroke } | { op: 'undo' } | { op: 'clear' };

function pathOf(points: number[]) {
  const x = (i: number) => points[i * 2]!;
  const y = (i: number) => (points[i * 2 + 1]! * canvasHeight) / 1000;
  const count = points.length / 2;
  let d = `M${x(0)} ${y(0)}`;
  for (let i = 1; i < count - 1; i++) d += ` Q${x(i)} ${y(i)} ${(x(i) + x(i + 1)) / 2} ${(y(i) + y(i + 1)) / 2}`;
  if (count > 1) d += ` L${x(count - 1)} ${y(count - 1)}`;
  return d;
}

const StrokeShape = memo(function StrokeShape({ stroke }: { stroke: DrawStroke }) {
  if (stroke.points.length <= 2) {
    return <Circle cx={stroke.points[0]} cy={((stroke.points[1] ?? 0) * canvasHeight) / 1000} r={strokeWidth(stroke.size) / 2} fill={stroke.color} />;
  }
  return <Path d={pathOf(stroke.points)} stroke={stroke.color} strokeWidth={strokeWidth(stroke.size)} strokeLinecap="round" strokeLinejoin="round" fill="none" />;
});

const Strokes = memo(function Strokes({ strokes }: { strokes: DrawStroke[] }) {
  return strokes.map((stroke, i) => <StrokeShape key={i} stroke={stroke} />);
});

export function Paper({ strokes, live, width, children }: { strokes: DrawStroke[]; live: DrawStroke | null; width: number; children?: ReactNode }) {
  const styles = useStyles();
  const colors = useColors();
  const height = (width * canvasHeight) / 1000;
  return (
    <View style={[styles.paper, { width, height }]}>
      <Svg width={width} height={height} viewBox={`0 0 1000 ${canvasHeight}`}>
        <Rect width={1000} height={canvasHeight} fill={colors.white} />
        <Strokes strokes={strokes} />
        {live && <StrokeShape stroke={live} />}
      </Svg>
      {children}
    </View>
  );
}

// Sends the pen's points in chunks while it moves; each chunk starts at the previous one's last point.
const chunkPoints = 24;

// The pen of one canvas. `turn` starts a fresh undo history; undo takes back a whole drawn line,
// which may have gone out as several chunks.
export function useDrawing({ width, enabled, turn, onOp }: { width: number; enabled: boolean; turn: string; onOp: (op: CanvasOp) => void }) {
  const [color, setColor] = useState<DrawStroke['color']>(DRAW_COLORS[0]);
  const [size, setSize] = useState<DrawStroke['size']>(DRAW_SIZES[1]);
  const [eraser, setEraser] = useState(false);
  const [live, setLive] = useState<DrawStroke | null>(null);
  const pending = useRef<number[]>([]);
  const chunks = useRef(0);
  const lines = useRef<number[]>([]);
  const pen = useRef({ color, size, width });
  pen.current = { color: eraser ? '#ffffff' : color, size, width };
  useEffect(() => {
    lines.current = [];
  }, [turn]);

  const point = (x: number, y: number) => {
    const w = pen.current.width;
    const h = (w * canvasHeight) / 1000;
    return [Math.round(Math.min(1000, Math.max(0, (x / w) * 1000))), Math.round(Math.min(1000, Math.max(0, (y / h) * 1000)))] as const;
  };
  const send = (points: number[]) => {
    onOp({ op: 'stroke', stroke: { color: pen.current.color, size: pen.current.size, points } });
    chunks.current++;
  };
  const show = () => setLive(pending.current.length >= 2 ? { color: pen.current.color, size: pen.current.size, points: pending.current } : null);

  const gesture = usePanGesture({
    runOnJS: true,
    enabled,
    maxPointers: 1,
    minDistance: 0,
    onBegin: (e) => {
      pending.current = [...point(e.x, e.y)];
      chunks.current = 0;
      show();
    },
    onUpdate: (e) => {
      const [x, y] = point(e.x, e.y);
      const p = pending.current;
      if (Math.abs(x - p[p.length - 2]!) + Math.abs(y - p[p.length - 1]!) < 4) return;
      pending.current = [...p, x, y];
      if (pending.current.length >= chunkPoints * 2) {
        send(pending.current);
        pending.current = pending.current.slice(-2);
      }
      show();
    },
    onFinalize: () => {
      if (pending.current.length > 2 || (chunks.current === 0 && pending.current.length === 2)) send(pending.current);
      if (chunks.current > 0) lines.current.push(chunks.current);
      chunks.current = 0;
      pending.current = [];
      setLive(null);
    },
  });

  function undo() {
    const count = lines.current.pop() ?? 1;
    for (let i = 0; i < count; i++) onOp({ op: 'undo' });
  }
  function clear() {
    lines.current = [];
    onOp({ op: 'clear' });
  }
  return { gesture, live, undo, clear, color, setColor, size, setSize, eraser, setEraser };
}

// Colours, sizes, eraser, undo and clear; `canClear` false hides clearing.
export function DrawToolbar({ pen, canClear = true }: { pen: ReturnType<typeof useDrawing>; canClear?: boolean }) {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const { color, setColor, size, setSize, eraser, setEraser, undo, clear } = pen;
  return (
    <View style={styles.toolbar}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.toolbarRow}>
        {DRAW_COLORS.filter((c) => c !== '#ffffff').map((c) => (
          <Pressable
            key={c}
            accessibilityRole="radio"
            accessibilityLabel={c}
            accessibilityState={{ checked: !eraser && color === c }}
            onPress={() => {
              setColor(c);
              setEraser(false);
            }}
            style={[styles.swatch, !eraser && color === c && styles.swatchOn]}
          >
            <View style={[styles.swatchFill, { backgroundColor: c }]} />
          </Pressable>
        ))}
        <View style={styles.toolbarGap} />
        {DRAW_SIZES.map((s) => (
          <Pressable
            key={s}
            accessibilityRole="radio"
            accessibilityLabel={t('voiceExtras.activity.penSize', { size: s })}
            accessibilityState={{ checked: size === s }}
            onPress={() => setSize(s)}
            style={[styles.swatch, size === s && styles.swatchOn]}
          >
            <View style={{ width: 4 + s / 2, height: 4 + s / 2, borderRadius: 99, backgroundColor: colors.text }} />
          </Pressable>
        ))}
        <View style={styles.toolbarGap} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('voiceExtras.activity.eraser')}
          accessibilityState={{ selected: eraser }}
          onPress={() => setEraser((on) => !on)}
          style={[styles.swatch, eraser && styles.swatchOn]}
        >
          <View style={styles.eraser} />
        </Pressable>
        <IconButton icon="history" size={18} label={t('voiceExtras.activity.undo')} color={colors.text} onPress={undo} />
        {canClear && <IconButton icon="trash" size={18} label={t('voiceExtras.activity.clear')} color={colors.text} onPress={clear} />}
      </ScrollView>
    </View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    paper: { borderRadius: radius.lg, overflow: 'hidden', backgroundColor: colors.white },
    toolbar: { backgroundColor: colors.surface, borderRadius: radius.lg },
    toolbarRow: { alignItems: 'center', gap: 2, paddingHorizontal: space.xs, height: 44 },
    toolbarGap: { width: 1, height: 24, backgroundColor: colors.border, marginHorizontal: space.xs },
    swatch: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: 'transparent' },
    swatchOn: { borderColor: colors.accent },
    swatchFill: { width: 22, height: 22, borderRadius: 11, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.fieldBorder },
    eraser: { width: 18, height: 12, borderRadius: 3, backgroundColor: colors.white, borderWidth: 1, borderColor: colors.fieldBorder, transform: [{ rotate: '-30deg' }] },
  }),
);
