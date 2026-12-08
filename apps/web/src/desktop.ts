import type { DesktopListening } from '@sisoda/shared';

// Mirrors apps/desktop/src/api.ts. window.sisodaDesktop only exists inside the desktop app.
export type PushToTalkStatus = 'on' | 'off' | 'unsupported-key' | 'needs-permission' | 'unavailable';

export interface PushToTalkState {
  status: PushToTalkStatus;
  // null where the OS needs no permission for a global key.
  accessibility: boolean | null;
}

export interface DesktopSettings {
  // null where the app cannot open itself at login (Linux).
  launchAtLogin: boolean | null;
  startHidden: boolean;
  closeToTray: boolean;
  hardwareAcceleration: boolean;
  hardwareAccelerationActive: boolean;
  overlay: boolean;
  overlayHotkey: string;
}

export type DesktopSettingsChange = Partial<Omit<DesktopSettings, 'hardwareAccelerationActive' | 'overlayHotkey'>>;

interface OverlayState {
  channel: string;
  people: { id: string; name: string; avatarUrl: string | null; speaking: boolean; muted: boolean; deafened: boolean }[];
}

// 'available' only comes from unsigned macOS builds (1.1.3 and older), where the user installs the DMG.
export type UpdateState =
  | { state: 'unsupported' | 'idle' | 'checking' | 'latest' | 'error' }
  | { state: 'downloading'; version: string; percent: number }
  | { state: 'ready' | 'available'; version: string };

export interface CustomGame {
  // The executable's file name as the process list shows it, e.g. "Game.exe".
  process: string;
  name: string;
}

export interface GameState {
  // The recognized game running now, or null.
  current: string | null;
  custom: CustomGame[];
}

export interface SpotifyState {
  enabled: boolean;
  current: DesktopListening | null;
}

interface SisodaDesktop {
  isDesktop: true;
  version: string;
  platform: string;
  setPushToTalkKey(code: string | null): Promise<PushToTalkStatus>;
  onPushToTalk(callback: (pressed: boolean) => void): () => void;
  getPushToTalkState(): Promise<PushToTalkState>;
  openAccessibilitySettings(): void;
  ready(): void;
  setTitleBarColors(colors: { theme: 'dark' | 'light'; background: string; symbol: string }): void;
  setLanguage(language: 'tr' | 'en'): void;
  getSettings(): Promise<DesktopSettings>;
  updateSettings(change: DesktopSettingsChange): Promise<DesktopSettings>;
  relaunch(): void;
  getUpdateState(): Promise<UpdateState>;
  checkForUpdates(): Promise<UpdateState>;
  installUpdate(): void;
  onUpdateState(callback: (state: UpdateState) => void): () => void;
  onOpenSettings(callback: () => void): () => void;
  setOverlay(state: OverlayState | null): void;
  streamingAppRunning(): Promise<boolean>;
  onStreamingApp(callback: (running: boolean) => void): () => void;
  // Game detection; missing in desktop builds from before it existed.
  getGameState?(): Promise<GameState>;
  listProcesses?(): Promise<string[]>;
  setCustomGames?(games: CustomGame[]): Promise<GameState>;
  onGame?(callback: (name: string | null) => void): () => void;
  // Spotify app detection; missing in older desktop builds too.
  getSpotifyState?(): Promise<SpotifyState>;
  setSpotifyEnabled?(enabled: boolean): Promise<SpotifyState>;
  onSpotify?(callback: (playing: DesktopListening | null) => void): () => void;
}

export const desktop = (window as { sisodaDesktop?: SisodaDesktop }).sisodaDesktop ?? null;
export const isDesktop = desktop !== null;

// Styles for the frameless window key off these (index.css).
if (desktop) {
  document.documentElement.dataset.desktop = '';
  document.documentElement.dataset.platform = desktop.platform;
  // A browser goes back and forward on the mouse's side buttons by itself; the app window has to.
  window.addEventListener('mouseup', (e) => {
    if (e.button !== 3 && e.button !== 4) return;
    e.preventDefault();
    if (e.button === 3) history.back();
    else history.forward();
  });
}

// Windows and Linux draw their window buttons over our top bar, in the colors we give them.
export function syncTitleBar() {
  if (!desktop) return;
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const behindButtons = document.querySelector('.sis-titlebar') ? '--sis-sunken' : '--sis-base';
  desktop.setTitleBarColors({
    theme: root.dataset.scheme === 'light' ? 'light' : 'dark',
    background: style.getPropertyValue(behindButtons).trim(),
    symbol: style.getPropertyValue('--sis-muted').trim(),
  });
}
