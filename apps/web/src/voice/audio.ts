import denoiserWasmUrl from './sisoda_dfn3.wasm?url&no-inline';
import type { AudioProcessorOptions, Track, TrackProcessor } from 'livekit-client';
import { useSyncExternalStore } from 'react';
import { z } from 'zod';
import { lowDataActive } from '../appearance';
import denoiseProcessorUrl from './denoiseProcessor.js?url&no-inline';
import effectsProcessorUrl from './effectsProcessor.js?url&no-inline';
import levelProcessorUrl from './levelProcessor.js?url&no-inline';

export const cameraQualities = ['h360', 'h720', 'h1080'] as const;
export const screenQualities = ['720p30', '1080p15', '1080p30', '1080p60'] as const;
export const voiceEffects = ['none', 'deep', 'high', 'robot', 'echo'] as const;
export type VoiceEffect = (typeof voiceEffects)[number];
export const builtInBackgrounds = ['mist', 'night', 'copper', 'sea'] as const;
export const cameraBackgrounds = ['none', 'blur', ...builtInBackgrounds, 'custom'] as const;
export type CameraBackground = (typeof cameraBackgrounds)[number];

const prefsSchema = z.object({
  inputDeviceId: z.string(),
  outputDeviceId: z.string(),
  videoDeviceId: z.string(),
  mode: z.enum(['vad', 'ptt']),
  // dBFS level the voice activity gate opens at.
  threshold: z.number().min(-100).max(0),
  // On, the voice gate follows the room's noise instead of the fixed threshold.
  autoThreshold: z.boolean(),
  // Empty label = the default key, named in voice.json.
  pttKey: z.object({ code: z.string().min(1), label: z.string() }),
  // Sis Perdesi, Sisoda's own DeepFilterNet3 denoiser; the browser's suppressor is never used.
  noiseSuppression: z.boolean(),
  autoGainControl: z.boolean(),
  // Microphone gain and the volume of everyone else, 1 = 100%.
  inputGain: z.number().min(0).max(2),
  outputVolume: z.number().min(0).max(2),
  // The user's own mute and deafen, carried into the next join.
  muted: z.boolean(),
  deafened: z.boolean(),
  cameraPreview: z.boolean(),
  cameraQuality: z.enum(cameraQualities),
  // A choice that no longer exists (the uncapped 'source') falls back without resetting the rest.
  screenQuality: z.enum(screenQualities).catch('720p30'),
  soundboardMuted: z.boolean(),
  voiceEffect: z.enum(voiceEffects),
  // How much quieter (0..1) others and stream audio get while the trigger below is speaking.
  duckAmount: z.number().min(0).max(1),
  duckWhenISpeak: z.boolean(),
  duckWhenOthersSpeak: z.boolean(),
  cameraBackground: z.enum(cameraBackgrounds),
  // Keeps the last 30 seconds of the room in memory so a clip can be saved.
  clipsEnabled: z.boolean(),
  // Watch together on this device, 1 = 100%; the room shares only what plays, not how loud.
  watchVolume: z.number().min(0).max(1),
  watchMuted: z.boolean(),
});
export type VoicePrefs = z.infer<typeof prefsSchema>;

const prefsKey = 'sisoda-voice';
const defaultPrefs: VoicePrefs = {
  inputDeviceId: '',
  outputDeviceId: '',
  videoDeviceId: '',
  mode: 'vad',
  threshold: -50,
  autoThreshold: true,
  pttKey: { code: 'Backquote', label: '' },
  noiseSuppression: true,
  autoGainControl: true,
  inputGain: 1,
  outputVolume: 1,
  muted: false,
  deafened: false,
  cameraPreview: false,
  cameraQuality: 'h720',
  screenQuality: '720p30',
  soundboardMuted: false,
  voiceEffect: 'none',
  duckAmount: 0,
  duckWhenISpeak: true,
  duckWhenOthersSpeak: true,
  cameraBackground: 'none',
  clipsEnabled: false,
  watchVolume: 1,
  watchMuted: false,
};

function loadPrefs(): VoicePrefs {
  const raw = localStorage.getItem(prefsKey);
  if (!raw) return defaultPrefs;
  try {
    const parsed = prefsSchema.partial().safeParse(JSON.parse(raw));
    if (parsed.success) return { ...defaultPrefs, ...parsed.data };
    console.warn('Ignoring invalid voice settings', parsed.error);
  } catch (err) {
    console.warn('Ignoring unreadable voice settings', err);
  }
  return defaultPrefs;
}

