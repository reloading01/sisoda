import {
  BANNER_MAX_BYTES,
  isTextChannelType,
  SERVER_DESCRIPTION_MAX,
  SERVER_ICON_MAX_BYTES,
  SERVER_ICON_TYPES,
  updateServerSchema,
  type ServerDetail,
  type ServerResponse,
} from '@sisoda/shared';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Alert } from '../../../dialog';
import { api, errorText, fileForm, queryClient, upload, useCurrentUser } from '../../../api';
import { LinkRow, Option, Section, SettingsScreen } from '../../../components/SettingsList';
import { Button, ErrorText, Field, Icon, ServerIcon, Sheet, sheetScroll, ToggleRow } from '../../../components/ui';
import { patchServer } from '../../../serverAdmin';
import { absoluteUrl } from '../../../config';
import { issuesByField, requestErrors, type FieldErrors } from '../../../forms';
import { upper } from '../../../i18n';
import { saveBarSpace, SaveBar, SettingsGate } from '../../../serverSettings';
import { forgetServer, serverKeys, upsertServer } from '../../../servers';
import { font, fonts, makeStyles, radius, space, useColors } from '../../../theme';
import { cropField, pickAndCrop } from '../../../components/ImageCrop';

type Values = { name: string; description: string; rulesText: string };
type ImageKind = 'icon' | 'banner';

const imageRules = {
  icon: { maxBytes: SERVER_ICON_MAX_BYTES, typeError: 'serverSettings.iconType', sizeError: 'serverSettings.iconSize' },
  banner: { maxBytes: BANNER_MAX_BYTES, typeError: 'serverSettings.banner.type', sizeError: 'serverSettings.banner.size' },
};

function DeleteServerSheet({ server, visible, onClose }: { server: ServerDetail; visible: boolean; onClose: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const close = () => {
    setTyped('');
    setError(null);
    onClose();
  };
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await api<void>(`/api/servers/${server.id}`, { method: 'DELETE' });
      onClose();
      router.dismissTo('/');
      forgetServer(server.id);
      Alert.alert(t('serverSettings.deleteServer'), t('serverSettings.deleteServerDone', { name: server.name }));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet visible={visible} onClose={close}>
      <ScrollView showsVerticalScrollIndicator={false} style={sheetScroll} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.sheet}>
        <Text style={styles.sheetTitle}>{t('serverSettings.deleteServer')}</Text>
        <Text style={styles.sheetText}>
          {t('serverSettings.deleteServerConfirm')} <Text style={styles.strong}>{server.name}</Text>
        </Text>
        <Field label={t('serverSettings.serverName')} value={typed} onChangeText={setTyped} autoCorrect={false} autoComplete="off" />
        {error && <ErrorText>{error}</ErrorText>}
        <Button
          title={t('serverSettings.deleteServer')}
          variant="danger"
          busy={busy}
          disabled={typed.trim() !== server.name}
          onPress={() => void remove()}
        />
      </ScrollView>
    </Sheet>
  );
}

// System messages, default notifications and the tag save on each change.
function ServerBehavior({ server }: { server: ServerDetail }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [tag, setTag] = useState(server.tag ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await patchServer(server.id, body);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const textChannels = server.channels.filter((c) => isTextChannelType(c.type));
  return (
    <>
      <Section title={t('serverAdmin.system.title')} hint={t('serverAdmin.system.intro')} radio>
        <Option label={t('serverAdmin.system.noChannel')} selected={!server.systemChannelId} onPress={() => void set({ systemChannelId: null })} />
        {textChannels.map((c) => (
          <Option key={c.id} label={`#${c.name}`} selected={server.systemChannelId === c.id} onPress={() => void set({ systemChannelId: c.id })} />
        ))}
      </Section>
      {server.systemChannelId && (
        <Section>
          <ToggleRow
            label={t('serverAdmin.system.joinMessages')}
            hint={t('serverAdmin.system.joinMessagesHint')}
            value={server.joinMessages}
            onChange={(joinMessages) => void set({ joinMessages })}
          />
        </Section>
      )}
      <Section title={t('serverAdmin.defaultNotifications.title')} hint={t('serverAdmin.defaultNotifications.intro')} radio>
        {(['ALL', 'MENTIONS'] as const).map((level) => (
          <Option
            key={level}
            label={t(`serverAdmin.defaultNotifications.levels.${level}`)}
            selected={server.defaultNotificationLevel === level}
            onPress={() => void set({ defaultNotificationLevel: level })}
          />
        ))}
      </Section>
      <View style={{ gap: space.xs }}>
        <Text style={styles.section}>{t('serverAdmin.tag.title')}</Text>
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: space.sm }}>
          <View style={{ flex: 1 }}>
            <Field label={t('serverAdmin.tag.label')} value={tag} onChangeText={setTag} maxLength={4} autoCapitalize="characters" autoCorrect={false} />
          </View>
          <Button
            title={t('serverAdmin.tag.save')}
            variant="secondary"
            busy={busy}
            disabled={tag.trim() === (server.tag ?? '')}
            onPress={() => void set({ tag: tag.trim() || null })}
          />
        </View>
        <Text style={styles.hint}>{t('serverAdmin.tag.intro')}</Text>
      </View>
      {error && <ErrorText>{error}</ErrorText>}
    </>
  );
}

