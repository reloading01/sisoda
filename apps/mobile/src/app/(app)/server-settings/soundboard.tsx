import { SOUND_MAX_BYTES, SOUND_MAX_SECONDS, soundFieldsSchema, SOUNDS_PER_SERVER, type ServerDetail, type SoundboardSound } from '@sisoda/shared';
import { createAudioPlayer, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import * as DocumentPicker from 'expo-document-picker';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Alert } from '../../../dialog';
import { api, errorText, fileForm, upload } from '../../../api';
import { Section, SettingsScreen, useSettingsStyles } from '../../../components/SettingsList';
import { Button, EmptyState, ErrorText, Field, Icon, ListSkeleton, Sheet, SheetGroup, SheetHeader, SheetItem, sheetScroll, Slider, withHaptics } from '../../../components/ui';
import { absoluteUrl } from '../../../config';
import { issuesByField, requestErrors, type FieldErrors } from '../../../forms';
import i18next, { upper } from '../../../i18n';
import { SettingsGate } from '../../../serverSettings';
import { attempt, byName, confirmAction, EmojiField, Hint, QueryError, soundKey, updateList, upsertIn, useSounds } from '../../../serverTools';
import { font, fonts, makeStyles, radius, space, useColors } from '../../../theme';

const soundTypes = ['audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/mp4', 'audio/x-m4a', 'audio/m4a'];
const soundExtensions = /\.(mp3|ogg|oga|opus|wav|m4a)$/i;
const mb = SOUND_MAX_BYTES / 1024 / 1024;

interface Values {
  name: string;
  emoji: string | null;
  volume: number;
}

const emptyValues: Values = { name: '', emoji: null, volume: 1 };

const percent = (value: number) => new Intl.NumberFormat(i18next.language, { style: 'percent' }).format(value);

function validate(values: Values) {
  const parsed = soundFieldsSchema.safeParse(values);
  return { ok: parsed.success, errors: parsed.success ? {} : issuesByField(parsed.error) };
}

// Length of a picked clip in seconds, or null when the player cannot read it (the API checks again).
function audioSeconds(uri: string) {
  return new Promise<number | null>((resolve) => {
    const player = createAudioPlayer(uri);
    const done = (seconds: number | null) => {
      clearTimeout(timer);
      subscription.remove();
      player.remove();
      resolve(seconds);
    };
    const timer = setTimeout(() => done(null), 5000);
    const subscription = player.addListener('playbackStatusUpdate', (status) => {
      if (status.isLoaded && status.duration > 0) done(status.duration);
    });
  });
}

function SoundFields({ values, errors, onChange }: { values: Values; errors: FieldErrors; onChange: (patch: Partial<Values>) => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <>
      <Field label={t('serverTools.sounds.name')} value={values.name} onChangeText={(name) => onChange({ name })} maxLength={32} error={errors.name} />
      <EmojiField
        label={t('serverTools.sounds.emoji')}
        value={values.emoji}
        placeholder={t('serverTools.sounds.pickEmoji')}
        error={errors.emoji}
        onChange={(emoji) => onChange({ emoji })}
        onClear={{ label: t('serverTools.sounds.clearEmoji'), run: () => onChange({ emoji: null }) }}
      />
      <View>
        <View style={styles.volumeHead}>
          <Text style={styles.label}>{upper(t('serverTools.sounds.volume'))}</Text>
          <Text style={styles.volumeValue}>{percent(values.volume)}</Text>
        </View>
        <Slider
          value={Math.round(values.volume * 100)}
          min={0}
          max={100}
          step={5}
          label={t('serverTools.sounds.volume')}
          onChange={(value) => onChange({ volume: value / 100 })}
        />
      </View>
    </>
  );
}

