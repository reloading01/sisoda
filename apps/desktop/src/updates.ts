import { app } from 'electron';
import { autoUpdater } from 'electron-updater';
import type { UpdateState } from './api';

const checkEvery = 6 * 60 * 60 * 1000;

let state: UpdateState = { state: app.isPackaged ? 'idle' : 'unsupported' };
let notify: (state: UpdateState) => void = () => {};

function set(next: UpdateState) {
  state = next;
  notify(state);
}

export const updateState = () => state;

export function onUpdateState(callback: (state: UpdateState) => void) {
  notify = callback;
}

const busy = () => ['checking', 'downloading', 'ready'].includes(state.state);

export async function checkForUpdates() {
  if (!app.isPackaged || busy()) return state;
  set({ state: 'checking' });
  // The 'error' event reports the failure; the app keeps running its current version.
  await autoUpdater.checkForUpdates().catch(() => {});
  return state;
}

export function installUpdate() {
  if (state.state === 'ready') autoUpdater.quitAndInstall();
}

export function startUpdateChecks() {
  if (!app.isPackaged) return;
  autoUpdater.logger = null;
  autoUpdater.on('error', (err) => {
    console.warn(`Update check failed: ${err.message.split('\n')[0]}`);
    set({ state: 'error' });
  });
  autoUpdater.on('update-not-available', () => set({ state: 'latest' }));
  autoUpdater.on('update-available', (info) => set({ state: 'downloading', version: info.version, percent: 0 }));
  autoUpdater.on('download-progress', (progress) => {
    if (state.state === 'downloading') set({ ...state, percent: Math.round(progress.percent) });
  });
  autoUpdater.on('update-downloaded', (info) => set({ state: 'ready', version: info.version }));
  void checkForUpdates();
  setInterval(() => void checkForUpdates(), checkEvery);
}
