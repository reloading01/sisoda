import type { BackgroundProcessorWrapper, SwitchBackgroundProcessorOptions } from '@livekit/track-processors';
import type { LocalVideoTrack } from 'livekit-client';
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { builtInBackgrounds, CameraBackground } from './audio';

// The processors (and MediaPipe) load only once a background is shown or offered; null until known.
export function useBackgroundsSupported() {
  const [supported, setSupported] = useState<boolean | null>(null);
  useEffect(() => {
    import('@livekit/track-processors')
      .then(({ supportsBackgroundProcessors }) => setSupported(supportsBackgroundProcessors()))
      .catch((err: unknown) => {
        console.error('Loading the camera backgrounds failed', err);
        setSupported(false);
      });
  }, []);
  return supported;
}

const processorName = 'sisoda-background';
// Served from our own origin (see vite.config.ts); the CSP blocks the CDN the package defaults to.
const assetPaths = { tasksVisionFileSet: '/mediapipe/wasm', modelAssetPath: '/mediapipe/selfie_segmenter.tflite' };

const width = 1280;
const height = 720;

// A fixed seed keeps stars and lights in the same place every time.
function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

function gradient(ctx: CanvasRenderingContext2D, stops: [number, string][], y0 = 0, y1 = height) {
  const fill = ctx.createLinearGradient(0, y0, 0, y1);
  for (const [at, color] of stops) fill.addColorStop(at, color);
  return fill;
}

function ridge(ctx: CanvasRenderingContext2D, base: number, amplitude: number, color: string, random: () => number) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, height);
  let y = base;
  for (let x = 0; x <= width; x += 40) {
    y = Math.min(height, Math.max(base - amplitude, y + (random() - 0.5) * amplitude * 0.5));
    ctx.lineTo(x, y);
  }
  ctx.lineTo(width, height);
  ctx.fill();
}

const painters: Record<(typeof builtInBackgrounds)[number], (ctx: CanvasRenderingContext2D) => void> = {
  mist(ctx) {
    const random = seeded(7);
    ctx.fillStyle = gradient(ctx, [
      [0, '#1c2430'],
      [0.6, '#3d4c5d'],
      [1, '#6b7a8a'],
    ]);
    ctx.fillRect(0, 0, width, height);
    const layers = ['#4a5868', '#3a4757', '#2b3644', '#1d2631'];
    layers.forEach((color, i) => {
      ridge(ctx, 330 + i * 95, 160 - i * 25, color, random);
      ctx.fillStyle = gradient(ctx, [
        [0, 'rgba(200, 210, 222, 0)'],
        [1, 'rgba(200, 210, 222, 0.22)'],
      ], 300 + i * 95, 420 + i * 95);
      ctx.fillRect(0, 300 + i * 95, width, 120);
    });
  },
  night(ctx) {
    const random = seeded(11);
    ctx.fillStyle = gradient(ctx, [
      [0, '#070b14'],
      [0.7, '#141d2e'],
      [1, '#223048'],
    ]);
    ctx.fillRect(0, 0, width, height);
    for (let i = 0; i < 260; i++) {
      ctx.globalAlpha = 0.25 + random() * 0.75;
      ctx.fillStyle = '#e8edf5';
      ctx.beginPath();
      ctx.arc(random() * width, random() * height * 0.75, random() * 1.4 + 0.3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    const glow = ctx.createRadialGradient(980, 160, 10, 980, 160, 160);
    glow.addColorStop(0, 'rgba(236, 228, 210, 0.95)');
    glow.addColorStop(0.25, 'rgba(236, 228, 210, 0.35)');
    glow.addColorStop(1, 'rgba(236, 228, 210, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(800, 0, 360, 340);
    ridge(ctx, 610, 70, '#0b111c', random);
  },
  copper(ctx) {
    const random = seeded(23);
    ctx.fillStyle = gradient(ctx, [
      [0, '#1a1410'],
      [0.55, '#4a3120'],
      [1, '#a8743c'],
    ]);
    ctx.fillRect(0, 0, width, height);
    for (let i = 0; i < 38; i++) {
      const x = random() * width;
      const y = random() * height;
      const r = 20 + random() * 70;
      const light = ctx.createRadialGradient(x, y, 0, x, y, r);
      light.addColorStop(0, `rgba(217, 165, 91, ${0.18 + random() * 0.25})`);
      light.addColorStop(1, 'rgba(217, 165, 91, 0)');
      ctx.fillStyle = light;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
  },
  sea(ctx) {
    ctx.fillStyle = gradient(ctx, [
      [0, '#9fb3c2'],
      [0.45, '#5d7a8f'],
      [0.46, '#2c4a5e'],
      [1, '#132634'],
    ]);
    ctx.fillRect(0, 0, width, height);
    for (let row = 0; row < 14; row++) {
      const y = 340 + row * 28;
      ctx.strokeStyle = `rgba(214, 228, 236, ${0.05 + row * 0.012})`;
      ctx.lineWidth = 1 + row * 0.25;
      ctx.beginPath();
      for (let x = 0; x <= width; x += 16) ctx.lineTo(x, y + Math.sin(x / (60 + row * 6) + row) * (3 + row));
      ctx.stroke();
    }
  },
};

const drawn = new Map<string, string>();

export function backgroundImage(id: (typeof builtInBackgrounds)[number]) {
  let url = drawn.get(id);
  if (!url) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    painters[id](canvas.getContext('2d')!);
    url = canvas.toDataURL('image/jpeg', 0.9);
    drawn.set(id, url);
  }
  return url;
}

// The uploaded picture stays in this browser only, scaled to 1280x720.
const customKey = 'sisoda-camera-background';
let custom = readCustom();
const customListeners = new Set<() => void>();

function readCustom() {
  try {
    return localStorage.getItem(customKey);
  } catch (err) {
    console.warn('Reading the custom camera background failed', err);
    return null;
  }
}

export function useCustomBackground() {
  return useSyncExternalStore(
    (listener) => {
      customListeners.add(listener);
      return () => customListeners.delete(listener);
    },
    () => custom,
  );
}

export async function saveCustomBackground(file: File) {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const scale = Math.max(width / bitmap.width, height / bitmap.height);
  const w = bitmap.width * scale;
  const h = bitmap.height * scale;
  canvas.getContext('2d')!.drawImage(bitmap, (width - w) / 2, (height - h) / 2, w, h);
  bitmap.close();
  const url = canvas.toDataURL('image/jpeg', 0.85);
  localStorage.setItem(customKey, url);
  custom = url;
  for (const listener of customListeners) listener();
}

function processorOptions(background: CameraBackground): SwitchBackgroundProcessorOptions | null {
  switch (background) {
    case 'none':
      return null;
    case 'blur':
      return { mode: 'background-blur', blurRadius: 12 };
    case 'custom':
      return custom ? { mode: 'virtual-background', imagePath: custom } : null;
    default:
      return { mode: 'virtual-background', imagePath: backgroundImage(background) };
  }
}

// Camera tracks only; switching between effects keeps the running segmenter.
export async function applyBackground(track: LocalVideoTrack, background: CameraBackground) {
  const options = processorOptions(background);
  const current = track.getProcessor();
  if (!options) {
    if (current) await track.stopProcessor();
    return;
  }
  const { BackgroundProcessor, supportsBackgroundProcessors } = await import('@livekit/track-processors');
  if (!supportsBackgroundProcessors()) return;
  if (current?.name === processorName) await (current as BackgroundProcessorWrapper).switchTo(options);
  else await track.setProcessor(BackgroundProcessor({ ...options, assetPaths }, processorName));
}
