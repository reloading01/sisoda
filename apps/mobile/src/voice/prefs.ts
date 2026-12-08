import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSyncExternalStore } from 'react';

interface VoicePrefs {
  muted: boolean;
  deafened: boolean;
  // 'open': voice activity, the microphone sends while it is louder than `threshold`; 'ptt': only while
  // the talk button is held.
  mode: 'open' | 'ptt';
  // dBFS of the raw capture the voice gate opens at; minThreshold keeps it always open.
  threshold: number;
  // On, the gate follows the room's noise instead of `threshold`.
  autoThreshold: boolean;
  // Sis Perdesi: DeepFilterNet3 in the native capture path; WebRTC's own suppressor is never used.
  noiseSuppression: boolean;
  autoGain: boolean;
  // Per-person playback volume, 0 to 2 (1 = as sent).
  volumes: Record<string, number>;
  // People muted for this device only; their volume is kept for when they are unmuted.
  mutedUsers: string[];
  // Applies to everyone on top of their own volume, 0 to 2.
  outputVolume: number;
  cameraQuality: CameraQuality;
  screenQuality: ScreenQuality;
  // Sounds others play from the soundboard stay silent here.
  soundboardMuted: boolean;
  // How much quieter (0..1) others and stream audio get while the trigger below is speaking.
  duckAmount: number;
  duckWhenISpeak: boolean;
  duckWhenOthersSpeak: boolean;
  // The voice room shows only tiles with a camera or screen share.
  videoOnly: boolean;
  // Your own camera tile shows your picture; off, it shows your avatar.
  showOwnCamera: boolean;
  // Watch together on this device, 0 to 1; the room shares only what plays, not how loud.
  watchVolume: number;
  watchMuted: boolean;
}

export const minThreshold = -100;

export const cameraQualities = ['h360', 'h720', 'h1080'] as const;
type CameraQuality = (typeof cameraQualities)[number];
// 'smooth' sends up to 30 frames a second, 'sharp' 15 with more bits for each frame.
export const screenQualities = ['smooth', 'sharp'] as const;
type ScreenQuality = (typeof screenQualities)[number];

const storageKey = 'sisoda-voice-prefs';

let prefs: VoicePrefs = {
  muted: false,
  deafened: false,
  mode: 'open',
  threshold: -50,
  autoThreshold: true,
  noiseSuppression: true,
  autoGain: true,
  volumes: {},
  mutedUsers: [],
  outputVolume: 1,
  cameraQuality: 'h720',
  screenQuality: 'smooth',
  soundboardMuted: false,
  duckAmount: 0,
  duckWhenISpeak: true,
  duckWhenOthersSpeak: true,
  videoOnly: false,
  showOwnCamera: true,
  watchVolume: 1,
  watchMuted: false,
};
const listeners = new Set<(next: VoicePrefs, prev: VoicePrefs) => void>();

export const getPrefs = () => prefs;

export function setPrefs(patch: Partial<VoicePrefs>) {
  const prev = prefs;
  prefs = { ...prefs, ...patch };
  AsyncStorage.setItem(storageKey, JSON.stringify(prefs)).catch((err: unknown) => console.error('Saving voice settings failed', err));
  for (const listener of listeners) listener(prefs, prev);
}

export function onPrefsChange(listener: (next: VoicePrefs, prev: VoicePrefs) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useVoicePrefs() {
  return useSyncExternalStore(onPrefsChange, getPrefs);
}

AsyncStorage.getItem(storageKey).then(
  (saved) => {
    if (!saved) return;
    const prev = prefs;
    prefs = { ...prefs, ...(JSON.parse(saved) as Partial<VoicePrefs>) };
    for (const listener of listeners) listener(prefs, prev);
  },
  (err: unknown) => console.error('Reading voice settings failed', err),
);

export const volumeOf = (userId: string) => prefs.volumes[userId] ?? 1;

export const playbackVolumeOf = (userId: string) => (prefs.mutedUsers.includes(userId) ? 0 : volumeOf(userId) * prefs.outputVolume);

export const captureOptions = (p: VoicePrefs) => ({
  noiseSuppression: false,
  echoCancellation: true,
  autoGainControl: p.autoGain,
});
