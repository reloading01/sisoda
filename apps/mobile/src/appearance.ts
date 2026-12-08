import AsyncStorage from '@react-native-async-storage/async-storage';
import { defaultAppearance, readAppearance, type AppearanceSettings, type Me, type MeResponse } from '@sisoda/shared';
import * as Network from 'expo-network';
import { use, useSyncExternalStore } from 'react';
import { z } from 'zod';
import { api, CurrentUserContext, meKey, queryClient } from './api';
import { setClock } from './format';
import { applyPreferences } from './organize';

// The web's steps (apps/web/src/appearance.ts). Text size stays on this device; everything else is
// the account's (UserPreferences.appearance), shared with the web and desktop apps.
export const fontScales = [0.85, 0.9, 0.95, 1, 1.05, 1.1, 1.15, 1.2, 1.25] as const;

export type Appearance = AppearanceSettings & { fontScale: number };

// Before the account kept these, density, text size and /tts lived under this key.
const storageKey = 'sisoda-appearance';
const deviceSchema = z.object({ fontScale: z.number().min(0.85).max(1.25).catch(1) });
let fontScale = 1;
let legacy: unknown = null;
const listeners = new Set<() => void>();

const getFontScale = () => fontScale;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAppearance(): Appearance {
  const me = use(CurrentUserContext);
  return { ...(me?.preferences.appearance ?? defaultAppearance), fontScale: useSyncExternalStore(subscribe, getFontScale) };
}

// Low-data mode follows the connection. The phone only reports its type, so mobile data counts as
// slow, and so does a connection that is up but cannot reach the internet.
let lowData = false;
const networkListeners = new Set<() => void>();

function noteNetwork({ type, isConnected, isInternetReachable }: Network.NetworkState) {
  const next = type === Network.NetworkStateType.CELLULAR || (isConnected === true && isInternetReachable === false);
  if (next === lowData) return;
  lowData = next;
  for (const listener of networkListeners) listener();
}

Network.getNetworkStateAsync().then(noteNetwork, (err: unknown) => console.error('Reading the network type failed', err));
Network.addNetworkStateListener(noteNetwork);

export const lowDataActive = () => lowData;

export function onLowDataChange(listener: () => void) {
  networkListeners.add(listener);
  return () => {
    networkListeners.delete(listener);
  };
}

export const useLowData = () => useSyncExternalStore(onLowDataChange, lowDataActive);

// The media switches as they apply right now: low-data mode holds every animation still.
export function useMediaAppearance(): Appearance {
  const appearance = useAppearance();
  const low = useLowData();
  return low ? { ...appearance, autoplayGifs: false, autoplayEmoji: false, autoplayStickers: false } : appearance;
}

// Applied at once; a failed save brings back what the account has.
async function saveAccount(change: Partial<AppearanceSettings>) {
  const me = queryClient.getQueryData<Me | null>(meKey);
  if (!me) return;
  applyPreferences({ ...me.preferences, appearance: { ...me.preferences.appearance, ...change } });
  try {
    applyPreferences((await api<MeResponse>('/api/users/me/preferences', { method: 'PATCH', body: { appearance: change } })).user.preferences);
  } catch (err) {
    await queryClient.invalidateQueries({ queryKey: meKey });
    throw err;
  }
}

export function setAppearance({ fontScale: scale, ...change }: Partial<Appearance>) {
  if (scale !== undefined) {
    fontScale = scale;
    AsyncStorage.setItem(storageKey, JSON.stringify({ fontScale })).catch((err: unknown) => console.error('Saving text size failed', err));
    for (const listener of listeners) listener();
  }
  if (Object.keys(change).length === 0) return Promise.resolve();
  return saveAccount(change);
}

// Runs once signed in: applies the account's clock, and hands density and /tts from before the
// account kept them to an account that still has the defaults.
export function applyAccountAppearance(me: Me) {
  setClock(me.preferences.appearance.clock);
  if (!legacy) return;
  const { density, tts } = readAppearance(legacy);
  legacy = null;
  if (JSON.stringify(me.preferences.appearance) !== JSON.stringify(defaultAppearance)) return;
  if (density === defaultAppearance.density && tts === defaultAppearance.tts) return;
  saveAccount({ density, tts }).catch((err: unknown) => console.error('Moving device appearance to the account failed', err));
}

AsyncStorage.getItem(storageKey).then(
  (saved) => {
    if (!saved) return;
    const parsed: unknown = JSON.parse(saved);
    const stored = typeof parsed === 'object' && parsed !== null ? parsed : {};
    if ('density' in stored || 'tts' in stored) legacy = stored;
    fontScale = deviceSchema.parse(stored).fontScale;
    for (const listener of listeners) listener();
    const me = queryClient.getQueryData<Me | null>(meKey);
    if (me) applyAccountAppearance(me);
  },
  (err: unknown) => console.error('Reading appearance failed', err),
);