function Overview({ server }: { server: ServerDetail }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const initial: Values = { name: server.name, description: server.description ?? '', rulesText: server.rulesText ?? '' };
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [saving, setSaving] = useState(false);
  const [busyImage, setBusyImage] = useState<ImageKind | null>(null);
  const [deleting, setDeleting] = useState(false);
  const changed = (Object.keys(values) as (keyof Values)[]).filter((key) => values[key] !== initial[key]);

  const edit = (key: keyof Values) => (value: string) => setValues((current) => ({ ...current, [key]: value }));

  const save = async () => {
    const parsed = updateServerSchema.safeParse(Object.fromEntries(changed.map((key) => [key, values[key]])));
    if (!parsed.success) return setErrors(issuesByField(parsed.error));
    setErrors({});
    setSaving(true);
    try {
      const { server: updated } = await api<ServerResponse>(`/api/servers/${server.id}`, { method: 'PATCH', body: parsed.data });
      upsertServer(updated);
      await queryClient.invalidateQueries({ queryKey: serverKeys.detail(server.id) });
      setValues({
        name: parsed.data.name ?? values.name,
        description: parsed.data.description === undefined ? values.description : (parsed.data.description ?? ''),
        rulesText: parsed.data.rulesText === undefined ? values.rulesText : (parsed.data.rulesText ?? ''),
      });
    } catch (err) {
      setErrors(requestErrors(err));
    } finally {
      setSaving(false);
    }
  };

  const pick = async (kind: ImageKind) => {
    const rules = imageRules[kind];
    const title = t(kind === 'icon' ? 'serverSettings.icon' : 'serverSettings.banner.title');
    try {
      const picked = await pickAndCrop(kind === 'icon' ? 'square' : 'banner');
      if (!picked) return;
      const { asset } = picked;
      const type = asset.mimeType ?? 'image/jpeg';
      if (!(SERVER_ICON_TYPES as readonly string[]).includes(type)) return Alert.alert(title, t(rules.typeError));
      if (asset.fileSize && asset.fileSize > rules.maxBytes) return Alert.alert(title, t(rules.sizeError, { mb: rules.maxBytes / 1024 / 1024 }));
      setBusyImage(kind);
      const form = fileForm(kind, { uri: asset.uri, name: asset.fileName ?? `${kind}.jpg`, type });
      form.append('crop', cropField(picked.crop));
      const { server: updated } = await upload<ServerResponse>(`/api/servers/${server.id}/${kind}`, form, 'PUT');
      upsertServer(updated);
    } catch (err) {
      Alert.alert(title, errorText(err));
    } finally {
      setBusyImage(null);
    }
  };

  const removeImage = async (kind: ImageKind) => {
    setBusyImage(kind);
    try {
      const { server: updated } = await api<ServerResponse>(`/api/servers/${server.id}/${kind}`, { method: 'DELETE' });
      upsertServer(updated);
    } catch (err) {
      Alert.alert(t(kind === 'icon' ? 'serverSettings.icon' : 'serverSettings.banner.title'), errorText(err));
    } finally {
      setBusyImage(null);
    }
  };

  return (
    <View style={{ flex: 1 }}>
      <SettingsScreen title={t('serverSettings.general')} subtitle={server.name}>
        <View style={styles.iconRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('serverSettings.changeIcon')}
            disabled={busyImage !== null}
            onPress={() => void pick('icon')}
          >
            <ServerIcon server={server} size={88} />
            <View style={styles.badge}>
              {busyImage === 'icon' ? <ActivityIndicator size="small" color={colors.accentFg} /> : <Icon name="pencil" size={14} color={colors.accentFg} />}
            </View>
          </Pressable>
          <View style={{ flex: 1, minWidth: 0, gap: space.xs }}>
            <Text style={styles.label}>{upper(t('serverSettings.icon'))}</Text>
            <Text style={styles.hint}>{t('serverSettings.iconHint')}</Text>
            {server.iconUrl && (
              <Pressable accessibilityRole="button" hitSlop={8} disabled={busyImage !== null} onPress={() => void removeImage('icon')}>
                <Text style={styles.remove}>{t('serverSettings.removeIcon')}</Text>
              </Pressable>
            )}
          </View>
        </View>

        <View style={{ gap: space.sm }}>
          <Text style={styles.label}>{upper(t('serverSettings.banner.title'))}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('serverSettings.banner.upload')}
            disabled={busyImage !== null}
            onPress={() => void pick('banner')}
            style={[styles.banner, !server.bannerUrl && styles.bannerEmpty]}
          >
            {server.bannerUrl ? (
              <Image source={{ uri: absoluteUrl(server.bannerUrl) }} style={StyleSheet.absoluteFill} />
            ) : (
              <>
                <Icon name="image" size={22} color={colors.faint} />
                <Text style={styles.hint}>{t('serverSettings.banner.none')}</Text>
              </>
            )}
            {busyImage === 'banner' && <ActivityIndicator style={styles.bannerBusy} color={colors.white} />}
          </Pressable>
          <Text style={styles.hint}>{t('serverSettings.banner.hint')}</Text>
          <View style={styles.bannerActions}>
            <Button
              title={t('serverSettings.banner.upload')}
              variant="secondary"
              disabled={busyImage !== null}
              onPress={() => void pick('banner')}
            />
            {server.bannerUrl && (
              <Button
                title={t('serverSettings.banner.remove')}
                variant="danger"
                disabled={busyImage !== null}
                onPress={() => void removeImage('banner')}
              />
            )}
          </View>
        </View>

        <Field label={t('serverSettings.serverName')} value={values.name} onChangeText={edit('name')} maxLength={100} error={errors.name} />
        <View style={{ gap: space.xs }}>
          <Field
            label={t('serverSettings.description')}
            value={values.description}
            onChangeText={edit('description')}
            maxLength={SERVER_DESCRIPTION_MAX}
            multiline
            style={[styles.multiline, { minHeight: 96 }]}
            error={errors.description}
          />
          <Text style={styles.hint}>{t('serverSettings.descriptionHint', { max: SERVER_DESCRIPTION_MAX })}</Text>
        </View>

        <View style={{ gap: space.xs }}>
          <Text style={styles.section}>{t('serverSettings.welcome')}</Text>
          <Field
            label={t('serverSettings.rulesLabel')}
            value={values.rulesText}
            onChangeText={edit('rulesText')}
            maxLength={4000}
            multiline
            style={[styles.multiline, { minHeight: 180 }]}
            error={errors.rulesText}
          />
          <Text style={styles.hint}>{t('serverSettings.rulesHint')}</Text>
        </View>
        {errors[''] && <ErrorText>{errors['']}</ErrorText>}

        <ServerBehavior server={server} />

        {server.ownerId === me.id && (
          <Section hint={t('serverSettings.deleteServerHint')}>
            <LinkRow icon="trash" label={t('serverSettings.deleteServer')} danger onPress={() => setDeleting(true)} />
          </Section>
        )}
        {changed.length > 0 && <View style={{ height: saveBarSpace }} />}
      </SettingsScreen>
      <SaveBar
        visible={changed.length > 0}
        busy={saving}
        onSave={() => void save()}
        onReset={() => {
          setErrors({});
          setValues(initial);
        }}
      />
      <DeleteServerSheet server={server} visible={deleting} onClose={() => setDeleting(false)} />
    </View>
  );
}

