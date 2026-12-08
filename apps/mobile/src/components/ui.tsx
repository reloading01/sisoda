import type { Presence, PublicUser } from '@sisoda/shared';
import * as Clipboard from 'expo-clipboard';
import { Image as StillCapableImage } from 'expo-image';
import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import { Children, Fragment, isValidElement, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  Image,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type DimensionValue,
  type ImageStyle,
  type ModalProps,
  type PressableProps,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';
import { GestureDetector, GestureHandlerRootView, useExclusiveGestures, usePanGesture, useTapGesture } from 'react-native-gesture-handler';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Defs, G, LinearGradient, Path, Rect, Stop } from 'react-native-svg';
import { useAppearance, useLowData } from '../appearance';
import { absoluteUrl } from '../config';
import { upper } from '../i18n';
import { font, fonts, makeStyles, motion, presenceColor, radius, saturationFilter, space, squircle, tintOf, useColors, useTheme, type LayerKind } from '../theme';

export const copyText = (text: string) => Clipboard.setStringAsync(text).catch((err: unknown) => console.error('Copying failed', err));

export const shareText = (text: string) =>
  whenModalsClosed()
    .then(() => Share.share({ message: text }))
    .catch((err: unknown) => console.error('Sharing failed', err));

// The file picker rejects with these codes (Android, iOS) when the user backs out of it.
export const pickerCancelled = (err: unknown) =>
  err instanceof Error && 'code' in err && (err.code === 'ERR_PICKER_CANCELLED' || err.code === 'ERR_FILE_PICKING_CANCELLED');

export const openWeb = (url: string) => Linking.openURL(url).catch((err: unknown) => console.error(`Opening ${url} failed`, err));

// Every long press opens its menu with the same tap of feedback.
export const longPressFeedback = () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);

export const withHaptics = (open: () => void) => () => {
  longPressFeedback();
  open();
};

// The account's "reduce motion" setting, else the device's.
export function useReduceMotion() {
  const device = useReducedMotion();
  return useAppearance().reducedMotion ?? device;
}

type PressState = { pressed: boolean };
const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

export function PressableScale({
  style,
  children,
  scaleTo = motion.pressedScale,
  onPressIn,
  onPressOut,
  ...props
}: Omit<PressableProps, 'style' | 'children'> & {
  style?: StyleProp<ViewStyle> | ((state: PressState) => StyleProp<ViewStyle>);
  children?: ReactNode | ((state: PressState) => ReactNode);
  scaleTo?: number;
}) {
  const reduced = useReduceMotion();
  const scale = useSharedValue(1);
  const [pressed, setPressed] = useState(false);
  const scaled = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  return (
    <AnimatedPressable
      {...props}
      onPressIn={(e) => {
        setPressed(true);
        if (!reduced && scaleTo !== 1) scale.value = withSpring(scaleTo, motion.press);
        onPressIn?.(e);
      }}
      onPressOut={(e) => {
        setPressed(false);
        scale.value = withSpring(1, motion.press);
        onPressOut?.(e);
      }}
      style={[typeof style === 'function' ? style({ pressed }) : style, scaled]}
    >
      {typeof children === 'function' ? children({ pressed }) : children}
    </AnimatedPressable>
  );
}

