import type { Attachment } from '@sisoda/shared';
import { Image } from 'expo-image';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import {
  GestureDetector,
  GestureHandlerRootView,
  useExclusiveGestures,
  useLongPressGesture,
  usePanGesture,
  usePinchGesture,
  useSimultaneousGestures,
  useTapGesture,
} from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming, type SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { absoluteUrl } from '../config';
import { formatDay, formatTime } from '../format';
import { font, fonts, makeStyles, saturationFilter, space, useColors, useTheme } from '../theme';
import { saveImage } from './Markdown';
import { IconButton, longPressFeedback, StackedModal } from './ui';

const maxZoom = 5;
const doubleTapZoom = 2.5;
// A downward (or upward) drag this far, or a flick, closes the viewer.
const dismissDistance = 120;
const dismissVelocity = 900;
const pageVelocity = 600;

// Pan modes, decided once per drag.
const MOVE = 1;
const PAGE = 2;
const DISMISS = 3;

export const viewableImages = (attachments: Attachment[]) => attachments.filter((a) => !a.isVoiceMessage && a.width && a.height);

// Full-screen photos of one message: pinch or double tap to zoom, swipe sideways between them, drag down to close.
export function ImageViewer({
  images,
  start,
  author,
  sentAt,
  onClose,
  onMenu,
  onReply,
}: {
  images: Attachment[];
  start: number;
  author: string;
  sentAt: string;
  onClose: () => void;
  onMenu: (attachment: Attachment) => void;
  // Unset where the viewer may not reply.
  onReply?: (() => void) | undefined;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const { saturation } = useTheme();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [index, setIndex] = useState(start);
  const [chrome, setChrome] = useState(true);
  const page = useSharedValue(start);
  const pagerX = useSharedValue(0);
  const dismissY = useSharedValue(0);
  const scale = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const startScale = useSharedValue(1);
  const startX = useSharedValue(0);
  const startY = useSharedValue(0);
  const focal = useSharedValue({ x: 0, y: 0 });
  const mode = useSharedValue(0);
  const count = images.length;
  // The picture's size on screen at zoom 1 (contain), per image.
  const fitted = images.map((a) => {
    const fit = Math.min(width / (a.width ?? width), height / (a.height ?? height));
    return { width: (a.width ?? width) * fit, height: (a.height ?? height) * fit };
  });
  const image = images[index];

  const limit = (value: number, zoom: number, axis: 'width' | 'height') => {
    'worklet';
    const size = fitted[page.value]?.[axis] ?? 0;
    const max = Math.max(0, (size * zoom - (axis === 'width' ? width : height)) / 2);
    return Math.min(max, Math.max(-max, value));
  };
  const resetZoom = (animate: boolean) => {
    'worklet';
    scale.value = animate ? withTiming(1) : 1;
    x.value = animate ? withTiming(0) : 0;
    y.value = animate ? withTiming(0) : 0;
  };

  const pinch = usePinchGesture({
    onActivate: (e) => {
      'worklet';
      startScale.value = scale.value;
      startX.value = x.value;
      startY.value = y.value;
      focal.value = { x: e.focalX - width / 2, y: e.focalY - height / 2 };
    },
    onUpdate: (e) => {
      'worklet';
      const zoom = Math.min(maxZoom, Math.max(1, startScale.value * e.scale));
      // The point of the picture under the fingers stays under them.
      const ratio = zoom / startScale.value;
      x.value = limit(e.focalX - width / 2 - (focal.value.x - startX.value) * ratio, zoom, 'width');
      y.value = limit(e.focalY - height / 2 - (focal.value.y - startY.value) * ratio, zoom, 'height');
      scale.value = zoom;
    },
  });

  const pan = usePanGesture({
    maxPointers: 1,
    onActivate: () => {
      'worklet';
      startX.value = x.value;
      startY.value = y.value;
      mode.value = scale.value > 1.01 ? MOVE : 0;
    },
    onUpdate: (e) => {
      'worklet';
      // The direction is read from the first movement; activation itself reports none.
      if (mode.value === 0) {
        if (Math.abs(e.translationX) + Math.abs(e.translationY) < 4) return;
        mode.value = Math.abs(e.translationX) > Math.abs(e.translationY) && count > 1 ? PAGE : DISMISS;
      }
      if (mode.value === MOVE) {
        x.value = limit(startX.value + e.translationX, scale.value, 'width');
        y.value = limit(startY.value + e.translationY, scale.value, 'height');
      } else if (mode.value === PAGE) {
        const edge = (page.value === 0 && e.translationX > 0) || (page.value === count - 1 && e.translationX < 0);
        pagerX.value = edge ? e.translationX / 3 : e.translationX;
      } else {
        dismissY.value = e.translationY;
      }
    },
    onDeactivate: (e) => {
      'worklet';
      if (mode.value === PAGE) {
        const forward = e.translationX < -width / 4 || e.velocityX < -pageVelocity;
        const back = e.translationX > width / 4 || e.velocityX > pageVelocity;
        const next = forward ? Math.min(count - 1, page.value + 1) : back ? Math.max(0, page.value - 1) : page.value;
        // The row moves by whole pages; pagerX keeps the picture where the finger left it, then settles.
        pagerX.value = pagerX.value + (next - page.value) * width;
        page.value = next;
        pagerX.value = withTiming(0, { duration: 220 });
        resetZoom(false);
        scheduleOnRN(setIndex, next);
      } else if (mode.value === DISMISS) {
        if (Math.abs(e.translationY) > dismissDistance || Math.abs(e.velocityY) > dismissVelocity) scheduleOnRN(onClose);
        else dismissY.value = withSpring(0, { damping: 20, stiffness: 220 });
      }
      mode.value = 0;
    },
  });

  const zoomTap = useTapGesture({
    numberOfTaps: 2,
    maxDistance: 12,
    onActivate: (e) => {
      'worklet';
      if (scale.value > 1.01) return resetZoom(true);
      const px = e.x - width / 2;
      const py = e.y - height / 2;
      scale.value = withTiming(doubleTapZoom);
      x.value = withTiming(limit(-px * (doubleTapZoom - 1), doubleTapZoom, 'width'));
      y.value = withTiming(limit(-py * (doubleTapZoom - 1), doubleTapZoom, 'height'));
    },
  });
  const toggleChrome = () => setChrome((shown) => !shown);
  const tap = useTapGesture({ maxDistance: 12, runOnJS: true, onActivate: toggleChrome });
  const hold = useLongPressGesture({
    runOnJS: true,
    onActivate: () => {
      if (!image) return;
      longPressFeedback();
      onMenu(image);
    },
  });
  const gesture = useSimultaneousGestures(pinch, pan, useExclusiveGestures(zoomTap, tap, hold));

  const backdrop = useAnimatedStyle(() => ({ opacity: 1 - Math.min(1, Math.abs(dismissY.value) / (height * 0.6)) }));
  const row = useAnimatedStyle(() => ({
    transform: [{ translateX: -page.value * width + pagerX.value }, { translateY: dismissY.value }],
  }));

  if (!image) return null;
  return (
    <StackedModal visible transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      {/* A Modal on Android sits outside the app's gesture root, so it needs its own. */}
      <GestureHandlerRootView style={[styles.root, saturationFilter(saturation)]}>
        <Animated.View style={[StyleSheet.absoluteFill, styles.backdrop, backdrop]} />
        <GestureDetector gesture={gesture}>
          <View style={StyleSheet.absoluteFill}>
            <Animated.View style={[styles.row, { width: width * count, height }, row]}>
              {images.map((attachment, i) =>
                Math.abs(i - index) > 1 ? null : (
                  <Page
                    key={attachment.id}
                    attachment={attachment}
                    left={i * width}
                    width={width}
                    height={height}
                    current={i === index}
                    scale={scale}
                    x={x}
                    y={y}
                  />
                ),
              )}
            </Animated.View>
          </View>
        </GestureDetector>
        {chrome && (
          <View style={[styles.bar, { paddingTop: insets.top + space.xs, paddingLeft: insets.left + space.xs, paddingRight: insets.right + space.xs }]}>
            <IconButton icon="close" label={t('actions.close')} overlay onPress={onClose} />
            <View style={styles.titles}>
              <Text numberOfLines={1} style={styles.title}>
                {author}
              </Text>
              <Text numberOfLines={1} style={styles.subtitle}>
                {formatDay(sentAt)} {formatTime(sentAt)}
                {count > 1 ? ` · ${t('chatExtras.viewer.position', { index: index + 1, count })}` : ''}
              </Text>
            </View>
            {onReply && <IconButton icon="reply" label={t('chat.reply')} overlay onPress={onReply} />}
            <IconButton icon="download" label={t('chatExtras.gallery.save')} overlay onPress={() => saveImage(absoluteUrl(image.url), image.filename, image.contentType)} />
            <IconButton icon="more" label={t('chat.imageActions')} overlay onPress={() => onMenu(image)} />
          </View>
        )}
        {chrome && image.description && (
          <View style={[styles.caption, { paddingBottom: insets.bottom + space.md, paddingLeft: insets.left + space.lg, paddingRight: insets.right + space.lg }]}>
            <Text style={[styles.subtitle, { color: colors.white }]}>{image.description}</Text>
          </View>
        )}
      </GestureHandlerRootView>
    </StackedModal>
  );
}

function Page({
  attachment,
  left,
  width,
  height,
  current,
  scale,
  x,
  y,
}: {
  attachment: Attachment;
  left: number;
  width: number;
  height: number;
  current: boolean;
  scale: SharedValue<number>;
  x: SharedValue<number>;
  y: SharedValue<number>;
}) {
  const zoom = useAnimatedStyle(() =>
    current ? { transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }] } : { transform: [] },
  );
  return (
    <Animated.View style={[{ position: 'absolute', left, top: 0, width, height }, zoom]}>
      <Image
        source={{ uri: absoluteUrl(attachment.url) }}
        // The open picture keeps its full resolution so a zoom stays sharp; its neighbours load at screen size.
        allowDownscaling={!current}
        contentFit="contain"
        accessibilityLabel={attachment.description ?? attachment.filename}
        style={StyleSheet.absoluteFill}
      />
    </Animated.View>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    root: { flex: 1 },
    backdrop: { backgroundColor: '#000000' },
    row: { flexDirection: 'row' },
    bar: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.xs,
      paddingHorizontal: space.xs,
      paddingBottom: space.xs,
      backgroundColor: 'rgba(0, 0, 0, 0.55)',
    },
    titles: { flex: 1, minWidth: 0 },
    title: { color: colors.white, fontSize: font.base, fontFamily: fonts.semibold },
    subtitle: { color: 'rgba(255, 255, 255, 0.72)', fontSize: font.xs, fontFamily: fonts.regular },
    caption: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: space.lg, paddingTop: space.md, backgroundColor: 'rgba(0, 0, 0, 0.55)' },
  }),
);
