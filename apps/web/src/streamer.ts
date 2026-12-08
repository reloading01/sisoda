import { useSyncExternalStore } from 'react';
import { z } from 'zod';
import { desktop } from './desktop';

// Streamer mode hides what should not reach a stream's viewers. The desktop app can switch it on by
// itself while OBS or Streamlabs runs; the choices are per device, like Discord's.
const prefsSchema = z.object({
  enabled: z.boolean(),
  auto: z.boolean(),
  hidePersonal: z.boolean(),
  hideInvites: z.boolean(),
  muteSounds: z.boolean(),
  muteNotifications: z.boolean(),
});
type StreamerPrefs = z.infer<typeof prefsSchema>;

const key = 'sisoda-streamer-mode';
const defaults: StreamerPrefs = { enabled: false, auto: true, hidePersonal: true, hideInvites: true, muteSounds: false, muteNotifications: true };

function load(): StreamerPrefs {
  try {
    const parsed = prefsSchema.partial().safeParse(JSON.parse(localStorage.getItem(key) ?? '{}'));
    if (parsed.success) return { ...defaults, ...parsed.data };
    console.warn('Ignoring invalid streamer mode settings', parsed.error);
  } catch (err) {
    console.warn('Ignoring unreadable streamer mode settings', err);
  }
  return defaults;
}

let prefs = load();
let streamingApp = false;
const listeners = new Set<() => void>();

interface StreamerState extends StreamerPrefs {
  // On by the user's switch, or by the automatic one while a streaming app runs.
  active: boolean;
  streamingApp: boolean;
}

let state = compute();

function compute(): StreamerState {
  return { ...prefs, streamingApp, active: prefs.enabled || (desktop !== null && prefs.auto && streamingApp) };
}

function changed() {
  state = compute();
  for (const listener of listeners) listener();
}

export function setStreamerPrefs(patch: Partial<StreamerPrefs>) {
  prefs = { ...prefs, ...patch };
  try {
    localStorage.setItem(key, JSON.stringify(prefs));
  } catch (err) {
    console.warn('Saving streamer mode settings failed', err);
  }
  watchStreamingApp();
  changed();
}

export const streamerMode = () => state;

export function useStreamerMode() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
  );
}

// "Hide personal information" and "hide invite links" only count while the mode is on.
export const hidesPersonal = (s: StreamerState) => s.active && s.hidePersonal;
export const hidesInvites = (s: StreamerState) => s.active && s.hideInvites;

let unwatch: (() => void) | null = null;

// The desktop app reads the running programs only while something listens, so only the automatic switch does.
function watchStreamingApp() {
  if (!desktop) return;
  if (prefs.auto && !unwatch) {
    const update = (running: boolean) => {
      streamingApp = running;
      changed();
    };
    void desktop.streamingAppRunning().then(update);
    unwatch = desktop.onStreamingApp(update);
  } else if (!prefs.auto && unwatch) {
    unwatch();
    unwatch = null;
    streamingApp = false;
  }
}

watchStreamingApp();