// Same strokes as the web's icons (apps/web/src/ui.tsx), which follow lucide.
const iconPaths = {
  menu: ['M4 6h16', 'M4 12h16', 'M4 18h16'],
  users: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', 'M22 21v-2a4 4 0 0 0-3-3.87', 'M16 3.13a4 4 0 0 1 0 7.75'],
  hash: ['M4 9h16', 'M4 15h16', 'M10 3 8 21', 'M16 3l-2 18'],
  speaker: ['M11 5 6 9H2v6h4l5 4z', 'M15.5 8.5a5 5 0 0 1 0 7', 'M19 5a10 10 0 0 1 0 14'],
  plus: ['M12 5v14', 'M5 12h14'],
  close: ['M18 6 6 18', 'm6 6 12 12'],
  logout: ['M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4', 'm16 17 5-5-5-5', 'M21 12H9'],
  pencil: ['M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z'],
  reply: ['m9 17-5-5 5-5', 'M20 18v-2a4 4 0 0 0-4-4H4'],
  trash: ['M3 6h18', 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6', 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2'],
  copy: ['M8 4h10a2 2 0 0 1 2 2v12', 'M4 8h10a2 2 0 0 1 2 2v10H6a2 2 0 0 1-2-2z'],
  send: ['M3.7 3.3a.6.6 0 0 1 .8-.7l16.6 8.8a.7.7 0 0 1 0 1.2L4.5 21.4a.6.6 0 0 1-.8-.7L6 12z', 'M6 12h7'],
  chat: ['M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.9A8 8 0 1 1 21 12Z'],
  external: ['M15 3h6v6', 'M10 14 21 3', 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'],
  gear: [
    'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z',
  ],
  mic: ['M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z', 'M19 10v2a7 7 0 0 1-14 0v-2', 'M12 19v3'],
  micOff: ['m2 2 20 20', 'M18.89 13.23A7.12 7.12 0 0 0 19 12v-2', 'M5 10v2a7 7 0 0 0 12 5', 'M15 9.34V5a3 3 0 0 0-5.68-1.33', 'M9 9v3a3 3 0 0 0 5.12 2.12', 'M12 19v3'],
  headphones: ['M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3'],
  headphonesOff: [
    'M21 14h-1.343',
    'M9.128 3.47A9 9 0 0 1 21 12v3.343',
    'm2 2 20 20',
    'M20.414 20.414A2 2 0 0 1 19 21h-1a2 2 0 0 1-2-2v-3',
    'M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 2.636-6.364',
  ],
  video: ['m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5', 'M4 6h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z'],
  videoOff: ['M10.66 6H14a2 2 0 0 1 2 2v2.5l5.248-3.062A.5.5 0 0 1 22 7.87v8.196', 'M16 16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h2', 'm2 2 20 20'],
  camera: ['M13.997 4a2 2 0 0 1 1.76 1.05l.486.9A2 2 0 0 0 18.003 7H20a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1.997a2 2 0 0 0 1.759-1.048l.489-.904A2 2 0 0 1 10.004 4z'],
  flip: ['M11 19H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5', 'M13 5h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-5', 'm18 22-3-3 3-3', 'm6 2 3 3-3 3'],
  screen: ['m9 10 3-3 3 3', 'M12 13V7', 'M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M12 17v4', 'M8 21h8'],
  phone: [
    'M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384',
  ],
  chevronDown: ['m6 9 6 6 6-6'],
  chevronLeft: ['m15 18-6-6 6-6'],
  chevronRight: ['m9 18 6-6-6-6'],
  bluetooth: ['m7 7 10 10-5 5V2l5 5L7 17'],
  ear: ['M6 8.5a6.5 6.5 0 1 1 13 0c0 6-6 6-6 10a3.5 3.5 0 1 1-7 0', 'M15 8.5a2.5 2.5 0 0 0-5 0v1a2 2 0 1 1 0 4'],
  maximize: ['M8 3H5a2 2 0 0 0-2 2v3', 'M21 8V5a2 2 0 0 0-2-2h-3', 'M3 16v3a2 2 0 0 0 2 2h3', 'M16 21h3a2 2 0 0 0 2-2v-3'],
  minimize: ['M4 14h6v6', 'M20 10h-6V4', 'M14 10l7-7', 'M3 21l7-7'],
  userPlus: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', 'M19 8v6', 'M22 11h-6'],
  search: ['m21 21-4.3-4.3'],
  bell: [
    'M10.268 21a2 2 0 0 0 3.464 0',
    'M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326',
  ],
  bellOff: [
    'M10.268 21a2 2 0 0 0 3.464 0',
    'M17 17H4a1 1 0 0 1-.74-1.673C4.59 13.956 6 12.499 6 8a6 6 0 0 1 .258-1.742',
    'm2 2 20 20',
    'M8.668 3.01A6 6 0 0 1 18 8c0 2.687.77 4.653 1.707 6.05',
  ],
  pin: [
    'M12 17v5',
    'M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z',
  ],
  bookmark: ['m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z'],
  at: ['M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8'],
  share: ['M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8', 'm16 6-4-4-4 4', 'M12 2v13'],
  forward: ['m15 17 5-5-5-5', 'M4 18v-2a4 4 0 0 1 4-4h12'],
  smile: ['M8 14s1.5 2 4 2 4-2 4-2', 'M9 9h.01', 'M15 9h.01'],
  sparkle: ['M12 3l2 5.5L19.5 10.5 14 12.5 12 18l-2-5.5-5.5-2L10 8.5z', 'M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z'],
  thread: ['M14 9a2 2 0 0 1-2 2H6l-4 4V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2z', 'M18 9h2a2 2 0 0 1 2 2v11l-4-4h-6a2 2 0 0 1-2-2v-1'],
  folder: ['M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z'],
  ban: ['m4.9 4.9 14.2 14.2'],
  poll: ['M3 3v16a2 2 0 0 0 2 2h16', 'M18 17V9', 'M13 17V5', 'M8 17v-3'],
  play: ['M6 3l14 9-14 9z'],
  pause: ['M14 4h4v16h-4z', 'M6 4h4v16H6z'],
  stop: ['M6 6h12v12H6z'],
  link: ['M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71', 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71'],
  file: ['M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z', 'M14 2v4a2 2 0 0 0 2 2h4'],
  shield: ['M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z'],
  slash: ['M22 2 2 22'],
  flag: ['M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z', 'M4 22v-7'],
  download: ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'm7 10 5 5 5-5', 'M12 15V3'],
  archive: ['M3 3h18a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z', 'M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8', 'M10 12h4'],
  more: [],
  clock: ['M12 6v6l4 2'],
  userMinus: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', 'M22 11h-6'],
  tag: ['M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z'],
  move: ['m16 3 4 4-4 4', 'M20 7H4', 'm8 21-4-4 4-4', 'M4 17h16'],
  speakerOff: ['M11 5 6 9H2v6h4l5 4z', 'm22 9-6 6', 'm16 9 6 6'],
  inbox: ['M22 12h-6l-2 3h-4l-2-3H2', 'M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z'],
  calendar: ['M8 2v4', 'M16 2v4', 'M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', 'M3 10h18'],
  compass: ['m16.24 7.76-1.804 5.411a2 2 0 0 1-1.265 1.265L7.76 16.24l1.804-5.411a2 2 0 0 1 1.265-1.265z'],
  sticker: ['M15.5 3H5a2 2 0 0 0-2 2v14c0 1.1.9 2 2 2h14a2 2 0 0 0 2-2V8.5L15.5 3Z', 'M15 3v4a2 2 0 0 0 2 2h6', 'M8 13h.01', 'M16 13h.01', 'M10 16s.8 1 2 1c1.3 0 2-1 2-1'],
  music: ['M9 18V5l12-2v13'],
  crown: [
    'M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294z',
    'M5 21h14',
  ],
  key: ['m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4', 'm21 2-9.6 9.6'],
  globe: ['M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20', 'M2 12h20'],
  eye: ['M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0'],
  eyeOff: [
    'M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49',
    'M14.084 14.158a3 3 0 0 1-4.242-4.242',
    'M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143',
    'm2 2 20 20',
  ],
  sliders: ['M21 4h-7', 'M10 4H3', 'M21 12h-9', 'M8 12H3', 'M21 20h-5', 'M12 20H3', 'M14 2v4', 'M8 10v4', 'M16 18v4'],
  shieldCheck: [
    'M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z',
    'm9 12 2 2 4-4',
  ],
  webhook: [
    'M18 16.98h-5.99c-1.1 0-1.95.94-2.48 1.9A4 4 0 0 1 2 17c.01-.7.2-1.4.57-2',
    'm6 17 3.13-5.78c.53-.97.1-2.18-.5-3.1a4 4 0 1 1 6.89-4.06',
    'm12 6 3.13 5.73C15.66 12.7 16.9 13 18 13a4 4 0 0 1 0 8',
  ],
  bot: ['M12 8V4H8', 'M6 8h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z', 'M2 14h2', 'M20 14h2', 'M15 13v2', 'M9 13v2'],
  history: ['M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8', 'M3 3v5h5', 'M12 7v5l4 2'],
  hammer: ['m14.5 12.5-8 8a2.119 2.119 0 1 1-3-3l8-8', 'm16 16 6-6', 'm8 8 6-6', 'm9 7 8 8', 'm21 11-8-8'],
  mail: ['m22 7-8.991 5.727a2 2 0 0 1-2.009 0L2 7', 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z'],
  palette: ['M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8z'],
  monitor: ['M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M8 21h8', 'M12 17v4'],
  code: ['m16 18 6-6-6-6', 'm8 6-6 6 6 6'],
  layers: [
    'M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z',
    'm22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65',
    'm22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65',
  ],
  list: ['M3 12h.01', 'M3 18h.01', 'M3 6h.01', 'M8 12h13', 'M8 18h13', 'M8 6h13'],
  ticket: ['M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z', 'M13 5v2', 'M13 17v2', 'M13 11v2'],
  megaphone: ['m3 11 18-5v12L3 14v-3z', 'M11.6 16.8a3 3 0 1 1-5.8-1.6'],
  stage: ['M4.9 19.1C1 15.2 1 8.8 4.9 4.9', 'M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5', 'M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5', 'M19.1 4.9C23 8.8 23 15.1 19.1 19'],
  forum: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z', 'M13 8H7', 'M17 12H7'],
  filter: ['M22 3H2l8 9.46V19l4 2v-8.54L22 3z'],
  sort: ['m21 16-4 4-4-4', 'M17 20V4', 'm3 8 4-4 4 4', 'M7 4v16'],
  refresh: ['M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8', 'M21 3v5h-5'],
  upload: ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'm17 8-5-5-5 5', 'M12 3v12'],
  chevronUp: ['m18 15-6-6-6 6'],
  arrowUp: ['m5 12 7-7 7 7', 'M12 19V5'],
  arrowRight: ['M5 12h14', 'm12 5 7 7-7 7'],
  arrowLeft: ['M19 12H5', 'm12 19-7-7 7-7'],
  arrowDown: ['M12 5v14', 'm19 12-7 7-7-7'],
  type: ['M4 7V4h16v3', 'M9 20h6', 'M12 4v16'],
  star: [
    'M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z',
  ],
  alert: ['m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3', 'M12 9v4', 'M12 17h.01'],
  info: ['M12 16v-4', 'M12 8h.01'],
  userCheck: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', 'm16 11 2 2 4-4'],
  mapPin: ['M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0'],
  grip: [],
  zap: [
    'M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z',
  ],
  smilePlus: ['M22 11v1a10 10 0 1 1-9-10', 'M8 14s1.5 2 4 2 4-2 4-2', 'M9 9h.01', 'M15 9h.01', 'M16 5h6', 'M19 2v6'],
  hand: [
    'M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2',
    'M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2',
    'M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8',
    'M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15',
  ],
  mailUnread: ['M22 10.5V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v12c0 1.1.9 2 2 2h12.5', 'm22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7'],
  book: ['M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20'],
  cake: [
    'M12 3.5c1.1 1 1.4 2 .7 2.8-.4.4-1.1.4-1.5 0-.6-.8-.3-1.8.8-2.8Z',
    'M12 8v3',
    'M5 15v-2.5A1.5 1.5 0 0 1 6.5 11h11a1.5 1.5 0 0 1 1.5 1.5V15',
    'M4 20.5h16',
    'M5 15v5.5',
    'M19 15v5.5',
    'M5 15c1.2 1.2 2.3 1.2 3.5 0s2.3-1.2 3.5 0 2.3 1.2 3.5 0 2.3-1.2 3.5 0',
  ],
  question: ['M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2.5-3 4.2', 'M12 17.5h.01'],
  shuffle: ['M16 3h5v5', 'M4 20 21 3', 'M21 16v5h-5', 'M15 15l6 6', 'M4 4l5 5'],
  repeat: ['m17 2 4 4-4 4', 'M3 11v-1a4 4 0 0 1 4-4h14', 'm7 22-4-4 4-4', 'M21 13v1a4 4 0 0 1-4 4H3'],
} as const;

// Circles drawn under some icons' paths, as [cx, cy, r].
const iconCircles: Partial<Record<keyof typeof iconPaths, [number, number, number][]>> = {
  users: [[9, 7, 4]],
  gear: [[12, 12, 3]],
  camera: [[12, 13, 3]],
  flip: [[12, 12, 3]],
  userPlus: [[9, 7, 4]],
  search: [[11, 11, 8]],
  at: [[12, 12, 4]],
  smile: [[12, 12, 10]],
  ban: [[12, 12, 10]],
  more: [[5, 12, 1], [12, 12, 1], [19, 12, 1]],
  clock: [[12, 12, 10]],
  userMinus: [[9, 7, 4]],
  tag: [[7.5, 7.5, 0.5]],
  compass: [[12, 12, 10]],
  music: [[6, 18, 3], [18, 16, 3]],
  key: [[7.5, 15.5, 5.5]],
  globe: [[12, 12, 10]],
  eye: [[12, 12, 3]],
  palette: [[13.5, 6.5, 0.5], [17.5, 10.5, 0.5], [6.5, 12.5, 0.5], [8.5, 7.5, 0.5]],
  info: [[12, 12, 10]],
  userCheck: [[9, 7, 4]],
  mapPin: [[12, 10, 3]],
  grip: [[9, 12, 1], [9, 5, 1], [9, 19, 1], [15, 12, 1], [15, 5, 1], [15, 19, 1]],
  mailUnread: [[19, 6, 3]],
  question: [[12, 12, 10]],
};

export type IconName = keyof typeof iconPaths | 'image' | 'lock' | 'check' | 'hangup';

export function Icon({ name, size = 20, color: colorProp }: { name: IconName; size?: number; color?: string }) {
  const colors = useColors();
  const color = colorProp ?? colors.muted;
  const stroke = { stroke: color, strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round', fill: 'none' } as const;
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      {name === 'image' ? (
        <>
          <Rect x={3} y={3} width={18} height={18} rx={2} {...stroke} />
          <Circle cx={9} cy={9} r={2} {...stroke} />
          <Path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21" {...stroke} />
        </>
      ) : name === 'lock' ? (
        <>
          <Rect x={4} y={11} width={16} height={11} rx={2} fill={color} />
          <Path d="M8 11V8a4 4 0 0 1 8 0v3" {...stroke} strokeWidth={2} />
        </>
      ) : name === 'check' ? (
        <Path d="M20 6 9 17l-5-5" {...stroke} strokeWidth={2.5} />
      ) : name === 'hangup' ? (
        <G rotation={135} scale={0.82} origin="12, 12">
          <Path d={iconPaths.phone[0]} {...stroke} strokeWidth={2} />
        </G>
      ) : (
        <>
          {iconCircles[name]?.map(([cx, cy, r]) => (
            <Circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={r} {...stroke} />
          ))}
          {iconPaths[name].map((d) => (
            <Path key={d} d={d} {...stroke} />
          ))}
        </>
      )}
    </Svg>
  );
}

export function IconButton({
  icon,
  label,
  onPress,
  color,
  size = 22,
  disabled,
  overlay,
  filled,
  fill,
  diameter = 40,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  color?: string;
  size?: number;
  disabled?: boolean;
  // On the scrim over a picture or video: white in every theme, and a press dims it instead of the hover fill.
  overlay?: boolean;
  // A round button on the raised fill (header actions, call controls); `fill` picks another fill, e.g. danger.
  filled?: boolean;
  fill?: string;
  diameter?: number;
}) {
  const colors = useColors();
  const styles = useStyles();
  const round = filled || fill !== undefined;
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      onPress={onPress}
      disabled={disabled}
      hitSlop={6}
      scaleTo={round ? 0.94 : 1}
      style={({ pressed }) => [
        styles.iconButton,
        { width: diameter, height: diameter, borderRadius: diameter / 2 },
        round && { backgroundColor: fill ?? colors.raised },
        pressed && (overlay || fill !== undefined ? { opacity: 0.75 } : { backgroundColor: colors.hover }),
        disabled && { opacity: 0.4 },
      ]}
    >
      <Icon name={icon} size={size} color={overlay ? colors.white : color} />
    </PressableScale>
  );
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word.charAt(0))
    .join('')
    .toLocaleUpperCase('tr-TR');
}