let prefs = loadPrefs();
const prefsListeners = new Set<(next: VoicePrefs, prev: VoicePrefs) => void>();

export function getPrefs() {
  return prefs;
}

export function setPrefs(patch: Partial<VoicePrefs>) {
  const prev = prefs;
  prefs = { ...prefs, ...patch };
  localStorage.setItem(prefsKey, JSON.stringify(prefs));
  for (const listener of prefsListeners) listener(prefs, prev);
}

export function onPrefsChange(listener: (next: VoicePrefs, prev: VoicePrefs) => void) {
  prefsListeners.add(listener);
  return () => {
    prefsListeners.delete(listener);
  };
}

export function usePrefs() {
  return useSyncExternalStore(onPrefsChange, getPrefs);
}

type CapturePrefs = Pick<
  VoicePrefs,
  'inputDeviceId' | 'noiseSuppression' | 'autoGainControl'
>;

export function usesDenoiser(p: CapturePrefs) {
  return p.noiseSuppression;
}

// Valid both as LiveKit AudioCaptureOptions and as getUserMedia audio constraints.
// The denoiser is trained on unprocessed audio, so the browser's own suppressor stays off.
export function captureOptions(p: CapturePrefs) {
  return {
    deviceId: p.inputDeviceId || undefined,
    noiseSuppression: false,
    voiceIsolation: false,
    echoCancellation: true,
    autoGainControl: p.autoGainControl,
  };
}

export function sameCapture(a: VoicePrefs, b: VoicePrefs) {
  return (
    a.inputDeviceId === b.inputDeviceId &&
    a.noiseSuppression === b.noiseSuppression &&
    a.autoGainControl === b.autoGainControl
  );
}

// The denoiser runs at 48 kHz, which is also what Opus sends.
export function voiceAudioContext() {
  return new AudioContext({ sampleRate: 48_000 });
}

// Playback goes through an AudioContext (needed for volumes above 100%), so output selection needs its setSinkId.
export const outputSelectable = typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype;

export type MediaFailure = 'denied' | 'missing' | 'busy' | 'failed';

// The error names LiveKit's MediaDeviceFailure maps, so this works before LiveKit has loaded.
export function mediaFailure(err: unknown): MediaFailure {
  const name = err instanceof Error || err instanceof DOMException ? err.name : '';
  // The desktop app's screen picker rejects with AbortError when the user cancels it.
  if (['AbortError', 'NotAllowedError', 'PermissionDeniedError'].includes(name)) return 'denied';
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return 'missing';
  if (name === 'NotReadableError' || name === 'TrackStartError') return 'busy';
  return 'failed';
}

const worklets = new WeakMap<AudioContext, Map<string, Promise<void>>>();

function loadWorklet(ctx: AudioContext, url: string) {
  let loaded = worklets.get(ctx);
  if (!loaded) worklets.set(ctx, (loaded = new Map()));
  let ready = loaded.get(url);
  if (!ready) loaded.set(url, (ready = ctx.audioWorklet.addModule(url)));
  return ready;
}

// The model runs in a worker of its own, so a slow machine delays only this microphone and never the
// audio thread that also plays everyone else. The worklet node in the graph just moves frames.
async function createDenoiser(ctx: AudioContext) {
  if (ctx.sampleRate !== 48_000) throw new Error(`The denoiser needs 48 kHz, got ${ctx.sampleRate}`);
  const worker = new Worker(new URL('./denoiseWorker.ts', import.meta.url), { type: 'module', name: 'sis-perdesi' });
  const channel = new MessageChannel();
  try {
    const [frameLength] = await Promise.all([
      new Promise<number>((resolve, reject) => {
        worker.onmessage = (e: MessageEvent<{ frameLength: number } | { error: string }>) =>
          'error' in e.data ? reject(new Error(e.data.error)) : resolve(e.data.frameLength);
        worker.onerror = (e) => reject(new Error(e.message || 'The denoiser worker failed to start'));
        worker.postMessage({ wasmUrl: denoiserWasmUrl, port: channel.port1 }, [channel.port1]);
      }),
      loadWorklet(ctx, denoiseProcessorUrl),
    ]);
    const node = new AudioWorkletNode(ctx, 'sisoda-denoise', {
      channelCount: 1,
      channelCountMode: 'explicit',
      outputChannelCount: [1],
      processorOptions: { frameLength },
    });
    node.port.postMessage(channel.port2, [channel.port2]);
    return { node, worker };
  } catch (err) {
    worker.terminate();
    throw err;
  }
}

