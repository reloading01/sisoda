import { STICKER_MAX_BYTES, stickerFieldsSchema, STICKERS_PER_SERVER, type ServerDetail, type ServerSticker } from '@sisoda/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Image, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Alert } from '../../../dialog';
import { api, errorText, fileForm, upload } from '../../../api';
import { Section, SettingsScreen } from '../../../components/SettingsList';
import { Button, EmptyState, ErrorText, Field, ListSkeleton, Sheet, SheetGroup, SheetHeader, SheetItem, sheetScroll, withHaptics, launchImageLibrary } from '../../../components/ui';
import { absoluteUrl } from '../../../config';
import { issuesByField, requestErrors, type FieldErrors } from '../../../forms';
import i18next from '../../../i18n';
import { SettingsGate } from '../../../serverSettings';
import { attempt, byName, confirmAction, EmojiField, Hint, QueryError, stickerKey, updateList, UploadTile, upsertIn, useStickers } from '../../../serverTools';
import { font, fonts, makeStyles, radius, space, useColors } from '../../../theme';

const stickerTypes = ['image/png', 'image/apng', 'image/webp', 'image/gif'];
const kb = STICKER_MAX_BYTES / 1024;

interface Values {
  name: string;
  emoji: string;
  description: string;
}

const emptyValues: Values = { name: '', emoji: '', description: '' };

function validate(values: Values) {
  const parsed = stickerFieldsSchema.safeParse(values);
  const errors = parsed.success ? {} : issuesByField(parsed.error);
  if (!values.emoji) errors.emoji = i18next.t('serverTools.stickers.emojiRequired');
  return { ok: parsed.success && !!values.emoji, errors };
}

function StickerFields({ values, errors, onChange }: { values: Values; errors: FieldErrors; onChange: (patch: Partial<Values>) => void }) {
  const { t } = useTranslation();
  return (
    <>
      <Field label={t('serverTools.stickers.name')} value={values.name} onChangeText={(name) => onChange({ name })} maxLength={30} error={errors.name} />
      <EmojiField
        label={t('serverTools.stickers.emoji')}
        value={values.emoji || null}
        placeholder={t('serverTools.stickers.pickEmoji')}
        error={errors.emoji}
        onChange={(emoji) => onChange({ emoji })}
      />
      <View style={{ gap: space.xs }}>
        <Field
          label={t('serverTools.stickers.about')}
          value={values.description}
          onChangeText={(description) => onChange({ description })}
          maxLength={100}
          error={errors.description}
        />
        <Hint>{t('serverTools.stickers.aboutHint')}</Hint>
      </View>
    </>
  );
}