// `ring` is the background the avatar sits on, so the presence dot gets a cut-out edge.
export function Avatar({
  user,
  size = 40,
  presence,
  ring: ringProp,
}: {
  user: Pick<PublicUser, 'username' | 'avatarUrl'>;
  size?: number;
  presence?: Presence | undefined;
  ring?: string;
}) {
  const colors = useColors();
  const ring = ringProp ?? colors.base;
  const styles = useStyles();
  const { t } = useTranslation();
  const lowData = useLowData();
  const inner = Math.max(8, Math.round(size * 0.25));
  const cut = Math.max(2, Math.round(size * 0.075));
  const dot = inner + cut * 2;
  const photo = { width: size, height: size, borderRadius: size / 2, backgroundColor: colors.raised };
  return (
    <View style={{ width: size, height: size }}>
      {user.avatarUrl ? (
        lowData ? (
          <AnimatedImage uri={absoluteUrl(user.avatarUrl)} still pressable={false} style={photo} />
        ) : (
          <Image source={{ uri: absoluteUrl(user.avatarUrl) }} style={photo} />
        )
      ) : (
        <View style={[styles.fallback, { width: size, height: size, borderRadius: size / 2, backgroundColor: tintOf(user.username) }]}>
          <Text style={[styles.fallbackText, { fontSize: size * 0.42 }]}>{user.username.charAt(0).toLocaleUpperCase('tr-TR')}</Text>
        </View>
      )}
      {presence && (
        <View
          accessible
          accessibilityLabel={t(`presence.${presence}`)}
          style={[
            styles.presence,
            { width: dot, height: dot, borderRadius: dot / 2, backgroundColor: ring, padding: cut, right: -cut / 2, bottom: -cut / 2 },
          ]}
        >
          <View
            style={[
              styles.presenceInner,
              presence === 'OFFLINE'
                ? { borderWidth: Math.max(2, inner * 0.28), borderColor: colors.faint }
                : { backgroundColor: presenceColor(colors, presence) },
            ]}
          />
        </View>
      )}
    </View>
  );
}