function SoundSheet({ serverId, sound, onClose }: { serverId: string; sound: SoundboardSound; onClose: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const { height } = useWindowDimensions();
  const [values, setValues] = useState<Values>({ name: sound.name, emoji: sound.emoji, volume: sound.volume });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const check = validate(values);
    setErrors(check.errors);
    if (!check.ok) return;
    setBusy(true);
    try {
      const { sound: saved } = await api<{ sound: SoundboardSound }>(`/api/servers/${serverId}/soundboard/${sound.id}`, {
        method: 'PATCH',
        body: values,
      });
      updateList<SoundboardSound>(soundKey(serverId), (list) => upsertIn(list, saved));
      onClose();
    } catch (err) {
      setErrors(requestErrors(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = () =>
    confirmAction(t('serverTools.sounds.deleteTitle'), t('serverTools.sounds.deleteMessage', { name: sound.name }), t('actions.delete'), () =>
      void attempt(t('serverTools.sounds.deleteTitle'), async () => {
        await api<void>(`/api/servers/${serverId}/soundboard/${sound.id}`, { method: 'DELETE' });
        updateList<SoundboardSound>(soundKey(serverId), (list) => list.filter((s) => s.id !== sound.id));
        onClose();
      }),
    );

  return (
    <Sheet visible onClose={onClose}>
      {editing ? (
        <ScrollView
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          style={[sheetScroll, { maxHeight: height * 0.85 }]}
          contentContainerStyle={{ paddingBottom: space.sm }}
        >
          <SheetHeader title={t('serverTools.sounds.editTitle')} onBack={() => setEditing(false)} />
          <View style={styles.formBody}>
            <SoundFields values={values} errors={errors} onChange={(patch) => setValues((v) => ({ ...v, ...patch }))} />
            {errors[''] && <ErrorText>{errors['']}</ErrorText>}
            <Button title={t('actions.save')} busy={busy} onPress={() => void save()} />
          </View>
        </ScrollView>
      ) : (
        <>
          <SheetHeader
            leading={sound.emoji ? <Text style={styles.headerEmoji}>{sound.emoji}</Text> : <Icon name="music" size={24} />}
            title={sound.name}
          />
          <SheetGroup>
            <SheetItem icon="pencil" label={t('serverTools.sounds.editTitle')} onPress={() => setEditing(true)} />
          </SheetGroup>
          <SheetGroup>
            <SheetItem icon="trash" label={t('serverTools.sounds.deleteTitle')} danger onPress={remove} />
          </SheetGroup>
        </>
      )}
    </Sheet>
  );
}

function Sounds({ server }: { server: ServerDetail }) {
  const colors = useColors();
  const styles = useStyles();
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const sounds = useSounds(server.id);
  const player = useAudioPlayer(null);
  const playback = useAudioPlayerStatus(player);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [file, setFile] = useState<{ uri: string; name: string; type: string } | null>(null);
  const [values, setValues] = useState(emptyValues);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<SoundboardSound | null>(null);
  const count = sounds.data?.length ?? 0;
  const full = count >= SOUNDS_PER_SERVER;
  const seconds = (ms: number) =>
    t('serverTools.sounds.seconds', { value: (ms / 1000).toLocaleString(i18next.language, { maximumFractionDigits: 1 }) });

  const preview = (sound: SoundboardSound) => {
    if (playingId === sound.id && playback.playing) return player.pause();
    player.replace({ uri: absoluteUrl(sound.url) });
    player.volume = sound.volume;
    player.play();
    setPlayingId(sound.id);
  };

  const pick = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({ type: 'audio/*', copyToCacheDirectory: true });
      const asset = result.assets?.[0];
      if (result.canceled || !asset) return;
      const type = asset.mimeType ?? '';
      let problem: string | null = null;
      if (!soundTypes.includes(type) && !soundExtensions.test(asset.name)) problem = t('serverTools.sounds.fileType');
      else if (asset.size && asset.size > SOUND_MAX_BYTES) problem = t('serverTools.sounds.fileTooLarge', { mb });
      else if (((await audioSeconds(asset.uri)) ?? 0) > SOUND_MAX_SECONDS + 0.05) problem = t('serverTools.sounds.tooLong', { seconds: SOUND_MAX_SECONDS });
      setErrors(problem ? { sound: problem } : {});
      if (problem) return setFile(null);
      setFile({ uri: asset.uri, name: asset.name, type: type || 'audio/mpeg' });
      if (!values.name) setValues((v) => ({ ...v, name: asset.name.replace(/\.[^.]+$/, '').slice(0, 32) }));
    } catch (err) {
      Alert.alert(t('serverTools.sounds.upload'), errorText(err));
    }
  };

  const add = async () => {
    const check = validate(values);
    if (!file) check.errors.sound = t('serverTools.sounds.fileRequired');
    setErrors(check.errors);
    if (!file || !check.ok) return;
    setBusy(true);
    try {
      const body = fileForm('sound', file);
      body.append('name', values.name.trim());
      body.append('emoji', values.emoji ?? '');
      body.append('volume', String(values.volume));
      const { sound } = await upload<{ sound: SoundboardSound }>(`/api/servers/${server.id}/soundboard`, body);
      updateList<SoundboardSound>(soundKey(server.id), (list) => upsertIn(list, sound));
      setFile(null);
      setValues(emptyValues);
    } catch (err) {
      setErrors(requestErrors(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsScreen title={t('serverTools.sounds.title')} subtitle={server.name}>
      <Hint>{t('serverTools.sounds.description')}</Hint>
      <View style={{ gap: space.md }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('serverTools.sounds.upload')}
          onPress={() => void pick()}
          style={({ pressed }) => [styles.picker, !!errors.sound && { borderColor: colors.danger }, pressed && { backgroundColor: colors.hover }]}
        >
          <Icon name={file ? 'music' : 'upload'} size={20} color={file ? colors.text : colors.faint} />
          <Text numberOfLines={1} style={[styles.pickerText, file && { color: colors.text }]}>
            {file ? file.name : t('serverTools.sounds.upload')}
          </Text>
        </Pressable>
        <SoundFields values={values} errors={errors} onChange={(patch) => setValues((v) => ({ ...v, ...patch }))} />
        {(errors.sound ?? errors['']) && <ErrorText>{errors.sound ?? errors['']}</ErrorText>}
        <Button title={t('serverTools.sounds.add')} busy={busy} disabled={full || !sounds.data} onPress={() => void add()} />
        <Hint>{full ? t('serverTools.sounds.full') : t('serverTools.sounds.fileHint', { mb, seconds: SOUND_MAX_SECONDS, max: SOUNDS_PER_SERVER })}</Hint>
      </View>
      {sounds.isPending ? (
        <ListSkeleton rows={4} />
      ) : sounds.isError ? (
        <QueryError error={sounds.error} onRetry={() => void sounds.refetch()} />
      ) : count === 0 ? (
        <EmptyState title={t('serverTools.sounds.empty')} text={t('serverTools.sounds.emptyText')} />
      ) : (
        <Section title={t('serverTools.sounds.count', { count, max: SOUNDS_PER_SERVER })}>
          {[...sounds.data].sort(byName).map((sound) => {
            const playing = playingId === sound.id && playback.playing;
            return (
              <Pressable
                key={sound.id}
                accessibilityRole="button"
                accessibilityLabel={sound.name}
                onPress={() => setSelected(sound)}
                onLongPress={withHaptics(() => setSelected(sound))}
                style={({ pressed }) => [settingsStyles.row, pressed && { backgroundColor: colors.hover }]}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={playing ? t('serverTools.sounds.stop') : t('serverTools.sounds.preview', { name: sound.name })}
                  onPress={() => preview(sound)}
                  style={({ pressed }) => [styles.play, (pressed || playing) && { backgroundColor: colors.accentSoft }]}
                >
                  <Icon name={playing ? 'pause' : 'play'} size={18} color={playing ? colors.accent : colors.text} />
                </Pressable>
                <Text style={styles.emoji}>{sound.emoji}</Text>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text numberOfLines={1} style={settingsStyles.rowText}>
                    {sound.name}
                  </Text>
                  <Text numberOfLines={1} style={settingsStyles.rowSub}>
                    {seconds(sound.durationMs)} · {percent(sound.volume)}
                  </Text>
                </View>
                <Icon name="more" size={18} color={colors.faint} />
              </Pressable>
            );
          })}
        </Section>
      )}
      {selected && <SoundSheet key={selected.id} serverId={server.id} sound={selected} onClose={() => setSelected(null)} />}
    </SettingsScreen>
  );
}

export default function SoundboardSettings() {
  const { t } = useTranslation();
  return (
    <SettingsGate section="soundboard" title={t('serverTools.sounds.title')}>
      {(server) => <Sounds server={server} />}
    </SettingsGate>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  picker: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.md,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.fieldBorder,
    backgroundColor: colors.field,
  },
  pickerText: { flex: 1, minWidth: 0, color: colors.muted, fontSize: font.base, fontFamily: fonts.regular },
  label: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5 },
  volumeHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  volumeValue: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.mono },
  play: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.raised },
  emoji: { width: 22, textAlign: 'center', fontSize: font.lg },
  headerEmoji: { fontSize: 24 },
  formBody: { paddingHorizontal: space.lg, paddingTop: space.sm, gap: space.md },
}));
