import path from 'node:path';
import { BrowserWindow, desktopCapturer, shell, systemPreferences, type Session } from 'electron';
import type { PickerChoice, PickerInit } from './api';
import { settings } from './settings';
import { fill, lang, strings } from './strings';
import { colors } from './theme';

// On macOS (tested on 27 with Electron 44) the 'loopback' audio track arrives already ended when paired with video.
const loopbackSupported = process.platform === 'win32';

let pickerOpen = false;

async function pickSource(parent: BrowserWindow, audioRequested: boolean): Promise<{ id: string; name: string; audio: boolean } | null> {
  const screenAccessDenied = process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') === 'denied';
  const sources = screenAccessDenied
    ? []
    : await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 180 }, fetchWindowIcons: true });
  let screenNumber = 0;
  const init: PickerInit = {
    lang: lang(),
    theme: settings.theme ?? 'dark',
    platform: process.platform,
    strings: strings(),
    sources: sources.map((s) => {
      const kind = s.id.startsWith('screen:') ? 'screen' : 'window';
      return {
        id: s.id,
        name: kind === 'screen' ? fill(strings().pickerScreen, { n: String(++screenNumber) }) : s.name,
        kind,
        thumbnail: s.thumbnail.isEmpty() ? '' : s.thumbnail.toDataURL(),
        icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null,
      };
    }),
    audio: loopbackSupported ? { checked: audioRequested } : null,
    screenAccessDenied,
  };

  const picker = new BrowserWindow({
    parent,
    modal: process.platform !== 'darwin',
    width: 760,
    height: 560,
    minWidth: 480,
    minHeight: 360,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    title: strings().pickerTitle,
    backgroundColor: colors().canvas,
    autoHideMenuBar: true,
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 19 } }
      : { titleBarStyle: 'hidden', titleBarOverlay: { color: colors().surface, symbolColor: colors().muted, height: 52 } }),
    webPreferences: {
      preload: path.join(__dirname, 'pickerPreload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  picker.removeMenu();

  return new Promise((resolve) => {
    let choice: { id: string; name: string; audio: boolean } | null = null;
    picker.webContents.ipc.handle('picker:init', () => init);
    picker.webContents.ipc.on('picker:choose', (_event, value: PickerChoice | null) => {
      const source = value && sources.find((s) => s.id === value.id);
      if (value && source) choice = { id: source.id, name: source.name, audio: loopbackSupported && value.audio === true };
      picker.close();
    });
    picker.webContents.ipc.on('picker:open-screen-settings', () => {
      void shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
    });
    picker.once('ready-to-show', () => picker.show());
    picker.once('closed', () => resolve(choice));
    void picker.loadFile(path.join(__dirname, '..', 'resources', 'picker.html'));
  });
}

export function handleDisplayMedia(session: Session, fromApp: (url: string) => boolean, getParent: () => BrowserWindow | null) {
  session.setDisplayMediaRequestHandler(async (request, callback) => {
    const parent = getParent();
    if (!parent || pickerOpen || !fromApp(request.securityOrigin)) {
      callback(null);
      return;
    }
    pickerOpen = true;
    try {
      const choice = await pickSource(parent, request.audioRequested);
      callback(choice ? { video: { id: choice.id, name: choice.name }, ...(choice.audio ? { audio: 'loopback' as const } : {}) } : null);
    } catch (err) {
      console.error('Opening the screen picker failed', err);
      callback(null);
    } finally {
      pickerOpen = false;
    }
  });
}
