import { settings } from './settings';

// Matches the web app's top bar (h-8) and the window controls drawn over it.
export const titleBarHeight = 32;

// The few web tokens (apps/web/src/index.css) the main process paints before any page has loaded.
const palettes = {
  dark: { canvas: '#1a1f26', surface: '#14181e', sunken: '#0e1116', muted: '#a5afbb' },
  light: { canvas: '#f9fafb', surface: '#eef1f4', sunken: '#dde2e8', muted: '#4e5a66' },
};

export function colors() {
  return palettes[settings.theme ?? 'dark'];
}
