import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type WheelEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog, DialogActions, primaryButton, secondaryButton } from '../ui';

// The kept area as fractions of the upright image; the API cuts it out (apps/api/src/uploads.ts cropOf).
export interface Crop {
  x: number;
  y: number;
  width: number;
  height: number;
}

// circle: avatars and icons (square, shown round); banner: 5:2 banners and event covers.
type CropShape = 'circle' | 'square' | 'banner';

const aspects: Record<CropShape, number> = { circle: 1, square: 1, banner: 5 / 2 };
const MAX_ZOOM = 5;

export const cropField = (crop: Crop) => [crop.x, crop.y, crop.width, crop.height].map((n) => n.toFixed(5)).join(',');

interface View {
  zoom: number;
  // Top-left corner of the image inside the frame, in frame pixels (always <= 0).
  x: number;
  y: number;
}

function ImageCropDialog({ file, shape, onDone }: { file: File; shape: CropShape; onDone: (crop: Crop | null) => void }) {
  const { t } = useTranslation('profiles');
  const { t: tc } = useTranslation();
  const [url] = useState(() => URL.createObjectURL(file));
  const [frameWidth, setFrameWidth] = useState(0);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const [view, setView] = useState<View>({ zoom: 1, x: 0, y: 0 });
  const drag = useRef<{ pointer: number; startX: number; startY: number; view: View } | null>(null);
  const aspect = aspects[shape];
  const frameHeight = frameWidth / aspect;

  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  // A blob URL can finish loading before React attaches onLoad, so the size is read from a separate Image.
  useEffect(() => {
    const probe = new Image();
    probe.onload = () => setNatural({ width: probe.naturalWidth, height: probe.naturalHeight });
    probe.src = url;
  }, [url]);
  // Dialog mounts its content only once open, so the frame is measured from its own ref.
  const observer = useRef<ResizeObserver | null>(null);
  const frame = (element: HTMLDivElement | null) => {
    observer.current?.disconnect();
    if (!element) return;
    observer.current = new ResizeObserver(() => setFrameWidth(element.clientWidth));
    observer.current.observe(element);
  };

  const baseScale = natural ? Math.max(frameWidth / natural.width, frameHeight / natural.height) : 1;
  const sizeAt = (zoom: number) => ({ width: (natural?.width ?? 0) * baseScale * zoom, height: (natural?.height ?? 0) * baseScale * zoom });

  // Keeps the frame covered: the image never leaves a gap at an edge.
  const clamp = (next: View): View => {
    const zoom = Math.min(MAX_ZOOM, Math.max(1, next.zoom));
    const size = sizeAt(zoom);
    return {
      zoom,
      x: Math.min(0, Math.max(frameWidth - size.width, next.x)),
      y: Math.min(0, Math.max(frameHeight - size.height, next.y)),
    };
  };

  // Starts centered, and stays put relative to the image when the frame is resized.
  const ready = natural !== null && frameWidth > 0;
  const placed = useRef(false);
  useEffect(() => {
    if (!ready) return;
    setView((current) => {
      if (placed.current) return clamp(current);
      placed.current = true;
      const size = sizeAt(1);
      return { zoom: 1, x: (frameWidth - size.width) / 2, y: (frameHeight - size.height) / 2 };
    });
  }, [ready, frameWidth, natural]);

  // Zooms around a point of the frame (its middle by default), so what is under it stays there.
  const zoomTo = (zoom: number, at = { x: frameWidth / 2, y: frameHeight / 2 }) =>
    setView((current) => {
      const next = Math.min(MAX_ZOOM, Math.max(1, zoom));
      const ratio = next / current.zoom;
      return clamp({ zoom: next, x: at.x - (at.x - current.x) * ratio, y: at.y - (at.y - current.y) * ratio });
    });

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { pointer: e.pointerId, startX: e.clientX, startY: e.clientY, view };
  }
  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!start || start.pointer !== e.pointerId) return;
    setView(clamp({ ...start.view, x: start.view.x + e.clientX - start.startX, y: start.view.y + e.clientY - start.startY }));
  }
  function onWheel(e: WheelEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    zoomTo(view.zoom * Math.exp(-e.deltaY / 500), { x: e.clientX - box.left, y: e.clientY - box.top });
  }
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const step = e.shiftKey ? 40 : 10;
    const moves: Record<string, [number, number]> = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    const move = moves[e.key];
    if (move) {
      e.preventDefault();
      setView(clamp({ ...view, x: view.x + move[0], y: view.y + move[1] }));
    } else if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      zoomTo(view.zoom * 1.1);
    } else if (e.key === '-') {
      e.preventDefault();
      zoomTo(view.zoom / 1.1);
    }
  }

  function apply() {
    const size = sizeAt(view.zoom);
    onDone({ x: -view.x / size.width, y: -view.y / size.height, width: frameWidth / size.width, height: frameHeight / size.height });
  }

  const size = sizeAt(view.zoom);
  return (
    <Dialog title={t('crop.title')} onClose={() => onDone(null)}>
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted">{t('crop.hint')}</p>
        <div
          ref={frame}
          role="img"
          tabIndex={0}
          aria-label={t('crop.frame')}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={() => (drag.current = null)}
          onPointerCancel={() => (drag.current = null)}
          onWheel={onWheel}
          onKeyDown={onKeyDown}
          style={{ aspectRatio: aspect }}
          className="relative w-full cursor-grab touch-none overflow-hidden rounded-md bg-sunken select-none focus-visible:outline-2 focus-visible:outline-focus active:cursor-grabbing"
        >
          <img
            src={url}
            alt=""
            draggable={false}
            style={ready ? { width: size.width, height: size.height, transform: `translate(${view.x}px, ${view.y}px)` } : { opacity: 0 }}
            className="absolute top-0 left-0 max-w-none"
          />
          {shape === 'circle' && <div aria-hidden className="pointer-events-none absolute inset-0 rounded-full shadow-[0_0_0_9999px_rgb(0_0_0/0.55)]" />}
        </div>
        <label className="flex items-center gap-3 text-sm text-muted">
          {t('crop.zoom')}
          <input
            type="range"
            min={1}
            max={MAX_ZOOM}
            step={0.01}
            value={view.zoom}
            onChange={(e) => zoomTo(Number(e.target.value))}
            className="min-w-0 flex-1 accent-accent"
          />
        </label>
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={() => onDone(null)}>
            {tc('actions.cancel')}
          </button>
          <button type="button" className={primaryButton} disabled={!ready} onClick={apply}>
            {t('crop.apply')}
          </button>
        </DialogActions>
      </div>
    </Dialog>
  );
}

// Asks for the area to keep; resolves to null when the dialog is dismissed. Render `dialog` somewhere.
export function useImageCrop(shape: CropShape): [(file: File) => Promise<Crop | null>, ReactNode] {
  const [pending, setPending] = useState<{ file: File; resolve: (crop: Crop | null) => void } | null>(null);
  const crop = (file: File) => new Promise<Crop | null>((resolve) => setPending({ file, resolve }));
  const dialog = pending && (
    <ImageCropDialog
      key={pending.file.name + pending.file.lastModified}
      file={pending.file}
      shape={shape}
      onDone={(result) => {
        pending.resolve(result);
        setPending(null);
      }}
    />
  );
  return [crop, dialog];
}

// Shows only the picked area of an image that has not been uploaded yet.
export function CroppedPreview({ src, crop, className }: { src: string; crop: Crop; className?: string }) {
  return (
    <div className={`relative overflow-hidden ${className ?? ''}`}>
      <img
        src={src}
        alt=""
        className="absolute max-w-none"
        style={{
          width: `${100 / crop.width}%`,
          height: `${100 / crop.height}%`,
          left: `${(-crop.x / crop.width) * 100}%`,
          top: `${(-crop.y / crop.height) * 100}%`,
        }}
      />
    </div>
  );
}
