import { baseThemes, colorThemes, displayNameOf, gradientThemes, messageSpacings, spoilerModes, type AppTheme } from '@sisoda/shared';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { errorText, useCurrentUser } from '../../../api';
import { fontScales, setAppearance, useAppearance, useLowData, type Appearance } from '../../../appearance';
import { Option, Section, SettingsScreen, useSettingsStyles } from '../../../components/SettingsList';
import { Avatar, ErrorText, Icon, Slider, ToggleRow } from '../../../components/ui';
import { formatTime } from '../../../format';
import { currentLanguage } from '../../../i18n';
import { font, fonts, gradientOf, makeStyles, paletteOf, radius, space, useColors } from '../../../theme';

const densities: Appearance['density'][] = ['comfortable', 'compact'];

function Preview({ density, fontScale: scale }: Appearance) {
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const name = displayNameOf(me);
  const time = formatTime(new Date().toISOString());
  const text = { fontSize: font.base * scale, lineHeight: 21 * scale };
  const lines = [t('userSettings.appearance.previewText'), t('userSettings.appearance.previewReply')];

  if (density === 'compact') {
    return (
      <View style={[styles.preview, { gap: 2 }]}>
        {lines.map((line) => (
          <Text key={line} style={[styles.text, text]}>
            <Text style={[styles.time, { fontSize: font.xs * scale }]}>{time} </Text>
            <Text style={styles.name}>{name} </Text>
            {line}
          </Text>
        ))}
      </View>
    );
  }
  return (
    <View style={[styles.preview, styles.comfortable]}>
      <Avatar user={me} size={40} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={styles.header}>
          <Text numberOfLines={1} style={[styles.name, { fontSize: font.base * scale }]}>
            {name}
          </Text>
          <Text style={[styles.time, { fontSize: font.xs * scale }]}>{time}</Text>
        </View>
        {lines.map((line) => (
          <Text key={line} style={[styles.text, text]}>
            {line}
          </Text>
        ))}
      </View>
    </View>
  );
}

// The web's swatch (looks.tsx): server rail, a side list with the accent, and the chat, in that theme's own colors.
function ThemeSwatch({ theme }: { theme: AppTheme }) {
  const styles = useStyles();
  const palette = paletteOf(theme);
  const gradient = gradientOf(theme);
  const fill = (tint: string) => (
    <View style={StyleSheet.absoluteFill}>
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id="swatch" x1="0.33" y1="0" x2="0.67" y2="1">
            {gradient!.colors.map((color, i) => (
              <Stop key={color} offset={gradient!.stops[i]} stopColor={color} />
            ))}
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#swatch)" />
        <Rect width="100%" height="100%" fill={tint} />
      </Svg>
    </View>
  );
  return (
    <View style={[styles.swatch, { borderColor: palette.border }]}>
      <View style={{ width: 12, backgroundColor: palette.sunken }}>{gradient && fill('transparent')}</View>
      <View style={[styles.swatchColumn, { width: '33%', backgroundColor: palette.surface }]}>
        <View style={[styles.swatchBar, { width: '75%', backgroundColor: palette.muted, opacity: 0.5 }]} />
        <View style={[styles.swatchBar, { width: '50%', backgroundColor: palette.accent }]} />
      </View>
      <View style={[styles.swatchColumn, { flex: 1, justifyContent: 'flex-end', backgroundColor: palette.base }]}>
        {gradient && fill(gradient.tints.base)}
        <View style={[styles.swatchBar, { width: '66%', backgroundColor: palette.text, opacity: 0.8 }]} />
        <View style={[styles.swatchBar, { width: '50%', backgroundColor: palette.muted, opacity: 0.6 }]} />
      </View>
    </View>
  );
}

const themeGroups = [
  { key: 'groupBase', themes: baseThemes },
  { key: 'groupColor', themes: colorThemes },
  { key: 'groupGradient', themes: gradientThemes },
] as const;

function ThemePicker({ value, onChange }: { value: AppTheme; onChange: (theme: AppTheme) => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <View style={styles.themes}>
      {themeGroups.map((group) => (
        <View key={group.key} accessibilityRole="radiogroup" accessibilityLabel={t(`looks.themes.${group.key}`)} style={{ gap: space.sm }}>
          <Text style={styles.themeGroup}>{t(`looks.themes.${group.key}`)}</Text>
          <View style={styles.themeGrid}>
            {group.themes.map((theme) => {
              const selected = value === theme;
              return (
                <Pressable
                  key={theme}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected }}
                  accessibilityLabel={t(`looks.themes.${theme}`)}
                  onPress={() => onChange(theme)}
                  style={({ pressed }) => [styles.themeCard, selected && styles.themeCardSelected, pressed && { backgroundColor: colors.hover }]}
                >
                  <ThemeSwatch theme={theme} />
                  <View style={styles.themeLabelRow}>
                    <Text numberOfLines={1} style={[styles.themeLabel, selected && { fontFamily: fonts.semibold }]}>
                      {t(`looks.themes.${theme}`)}
                    </Text>
                    {selected && <Icon name="check" size={16} color={colors.accent} />}
                  </View>
                </Pressable>
              );
            })}
          </View>
        </View>
      ))}
    </View>
  );
}

