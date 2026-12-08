import { streamerMode } from '../streamer';
import { getPrefs, outputSelectable } from './audio';
import deafen from './sounds/deafen.mp3?no-inline';
import join from './sounds/join.mp3?no-inline';
import leave from './sounds/leave.mp3?no-inline';
import message from './sounds/message.mp3?no-inline';
import mute from './sounds/mute.mp3?no-inline';
import peerJoin from './sounds/peer-join.mp3?no-inline';
import peerLeave from './sounds/peer-leave.mp3?no-inline';
import ring from './sounds/ring.mp3?no-inline';
import ringback from './sounds/ringback.mp3?no-inline';
import shareStart from './sounds/share-start.mp3?no-inline';
import shareStop from './sounds/share-stop.mp3?no-inline';
import undeafen from './sounds/undeafen.mp3?no-inline';
import unmute from './sounds/unmute.mp3?no-inline';

// Google's Material Design product sounds (CC BY 4.0, credited in the terms). ?no-inline keeps them
// as files: the CSP's connect-src does not allow fetching the data: URLs Vite inlines small assets as.
const cues = {
  join,
  leave,
  peerJoin,
  peerLeave,
  mute,
  unmute,
  deafen,
  undeafen,
  shareStart,
  shareStop,
  focusWork: shareStart,
  focusBreak: shareStop,
  message,
};

type Cue = keyof typeof cues;

const volume = 0.6;
const buffers = new Map<string, Promise<AudioBuffer>>();

// A decoded buffer is not tied to the context that decoded it, so every context shares the cache.
function load(ctx: AudioContext, url: string) {
  let buffer = buffers.get(url);
  if (!buffer) {
    buffer = fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error(`${url}: ${res.status}`);
        return res.arrayBuffer();
      })
      .then((data) => ctx.decodeAudioData(data));
    buffer.catch(() => buffers.delete(url));
    buffers.set(url, buffer);
  }
  return buffer;
}

const muted = () => streamerMode().active && streamerMode().muteSounds;

function play(ctx: AudioContext, buffer: AudioBuffer, at: number, level = volume, maxSeconds?: number) {
  if (muted()) return null;
  const source = ctx.createBufferSource();
  const gain = ctx.createGain();
  source.buffer = buffer;
  gain.gain.value = level;
  source.connect(gain).connect(ctx.destination);
  source.start(at);
  if (maxSeconds !== undefined) source.stop(at + maxSeconds);
  return source;
}

// Follows the output device picked in the voice settings, like the voices themselves.
function openContext() {
  const ctx = new AudioContext();
  const sink = getPrefs().outputDeviceId;
  if (outputSelectable && sink) {
    // Not in TypeScript's DOM types yet; outputSelectable checks that the browser has it.
    (ctx as AudioContext & { setSinkId(id: string): Promise<void> }).setSinkId(sink).catch((err: unknown) =>
      console.warn('Sound cues stay on the default output', err),
    );
  }
  ctx.resume().catch((err: unknown) => console.warn('Sound cues blocked until the page is used', err));
  return ctx;
}

let cueContext: AudioContext | null = null;

// A soft two-note chime for new messages, made here rather than shipped as a sample.
export function playMessageSound() {
  if (muted()) return;
  playCue('message');
}

export function playCue(cue: Cue) {
  const ctx = (cueContext ??= openContext());
  load(ctx, cues[cue])
    .then((buffer) => play(ctx, buffer, ctx.currentTime))
    .catch((err: unknown) => console.warn(`Sound cue ${cue} failed`, err));
}

// Soundboard clips stop at maxSeconds whatever length the file turns out to have.
// Clips still playing, so leaving the room can cut them off.
const clips = new Set<AudioBufferSourceNode>();

export function playClip(url: string, level: number, maxSeconds: number) {
  const ctx = (cueContext ??= openContext());
  load(ctx, url)
    .then((buffer) => {
      const source = play(ctx, buffer, ctx.currentTime, level, maxSeconds);
      if (!source) return;
      clips.add(source);
      source.onended = () => clips.delete(source);
    })
    .catch((err: unknown) => console.warn('Soundboard sound failed', err));
}

export function stopClips() {
  for (const source of clips) source.stop();
  clips.clear();
}

// Plays `url` at each offset of `pattern`, every `periodS` seconds until `until` (epoch ms).
// The returned function stops it.
function loop(url: string, pattern: number[], periodS: number, until: number) {
  const ctx = openContext();
  load(ctx, url)
    .then((buffer) => {
      if (ctx.state === 'closed') return;
      const seconds = Math.max(0, (until - Date.now()) / 1000);
      for (let start = 0; start < seconds; start += periodS) {
        for (const at of pattern) play(ctx, buffer, ctx.currentTime + start + at);
      }
    })
    .catch((err: unknown) => console.warn('Call tone failed', err));
  return () => {
    ctx.close().catch((err: unknown) => console.error('Stopping a call tone failed', err));
  };
}

export const playRingtone = (until: number) => loop(ring, [0, 0.22], 2.4, until);
export const playRingback = (until: number) => loop(ringback, [0], 3, until);
