import type { Strings } from './strings';

// 'needs-permission': macOS has not granted Accessibility yet; the hook starts once it is granted and the app regains focus.
export type PushToTalkStatus = 'on' | 'off' | 'unsupported-key' | 'needs-permission' | 'unavailable';

export interface PushToTalkState {
  status: PushToTalkStatus;
  // null where the OS needs no permission for a global key (Windows, Linux).
  accessibility: boolean | null;
}

export type Theme = 'dark' | 'light';

// background and symbol are CSS hex colors of the web app's top bar.
export interface TitleBarColors {
  theme: Theme;
  background: string;
  symbol: string;
}

export interface DesktopSettings {
  // null where Electron cannot register a login item (Linux).
  launchAtLogin: boolean | null;
  startHidden: boolean;
  closeToTray: boolean;
  hardwareAcceleration: boolean;
  // The in-game overlay of voice participants, and the key combination that shows and hides it.
  overlay: boolean;
  overlayHotkey: string;
  // What this run started with; differs from hardwareAcceleration until a restart.
  hardwareAccelerationActive: boolean;
}

export type DesktopSettingsChange = Partial<Omit<DesktopSettings, 'hardwareAccelerationActive' | 'overlayHotkey'>>;

export interface OverlayPerson {
  id: string;
  name: string;
  avatarUrl: string | null;
  speaking: boolean;
  muted: boolean;
  deafened: boolean;
}

export interface OverlayState {
  channel: string;
  people: OverlayPerson[];
}

export interface OverlayApi {
  onState(callback: (state: OverlayState) => void): void;
}

// 'unsupported': a development run, which never updates.
export type UpdateState =
  | { state: 'unsupported' | 'idle' | 'checking' | 'latest' | 'error' }
  | { state: 'downloading'; version: string; percent: number }
  | { state: 'ready'; version: string };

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

// What the Spotify app plays; the web app passes it on as the activity:listening socket event.
export interface NowPlaying {
  track: string;
  artists: string;
  album: string | null;
  spotifyTrackId: string | null;
  // Where in the track and how long it is, at the moment it was read; only macOS tells them.
  positionMs: number | null;
  durationMs: number | null;
}

export interface SpotifyState {
  // "Spotify'da dinlediğimi göster".
  enabled: boolean;
  current: NowPlaying | null;
}

// Exposed to the web app as window.sisodaDesktop.
export interface SisodaDesktopApi {
  isDesktop: true;
  version: string;
  platform: NodeJS.Platform;
  // A KeyboardEvent.code such as 'Backquote' or 'ControlLeft'; null turns the global key off.
  setPushToTalkKey(code: string | null): Promise<PushToTalkStatus>;
  // Called on global key press and release; returns an unsubscribe function.
  onPushToTalk(callback: (pressed: boolean) => void): () => void;
  getPushToTalkState(): Promise<PushToTalkState>;
  openAccessibilitySettings(): void;
  // The page has rendered its first real screen; the start screen fades out.
  ready(): void;
  setTitleBarColors(colors: TitleBarColors): void;
  setLanguage(language: 'tr' | 'en'): void;
  getSettings(): Promise<DesktopSettings>;
  updateSettings(change: DesktopSettingsChange): Promise<DesktopSettings>;
  relaunch(): void;
  getUpdateState(): Promise<UpdateState>;
  checkForUpdates(): Promise<UpdateState>;
  // Restarts into a downloaded update, or opens the download on macOS.
  installUpdate(): void;
  onUpdateState(callback: (state: UpdateState) => void): () => void;
  // The app menu's Settings item (Cmd/Ctrl+,).
  onOpenSettings(callback: () => void): () => void;
  // What the overlay shows: the voice room we are in, or null when not in one.
  setOverlay(state: OverlayState | null): void;
  // Whether OBS or Streamlabs is running, for streamer mode's automatic switch.
  streamingAppRunning(): Promise<boolean>;
  onStreamingApp(callback: (running: boolean) => void): () => void;
  getGameState(): Promise<GameState>;
  listProcesses(): Promise<string[]>;
  setCustomGames(games: CustomGame[]): Promise<GameState>;
  // Called when the recognized game changes; returns an unsubscribe function.
  onGame(callback: (name: string | null) => void): () => void;
  getSpotifyState(): Promise<SpotifyState>;
  setSpotifyEnabled(enabled: boolean): Promise<SpotifyState>;
  // Called when the track changes or playback stops; returns an unsubscribe function.
  onSpotify(callback: (playing: NowPlaying | null) => void): () => void;
}

export interface PickerSource {
  id: string;
  name: string;
  kind: 'screen' | 'window';
  thumbnail: string;
  icon: string | null;
}

export interface PickerInit {
  lang: 'tr' | 'en';
  theme: Theme;
  platform: NodeJS.Platform;
  strings: Strings;
  sources: PickerSource[];
  // null when the OS cannot capture system audio from here.
  audio: { checked: boolean } | null;
  screenAccessDenied: boolean;
}

export interface PickerChoice {
  id: string;
  audio: boolean;
}

export interface PickerApi {
  init(): Promise<PickerInit>;
  choose(choice: PickerChoice | null): void;
  openScreenSettings(): void;
}

export type StartState = { kind: 'loading' } | { kind: 'offline'; retryInMs: number };

export interface StartInit {
  lang: 'tr' | 'en';
  theme: Theme;
  strings: Strings;
  state: StartState;
}

export interface StartApi {
  init(): Promise<StartInit>;
  onState(callback: (state: StartState) => void): void;
  onLeave(callback: () => void): void;
  retry(): void;
}
