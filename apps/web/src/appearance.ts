import {
  defaultAppearance,
  gradientThemes,
  lightThemes,
  readAppearance,
  type AppearanceSettings,
  type AppTheme,
  type Me,
} from '@sisoda/shared';
import { use, useSyncExternalStore } from 'react';
import { CurrentUserContext, meKey, queryClient } from './api';
import { syncTitleBar } from './desktop';
import { applyPreferences, updatePreferences } from './favorites';
import { setClock } from './format';

export const fontScales = [0.85, 0.9, 0.95, 1, 1.05, 1.1, 1.15, 1.2, 1.25] as const;

// The account's settings live on the API; this copy paints the first frame and the signed-out pages.
const cacheKey = 'sisoda-look';
// Text size is the one setting each device keeps for itself, like Discord's zoom.
const fontScaleKey = 'sisoda-font-scale';
const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
const contrastQuery = window.matchMedia('(prefers-contrast: more)');

function readStorage(key: string) {
  try {
    return localStorage.getItem(key);
  } catch (err) {
    console.warn('Device storage unreadable', err);
    return null;
  }
}

function writeStorage(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch (err) {
    console.warn('Device storage not writable', err);
  }
}

function parseJson(raw: string | null): unknown {
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch (err) {
    console.warn('Stored appearance unreadable, using defaults', err);
    return {};
  }
}

let current = readAppearance(parseJson(readStorage(cacheKey)));
export const currentAppearance = () => current;

// Low-data mode follows the connection: the data saver, or a connection the browser rates 3G or worse.
// Browsers that don't report it (Safari, Firefox) never turn it on.
const network = (navigator as Navigator & { connection?: EventTarget & { saveData?: boolean; effectiveType?: string } }).connection;
const slowTypes = ['slow-2g', '2g', '3g'];
const lowDataOf = () => !!network && (network.saveData === true || slowTypes.includes(network.effectiveType ?? ''));
let lowData = lowDataOf();
const lowDataListeners = new Set<() => void>();

function refreshLowData() {
  const next = lowDataOf();
  if (next === lowData) return;
  lowData = next;
  for (const listener of lowDataListeners) listener();
}

export const lowDataActive = () => lowData;

export function onLowDataChange(listener: () => void) {
  lowDataListeners.add(listener);
  return () => {
    lowDataListeners.delete(listener);
  };
}

export const useLowData = () => useSyncExternalStore(onLowDataChange, lowDataActive);

export function deviceFontScale() {
  const scale = Number(readStorage(fontScaleKey));
  return fontScales.includes(scale as (typeof fontScales)[number]) ? scale : 1;
}

export function setDeviceFontScale(scale: number) {
  writeStorage(fontScaleKey, String(scale));
  document.documentElement.style.setProperty('--sis-font-scale', String(scale));
}

export const isLightTheme = (theme: AppTheme) => lightThemes.includes(theme);
export const isGradientTheme = (theme: AppTheme) => (gradientThemes as readonly AppTheme[]).includes(theme);

export function applyAppearance(appearance: AppearanceSettings) {
  current = appearance;
  writeStorage(cacheKey, JSON.stringify(appearance));
  const html = document.documentElement;
  html.dataset.theme = appearance.theme;
  html.dataset.scheme = isLightTheme(appearance.theme) ? 'light' : 'dark';
  html.toggleAttribute('data-gradient', isGradientTheme(appearance.theme));
  html.dataset.density = appearance.density;
  html.toggleAttribute('data-reduced-motion', appearance.reducedMotion ?? motionQuery.matches);
  const highContrast = appearance.highContrast ?? contrastQuery.matches;
  html.toggleAttribute('data-high-contrast', highContrast);
  html.style.setProperty('--sis-contrast', String(Math.max(appearance.contrast, highContrast ? 0.6 : 0)));
  html.toggleAttribute('data-saturation', appearance.saturation < 1);
  html.style.setProperty('--sis-saturation', String(appearance.saturation));
  html.style.setProperty('--sis-font-scale', String(deviceFontScale()));
  html.dataset.spacing = appearance.messageSpacing;
  setClock(appearance.clock);
  syncTitleBar();
}

// Outside the signed-in app (previews on public pages) the cached copy stands in.
export const useAppearance = () => use(CurrentUserContext)?.preferences.appearance ?? current;

// The media switches as they apply right now: low-data mode holds every animation still.
export function useMediaAppearance() {
  const appearance = useAppearance();
  const low = useLowData();
  return low ? { ...appearance, autoplayGifs: false, autoplayEmoji: false, autoplayStickers: false } : appearance;
}

// Applied at once; a failed save puts back what the account has.
export async function saveAppearance(change: Partial<AppearanceSettings>) {
  const me = queryClient.getQueryData<Me | null>(meKey);
  if (!me) return;
  applyPreferences({ ...me.preferences, appearance: { ...me.preferences.appearance, ...change } });
  try {
    await updatePreferences({ appearance: change });
  } catch (err) {
    await queryClient.invalidateQueries({ queryKey: meKey });
    throw err;
  }
}

// Before settings moved to the account they were kept per device under these keys. The first device
// to sign in hands them to an account that still has the defaults, then they are dropped.
const legacyThemeKey = 'sisoda-theme';
const legacyAppearanceKey = 'sisoda-appearance';

export function adoptDeviceAppearance(me: Me) {
  const theme = readStorage(legacyThemeKey);
  const legacy = readStorage(legacyAppearanceKey);
  if (theme === null && legacy === null) return;
  const old = parseJson(legacy) as { fontScale?: unknown };
  if (typeof old.fontScale === 'number') setDeviceFontScale(old.fontScale);
  try {
    localStorage.removeItem(legacyThemeKey);
    localStorage.removeItem(legacyAppearanceKey);
  } catch (err) {
    console.warn('Old appearance keys not removed', err);
  }
  if (JSON.stringify(me.preferences.appearance) !== JSON.stringify(defaultAppearance)) return;
  const { density, reducedMotion, tts } = readAppearance(old);
  const change = { theme: theme === 'light' ? ('light' as const) : ('dark' as const), density, reducedMotion, tts };
  saveAppearance(change).catch((err: unknown) => console.error('Moving device appearance to the account failed', err));
}

network?.addEventListener('change', refreshLowData);
motionQuery.addEventListener('change', () => applyAppearance(current));
contrastQuery.addEventListener('change', () => applyAppearance(current));