export function ServerIcon({ server, size = 48 }: { server: { name: string; iconUrl: string | null }; size?: number }) {
  const colors = useColors();
  const styles = useStyles();
  const shape = { width: size, height: size, borderRadius: squircle(size) };
  if (server.iconUrl) return <Image source={{ uri: absoluteUrl(server.iconUrl) }} style={[shape, { backgroundColor: colors.raised }]} />;
  return (
    <View style={[styles.fallback, shape, { backgroundColor: tintOf(server.name) }]}>
      <Text style={[styles.fallbackText, { fontSize: size * 0.34 }]}>{initials(server.name)}</Text>
    </View>
  );
}

export function Button({
  title,
  onPress,
  variant = 'primary',
  busy,
  disabled,
  icon,
  small,
}: {
  title: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'danger';
  busy?: boolean;
  disabled?: boolean;
  icon?: IconName;
  small?: boolean;
}) {
  const colors = useColors();
  const styles = useStyles();
  const primary = variant === 'primary';
  const danger = variant === 'danger';
  const fg = primary ? colors.accentFg : danger ? colors.danger : colors.text;
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled || busy, busy }}
      onPress={onPress}
      disabled={disabled || busy}
      style={({ pressed }) => [
        styles.button,
        small && styles.buttonSmall,
        primary
          ? { backgroundColor: pressed ? colors.accentPressed : colors.accent }
          : danger
            ? [{ backgroundColor: colors.dangerSoft }, pressed && { opacity: 0.8 }]
            : { backgroundColor: pressed ? colors.hover : colors.raised },
        (disabled || busy) && { opacity: 0.6 },
      ]}
    >
      {busy ? <ActivityIndicator size="small" color={fg} /> : icon && <Icon name={icon} size={small ? 16 : 18} color={fg} />}
      <Text style={[styles.buttonText, small && styles.buttonTextSmall, { color: fg }]}>
        {title}
      </Text>
    </PressableScale>
  );
}

// A password field gets an eye button that shows what was typed.
export function Field({ label, error, ...props }: TextInputProps & { label: string; error?: string | undefined }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [focused, setFocused] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const secret = !!props.secureTextEntry;
  return (
    <View style={{ gap: 6 }}>
      <Text style={styles.label}>{upper(label)}</Text>
      <View>
        <TextInput
          accessibilityLabel={label}
          placeholderTextColor={colors.faint}
          selectionColor={colors.accent}
          cursorColor={colors.accent}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          style={[styles.input, secret && { paddingRight: 48 }, focused && { borderColor: colors.accent }, error !== undefined && { borderColor: colors.danger }]}
          {...props}
          secureTextEntry={secret && !revealed}
        />
        {secret && (
          <View style={styles.reveal}>
            <IconButton
              icon={revealed ? 'eyeOff' : 'eye'}
              label={t(revealed ? 'auth.hidePassword' : 'auth.showPassword')}
              color={colors.muted}
              onPress={() => setRevealed(!revealed)}
            />
          </View>
        )}
      </View>
      {error !== undefined && <Text style={styles.error}>{error}</Text>}
    </View>
  );
}

export function ErrorText({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return (
    <Text accessibilityRole="alert" style={styles.error}>
      {children}
    </Text>
  );
}

export function TextLink({ children, onPress }: { children: ReactNode; onPress: () => void }) {
  const styles = useStyles();
  return (
    <Text accessibilityRole="link" suppressHighlighting={false} onPress={onPress} style={styles.link}>
      {children}
    </Text>
  );
}

// `neutral`: a plain count, kept apart from the red of mentions.
export function MentionBadge({ count, style, neutral }: { count: number; style?: StyleProp<ViewStyle>; neutral?: boolean }) {
  const styles = useStyles();
  const reduced = useReduceMotion();
  const scale = useSharedValue(1);
  const previous = useRef(count);
  // A rising count pops once; a badge that is merely drawn again (a list remounting) stays still.
  useEffect(() => {
    if (count > previous.current && !reduced) scale.value = withSequence(withSpring(1.2, motion.press), withSpring(1, motion.settle));
    previous.current = count;
  }, [count, reduced, scale]);
  const popped = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  return (
    <Animated.View style={[styles.badge, neutral && styles.badgeNeutral, style, popped]}>
      <Text style={[styles.badgeText, neutral && styles.badgeNeutralText]}>{count > 99 ? '99+' : count}</Text>
    </Animated.View>
  );
}

export function BotBadge({ webhook }: { webhook?: boolean }) {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <View style={styles.botBadge}>
      <Text style={styles.botBadgeText}>{t(webhook ? 'common.webhookBadge' : 'common.botBadge')}</Text>
    </View>
  );
}

