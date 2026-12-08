import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import { Option, Section, SettingsScreen, useSettingsStyles } from '../../../components/SettingsList';
import { Slider, ToggleRow } from '../../../components/ui';
import { currentLanguage } from '../../../i18n';
import { font, fonts, makeStyles, radius, space, useColors } from '../../../theme';
import { useMicLevel } from '../../../voice/connection';
import { cameraQualities, minThreshold, setPrefs, useVoicePrefs } from '../../../voice/prefs';

const levelPercent = (db: number) => ((db - minThreshold) / -minThreshold) * 100;

export default function VoiceSettings() {
  const styles = useStyles();
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const prefs = useVoicePrefs();
  // Kept here while dragging so the stored prefs are written once, on release.
  const [volume, setVolume] = useState<number | null>(null);
  const [duck, setDuck] = useState<number | null>(null);
  const [threshold, setThreshold] = useState<number | null>(null);
  const shownThreshold = threshold ?? prefs.threshold;
  const level = useMicLevel();
  const colors = useColors();
  const shown = volume ?? Math.round(prefs.outputVolume * 100);
  const format = (ratio: number) => new Intl.NumberFormat(currentLanguage() === 'en' ? 'en-GB' : 'tr-TR', { style: 'percent' }).format(ratio);
  const percent = format(shown / 100);

  return (
    <SettingsScreen title={t('userSettings.nav.voice')}>
      <Section title={t('userSettings.voice.mode')} radio>
        <Option
          label={t('settings.inputOpen')}
          hint={t('userSettings.voice.openHint')}
          selected={prefs.mode === 'open'}
          onPress={() => setPrefs({ mode: 'open' })}
        />
        <Option label={t('settings.inputPtt')} hint={t('userSettings.voice.pttHint')} selected={prefs.mode === 'ptt'} onPress={() => setPrefs({ mode: 'ptt' })} />
      </Section>

      {prefs.mode === 'open' && (
        <Section
          title={t('userSettings.voice.sensitivity')}
          hint={t(prefs.autoThreshold ? 'userSettings.voice.autoSensitivityHint' : 'userSettings.voice.sensitivityHint')}
        >
          <ToggleRow
            label={t('userSettings.voice.autoSensitivity')}
            value={prefs.autoThreshold}
            onChange={(autoThreshold) => setPrefs({ autoThreshold })}
          />
          {prefs.autoThreshold ? (
            <View style={styles.slider}>
              {level !== null && (
                <View style={styles.meter} accessibilityLabel={t('userSettings.voice.level')}>
                  <View style={[styles.meterFill, { width: `${levelPercent(level)}%`, backgroundColor: colors.faint }]} />
                </View>
              )}
              {level === null && <Text style={settingsStyles.rowSub}>{t('userSettings.voice.levelInRoom')}</Text>}
            </View>
          ) : (
            <View style={styles.slider}>
              <View style={styles.sliderHead}>
                <Text style={settingsStyles.rowText}>{t('userSettings.voice.sensitivity')}</Text>
                <Text style={styles.percent}>
                  {shownThreshold <= minThreshold ? t('userSettings.voice.always') : t('userSettings.voice.db', { value: shownThreshold })}
                </Text>
              </View>
              {level !== null && (
                <View style={styles.meter} accessibilityLabel={t('userSettings.voice.level')}>
                  <View style={[styles.meterFill, { width: `${levelPercent(level)}%`, backgroundColor: level >= shownThreshold ? colors.success : colors.faint }]} />
                  <View style={[styles.meterMark, { left: `${levelPercent(shownThreshold)}%` }]} />
                </View>
              )}
              <Slider
                label={t('userSettings.voice.sensitivity')}
                value={shownThreshold}
                min={minThreshold}
                max={0}
                step={1}
                onChange={setThreshold}
                onDone={(value) => {
                  setPrefs({ threshold: value });
                  setThreshold(null);
                }}
              />
              {level === null && <Text style={settingsStyles.rowSub}>{t('userSettings.voice.levelInRoom')}</Text>}
            </View>
          )}
        </Section>
      )}

      <Section title={t('userSettings.voice.processing')}>
        <ToggleRow
          label={t('settings.noiseSuppression')}
          hint={t('userSettings.voice.noiseHint')}
          value={prefs.noiseSuppression}
          onChange={(v) => setPrefs({ noiseSuppression: v })}
        />
        <ToggleRow label={t('settings.autoGain')} hint={t('userSettings.voice.autoGainHint')} value={prefs.autoGain} onChange={(v) => setPrefs({ autoGain: v })} />
      </Section>

      <Section title={t('voiceExtras.ducking.title')} hint={t('voiceExtras.ducking.hint')}>
        <View style={styles.slider}>
          <View style={styles.sliderHead}>
            <Text style={settingsStyles.rowText}>{t('voiceExtras.ducking.amount')}</Text>
            <Text style={styles.percent}>{format((duck ?? Math.round(prefs.duckAmount * 100)) / 100)}</Text>
          </View>
          <Slider
            label={t('voiceExtras.ducking.amount')}
            value={duck ?? Math.round(prefs.duckAmount * 100)}
            min={0}
            max={100}
            step={5}
            onChange={setDuck}
            onDone={(value) => {
              setPrefs({ duckAmount: value / 100 });
              setDuck(null);
            }}
          />
        </View>
        <ToggleRow
          label={t('voiceExtras.ducking.whenISpeak')}
          hint={t('voiceExtras.ducking.whenISpeakHint')}
          value={prefs.duckWhenISpeak}
          onChange={(v) => setPrefs({ duckWhenISpeak: v })}
        />
        <ToggleRow
          label={t('voiceExtras.ducking.whenOthersSpeak')}
          hint={t('voiceExtras.ducking.whenOthersSpeakHint')}
          value={prefs.duckWhenOthersSpeak}
          onChange={(v) => setPrefs({ duckWhenOthersSpeak: v })}
        />
      </Section>

      <Section title={t('voiceExtras.notOnPhone.title')}>
        <Text style={[settingsStyles.rowSub, styles.note]}>{t('voiceExtras.notOnPhone.hint')}</Text>
      </Section>

      <Section title={t('voiceExtras.soundboard.title')}>
        <ToggleRow
          label={t('voiceExtras.soundboard.mute')}
          hint={t('voiceExtras.soundboard.muteHint')}
          value={prefs.soundboardMuted}
          onChange={(v) => setPrefs({ soundboardMuted: v })}
        />
      </Section>

      <Section title={t('userSettings.voice.output')} hint={t('userSettings.voice.outputVolumeHint')}>
        <View style={styles.slider}>
          <View style={styles.sliderHead}>
            <Text style={settingsStyles.rowText}>{t('userSettings.voice.outputVolume')}</Text>
            <Text style={styles.percent}>{percent}</Text>
          </View>
          <Slider
            label={t('userSettings.voice.outputVolume')}
            value={shown}
            min={0}
            max={200}
            step={5}
            onChange={setVolume}
            onDone={(value) => {
              setPrefs({ outputVolume: value / 100 });
              setVolume(null);
            }}
          />
        </View>
      </Section>

      <Section title={t('userSettings.voice.cameraQuality')} hint={t('userSettings.voice.cameraQualityHint')} radio>
        {cameraQualities.map((quality) => (
          <Option
            key={quality}
            label={t(`userSettings.voice.cameraQualities.${quality}`)}
            selected={prefs.cameraQuality === quality}
            onPress={() => setPrefs({ cameraQuality: quality })}
          />
        ))}
      </Section>
    </SettingsScreen>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  note: { padding: space.lg },
  slider: { paddingHorizontal: space.lg, paddingVertical: space.md, gap: space.xs },
  sliderHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  percent: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.mono },
  meter: { height: 6, borderRadius: radius.sm, backgroundColor: colors.sunken, overflow: 'hidden', marginVertical: space.xs },
  meterFill: { position: 'absolute', top: 0, bottom: 0, left: 0 },
  meterMark: { position: 'absolute', top: 0, bottom: 0, width: 2, marginLeft: -1, backgroundColor: colors.text },
}));