export default function ServerOverview() {
  const { t } = useTranslation();
  return (
    <SettingsGate section="overview" title={t('serverSettings.general')}>
      {(server) => <Overview server={server} />}
    </SettingsGate>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  iconRow: { flexDirection: 'row', alignItems: 'center', gap: space.lg },
  badge: {
    position: 'absolute',
    right: -4,
    bottom: -4,
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: colors.accent,
    borderWidth: 3,
    borderColor: colors.base,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5 },
  section: { color: colors.text, fontSize: font.lg, fontFamily: fonts.bold, marginBottom: space.xs },
  hint: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, lineHeight: 16 },
  remove: { color: colors.danger, fontSize: font.sm, fontFamily: fonts.semibold, paddingVertical: space.xs },
  banner: { aspectRatio: 5 / 2, borderRadius: radius.xl, overflow: 'hidden', backgroundColor: colors.raised },
  bannerBusy: { ...StyleSheet.absoluteFill, backgroundColor: colors.scrim },
  bannerEmpty: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.xs,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.fieldBorder,
  },
  bannerActions: { flexDirection: 'row', gap: space.sm },
  multiline: {
    textAlignVertical: 'top',
    paddingTop: space.md,
    backgroundColor: colors.field,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.lg,
    paddingHorizontal: space.md,
    color: colors.text,
    fontSize: font.base,
    fontFamily: fonts.regular,
  },
  sheet: { paddingHorizontal: space.lg, paddingBottom: space.md, gap: space.md },
  sheetTitle: { color: colors.text, fontSize: font.lg, fontFamily: fonts.bold },
  sheetText: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19 },
  strong: { color: colors.text, fontFamily: fonts.semibold },
}));