// The server tag a user picked to show next to their name.
export function TagBadge({ tag }: { tag: PublicUser['tag'] | undefined }) {
  const styles = useStyles();
  if (!tag) return null;
  return (
    <View style={styles.tagBadge}>
      <Text style={styles.tagBadgeText}>{tag.text}</Text>
    </View>
  );
}

// A member's top role icon: an uploaded image or a unicode emoji.
export function RoleIconView({ icon, size = 16 }: { icon: { name: string; iconUrl: string | null; iconEmoji: string | null } | null | undefined; size?: number }) {
  if (!icon) return null;
  if (icon.iconUrl) return <Image accessibilityLabel={icon.name} source={{ uri: absoluteUrl(icon.iconUrl) }} style={{ width: size, height: size }} />;
  return (
    <Text accessibilityLabel={icon.name} style={{ fontSize: size - 2, lineHeight: size + 2 }}>
      {icon.iconEmoji}
    </Text>
  );
}

export function Centered({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return <View style={styles.centered}>{children}</View>;
}

// Shown where a list has nothing in it yet: the mark, one line of title, one of guidance.
export function EmptyState({ title, text, action }: { title: string; text?: string; action?: ReactNode }) {
  const styles = useStyles();
  return (
    <View style={styles.empty}>
      <View style={styles.emptyBadge}>
        <Image source={require('../../assets/logo-mark.png')} style={styles.emptyMark} accessibilityIgnoresInvertColors />
      </View>
      <Text style={styles.emptyTitle}>{title}</Text>
      {text && <Text style={styles.emptyText}>{text}</Text>}
      {action && <View style={styles.emptyAction}>{action}</View>}
    </View>
  );
}

function useShimmer() {
  const reduced = useReduceMotion();
  const progress = useSharedValue(0);
  useEffect(() => {
    if (reduced) return;
    progress.value = withRepeat(withTiming(1, { duration: motion.shimmerMs, easing: Easing.inOut(Easing.quad) }), -1, false);
    return () => cancelAnimation(progress);
  }, [reduced, progress]);
  return reduced ? null : progress;
}

function Bone({ width, height, round, shimmer }: { width: DimensionValue; height: number; round?: boolean; shimmer: SharedValue<number> | null }) {
  const { colors, light } = useTheme();
  const band = useAnimatedStyle(() => (shimmer ? { left: `${-60 + 160 * shimmer.value}%` } : {}));
  return (
    <View style={{ width, height, borderRadius: round ? height / 2 : radius.sm, backgroundColor: colors.hover, overflow: 'hidden' }}>
      {shimmer && (
        <Animated.View style={[{ position: 'absolute', top: 0, bottom: 0, width: '60%' }, band]}>
          <Svg width="100%" height="100%" preserveAspectRatio="none" viewBox="0 0 1 1">
            <Defs>
              <LinearGradient id="sweep" x1="0" y1="0" x2="1" y2="0">
                <Stop offset="0" stopColor={colors.white} stopOpacity={0} />
                <Stop offset="0.5" stopColor={colors.white} stopOpacity={light ? 0.7 : 0.06} />
                <Stop offset="1" stopColor={colors.white} stopOpacity={0} />
              </LinearGradient>
            </Defs>
            <Rect width={1} height={1} fill="url(#sweep)" />
          </Svg>
        </Animated.View>
      )}
    </View>
  );
}

// Widths cycle through these so placeholder rows don't look stamped out.
const lineWidths: DimensionValue[] = ['72%', '48%', '86%', '60%', '38%', '78%'];

export function MessageSkeleton({ rows = 6 }: { rows?: number }) {
  const shimmer = useShimmer();
  const { t } = useTranslation();
  return (
    <View accessible accessibilityLabel={t('common.loading')} style={{ gap: space.lg, padding: space.lg }}>
      {Array.from({ length: rows }, (_, i) => (
        <View key={i} style={{ flexDirection: 'row', gap: space.md }}>
          <Bone width={40} height={40} round shimmer={shimmer} />
          <View style={{ flex: 1, gap: space.sm, paddingTop: 2 }}>
            <Bone width={i % 2 ? 84 : 120} height={12} shimmer={shimmer} />
            <Bone width={lineWidths[i % lineWidths.length]!} height={12} shimmer={shimmer} />
            {i % 3 === 0 && <Bone width={lineWidths[(i + 2) % lineWidths.length]!} height={12} shimmer={shimmer} />}
          </View>
        </View>
      ))}
    </View>
  );
}

export function ListSkeleton({ rows = 8, avatar }: { rows?: number; avatar?: boolean }) {
  const shimmer = useShimmer();
  const { t } = useTranslation();
  return (
    <View accessible accessibilityLabel={t('common.loading')} style={{ gap: space.md, padding: space.md }}>
      {Array.from({ length: rows }, (_, i) => (
        <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 32 }}>
          <Bone width={avatar ? 32 : 18} height={avatar ? 32 : 18} round={avatar} shimmer={shimmer} />
          <Bone width={lineWidths[i % lineWidths.length]!} height={12} shimmer={shimmer} />
        </View>
      ))}
    </View>
  );
}

// With autoplay off an animated image shows its first frame and a tap plays it (a second tap stops it),
// the web's hover. Raw touch events leave the message's own press and long press working;
// `pressable={false}` leaves the tap to the control around it.
export function AnimatedImage({
  uri,
  still,
  pressable = true,
  style,
  resizeMode = 'cover',
  accessibilityLabel,
  onError,
}: {
  uri: string;
  still: boolean;
  pressable?: boolean;
  style: StyleProp<ImageStyle>;
  resizeMode?: 'cover' | 'contain';
  accessibilityLabel?: string;
  onError?: () => void;
}) {
  const { t } = useTranslation();
  const ref = useRef<StillCapableImage>(null);
  const [playing, setPlaying] = useState(false);
  const touch = useRef({ at: 0, x: 0, y: 0 });
  if (!still) return <Image source={{ uri }} style={style} resizeMode={resizeMode} accessibilityLabel={accessibilityLabel} onError={onError} />;
  const image = (
    <StillCapableImage
      ref={ref}
      source={{ uri }}
      autoplay={false}
      contentFit={resizeMode}
      style={style}
      accessibilityLabel={pressable ? undefined : accessibilityLabel}
      onError={onError}
    />
  );
  if (!pressable) return image;
  const toggle = () => {
    const next = !playing;
    setPlaying(next);
    (next ? ref.current?.startAnimating() : ref.current?.stopAnimating())?.catch((err: unknown) => console.error('Playing an image failed', err));
  };
  return (
    <View
      accessible
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={t(playing ? 'looks.media.tapToStop' : 'looks.media.tapToPlay')}
      accessibilityActions={[{ name: 'activate' }]}
      onAccessibilityAction={toggle}
      onTouchStart={(e) => (touch.current = { at: Date.now(), x: e.nativeEvent.pageX, y: e.nativeEvent.pageY })}
      onTouchEnd={(e) => {
        const { at, x, y } = touch.current;
        // A long press or a scroll is the message's, not a tap.
        if (Date.now() - at < 400 && Math.abs(e.nativeEvent.pageX - x) + Math.abs(e.nativeEvent.pageY - y) < 12) toggle();
      }}
    >
      {image}
    </View>
  );
}

