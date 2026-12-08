import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { cancelAnimation, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import Svg, { Path, Rect } from 'react-native-svg';
import { font, fonts, makeStyles, radius, space, useColors } from '../theme';
import { screenQualities, setPrefs, useVoicePrefs } from '../voice/prefs';
import { Option, Section } from './SettingsList';
import { Button, Sheet, SheetHeader, useReduceMotion } from './ui';

// A phone whose screen streams out to the right.
function ShareArt() {
  const colors = useColors();
  return (
    <Svg width={120} height={72} viewBox="0 0 120 72" accessible={false}>
      <Rect x={30} y={4} width={36} height={64} rx={7} fill={colors.raised} stroke={colors.fieldBorder} strokeWidth={2} />
      <Rect x={36} y={12} width={24} height={4} rx={2} fill={colors.accent} />
      <Rect x={36} y={20} width={18} height={3} rx={1.5} fill={colors.fieldBorder} />
      <Rect x={36} y={26} width={21} height={3} rx={1.5} fill={colors.fieldBorder} />
      <Path d="M76 26a14 14 0 0 1 0 20" fill="none" stroke={colors.accent} strokeWidth={2.5} strokeLinecap="round" />
      <Path d="M84 19a24 24 0 0 1 0 34" fill="none" stroke={colors.accent} strokeWidth={2.5} strokeLinecap="round" opacity={0.6} />
      <Path d="M92 12a34 34 0 0 1 0 48" fill="none" stroke={colors.accent} strokeWidth={2.5} strokeLinecap="round" opacity={0.3} />
    </Svg>
  );
}

// Shown before Android's own capture dialog; `onStart` opens that dialog.
export function ScreenShareSheet({ visible, onClose, onStart }: { visible: boolean; onClose: () => void; onStart: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const prefs = useVoicePrefs();
  return (
    <Sheet visible={visible} onClose={onClose}>
      <SheetHeader title={t('voice.share')} />
      <View style={styles.body}>
        <View style={styles.art}>
          <ShareArt />
        </View>
        <Text style={styles.text}>{t('voiceExtras.share.explain')}</Text>
        <Section title={t('voiceExtras.share.quality')} radio>
          {screenQualities.map((quality) => (
            <Option
              key={quality}
              label={t(`voiceExtras.share.qualities.${quality}`)}
              hint={t(`voiceExtras.share.qualityHints.${quality}`)}
              selected={prefs.screenQuality === quality}
              onPress={() => setPrefs({ screenQuality: quality })}
            />
          ))}
        </Section>
        <Text style={styles.note}>{t('voiceExtras.share.privacy')}</Text>
        <Button
          title={t('voiceExtras.share.start')}
          onPress={() => {
            onClose();
            onStart();
          }}
        />
      </View>
    </Sheet>
  );
}

function LiveDot() {
  const styles = useStyles();
  const reduced = useReduceMotion();
  const opacity = useSharedValue(1);
  useEffect(() => {
    if (reduced) {
      opacity.value = 1;
      return;
    }
    opacity.value = withRepeat(withTiming(0.3, { duration: 900 }), -1, true);
    return () => cancelAnimation(opacity);
  }, [reduced, opacity]);
  const style = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return <Animated.View style={[styles.dot, style]} />;
}

// While the screen is shared; stays when the rest of the call chrome hides.
export function SharingBar({ others, onStop }: { others: number; onStop: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <View style={styles.bar} accessibilityLiveRegion="polite">
      <LiveDot />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={styles.barTitle}>
          {t('voiceExtras.share.sharing')}
        </Text>
        <Text numberOfLines={1} style={styles.barMeta}>
          {others > 0 ? t('voiceExtras.share.audience', { count: others }) : t('voiceExtras.share.nobody')}
        </Text>
      </View>
      <Button small icon="stop" title={t('voiceExtras.share.stop')} variant="danger" onPress={onStop} />
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  body: { paddingHorizontal: space.lg, paddingBottom: space.sm, gap: space.md },
  art: { alignItems: 'center', paddingVertical: space.xs },
  text: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19, textAlign: 'center' },
  note: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.medium, lineHeight: 19 },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    marginHorizontal: space.md,
    marginBottom: space.sm,
    paddingLeft: space.md,
    paddingRight: space.sm,
    paddingVertical: space.sm,
    borderRadius: radius.card,
    backgroundColor: colors.surface,
  },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.accent },
  barTitle: { color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold },
  barMeta: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular },
}));