function StickerSheet({ serverId, sticker, onClose }: { serverId: string; sticker: ServerSticker; onClose: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const { height } = useWindowDimensions();
  const [values, setValues] = useState<Values>({ name: sticker.name, emoji: sticker.emoji, description: sticker.description ?? '' });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const check = validate(values);
    setErrors(check.errors);
    if (!check.ok) return;
    setBusy(true);
    try {
      const { sticker: saved } = await api<{ sticker: ServerSticker }>(`/api/servers/${serverId}/stickers/${sticker.id}`, {
        method: 'PATCH',
        body: values,
      });
      updateList<ServerSticker>(stickerKey(serverId), (list) => upsertIn(list, saved));
      onClose();
    } catch (err) {
      setErrors(requestErrors(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = () =>
    confirmAction(t('serverTools.stickers.deleteTitle'), t('serverTools.stickers.deleteMessage', { name: sticker.name }), t('actions.delete'), () =>
      void attempt(t('serverTools.stickers.deleteTitle'), async () => {
        await api<void>(`/api/servers/${serverId}/stickers/${sticker.id}`, { method: 'DELETE' });
        updateList<ServerSticker>(stickerKey(serverId), (list) => list.filter((s) => s.id !== sticker.id));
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
          <SheetHeader title={t('serverTools.stickers.editTitle')} onBack={() => setEditing(false)} />
          <View style={styles.formBody}>
            <View style={styles.preview}>
              <Image source={{ uri: absoluteUrl(sticker.url) }} resizeMode="contain" style={styles.previewImage} />
            </View>
            <StickerFields values={values} errors={errors} onChange={(patch) => setValues((v) => ({ ...v, ...patch }))} />
            {errors[''] && <ErrorText>{errors['']}</ErrorText>}
            <Button title={t('actions.save')} busy={busy} onPress={() => void save()} />
          </View>
        </ScrollView>
      ) : (
        <>
          <SheetHeader
            leading={<Image source={{ uri: absoluteUrl(sticker.url) }} resizeMode="contain" style={styles.headerImage} />}
            title={sticker.name}
            subtitle={[sticker.emoji, sticker.description].filter(Boolean).join('  ')}
          />
          <SheetGroup>
            <SheetItem icon="pencil" label={t('serverTools.stickers.editTitle')} onPress={() => setEditing(true)} />
          </SheetGroup>
          <SheetGroup>
            <SheetItem icon="trash" label={t('serverTools.stickers.deleteTitle')} danger onPress={remove} />
          </SheetGroup>
        </>
      )}
    </Sheet>
  );
}

function Stickers({ server }: { server: ServerDetail }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const stickers = useStickers(server.id);
  const [file, setFile] = useState<{ uri: string; name: string; type: string } | null>(null);
  const [values, setValues] = useState(emptyValues);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<ServerSticker | null>(null);
  const count = stickers.data?.length ?? 0;
  const full = count >= STICKERS_PER_SERVER;

  const pick = async () => {
    try {
      const result = await launchImageLibrary({ mediaTypes: ['images'], quality: 1 });
      const asset = result.assets?.[0];
      if (result.canceled || !asset) return;
      const type = asset.mimeType ?? '';
      const problem = !stickerTypes.includes(type)
        ? t('serverTools.stickers.fileType')
        : asset.fileSize && asset.fileSize > STICKER_MAX_BYTES
          ? t('serverTools.stickers.fileTooLarge', { kb })
          : null;
      setErrors(problem ? { sticker: problem } : {});
      if (problem) return setFile(null);
      const fileName = asset.fileName ?? 'sticker.png';
      setFile({ uri: asset.uri, name: fileName, type });
      if (!values.name) setValues((v) => ({ ...v, name: fileName.replace(/\.[^.]+$/, '').slice(0, 30) }));
    } catch (err) {
      Alert.alert(t('serverTools.stickers.upload'), errorText(err));
    }
  };

  const add = async () => {
    const check = validate(values);
    if (!file) check.errors.sticker = t('serverTools.stickers.fileRequired');
    setErrors(check.errors);
    if (!file || !check.ok) return;
    setBusy(true);
    try {
      const body = fileForm('sticker', file);
      body.append('name', values.name.trim());
      body.append('emoji', values.emoji);
      body.append('description', values.description.trim());
      const { sticker } = await upload<{ sticker: ServerSticker }>(`/api/servers/${server.id}/stickers`, body);
      updateList<ServerSticker>(stickerKey(server.id), (list) => upsertIn(list, sticker));
      setFile(null);
      setValues(emptyValues);
    } catch (err) {
      setErrors(requestErrors(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsScreen title={t('serverTools.stickers.title')} subtitle={server.name}>
      <Hint>{t('serverTools.stickers.description')}</Hint>
      <View style={{ gap: space.md }}>
        <View style={styles.tileRow}>
          <UploadTile uri={file?.uri ?? null} size={128} label={t('serverTools.stickers.upload')} invalid={!!errors.sticker} onPress={() => void pick()} />
        </View>
        <StickerFields values={values} errors={errors} onChange={(patch) => setValues((v) => ({ ...v, ...patch }))} />
        {(errors.sticker ?? errors['']) && <ErrorText>{errors.sticker ?? errors['']}</ErrorText>}
        <Button title={t('serverTools.stickers.add')} busy={busy} disabled={full || !stickers.data} onPress={() => void add()} />
        <Hint>{full ? t('serverTools.stickers.full') : t('serverTools.stickers.fileHint', { kb, max: STICKERS_PER_SERVER })}</Hint>
      </View>
      {stickers.isPending ? (
        <ListSkeleton rows={4} />
      ) : stickers.isError ? (
        <QueryError error={stickers.error} onRetry={() => void stickers.refetch()} />
      ) : count === 0 ? (
        <EmptyState title={t('serverTools.stickers.empty')} text={t('serverTools.stickers.emptyText')} />
      ) : (
        <Section title={t('serverTools.stickers.count', { count, max: STICKERS_PER_SERVER })}>
          <View style={styles.grid}>
            {[...stickers.data].sort(byName).map((sticker) => (
              <Pressable
                key={sticker.id}
                accessibilityRole="button"
                accessibilityLabel={sticker.name}
                onPress={() => setSelected(sticker)}
                onLongPress={withHaptics(() => setSelected(sticker))}
                style={({ pressed }) => [styles.cell, pressed && { backgroundColor: colors.hover }]}
              >
                <View style={styles.cellImageBox}>
                  <Image source={{ uri: absoluteUrl(sticker.url) }} resizeMode="contain" style={styles.cellImage} />
                </View>
                <View style={styles.cellLabel}>
                  <Text style={styles.cellEmoji}>{sticker.emoji}</Text>
                  <Text numberOfLines={1} style={styles.cellName}>
                    {sticker.name}
                  </Text>
                </View>
              </Pressable>
            ))}
          </View>
        </Section>
      )}
      {selected && <StickerSheet key={selected.id} serverId={server.id} sticker={selected} onClose={() => setSelected(null)} />}
    </SettingsScreen>
  );
}

export default function StickerSettings() {
  const { t } = useTranslation();
  return (
    <SettingsGate section="stickers" title={t('serverTools.stickers.title')}>
      {(server) => <Stickers server={server} />}
    </SettingsGate>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  tileRow: { alignItems: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', padding: space.xs },
  cell: { width: '33.333%', padding: space.xs, gap: space.xs, borderRadius: radius.lg },
  cellImageBox: { aspectRatio: 1, alignItems: 'center', justifyContent: 'center', borderRadius: radius.md, backgroundColor: colors.sunken, padding: space.sm },
  cellImage: { width: '100%', height: '100%' },
  cellLabel: { flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingHorizontal: 2, minWidth: 0 },
  cellEmoji: { fontSize: font.sm },
  cellName: { flex: 1, minWidth: 0, color: colors.text, fontSize: font.sm, fontFamily: fonts.medium },
  headerImage: { width: 44, height: 44 },
  formBody: { paddingHorizontal: space.lg, paddingTop: space.sm, gap: space.md },
  preview: { alignItems: 'center', padding: space.md, borderRadius: radius.lg, backgroundColor: colors.sunken },
  previewImage: { width: 112, height: 112 },
}));