// One of the app's large backgrounds (server rail, side lists, chat). In a gradient theme it shows the
// web's 160deg gradient, laid out over the whole window like CSS background-attachment: fixed, under its tint.
export function Layer({ kind, style, children }: { kind: LayerKind; style?: StyleProp<ViewStyle>; children?: ReactNode }) {
  const { colors, gradient } = useTheme();
  const { width, height } = useWindowDimensions();
  if (!gradient) return <View style={[{ backgroundColor: colors[kind] }, style]}>{children}</View>;
  const angle = (160 * Math.PI) / 180;
  const [dx, dy] = [Math.sin(angle), -Math.cos(angle)];
  const half = (Math.abs(width * dx) + Math.abs(height * dy)) / 2;
  return (
    <View style={[{ backgroundColor: colors[kind], overflow: 'hidden' }, style]}>
      <Svg pointerEvents="none" width={width} height={height} style={{ position: 'absolute', top: 0, left: 0 }}>
        <Defs>
          <LinearGradient
            id="layer"
            gradientUnits="userSpaceOnUse"
            x1={width / 2 - dx * half}
            y1={height / 2 - dy * half}
            x2={width / 2 + dx * half}
            y2={height / 2 + dy * half}
          >
            {gradient.colors.map((color, i) => (
              <Stop key={color} offset={gradient.stops[i]} stopColor={color} />
            ))}
          </LinearGradient>
        </Defs>
        <Rect width={width} height={height} fill="url(#layer)" />
        <Rect width={width} height={height} fill={gradient.tints[kind]} />
      </Svg>
      {children}
    </View>
  );
}

// iOS presents a Modal from the screen and shows one at a time: one opened while another is up (or still
// fading out) never appears. There only the newest open Modal is presented; the one under it returns when it closes.
const openModals: number[] = [];
let presentedModal: number | null = null;
// The presented Modal once its fade-in finished (onShow).
let settledModal: number | null = null;
let nextModalId = 0;
let modalsVersion = 0;
const modalListeners = new Set<() => void>();
const modalsChanged = () => {
  modalsVersion++;
  modalListeners.forEach((listener) => listener());
};
const subscribeModals = (listener: () => void) => {
  modalListeners.add(listener);
  return () => {
    modalListeners.delete(listener);
  };
};
// A Modal unmounted while shown gets no onDismiss; its fade-out still blocks the next one this long.
const UNMOUNT_FADE_MS = 400;

// Resolves once Modals are at rest: none up, or the top one done fading in. A native screen (picker,
// share sheet) presented while a Modal is still fading in or out never shows on iOS.
const modalsSettled = () => {
  const top = openModals[openModals.length - 1] ?? null;
  return top === null ? presentedModal === null : presentedModal === top && settledModal === top;
};
export async function whenModalsClosed() {
  if (Platform.OS !== 'ios') return;
  // A sheet closed in the same handler unregisters only after this render commits; until then it still looks settled.
  await new Promise((resolve) => setTimeout(resolve, 0));
  if (modalsSettled()) return;
  return new Promise<void>((resolve) => {
    const check = () => {
      if (!modalsSettled()) return;
      modalListeners.delete(check);
      resolve();
    };
    modalListeners.add(check);
  });
}

let libraryOpen = false;
let libraryClosedAt = 0;
// iOS slides the picker away after it answers; presenting another before that ends shows nothing.
const LIBRARY_CLOSE_MS = 700;

// The one way into the photo library: taps while it is open or still closing are ignored instead of lost.
export async function launchImageLibrary(options: ImagePicker.ImagePickerOptions): Promise<ImagePicker.ImagePickerResult> {
  if (libraryOpen) return { canceled: true, assets: null };
  libraryOpen = true;
  try {
    await whenModalsClosed();
    const wait = libraryClosedAt + LIBRARY_CLOSE_MS - Date.now();
    if (Platform.OS === 'ios' && wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    return await ImagePicker.launchImageLibraryAsync(options);
  } finally {
    libraryOpen = false;
    libraryClosedAt = Date.now();
  }
}

export function StackedModal({ visible, onShow, onDismiss, ...props }: ModalProps & { visible: boolean }) {
  const [id] = useState(() => nextModalId++);
  useSyncExternalStore(subscribeModals, () => modalsVersion);
  const ios = Platform.OS === 'ios';
  useEffect(() => {
    if (!ios || !visible) return;
    openModals.push(id);
    modalsChanged();
    return () => {
      openModals.splice(openModals.indexOf(id), 1);
      modalsChanged();
    };
  }, [ios, visible, id]);
  const shown = ios ? visible && openModals[openModals.length - 1] === id && (presentedModal === null || presentedModal === id) : visible;
  useEffect(() => {
    if (ios && shown) presentedModal = id;
  }, [ios, shown, id]);
  useEffect(
    () => () => {
      if (settledModal === id) settledModal = null;
      setTimeout(() => {
        if (presentedModal !== id) return;
        presentedModal = null;
        modalsChanged();
      }, UNMOUNT_FADE_MS);
    },
    [id],
  );
  return (
    <Modal
      {...props}
      visible={shown}
      onShow={(event) => {
        settledModal = id;
        modalsChanged();
        onShow?.(event);
      }}
      onDismiss={() => {
        if (settledModal === id) settledModal = null;
        if (presentedModal === id) {
          presentedModal = null;
          modalsChanged();
        }
        onDismiss?.();
      }}
    />
  );
}

// For a form inside a Sheet: the Sheet lifts itself above the keyboard, so the form only scrolls
// when it is taller than the space left.
export const sheetScroll = { flexShrink: 1 } as const;
const sheetWidth = 600;

// `full`: the sheet takes the screen's height on the page color.
export function Sheet({ visible, onClose, children, full }: { visible: boolean; onClose: () => void; children: ReactNode; full?: boolean }) {
  const styles = useStyles();
  const { saturation } = useTheme();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const gutter = Math.max(0, (window.width - sheetWidth) / 2);
  const { t } = useTranslation();
  const reduced = useReduceMotion();
  // Kept up while the sheet slides out; its last content stays drawn, so it doesn't collapse on the way down.
  const [mounted, setMounted] = useState(visible);
  if (visible && !mounted) setMounted(true);
  const content = useRef(children);
  if (visible) content.current = children;
  // 1 is fully down (off screen), 0 fully up; `drag` is the finger's pull on top of that.
  const hidden = useSharedValue(1);
  const drag = useSharedValue(0);
  const sheetHeight = useSharedValue(window.height);
  const close = useRef(onClose);
  close.current = onClose;
  const requestClose = () => close.current();
  useEffect(() => {
    if (visible) {
      drag.value = 0;
      hidden.value = reduced ? 0 : withSpring(0, motion.sheet);
    } else if (reduced) {
      hidden.value = 1;
      setMounted(false);
    } else {
      hidden.value = withTiming(1, { duration: motion.exitMs, easing: Easing.in(Easing.cubic) }, (finished) => {
        if (finished) scheduleOnRN(setMounted, false);
      });
    }
  }, [visible, reduced, hidden, drag]);
  const pan = usePanGesture({
    activeOffsetY: [-6, 6],
    onUpdate: (e) => {
      'worklet';
      drag.value = Math.max(0, e.translationY);
    },
    onDeactivate: (e) => {
      'worklet';
      if (e.translationY > 96 || e.velocityY > 900) scheduleOnRN(requestClose);
      else drag.value = withSpring(0, motion.sheet);
    },
  });
  const sheetMotion = useAnimatedStyle(() => ({ transform: [{ translateY: hidden.value * sheetHeight.value + drag.value }] }));
  const backdropMotion = useAnimatedStyle(() => ({
    opacity: (1 - hidden.value) * (1 - Math.min(1, drag.value / Math.max(1, sheetHeight.value))),
  }));
  return (
    <StackedModal
      visible={mounted}
      transparent
      animationType={reduced ? 'fade' : 'none'}
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
    >
      {/* A Modal is its own Android window, so gestures inside it (sliders, the handle) need their own root. */}
      <GestureHandlerRootView style={{ flex: 1 }}>
        <KeyboardAvoidingView behavior="padding" pointerEvents={visible ? 'auto' : 'none'} style={[styles.backdrop, saturationFilter(saturation)]}>
          <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.scrim, backdropMotion]} />
          <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityRole="button" accessibilityLabel={t('actions.close')} />
          <Animated.View
            onLayout={(e) => (sheetHeight.value = e.nativeEvent.layout.height)}
            style={[
              styles.sheet,
              // A sheet narrower than the screen is centered clear of the side safe areas; a full-width one pads inside them.
              { paddingBottom: insets.bottom + space.sm, paddingLeft: Math.max(0, insets.left - gutter), paddingRight: Math.max(0, insets.right - gutter) },
              full && styles.sheetFull,
              sheetMotion,
            ]}
          >
            <GestureDetector gesture={pan}>
              <View style={styles.dragArea}>
                <View style={styles.handle} />
              </View>
            </GestureDetector>
            {content.current}
          </Animated.View>
        </KeyboardAvoidingView>
      </GestureHandlerRootView>
    </StackedModal>
  );
}

