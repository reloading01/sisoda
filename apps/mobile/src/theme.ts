import { defaultAppearance, lightThemes, type AppearanceSettings, type AppTheme, type Presence } from '@sisoda/shared';
import { createContext, use } from 'react';
import { Platform, useWindowDimensions, type TextStyle, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

// The palettes from apps/web/src/index.css (:root, data-scheme="light" and each data-theme); keep the two in step.
const dark = {
  sunken: '#0e1116',
  surface: '#14181e',
  base: '#1a1f26',
  raised: '#232932',
  hover: '#272e38',
  border: '#272d37',
  field: '#10141a',
  fieldBorder: '#5b6574',
  text: '#e8ecf1',
  muted: '#a5afbb',
  faint: '#8a95a2',
  accent: '#d9a55b',
  accentPressed: '#e3a96e',
  accentFg: '#1a1208',
  accentSoft: 'rgba(217, 154, 91, 0.14)',
  danger: '#e0796f',
  dangerSoft: 'rgba(224, 121, 111, 0.16)',
  success: '#7fb89a',
  warning: '#d9c25b',
  white: '#ffffff',
  // The same in every theme: what labels and controls drawn over pictures, video and banners sit on,
  // with white (or scrimDanger) on top.
  scrim: 'rgba(14, 17, 22, 0.78)',
  scrimDanger: '#e0796f',
  backdrop: 'rgba(8, 10, 13, 0.6)',
};

export type Palette = typeof dark;

const light: Palette = {
  sunken: '#dde2e8',
  surface: '#eef1f4',
  base: '#f9fafb',
  raised: '#ffffff',
  hover: '#e3e8ee',
  border: '#d7dde4',
  field: '#ffffff',
  fieldBorder: '#8b95a0',
  text: '#1c232b',
  muted: '#4e5a66',
  faint: '#59646f',
  accent: '#a8662b',
  accentPressed: '#955a24',
  accentFg: '#ffffff',
  accentSoft: 'rgba(168, 102, 43, 0.12)',
  danger: '#ab4137',
  dangerSoft: 'rgba(171, 65, 55, 0.12)',
  success: '#356d50',
  warning: '#8a7520',
  white: '#ffffff',
  scrim: dark.scrim,
  scrimDanger: dark.scrimDanger,
  backdrop: dark.backdrop,
};

const palettes: Record<AppTheme, Palette> = {
  dark,
  light,
  darker: { ...dark, sunken: '#08090c', surface: '#0d1014', base: '#121519', raised: '#1a1e24', hover: '#1e232a', border: '#20252d', field: '#0a0c0f' },
  black: { ...dark, sunken: '#000000', surface: '#000000', base: '#000000', raised: '#121418', hover: '#171a1f', border: '#22272f', field: '#07080a' },
  forest: {
    ...dark,
    ...{ sunken: '#0b110e', surface: '#111914', base: '#16201a', raised: '#1e2a23', hover: '#233029', border: '#26322b', field: '#0d1410' },
    ...{ text: '#e6eee9', muted: '#a3b3aa', faint: '#879a8f' },
  },
  dusk: {
    ...dark,
    ...{ sunken: '#110e15', surface: '#17131d', base: '#1d1925', raised: '#272131', hover: '#2c2637', border: '#2f2838', field: '#120f17' },
    ...{ text: '#ece8f1', muted: '#b0a7bd', faint: '#958ba3' },
  },
  sea: {
    ...dark,
    ...{ sunken: '#0a1114', surface: '#0f171b', base: '#131f23', raised: '#1a292e', hover: '#1f3036', border: '#223137', field: '#0c1417' },
    ...{ text: '#e5eef0', muted: '#a0b4b9', faint: '#84999f' },
  },
  sand: {
    ...light,
    ...{ sunken: '#e3dccf', surface: '#eee8de', base: '#f8f5ef', raised: '#fffdf9', hover: '#e8e1d5', border: '#dcd3c4', field: '#fffdf9' },
    ...{ fieldBorder: '#948a7b', text: '#2a241c', muted: '#5e5446', faint: '#685e4e' },
  },
  aurora: { ...dark, sunken: '#0d1619', surface: '#121c22', base: '#17212a', raised: '#1f2b35', hover: '#24313c', border: '#283541' },
  ember: { ...dark, sunken: '#150f10', surface: '#1b1517', base: '#211b1f', raised: '#2b2328', hover: '#30282d', border: '#352b31' },
  dawn: light,
};

// The web's 160deg gradient and the tint each large layer lays over it, so the columns stay apart.
export type LayerKind = 'sunken' | 'surface' | 'base';
interface Gradient {
  colors: readonly string[];
  stops: readonly number[];
  tints: Record<LayerKind, string>;
}
const darkTints = { sunken: 'rgba(0, 0, 0, 0.42)', surface: 'rgba(0, 0, 0, 0.26)', base: 'rgba(0, 0, 0, 0.1)' };
const gradients: Partial<Record<AppTheme, Gradient>> = {
  aurora: { colors: ['#0f2a2d', '#15203a', '#261b38'], stops: [0, 0.55, 1], tints: darkTints },
  ember: { colors: ['#331a14', '#241823', '#121c2b'], stops: [0, 0.5, 1], tints: darkTints },
  dawn: {
    colors: ['#f4e1d3', '#ebe4f1', '#dbe8f1'],
    stops: [0, 0.55, 1],
    tints: { sunken: 'rgba(30, 40, 55, 0.06)', surface: 'rgba(255, 255, 255, 0.4)', base: 'rgba(255, 255, 255, 0.68)' },
  },
};

function mix(from: string, to: string, amount: number) {
  if (amount <= 0) return from;
  const channel = (hex: string, i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  const parts = [0, 1, 2].map((i) => Math.round(channel(from, i) * (1 - amount) + channel(to, i) * amount));
  return `#${parts.map((part) => part.toString(16).padStart(2, '0')).join('')}`;
}

interface Theme {
  colors: Palette;
  light: boolean;
  gradient: Gradient | null;
  // 0 is grayscale; applied as a view filter, so images grey too, like the web.
  saturation: number;
}

// The web's contrast rules (index.css @theme): muted text and borders move toward the text color.
export function themeOf(appearance: Pick<AppearanceSettings, 'theme' | 'contrast' | 'highContrast' | 'saturation'>, deviceHighContrast: boolean): Theme {
  const isLight = lightThemes.includes(appearance.theme);
  const highContrast = appearance.highContrast ?? deviceHighContrast;
  const base = palettes[appearance.theme];
  const text = highContrast ? (isLight ? '#000000' : '#ffffff') : base.text;
  const contrast = Math.max(appearance.contrast, highContrast ? 0.6 : 0);
  return {
    colors: {
      ...base,
      text,
      muted: mix(base.muted, text, contrast),
      faint: mix(base.faint, text, contrast),
      border: mix(base.border, base.muted, contrast),
      fieldBorder: mix(base.fieldBorder, text, contrast * 0.6),
    },
    light: isLight,
    gradient: gradients[appearance.theme] ?? null,
    saturation: appearance.saturation,
  };
}

export const paletteOf = (theme: AppTheme) => palettes[theme];
export const gradientOf = (theme: AppTheme) => gradients[theme] ?? null;

// The web greys the whole page; a filter covers one native window, so each Modal applies it too.
export const saturationFilter = (saturation: number): ViewStyle | null => (saturation < 1 ? { filter: [{ saturate: saturation }] } : null);

export const ThemeContext = createContext<Theme>(themeOf(defaultAppearance, false));
export const useTheme = () => use(ThemeContext);
export const useColors = () => use(ThemeContext).colors;

// A StyleSheet built from the current palette, once per palette.
export function makeStyles<T>(build: (colors: Palette) => T): () => T {
  const cache = new WeakMap<Palette, T>();
  return () => {
    const colors = useColors();
    let styles = cache.get(colors);
    if (!styles) {
      styles = build(colors);
      cache.set(colors, styles);
    }
    return styles;
  };
}

// Fallback backgrounds for avatars and server icons without an image; white text on each.
const tints = ['#4f6b8a', '#3d7570', '#5c7a4c', '#94643a', '#87506a', '#675a8a'];

// FNV-1a like the web, so a user or server gets the same color on both.
export function tintOf(name: string) {
  let hash = 0x811c9dc5;
  for (const char of name) hash = Math.imul(hash ^ char.codePointAt(0)!, 0x01000193);
  return tints[(hash >>> 0) % tints.length]!;
}

export function presenceColor(colors: Palette, presence: Presence) {
  return { ONLINE: colors.success, IDLE: colors.warning, DND: colors.danger, OFFLINE: colors.faint }[presence];
}

// Spacing steps of 4; the chat type scale follows the web's (base 15).
export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 };
export const font = { xs: 12, sm: 13, base: 15, lg: 16, xl: 20 };
export const radius = { sm: 4, md: 6, lg: 10, xl: 12, card: 16, sheet: 20, pill: 999 };
// "Things are squircles": servers, apps and channel tiles round about a third of their size; people stay circles.
export const squircle = (size: number) => Math.round(size * 0.32);

// Springs for reanimated's withSpring: `press` for the pressed scale, `settle` for indicators and badges,
// `sheet` for sheets and panels (clamped, so a sheet never lifts off the bottom edge).
export const motion = {
  press: { damping: 20, stiffness: 420, mass: 0.6 },
  settle: { damping: 16, stiffness: 260, mass: 0.7 },
  sheet: { damping: 28, stiffness: 280, mass: 0.9, overshootClamping: true },
  pressedScale: 0.97,
  exitMs: 180,
  shimmerMs: 1600,
} as const;

// Side padding that keeps content out of the side safe areas (iPhone Duo's status column) and, on a
// big screen, centers it in a column of at most `max`; the background stays full width. `besideLeft`:
// the width of a panel on the left that already covers the left safe area.
export function useColumnPadding(max: number, besideLeft = 0) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const left = besideLeft ? 0 : insets.left;
  const extra = Math.max(0, (width - besideLeft - left - insets.right - max) / 2);
  return { paddingLeft: left + extra, paddingRight: insets.right + extra };
}
// Bundled by the expo-font plugin (app.config.ts); each weight is its own family, so styles pick a
// family instead of setting fontWeight. Android names a family after its file, iOS after the font's PostScript name.
export const fonts = Platform.select({
  ios: {
    regular: 'Figtree-Regular',
    italic: 'Figtree-Italic',
    medium: 'Figtree-Medium',
    semibold: 'Figtree-SemiBold',
    bold: 'Figtree-Bold',
    mono: 'IBMPlexMono-Regular',
  },
  default: {
    regular: 'Figtree_400Regular',
    italic: 'Figtree_400Regular_Italic',
    medium: 'Figtree_500Medium',
    semibold: 'Figtree_600SemiBold',
    bold: 'Figtree_700Bold',
    mono: 'IBMPlexMono_400Regular',
  },
});
// iOS picks a family member by fontStyle, so without it the italic face resolves back to the upright one.
export const italic: TextStyle = Platform.OS === 'ios' ? { fontFamily: fonts.italic, fontStyle: 'italic' } : { fontFamily: fonts.italic };
