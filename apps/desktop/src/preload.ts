import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { DesktopSettings, GameState, PushToTalkState, PushToTalkStatus, SisodaDesktopApi, SpotifyState, UpdateState } from './api';

const version = ipcRenderer.sendSync('desktop:version') as string;

// The app reads the process list and Spotify only while the page listens to what they report.
const watched = new Map<string, number>(['games:changed', 'streaming:changed', 'spotify:changed'].map((channel) => [channel, 0]));

function watch(channel: string, change: 1 | -1) {
  const count = watched.get(channel);
  if (count === undefined) return;
  watched.set(channel, count + change);
  if (count === 0 || count + change === 0) ipcRenderer.send('desktop:watch', [...watched].filter(([, n]) => n > 0).map(([c]) => c));
}

function subscribe<T>(channel: string, callback: (value: T) => void) {
  const listener = (_event: IpcRendererEvent, value: T) => callback(value);
  ipcRenderer.on(channel, listener);
  watch(channel, 1);
  return () => {
    ipcRenderer.removeListener(channel, listener);
    watch(channel, -1);
  };
}

const api: SisodaDesktopApi = {
  isDesktop: true,
  version,
  platform: process.platform,
  setPushToTalkKey: (code) => ipcRenderer.invoke('ptt:set-key', code) as Promise<PushToTalkStatus>,
  onPushToTalk: (callback) => subscribe('ptt:changed', callback),
  getPushToTalkState: () => ipcRenderer.invoke('ptt:state') as Promise<PushToTalkState>,
  openAccessibilitySettings: () => ipcRenderer.send('ptt:open-accessibility'),
  ready: () => ipcRenderer.send('desktop:ready'),
  setTitleBarColors: (colors) => ipcRenderer.send('desktop:title-bar', colors),
  setLanguage: (language) => ipcRenderer.send('desktop:language', language),
  getSettings: () => ipcRenderer.invoke('settings:get') as Promise<DesktopSettings>,
  updateSettings: (change) => ipcRenderer.invoke('settings:update', change) as Promise<DesktopSettings>,
  relaunch: () => ipcRenderer.send('desktop:relaunch'),
  getUpdateState: () => ipcRenderer.invoke('update:state') as Promise<UpdateState>,
  checkForUpdates: () => ipcRenderer.invoke('update:check') as Promise<UpdateState>,
  installUpdate: () => ipcRenderer.send('update:install'),
  onUpdateState: (callback) => subscribe('update:changed', callback),
  onOpenSettings: (callback) => subscribe('desktop:open-settings', () => callback()),
  setOverlay: (state) => ipcRenderer.send('overlay:set', state),
  streamingAppRunning: () => ipcRenderer.invoke('streaming:state') as Promise<boolean>,
  onStreamingApp: (callback) => subscribe('streaming:changed', callback),
  getGameState: () => ipcRenderer.invoke('games:state') as Promise<GameState>,
  listProcesses: () => ipcRenderer.invoke('games:processes') as Promise<string[]>,
  setCustomGames: (games) => ipcRenderer.invoke('games:set-custom', games) as Promise<GameState>,
  onGame: (callback) => subscribe('games:changed', callback),
  getSpotifyState: () => ipcRenderer.invoke('spotify:state') as Promise<SpotifyState>,
  setSpotifyEnabled: (enabled) => ipcRenderer.invoke('spotify:set-enabled', enabled) as Promise<SpotifyState>,
  onSpotify: (callback) => subscribe('spotify:changed', callback),
};

contextBridge.exposeInMainWorld('sisodaDesktop', api);

// The page's window.focus() cannot raise a background or hidden window, so a notification click asks the app to.
contextBridge.executeInMainWorld({
  func: (focus: () => void) => {
    const Native = window.Notification;
    window.Notification = class extends Native {
      constructor(title: string, options?: NotificationOptions) {
        super(title, options);
        this.addEventListener('click', () => focus());
      }
    };
  },
  args: [() => ipcRenderer.send('desktop:focus')],
});