const prefetchedKey = 'sisoda-denoiser-prefetched';

// Fills the HTTP and service worker caches once per build when the app is idle, so the first join doesn't
// wait for the model download. Skipped in weak-connection mode. Returns the cancel function, for useEffect.
export function prefetchDenoiser() {
  if (!getPrefs().noiseSuppression || lowDataActive() || localStorage.getItem(prefetchedKey) === denoiserWasmUrl) return;
  const load = () =>
    fetch(denoiserWasmUrl)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
      })
      .then(() => localStorage.setItem(prefetchedKey, denoiserWasmUrl))
      .catch((err: unknown) => console.warn('Prefetching Sis Perdesi failed', err));
  // Safari has no requestIdleCallback.
  if (!('requestIdleCallback' in window)) {
    const timer = setTimeout(load, 5_000);
    return () => clearTimeout(timer);
  }
  const id = requestIdleCallback(load, { timeout: 10_000 });
  return () => cancelIdleCallback(id);
}

export type MicProcessor = TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> & {
  denoise: boolean;
  // The unprocessed microphone track; with a processor attached, the track's mediaStreamTrack is the processed one.
  input: MediaStreamTrack | null;
  setGain: (gain: number) => void;
  setEffect: (effect: VoiceEffect) => void;
  // Voice activity and push-to-talk fade the sound in and out here instead of muting the track, which
  // would signal every pause to the server and make listeners' audio restart each time.
  setOpen: (open: boolean) => void;
  // The denoiser's output once it runs, so the voice activity meter needs no second denoiser.
  denoised: AudioNode | null;
};

const gateFadeSeconds = 0.01;

// Microphone gain, voice effect and the talk gate, with the denoiser in front of them when `denoise` is set.
// The microphone runs raw until the model has loaded, then the denoiser is swapped in and `onDenoiser`
// is called (with the error instead if it failed to start).
export function micProcessor(
  denoise: boolean,
  initialGain: number,
  initialEffect: VoiceEffect = 'none',
  initialOpen = true,
  onDenoiser?: (err: Error | null) => void,
): MicProcessor {
  let source: MediaStreamAudioSourceNode | null = null;
  // Bumped by destroy, so a model that finishes loading for an earlier init is dropped.
  let generation = 0;
  let denoiser: Awaited<ReturnType<typeof createDenoiser>> | null = null;
  let gain: GainNode | null = null;
  let effects: AudioWorkletNode | null = null;
  let gate: GainNode | null = null;
  let level = initialGain;
  let effect = initialEffect;
  let open = initialOpen;
  const processor: MicProcessor = {
    name: 'sisoda-mic',
    denoise,
    input: null,
    denoised: null,
    setGain(next) {
      level = next;
      if (gain) gain.gain.value = next;
    },
    setEffect(next) {
      effect = next;
      effects?.port.postMessage(next);
    },
    setOpen(next) {
      open = next;
      gate?.gain.setTargetAtTime(next ? 1 : 0, gate.context.currentTime, gateFadeSeconds);
    },
    async init({ track, audioContext }) {
      await loadWorklet(audioContext, effectsProcessorUrl);
      source = audioContext.createMediaStreamSource(new MediaStream([track]));
      gain = new GainNode(audioContext, { gain: level });
      effects = new AudioWorkletNode(audioContext, 'sisoda-effects', { outputChannelCount: [1] });
      effects.port.postMessage(effect);
      gate = new GainNode(audioContext, { gain: open ? 1 : 0 });
      const destination = audioContext.createMediaStreamDestination();
      destination.channelCount = 1;
      source.connect(gain);
      gain.connect(effects).connect(gate).connect(destination);
      processor.input = track;
      if (denoise) {
        const current = generation;
        const [raw, amp] = [source, gain];
        createDenoiser(audioContext).then(
          (loaded) => {
            if (current !== generation) return loaded.worker.terminate();
            denoiser = loaded;
            raw.disconnect(amp);
            raw.connect(loaded.node).connect(amp);
            processor.denoised = loaded.node;
            onDenoiser?.(null);
          },
          (err: unknown) => {
            if (current !== generation) return;
            console.error('Sis Perdesi could not start', err);
            onDenoiser?.(err instanceof Error ? err : new Error(String(err)));
          },
        );
      }
      processor.processedTrack = destination.stream.getAudioTracks()[0];
    },
    async restart(opts) {
      await processor.destroy();
      await processor.init(opts);
    },
    async destroy() {
      generation++;
      source?.disconnect();
      denoiser?.worker.terminate();
      denoiser?.node.port.close();
      denoiser?.node.disconnect();
      gain?.disconnect();
      effects?.port.close();
      effects?.disconnect();
      gate?.disconnect();
      processor.processedTrack?.stop();
      source = null;
      denoiser = null;
      gain = null;
      effects = null;
      gate = null;
      processor.input = null;
      processor.denoised = null;
      processor.processedTrack = undefined;
    },
  };
  return processor;
}