// Dragging moves the thumb here; the account is written once the finger lets go.
function PercentSlider({ label, hint, value, onCommit }: { label: string; hint: string; value: number; onCommit: (value: number) => void }) {
  const styles = useStyles();
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <View style={styles.slider}>
      <View style={styles.sliderHead}>
        <Text style={styles.sliderLabel}>{label}</Text>
        <Text style={styles.percent}>{formatPercent(draft / 100)}</Text>
      </View>
      <Slider label={label} value={draft} min={0} max={100} step={5} onChange={setDraft} onDone={(next) => next !== value && onCommit(next)} />
      <Text style={styles.sliderHint}>{hint}</Text>
    </View>
  );
}

const formatPercent = (value: number) => new Intl.NumberFormat(currentLanguage() === 'en' ? 'en-GB' : 'tr-TR', { style: 'percent' }).format(value);

export default function AppearanceSettings() {
  const styles = useStyles();
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const appearance = useAppearance();
  const lowData = useLowData();
  const [error, setError] = useState<string | null>(null);
  const [deviceHighContrast, setDeviceHighContrast] = useState(false);
  useEffect(() => {
    AccessibilityInfo.isHighTextContrastEnabled().then(setDeviceHighContrast, (err: unknown) => console.error('Reading the high contrast setting failed', err));
  }, []);
  const save = (change: Parameters<typeof setAppearance>[0]) => {
    setError(null);
    setAppearance(change).catch((err: unknown) => setError(errorText(err)));
  };
  const index = Math.max(0, fontScales.findIndex((scale) => scale >= appearance.fontScale));
  const [sizeIndex, setSizeIndex] = useState(index);
  useEffect(() => setSizeIndex(index), [index]);
  const media = [
    ['autoplayGifs', 'looks.media.autoplayGifs', 'looks.media.autoplayGifsHint'],
    ['autoplayEmoji', 'looks.media.autoplayEmoji', 'looks.media.autoplayEmojiHint'],
    ['autoplayStickers', 'looks.media.autoplayStickers', 'looks.media.autoplayStickersHint'],
    ['linkPreviews', 'looks.media.linkPreviews', 'looks.media.linkPreviewsHint'],
    ['emoticons', 'looks.media.emoticons', 'looks.media.emoticonsHint'],
    ['showReactions', 'looks.media.reactions', 'looks.media.reactionsHint'],
    ['showTyping', 'looks.media.typing', 'looks.media.typingHint'],
  ] as const;

  return (
    <SettingsScreen title={t('userSettings.nav.appearance')}>
      <Text style={styles.intro}>{t('looks.synced')}</Text>
      {error && <ErrorText>{error}</ErrorText>}
      {/* The text size sits right under the preview, so the preview stays in view while sliding. */}
      <Section title={t('userSettings.appearance.preview')}>
        <Preview {...appearance} fontScale={fontScales[sizeIndex] ?? appearance.fontScale} />
      </Section>

      <Section title={t('userSettings.appearance.fontSize')} hint={t('userSettings.appearance.fontHint')}>
        <View style={styles.slider}>
          <View style={styles.sliderHead}>
            <Text style={[styles.sizeMark, { fontSize: font.sm }]}>A</Text>
            <Text style={styles.percent}>{formatPercent(fontScales[sizeIndex] ?? appearance.fontScale)}</Text>
            <Text style={[styles.sizeMark, { fontSize: font.xl }]}>A</Text>
          </View>
          <Slider
            label={t('userSettings.appearance.fontSize')}
            value={sizeIndex}
            min={0}
            max={fontScales.length - 1}
            step={1}
            onChange={setSizeIndex}
            onDone={(next) => {
              const fontScale = fontScales[next];
              if (fontScale !== undefined && fontScale !== appearance.fontScale) save({ fontScale });
            }}
          />
        </View>
      </Section>


      <Section title={t('userSettings.appearance.theme')}>
        <ThemePicker value={appearance.theme} onChange={(theme) => save({ theme })} />
      </Section>

      <Section title={t('userSettings.appearance.density')} radio>
        {densities.map((density) => (
          <Option
            key={density}
            label={t(`userSettings.appearance.densities.${density}`)}
            hint={t(`userSettings.appearance.densityHints.${density}`)}
            selected={appearance.density === density}
            onPress={() => save({ density })}
          />
        ))}
      </Section>

      <Section title={t('looks.spacing.label')} radio>
        {messageSpacings.map((spacing) => (
          <Option key={spacing} label={t(`looks.spacing.${spacing}`)} selected={appearance.messageSpacing === spacing} onPress={() => save({ messageSpacing: spacing })} />
        ))}
      </Section>

      <Section title={t('looks.clock.label')} radio>
        {([null, '24', '12'] as const).map((clock) => (
          <Option
            key={clock ?? 'auto'}
            label={t(clock === null ? 'looks.clock.auto' : `looks.clock.h${clock}`)}
            selected={appearance.clock === clock}
            onPress={() => save({ clock })}
          />
        ))}
      </Section>

      <Section title={t('userSettings.appearance.accessibility')}>
        <PercentSlider
          label={t('looks.accessibility.saturation')}
          hint={t('looks.accessibility.saturationHint')}
          value={Math.round(appearance.saturation * 100)}
          onCommit={(next) => save({ saturation: next / 100 })}
        />
        <PercentSlider
          label={t('looks.accessibility.contrast')}
          hint={t('looks.accessibility.contrastHint')}
          value={Math.round(appearance.contrast * 100)}
          onCommit={(next) => save({ contrast: next / 100 })}
        />
        <ToggleRow
          label={t('looks.accessibility.highContrast')}
          hint={t('looks.accessibility.highContrastHint')}
          value={appearance.highContrast ?? deviceHighContrast}
          onChange={(highContrast) => save({ highContrast })}
        />
        <ToggleRow
          label={t('looks.accessibility.roleColors')}
          hint={t('looks.accessibility.roleColorsHint')}
          value={appearance.roleColors}
          onChange={(roleColors) => save({ roleColors })}
        />
        <ToggleRow
          label={t('looks.accessibility.altText')}
          hint={t('looks.accessibility.altTextHint')}
          value={appearance.showAltText}
          onChange={(showAltText) => save({ showAltText })}
        />
        <ToggleRow
          label={t('looks.chat.highlightMentions')}
          hint={t('looks.chat.highlightMentionsHint')}
          value={appearance.highlightMentions}
          onChange={(highlightMentions) => save({ highlightMentions })}
        />
        <ToggleRow
          label={t('looks.chat.bigEmoji')}
          hint={t('looks.chat.bigEmojiHint')}
          value={appearance.bigEmoji}
          onChange={(bigEmoji) => save({ bigEmoji })}
        />
        <ToggleRow
          label={t('userSettings.appearance.tts')}
          hint={t('userSettings.appearance.ttsHint')}
          value={appearance.tts}
          onChange={(tts) => save({ tts })}
        />
      </Section>

      <Section title={t('looks.media.title')}>
        {media.map(([key, label, hint]) => (
          <ToggleRow key={key} label={t(label)} hint={t(hint)} value={appearance[key]} onChange={(on) => save({ [key]: on })} />
        ))}
      </Section>

      <Section title={t('looks.media.spoilers')} hint={t('looks.media.spoilersHint')} radio>
        {spoilerModes.map((mode) => (
          <Option
            key={mode}
            label={t(mode === 'click' ? 'looks.media.spoilersClick' : 'looks.media.spoilersAlways')}
            selected={appearance.spoilers === mode}
            onPress={() => save({ spoilers: mode })}
          />
        ))}
      </Section>

      <Text style={settingsStyles.sectionHint}>{t(lowData ? 'looks.lowData.active' : 'looks.lowData.auto')}</Text>
      <Text style={settingsStyles.sectionHint}>{t('userSettings.appearance.motionHint')}</Text>
    </SettingsScreen>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  intro: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19, paddingHorizontal: space.xs },
  preview: { paddingHorizontal: space.lg, paddingVertical: space.md, backgroundColor: colors.base },
  comfortable: { flexDirection: 'row', gap: space.md },
  header: { flexDirection: 'row', alignItems: 'baseline', gap: space.sm },
  name: { color: colors.text, fontFamily: fonts.semibold, flexShrink: 1 },
  time: { color: colors.faint, fontFamily: fonts.regular },
  text: { color: colors.text, fontFamily: fonts.regular },
  slider: { paddingHorizontal: space.lg, paddingVertical: space.md, gap: space.xs },
  sliderHead: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between' },
  sliderLabel: { color: colors.text, fontSize: font.base, fontFamily: fonts.medium },
  sliderHint: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular, lineHeight: 16 },
  sizeMark: { color: colors.muted, fontFamily: fonts.semibold },
  percent: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.mono },
  themes: { padding: space.md, gap: space.lg },
  themeGroup: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.semibold },
  themeGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  themeCard: { width: '48.5%', padding: space.sm, gap: space.sm, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border },
  themeCardSelected: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  themeLabelRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs, minHeight: 18 },
  themeLabel: { flex: 1, color: colors.text, fontSize: font.sm, fontFamily: fonts.medium },
  swatch: { flexDirection: 'row', height: 48, borderRadius: radius.md, borderWidth: 1, overflow: 'hidden' },
  swatchColumn: { padding: 6, gap: 4 },
  swatchBar: { height: 6, borderRadius: 3 },
}));
