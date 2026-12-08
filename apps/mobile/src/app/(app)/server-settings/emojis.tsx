import { EMOJI_MAX_BYTES, emojiNameSchema, EMOJIS_PER_SERVER, type ServerDetail, type ServerEmoji } from '@sisoda/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { Alert } from '../../../dialog';
import { api, errorText, fileForm, upload } from '../../../api';
import { useEmojis } from '../../../community';
import { Section, SettingsScreen } from '../../../components/SettingsList';
import { Button, copyText, EmptyState, ErrorText, Field, ListSkeleton, Sheet, SheetGroup, SheetHeader, SheetItem, withHaptics, launchImageLibrary } from '../../../components/ui';
import { absoluteUrl } from '../../../config';
import { requestErrors, type FieldErrors } from '../../../forms';
import { issueMessage } from '../../../i18n';
import { SettingsGate } from '../../../serverSettings';
import { attempt, byName, confirmAction, emojiKey, Hint, QueryError, updateList, UploadTile, upsertIn } from '../../../serverTools';
import { font, fonts, makeStyles, radius, space, useColors } from '../../../theme';

const emojiTypes = ['image/png', 'image/gif', 'image/webp', 'image/jpeg'];
const kb = EMOJI_MAX_BYTES / 1024;
const emojiNameFrom = (filename: string) =>
  filename
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-zA-Z0-9_]+/g, '_')
    .slice(0, 32);

interface Picked {
  uri: string;
  name: string;
  type: string;
}