// The level a gain would give a raw dBFS level, ignoring clipping.
export function levelWithGain(db: number, gain: number) {
  return gain === 0 ? -100 : Math.min(0, db + 20 * Math.log10(gain));
}

// Calls onLevel with the track's dBFS level (-100..0) about 40 times a second; returns the stop function.
// With `denoise` the level is measured after a denoiser of its own, so noise alone doesn't count.
export async function startLevelMeter(ctx: AudioContext, input: MediaStreamTrack | AudioNode, onLevel: (db: number) => void) {
  await loadWorklet(ctx, levelProcessorUrl);
  // A node passed in belongs to someone else and may be torn down first, so the meter hangs off a tap of its own.
  const source = input instanceof AudioNode ? input.connect(new GainNode(ctx)) : ctx.createMediaStreamSource(new MediaStream([input]));
  const node = new AudioWorkletNode(ctx, 'sisoda-level', { numberOfOutputs: 0 });
  node.port.onmessage = (e: MessageEvent<number>) => onLevel(e.data);
  source.connect(node);
  return () => {
    source.disconnect();
    node.port.close();
  };
}

const volumesKey = 'sisoda-voice-volumes';

function loadVolumes(): Record<string, number> {
  try {
    const parsed = z.record(z.string(), z.number().min(0).max(2)).safeParse(JSON.parse(localStorage.getItem(volumesKey) ?? '{}'));
    if (parsed.success) return parsed.data;
    console.warn('Ignoring invalid voice volumes', parsed.error);
  } catch (err) {
    console.warn('Ignoring unreadable voice volumes', err);
  }
  return {};
}

const volumes = loadVolumes();

// 1 = 100%; up to 2. The output volume applies on top of it. A screen share's sound has its own
// level, stored under "<userId>:screen".
const volumeKey = (userId: string, screen: boolean) => (screen ? `${userId}:screen` : userId);

export function storedVolume(userId: string, screen = false) {
  return volumes[volumeKey(userId, screen)] ?? 1;
}

export function storeVolume(userId: string, volume: number, screen = false) {
  const key = volumeKey(userId, screen);
  if (volume === 1) delete volumes[key];
  else volumes[key] = volume;
  localStorage.setItem(volumesKey, JSON.stringify(volumes));
}

const localMutesKey = 'sisoda-voice-local-mutes';

function loadLocalMutes() {
  try {
    const parsed = z.array(z.string()).safeParse(JSON.parse(localStorage.getItem(localMutesKey) ?? '[]'));
    if (parsed.success) return new Set(parsed.data);
    console.warn('Ignoring invalid local mutes', parsed.error);
  } catch (err) {
    console.warn('Ignoring unreadable local mutes', err);
  }
  return new Set<string>();
}

// People silenced for this listener only ("Mute" in their menu); their volume is kept for unmuting.
const localMutes = loadLocalMutes();

export const isLocallyMuted = (userId: string) => localMutes.has(userId);

export function storeLocalMute(userId: string, muted: boolean) {
  if (muted) localMutes.add(userId);
  else localMutes.delete(userId);
  localStorage.setItem(localMutesKey, JSON.stringify([...localMutes]));
}
