import { Image } from 'expo-image';
import type { ImagePickerAsset } from 'expo-image-picker';
import { useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, useWindowDimensions, View, type StyleProp, type ViewStyle } from 'react-native';
import { GestureDetector, GestureHandlerRootView, usePanGesture, usePinchGesture, useSimultaneousGestures } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';
import { font, fonts, makeStyles, space } from '../theme';
import { Button, launchImageLibrary, StackedModal } from './ui';

// The kept area as fractions of the upright image; the API cuts it out (apps/api/src/uploads.ts cropOf).
export interface Crop {
  x: number;
  y: number;
  width: number;
  height: number;
}

// circle: avatars and icons (square, shown round); banner: 5:2 banners and event covers.
type CropShape = 'circle' | 'square' | 'banner';

const aspects: Record<CropShape, number> = { circle: 1, square: 1, banner: 5 / 2 };
const maxZoom = 5;

export const cropField = (crop: Crop) => [crop.x, crop.y, crop.width, crop.height].map((n) => n.toFixed(5)).join(',');

interface Pending {
  asset: ImagePickerAsset;
  shape: CropShape;
  resolve: (crop: Crop | null) => void;
}
let pending: Pending | null = null;
const listeners = new Set<() => void>();
const setPending = (next: Pending | null) => {
  pending = next;
  for (const listener of listeners) listener();
};

// Picks a photo and asks which part to keep; null when either step is cancelled.
export async function pickAndCrop(shape: CropShape): Promise<{ asset: ImagePickerAsset; crop: Crop } | null> {
  const result = await launchImageLibrary({ mediaTypes: ['images'], quality: 0.9 });
  const asset = result.canceled ? undefined : result.assets[0];
  if (!asset) return null;
  const crop = await new Promise<Crop | null>((resolve) => setPending({ asset, shape, resolve }));
  return crop && { asset, crop };
}

// Shows only the picked area of an image that has not been uploaded yet.
export function CroppedPreview({ uri, crop, style }: { uri: string; crop: Crop; style: StyleProp<ViewStyle> }) {
  return (
    <View style={[style, { overflow: 'hidden' }]}>
      <Image
        source={{ uri }}
        style={{
          position: 'absolute',
          width: `${100 / crop.width}%`,
          height: `${100 / crop.height}%`,
          left: `${(-crop.x / crop.width) * 100}%`,
          top: `${(-crop.y / crop.height) * 100}%`,
        }}
      />
    </View>
  );
}

// Mounted once in the signed-in layout; pickAndCrop opens it.
export function ImageCropHost() {
  const current = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => pending,
  );
  if (!current) return null;
  const done = (crop: Crop | null) => {
    current.resolve(crop);
    setPending(null);
  };
  return <CropScreen key={current.asset.uri} asset={current.asset} shape={current.shape} onDone={done} />;
}