function EmojiSheet({ serverId, emoji, onClose }: { serverId: string; emoji: ServerEmoji; onClose: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);

  const rename = async () => {
    const parsed = emojiNameSchema.safeParse(name.trim());
    if (!parsed.success) return setErrors({ name: issueMessage(parsed.error.issues[0]?.message ?? '') });
    setErrors({});
    setBusy(true);
    try {
      const { emoji: saved } = await api<{ emoji: ServerEmoji }>(`/api/servers/${serverId}/emojis/${emoji.id}`, { method: 'PATCH', body: { name: parsed.data } });
      updateList<ServerEmoji>(emojiKey(serverId), (list) => upsertIn(list, saved));
      onClose();
    } catch (err) {
      setErrors(requestErrors(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = () =>
    confirmAction(t('serverTools.emojis.delete'), t('serverTools.emojis.deleteMessage', { name: emoji.name }), t('actions.delete'), () =>
      void attempt(t('serverTools.emojis.delete'), async () => {
        await api<void>(`/api/servers/${serverId}/emojis/${emoji.id}`, { method: 'DELETE' });
        updateList<ServerEmoji>(emojiKey(serverId), (list) => list.filter((e) => e.id !== emoji.id));
        onClose();
      }),
    );

  return (
    <Sheet visible onClose={onClose}>
      {renaming ? (
        <View style={styles.form}>
          <SheetHeader title={t('serverTools.emojis.renameTitle')} onBack={() => setRenaming(false)} />
          <View style={styles.formBody}>
            <Field
              label={t('serverTools.emojis.name')}
              value={name}
              onChangeText={setName}
              autoFocus
              autoCapitalize="none"
              autoCorrect={false}
              maxLength={32}
              error={errors.name}
            />
            {errors[''] && <ErrorText>{errors['']}</ErrorText>}
            <Button title={t('actions.save')} busy={busy} onPress={() => void rename()} />
          </View>
        </View>
      ) : (
        <>
          <SheetHeader
            leading={<Image source={{ uri: absoluteUrl(emoji.url) }} resizeMode="contain" style={styles.headerImage} />}
            title={`:${emoji.name}:`}
          />
          <SheetGroup>
            <SheetItem
              icon="pencil"
              label={t('serverTools.emojis.rename')}
              onPress={() => {
                setName(emoji.name);
                setRenaming(true);
              }}
            />
            <SheetItem
              icon="copy"
              label={t('serverTools.emojis.copyCode')}
              onPress={() => {
                void copyText(`:${emoji.name}:`);
                onClose();
              }}
            />
          </SheetGroup>
          <SheetGroup>
            <SheetItem icon="trash" label={t('serverTools.emojis.delete')} danger onPress={remove} />
          </SheetGroup>
        </>
      )}
    </Sheet>
  );
}

function Emojis({ server }: { server: ServerDetail }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const emojis = useEmojis(server.id);
  const [file, setFile] = useState<Picked | null>(null);
  const [name, setName] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<ServerEmoji | null>(null);
  const count = emojis.data?.length ?? 0;
  const full = count >= EMOJIS_PER_SERVER;

  const pick = async () => {
    try {
      const result = await launchImageLibrary({ mediaTypes: ['images'], quality: 1 });
      const asset = result.assets?.[0];
      if (result.canceled || !asset) return;
      const type = asset.mimeType ?? '';
      const problem = !emojiTypes.includes(type)
        ? t('serverTools.emojis.fileType')
        : asset.fileSize && asset.fileSize > EMOJI_MAX_BYTES
          ? t('serverTools.emojis.fileTooLarge', { kb })
          : null;
      setErrors(problem ? { file: problem } : {});
      if (problem) return setFile(null);
      const fileName = asset.fileName ?? 'emoji';
      setFile({ uri: asset.uri, name: fileName, type });
      if (!name) setName(emojiNameFrom(fileName));
    } catch (err) {
      Alert.alert(t('serverTools.emojis.upload'), errorText(err));
    }
  };

  const add = async () => {
    const parsed = emojiNameSchema.safeParse(name.trim());
    const next: FieldErrors = {};
    if (!file) next.file = t('serverTools.emojis.fileRequired');
    if (!parsed.success) next.name = issueMessage(parsed.error.issues[0]?.message ?? '');
    setErrors(next);
    if (!file || !parsed.success) return;
    setBusy(true);
    try {
      const body = fileForm('emoji', file);
      body.append('name', parsed.data);
      const { emoji } = await upload<{ emoji: ServerEmoji }>(`/api/servers/${server.id}/emojis`, body);
      updateList<ServerEmoji>(emojiKey(server.id), (list) => upsertIn(list, emoji));
      setFile(null);
      setName('');
    } catch (err) {
      setErrors(requestErrors(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsScreen title={t('serverTools.emojis.title')} subtitle={server.name}>
      <Hint>{t('serverTools.emojis.description')}</Hint>
      <View style={{ gap: space.md }}>
        <View style={styles.uploadRow}>
          <UploadTile uri={file?.uri ?? null} size={72} label={t('serverTools.emojis.upload')} invalid={!!errors.file} onPress={() => void pick()} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Field
              label={t('serverTools.emojis.name')}
              value={name}
              onChangeText={setName}
              autoCapitalize="none"
              autoCorrect={false}
              maxLength={32}
              error={errors.name}
            />
          </View>
        </View>
        {(errors.file ?? errors['']) && <ErrorText>{errors.file ?? errors['']}</ErrorText>}
        <Button title={t('serverTools.emojis.add')} busy={busy} disabled={full || !emojis.data} onPress={() => void add()} />
        <Hint>{full ? t('serverTools.emojis.full') : t('serverTools.emojis.fileHint', { kb, max: EMOJIS_PER_SERVER })}</Hint>
      </View>
      {emojis.isPending ? (
        <ListSkeleton rows={4} />
      ) : emojis.isError ? (
        <QueryError error={emojis.error} onRetry={() => void emojis.refetch()} />
      ) : count === 0 ? (
        <EmptyState title={t('serverTools.emojis.empty')} text={t('serverTools.emojis.emptyText')} />
      ) : (
        <Section title={t('serverTools.emojis.count', { count, max: EMOJIS_PER_SERVER })}>
          <View style={styles.grid}>
            {[...emojis.data].sort(byName).map((emoji) => (
              <Pressable
                key={emoji.id}
                accessibilityRole="button"
                accessibilityLabel={`:${emoji.name}:`}
                onPress={() => setSelected(emoji)}
                onLongPress={withHaptics(() => setSelected(emoji))}
                style={({ pressed }) => [styles.cell, pressed && { backgroundColor: colors.hover }]}
              >
                <Image source={{ uri: absoluteUrl(emoji.url) }} resizeMode="contain" style={styles.cellImage} />
                <Text numberOfLines={1} style={styles.cellName}>
                  {emoji.name}
                </Text>
              </Pressable>
            ))}
          </View>
        </Section>
      )}
      {selected && <EmojiSheet key={selected.id} serverId={server.id} emoji={selected} onClose={() => setSelected(null)} />}
    </SettingsScreen>
  );
}

export default function EmojiSettings() {
  const { t } = useTranslation();
  return (
    <SettingsGate section="emojis" title={t('serverTools.emojis.title')}>
      {(server) => <Emojis server={server} />}
    </SettingsGate>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  uploadRow: { flexDirection: 'row', alignItems: 'flex-end', gap: space.md },
  grid: { flexDirection: 'row', flexWrap: 'wrap', padding: space.xs },
  cell: { width: '25%', alignItems: 'center', gap: space.xs, paddingVertical: space.md, paddingHorizontal: space.xs, borderRadius: radius.lg },
  cellImage: { width: 40, height: 40 },
  cellName: { maxWidth: '100%', color: colors.muted, fontSize: font.xs, fontFamily: fonts.mono },
  headerImage: { width: 40, height: 40 },
  form: { paddingBottom: space.sm },
  formBody: { paddingHorizontal: space.lg, paddingTop: space.sm, gap: space.md },
}));
