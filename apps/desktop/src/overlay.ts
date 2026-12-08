import path from 'node:path';
import { BrowserWindow, globalShortcut, screen } from 'electron';
import type { OverlayPerson, OverlayState } from './api';
import { settings } from './settings';

// An always-on-top, click-through window over games in borderless or windowed mode. Games running in
// exclusive full screen draw over every other window; no app can sit on top of them without hooking the game.
export const overlayHotkey = 'CommandOrControl+Shift+O';

const width = 260;
const height = 420;
const maxPeople = 25;
const maxText = 100;

let overlay: BrowserWindow | null = null;
let state: OverlayState | null = null;
// The hotkey shows and hides it; it starts shown once turned on.
let hidden = false;

function trimmed(value: unknown, max = maxText) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

// The page sends what it shows; anything malformed becomes "nothing to show". Avatars only from our site.
export function parseOverlayState(raw: unknown, appOrigin: string): OverlayState | null {
  if (!raw || typeof raw !== 'object') return null;
  const { channel, people } = raw as Partial<OverlayState>;
  if (!Array.isArray(people)) return null;
  return {
    channel: trimmed(channel),
    people: people.slice(0, maxPeople).map((p: Partial<OverlayPerson>): OverlayPerson => {
      const avatar = typeof p.avatarUrl === 'string' && p.avatarUrl.startsWith(`${appOrigin}/files/`) ? p.avatarUrl.slice(0, 512) : null;
      return {
        id: trimmed(p.id, 64),
        name: trimmed(p.name),
        avatarUrl: avatar,
        speaking: p.speaking === true,
        muted: p.muted === true,
        deafened: p.deafened === true,
      };
    }),
  };
}

function ensureWindow() {
  if (overlay) return overlay;
  const { workArea } = screen.getPrimaryDisplay();
  overlay = new BrowserWindow({
    x: workArea.x + 16,
    y: workArea.y + 48,
    width,
    height,
    transparent: true,
    frame: false,
    resizable: false,
    movable: false,
    focusable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'overlayPreload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  overlay.setAlwaysOnTop(true, 'screen-saver');
  overlay.setIgnoreMouseEvents(true);
  overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  overlay.webContents.once('did-finish-load', refresh);
  overlay.on('closed', () => {
    overlay = null;
  });
  void overlay.loadFile(path.join(__dirname, '..', 'resources', 'overlay.html'));
  return overlay;
}

function refresh() {
  const visible = settings.overlay && !hidden && state !== null && state.people.length > 0;
  if (!visible) {
    // Out of voice or switched off, the window and its renderer go; the hotkey only hides it.
    if (state === null || !settings.overlay) closeWindow();
    else overlay?.hide();
    return;
  }
  const window = ensureWindow();
  if (window.webContents.isLoading()) return;
  window.webContents.send('overlay:state', state);
  if (!window.isVisible()) window.showInactive();
}

export function setOverlayState(next: OverlayState | null) {
  state = next;
  refresh();
}

// Registered only while the overlay is on, so the key combination stays free for other apps otherwise.
export function applyOverlaySetting() {
  if (settings.overlay) {
    hidden = false;
    if (!globalShortcut.isRegistered(overlayHotkey)) {
      const ok = globalShortcut.register(overlayHotkey, () => {
        hidden = !hidden;
        refresh();
      });
      if (!ok) console.error(`The overlay hotkey ${overlayHotkey} is taken by another app`);
    }
  } else if (globalShortcut.isRegistered(overlayHotkey)) {
    globalShortcut.unregister(overlayHotkey);
  }
  refresh();
}

function closeWindow() {
  overlay?.destroy();
  overlay = null;
}

export function closeOverlay() {
  if (globalShortcut.isRegistered(overlayHotkey)) globalShortcut.unregister(overlayHotkey);
  closeWindow();
}