export function SheetItem({
  icon,
  leading,
  label,
  hint,
  onPress,
  danger,
  selected,
  more,
}: {
  icon?: IconName;
  // Drawn in place of the icon, e.g. a status dot.
  leading?: ReactNode;
  label: string;
  hint?: string | undefined;
  onPress: () => void;
  danger?: boolean;
  selected?: boolean;
  // Opens a further page of the sheet.
  more?: boolean;
}) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={selected === undefined ? undefined : { selected }}
      onPress={onPress}
      style={({ pressed }) => [styles.sheetItem, pressed && { backgroundColor: colors.hover }]}
    >
      {leading ?? (icon && <Icon name={icon} color={danger ? colors.danger : colors.muted} />)}
      <Text numberOfLines={1} style={[styles.sheetText, danger && { color: colors.danger }]}>
        {label}
      </Text>
      {hint && <Text numberOfLines={1} style={styles.sheetHint}>{hint}</Text>}
      {selected && <Icon name="check" size={18} color={colors.accent} />}
      {more && <Icon name="chevronRight" size={16} color={colors.faint} />}
    </Pressable>
  );
}

function rowsOf(children: ReactNode): ReactNode[] {
  return Children.toArray(children).flatMap((child) =>
    isValidElement<{ children?: ReactNode }>(child) && child.type === Fragment ? rowsOf(child.props.children) : [child],
  );
}

export function SheetGroup({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return (
    <View style={styles.sheetGroup}>
      {rowsOf(children).map((row, i) => (
        <Fragment key={i}>
          {i > 0 && <View style={styles.sheetDivider} />}
          {row}
        </Fragment>
      ))}
    </View>
  );
}

// The top of a menu sheet: what it is about, and a way back from a sub-page.
export function SheetHeader({
  leading,
  title,
  subtitle,
  onBack,
}: {
  leading?: ReactNode;
  title: string;
  subtitle?: string | null | undefined;
  onBack?: (() => void) | undefined;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <View style={styles.sheetHeader}>
      {onBack ? <IconButton icon="chevronLeft" label={t('actions.back')} color={colors.text} onPress={onBack} /> : leading}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={styles.sheetTitle}>
          {title}
        </Text>
        {subtitle && (
          <Text numberOfLines={2} style={styles.sheetSubtitle}>
            {subtitle}
          </Text>
        )}
      </View>
    </View>
  );
}

// Long menus scroll inside the sheet instead of running off the screen.
export function SheetScroll({ children }: { children: ReactNode }) {
  const { height } = useWindowDimensions();
  return (
    <ScrollView showsVerticalScrollIndicator={false} style={{ maxHeight: height * 0.72 }} contentContainerStyle={{ paddingBottom: space.xs }}>
      {children}
    </ScrollView>
  );
}

// A horizontal slider; `onChange` fires while dragging, `onDone` once released. A gesture-handler pan,
// unlike a JS responder, keeps the drag when the finger drifts and a parent scroll view would take it.
export function Slider({
  value,
  min,
  max,
  step,
  label,
  onChange,
  onDone,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  label: string;
  onChange: (value: number) => void;
  onDone?: (value: number) => void;
}) {
  const styles = useStyles();
  const [width, setWidth] = useState(0);
  const latest = useRef({ width, onChange, onDone, value });
  latest.current = { width, onChange, onDone, value };
  const valueAt = (x: number) => {
    const ratio = Math.min(1, Math.max(0, x / Math.max(1, latest.current.width)));
    return Math.round((min + ratio * (max - min)) / step) * step;
  };
  const pan = usePanGesture({
    runOnJS: true,
    activeOffsetX: [-4, 4],
    failOffsetY: [-12, 12],
    onActivate: (e) => latest.current.onChange(valueAt(e.x)),
    onUpdate: (e) => latest.current.onChange(valueAt(e.x)),
    onDeactivate: () => latest.current.onDone?.(latest.current.value),
  });
  const tap = useTapGesture({
    runOnJS: true,
    onActivate: (e) => {
      const next = valueAt(e.x);
      latest.current.onChange(next);
      latest.current.onDone?.(next);
    },
  });
  const gesture = useExclusiveGestures(pan, tap);
  const ratio = (value - min) / (max - min);
  const nudge = (delta: number) => {
    const next = Math.min(max, Math.max(min, value + delta));
    onChange(next);
    onDone?.(next);
  };
  return (
    <GestureDetector gesture={gesture}>
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityValue={{ min, max, now: value }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(e) => nudge(e.nativeEvent.actionName === 'increment' ? step : -step)}
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        style={styles.slider}
      >
        <View pointerEvents="none" style={styles.sliderTrack}>
          <View style={[styles.sliderFill, { width: `${ratio * 100}%` }]} />
        </View>
        <View pointerEvents="none" style={[styles.sliderThumb, { left: ratio * width - 11 }]} />
      </View>
    </GestureDetector>
  );
}

// A settings row with an on/off switch drawn in the app's own colors.
export function ToggleRow({ label, hint, value, onChange }: { label: string; hint?: string; value: boolean; onChange: (value: boolean) => void }) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
      onPress={() => onChange(!value)}
      style={({ pressed }) => [styles.toggleRow, pressed && { backgroundColor: colors.hover }]}
    >
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={styles.toggleLabel}>{label}</Text>
        {hint && <Text style={styles.toggleHint}>{hint}</Text>}
      </View>
      <Switch value={value} />
    </Pressable>
  );
}

