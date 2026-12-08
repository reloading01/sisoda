import fs from 'node:fs';
import path from 'node:path';
import { app, type Rectangle } from 'electron';
import type { CustomGame, Theme, TitleBarColors } from './api';

interface Settings {
  bounds?: Rectangle;
  maximized?: boolean;
  closeToTray: boolean;
  // Only applies when the system opened the app at login.
  startHidden: boolean;
  hardwareAcceleration: boolean;
  overlay: boolean;
  // Last values the web app reported, so the next start paints its own pages and title bar to match.
  language?: 'tr' | 'en';
  theme?: Theme;
  titleBar?: Omit<TitleBarColors, 'theme'>;
  // Programs the user registered as games in addition to the bundled list.
  customGames?: CustomGame[];
  // Missing means on: "Spotify'da dinlediğimi göster".
  showSpotify?: boolean;
}

let file = '';
export let settings: Settings = { closeToTray: true, startHidden: false, hardwareAcceleration: true, overlay: false };

export function loadSettings() {
  file = path.join(app.getPath('userData'), 'settings.json');
  try {
    settings = { ...settings, ...(JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Settings>) };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.error('Reading settings failed; using defaults', err);
  }
}

export function saveSettings(change: Partial<Settings>) {
  settings = { ...settings, ...change };
  try {
    fs.writeFileSync(file, JSON.stringify(settings));
  } catch (err) {
    console.error('Saving settings failed', err);
  }
}