function CropScreen({ asset, shape, onDone }: { asset: ImagePickerAsset; shape: CropShape; onDone: (crop: Crop | null) => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const [area, setArea] = useState({ width: window.width, height: window.height - 200 });
  const aspect = aspects[shape];
  // The frame fits the free area with a margin, whichever side runs out first.
  const frameWidth = Math.max(1, Math.min(area.width - space.lg * 2, (area.height - space.lg * 2) * aspect));
  const frameHeight = frameWidth / aspect;
  // At zoom 1 the image just covers the frame.
  const base = Math.max(frameWidth / asset.width, frameHeight / asset.height);
  const imageWidth = asset.width * base;
  const imageHeight = asset.height * base;

  const scale = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const startScale = useSharedValue(1);
  const startX = useSharedValue(0);
  const startY = useSharedValue(0);
  const focal = useSharedValue({ x: 0, y: 0 });

  // Offsets are from the frame's middle; the image may never leave a gap at an edge.
  const limit = (value: number, zoom: number, side: 'width' | 'height') => {
    'worklet';
    const room = side === 'width' ? (imageWidth * zoom - frameWidth) / 2 : (imageHeight * zoom - frameHeight) / 2;
    return Math.min(room, Math.max(-room, value));
  };

  const pinch = usePinchGesture({
    onActivate: (e) => {
      'worklet';
      startScale.value = scale.value;
      startX.value = x.value;
      startY.value = y.value;
      focal.value = { x: e.focalX - area.width / 2, y: e.focalY - area.height / 2 };
    },
    onUpdate: (e) => {
      'worklet';
      const zoom = Math.min(maxZoom, Math.max(1, startScale.value * e.scale));
      // The point of the picture under the fingers stays under them.
      const ratio = zoom / startScale.value;
      x.value = limit(focal.value.x - (focal.value.x - startX.value) * ratio, zoom, 'width');
      y.value = limit(focal.value.y - (focal.value.y - startY.value) * ratio, zoom, 'height');
      scale.value = zoom;
    },
  });
  const pan = usePanGesture({
    maxPointers: 1,
    onActivate: () => {
      'worklet';
      startX.value = x.value;
      startY.value = y.value;
    },
    onUpdate: (e) => {
      'worklet';
      x.value = limit(startX.value + e.translationX, scale.value, 'width');
      y.value = limit(startY.value + e.translationY, scale.value, 'height');
    },
  });
  const gesture = useSimultaneousGestures(pinch, pan);
  const imageStyle = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }] }));

  const apply = () => {
    const width = imageWidth * scale.value;
    const height = imageHeight * scale.value;
    // The frame's top-left corner measured from the scaled image's top-left corner.
    const left = (width - frameWidth) / 2 - x.value;
    const top = (height - frameHeight) / 2 - y.value;
    onDone({ x: left / width, y: top / height, width: frameWidth / width, height: frameHeight / height });
  };

  // A dimmed sheet over everything but the frame (round for avatars).
  const holeLeft = (area.width - frameWidth) / 2;
  const holeTop = (area.height - frameHeight) / 2;
  const radius = frameWidth / 2;
  const hole =
    shape === 'circle'
      ? `M${holeLeft} ${holeTop + radius}a${radius} ${radius} 0 1 0 ${frameWidth} 0a${radius} ${radius} 0 1 0 ${-frameWidth} 0Z`
      : `M${holeLeft} ${holeTop}h${frameWidth}v${frameHeight}h${-frameWidth}Z`;

  return (
    <StackedModal visible animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={() => onDone(null)}>
      <GestureHandlerRootView style={[styles.screen, { paddingTop: insets.top, paddingBottom: insets.bottom + space.md }]}>
        <View style={styles.header}>
          <Text style={styles.title}>{t('crop.title')}</Text>
          <Text style={styles.hint}>{t('crop.hint')}</Text>
        </View>
        <GestureDetector gesture={gesture}>
          <View style={styles.area} onLayout={(e) => setArea(e.nativeEvent.layout)} accessible accessibilityLabel={t('crop.hint')}>
            <Animated.View pointerEvents="none" style={[{ width: imageWidth, height: imageHeight }, imageStyle]}>
              <Image source={{ uri: asset.uri }} style={StyleSheet.absoluteFill} contentFit="cover" autoplay />
            </Animated.View>
            <Svg pointerEvents="none" width={area.width} height={area.height} style={StyleSheet.absoluteFill}>
              <Path d={`M0 0h${area.width}v${area.height}h${-area.width}Z${hole}`} fill="rgba(0,0,0,0.6)" fillRule="evenodd" />
              <Path d={hole} fill="none" stroke="rgba(255,255,255,0.7)" strokeWidth={1} />
            </Svg>
          </View>
        </GestureDetector>
        <View style={styles.actions}>
          <View style={styles.action}>
            <Button title={t('actions.cancel')} variant="secondary" onPress={() => onDone(null)} />
          </View>
          <View style={styles.action}>
            <Button title={t('crop.apply')} onPress={apply} />
          </View>
        </View>
      </GestureHandlerRootView>
    </StackedModal>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: '#000' },
    header: { paddingHorizontal: space.lg, paddingVertical: space.md, gap: space.xs },
    title: { color: '#fff', fontSize: font.lg, fontFamily: fonts.semibold },
    hint: { color: 'rgba(255,255,255,0.7)', fontSize: font.sm, fontFamily: fonts.regular },
    area: { flex: 1, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', backgroundColor: colors.sunken },
    actions: { flexDirection: 'row', gap: space.md, paddingHorizontal: space.lg, paddingTop: space.md },
    action: { flex: 1 },
  }),
);