function Switch({ value }: { value: boolean }) {
  const styles = useStyles();
  const reduced = useReduceMotion();
  const position = useSharedValue(value ? 1 : 0);
  useEffect(() => {
    position.value = reduced ? (value ? 1 : 0) : withSpring(value ? 1 : 0, motion.settle);
  }, [value, reduced, position]);
  const knob = useAnimatedStyle(() => ({ transform: [{ translateX: position.value * 20 }] }));
  return (
    <View style={[styles.switch, value && styles.switchOn]}>
      <Animated.View style={[styles.switchKnob, value && styles.switchKnobOn, knob]} />
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  slider: { height: 36, justifyContent: 'center' },
  sliderTrack: { height: 6, borderRadius: 3, backgroundColor: colors.raised, overflow: 'hidden' },
  sliderFill: { height: 6, backgroundColor: colors.accent },
  sliderThumb: { position: 'absolute', width: 22, height: 22, borderRadius: 11, backgroundColor: colors.white, borderWidth: 3, borderColor: colors.accent, top: 7 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56, paddingHorizontal: space.lg, paddingVertical: space.sm },
  toggleLabel: { color: colors.text, fontSize: font.base, fontFamily: fonts.medium },
  toggleHint: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular, lineHeight: 16 },
  switch: { width: 46, height: 26, borderRadius: 13, backgroundColor: colors.fieldBorder, padding: 3 },
  switchOn: { backgroundColor: colors.accent },
  switchKnob: { width: 20, height: 20, borderRadius: 10, backgroundColor: colors.white },
  switchKnobOn: { backgroundColor: colors.accentFg },
  iconButton: { alignItems: 'center', justifyContent: 'center' },
  fallback: { alignItems: 'center', justifyContent: 'center' },
  fallbackText: { color: colors.white, fontFamily: fonts.semibold },
  presence: { position: 'absolute' },
  presenceInner: { flex: 1, borderRadius: 99 },
  button: {
    minHeight: 48,
    borderRadius: radius.pill,
    paddingHorizontal: space.xl,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
  },
  buttonSmall: { minHeight: 36, paddingHorizontal: space.lg, gap: space.xs },
  buttonText: { fontSize: font.base, fontFamily: fonts.semibold },
  buttonTextSmall: { fontSize: font.sm },
  label: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5 },
  input: {
    minHeight: 48,
    backgroundColor: colors.field,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.xl,
    paddingHorizontal: space.md + 2,
    color: colors.text,
    fontSize: font.lg,
    fontFamily: fonts.regular,
  },
  error: { color: colors.danger, fontSize: font.sm, fontFamily: fonts.medium },
  reveal: { position: 'absolute', right: 4, top: 0, bottom: 0, justifyContent: 'center' },
  link: { color: colors.text, fontFamily: fonts.semibold, textDecorationLine: 'underline', textDecorationColor: colors.faint },
  badge: {
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 5,
    backgroundColor: colors.danger,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { color: colors.accentFg, fontSize: 11, fontFamily: fonts.bold },
  badgeNeutral: { backgroundColor: colors.raised, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.fieldBorder },
  badgeNeutralText: { color: colors.text },
  botBadge: { borderWidth: 1, borderColor: colors.fieldBorder, borderRadius: radius.sm, paddingHorizontal: 4 },
  botBadgeText: { color: colors.muted, fontSize: 10, fontFamily: fonts.bold, letterSpacing: 0.4 },
  tagBadge: { backgroundColor: colors.raised, borderRadius: radius.sm, paddingHorizontal: 4 },
  tagBadgeText: { color: colors.muted, fontSize: 10, fontFamily: fonts.mono, letterSpacing: 0.4 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl, gap: space.md },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.xl * 1.5, gap: space.sm },
  emptyBadge: { width: 72, height: 72, borderRadius: 36, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center', marginBottom: space.sm },
  emptyMark: { width: 34, height: 30, tintColor: colors.faint },
  emptyTitle: { color: colors.text, fontSize: 17, fontFamily: fonts.bold, textAlign: 'center' },
  emptyAction: { marginTop: space.sm },
  emptyText: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, textAlign: 'center', lineHeight: 19 },
  backdrop: { flex: 1, justifyContent: 'flex-end' },
  scrim: { backgroundColor: colors.backdrop },
  sheet: {
    width: '100%',
    maxWidth: sheetWidth,
    alignSelf: 'center',
    maxHeight: '92%',
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  sheetFull: { height: '92%', backgroundColor: colors.base },
  dragArea: { paddingTop: space.sm, paddingBottom: space.md },
  handle: { alignSelf: 'center', width: 40, height: 5, borderRadius: 3, backgroundColor: colors.fieldBorder, opacity: 0.7 },
  sheetItem: { flexDirection: 'row', alignItems: 'center', gap: space.lg, paddingHorizontal: space.lg, minHeight: 50 },
  sheetText: { flex: 1, color: colors.text, fontSize: font.lg, fontFamily: fonts.medium },
  sheetHint: { maxWidth: '45%', color: colors.faint, fontSize: font.sm, fontFamily: fonts.regular },
  sheetGroup: { marginHorizontal: space.md, marginTop: space.md, borderRadius: radius.card, backgroundColor: colors.base, overflow: 'hidden' },
  sheetDivider: { height: StyleSheet.hairlineWidth, marginLeft: space.lg + 20 + space.lg, backgroundColor: colors.border },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.xs, minHeight: 52 },
  sheetTitle: { color: colors.text, fontSize: font.lg, fontFamily: fonts.bold },
  sheetSubtitle: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19 },
}));
