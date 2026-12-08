import {
  createChannelSchema,
  hasPermission,
  hasVoiceRoom,
  normalizeTextChannelName,
  Permission,
  type ChannelResponse,
  type ChannelType,
  type ServerDetail,
} from '@sisoda/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Alert } from '../../dialog';
import { api, errorText } from '../../api';
import { CategorySheet, channelTypes, refreshServer, ScopeFallback, userLimitOf, UserLimitField } from '../../channelSettings';
import { LinkRow, Section, SettingsScreen } from '../../components/SettingsList';
import { Button, ErrorText, Field, Icon, ToggleRow } from '../../components/ui';
import { issuesByField, requestErrors, type FieldErrors } from '../../forms';
import { openLocation } from '../../navigation';
import { channelTypeIcons, useServer } from '../../servers';
import { font, fonts, makeStyles, radius, space, useColors } from '../../theme';

export default function ChannelCreate() {
  const { t } = useTranslation();
  const { serverId, categoryId } = useLocalSearchParams<{ serverId: string; categoryId?: string }>();
  const server = useServer(serverId);
  if (!server.data || !hasPermission(server.data.permissions, Permission.MANAGE_CHANNELS)) {
    return <ScopeFallback title={t('channelSettings.createChannel')} server={server} gone={t('channelSettings.noAccess')} />;
  }
  return <CreateForm server={server.data} initialCategoryId={server.data.categories.some((c) => c.id === categoryId) ? categoryId! : null} />;
}

function CreateForm({ server, initialCategoryId }: { server: ServerDetail; initialCategoryId: string | null }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [type, setType] = useState<ChannelType>('TEXT');
  const [name, setName] = useState('');
  const [userLimit, setUserLimit] = useState('0');
  const [categoryId, setCategoryId] = useState(initialCategoryId);
  const [isPrivate, setPrivate] = useState(false);
  const [pickingCategory, setPickingCategory] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const voice = hasVoiceRoom(type);
  const normalized = normalizeTextChannelName(name);
  // Hiding it from @everyone would hide it from a creator who sees channels only through roles.
  const canPrivate = hasPermission(server.permissions, Permission.ADMINISTRATOR);
  const category = server.categories.find((c) => c.id === categoryId);

  const create = async () => {
    const parsed = createChannelSchema.safeParse({ name, type, categoryId, userLimit: voice ? userLimitOf(userLimit) : undefined });
    const fields = parsed.success ? {} : issuesByField(parsed.error);
    if (parsed.success && !voice && !normalized) fields.name = t('channelSettings.nameEmpty');
    setErrors(fields);
    if (!parsed.success || fields.name) return;
    setBusy(true);
    try {
      const { channel } = await api<ChannelResponse>(`/api/servers/${server.id}/channels`, { method: 'POST', body: parsed.data });
      const everyone = server.roles.find((r) => r.isDefault);
      // The channel exists by now, so a failure here is reported without sending the form again.
      const madePrivate =
        isPrivate &&
        !!everyone &&
        (await api<unknown>(`/api/channels/${channel.id}/overwrites`, {
          method: 'PUT',
          body: { roleId: everyone.id, allow: '0', deny: Permission.VIEW_CHANNEL.toString() },
        }).then(
          () => true,
          (err: unknown) => {
            Alert.alert(t('channelSettings.private'), t('channelSettings.privateFailed', { error: errorText(err) }));
            return false;
          },
        ));
      await refreshServer(server.id);
      if (!hasVoiceRoom(channel.type)) openLocation({ serverId: server.id, channelId: channel.id });
      if (madePrivate) router.replace({ pathname: '/channel-permissions', params: { serverId: server.id, channelId: channel.id } });
      else router.back();
    } catch (err) {
      setErrors(requestErrors(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsScreen title={t('channelSettings.createChannel')} subtitle={server.name} close>
      <Section title={t('channelSettings.channelType')} radio>
        {channelTypes.map((value) => {
          const selected = type === value;
          return (
            <Pressable
              key={value}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected }}
              onPress={() => setType(value)}
              style={({ pressed }) => [styles.type, pressed && { backgroundColor: colors.hover }, selected && styles.typeSelected]}
            >
              <View style={[styles.typeIcon, selected && { backgroundColor: colors.accentSoft }]}>
                <Icon name={channelTypeIcons[value]} size={20} color={selected ? colors.accent : colors.muted} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.typeTitle}>{t(`channelSettings.types.${value}`)}</Text>
                <Text numberOfLines={2} style={styles.typeHint}>
                  {t(`channelSettings.typeHints.${value}`)}
                </Text>
              </View>
              <View style={[styles.radio, selected && styles.radioOn]}>{selected && <View style={styles.radioDot} />}</View>
            </Pressable>
          );
        })}
      </Section>

      <View style={styles.fields}>
        <View style={{ gap: space.xs }}>
          <Field
            label={t('channelSettings.channelName')}
            value={name}
            onChangeText={setName}
            placeholder={t(voice ? 'channelSettings.voicePlaceholder' : 'channelSettings.textPlaceholder')}
            autoCapitalize={voice ? 'sentences' : 'none'}
            autoCorrect={false}
            autoFocus
            maxLength={100}
            error={errors.name}
          />
          {!voice && name.trim() !== '' && (
            <Text style={styles.preview}>
              {t('channelSettings.namePreview')} <Text style={styles.slug}>#{normalized}</Text>
            </Text>
          )}
          {type === 'ANNOUNCEMENT' && <Text style={styles.preview}>{t('channelSettings.announcementHint')}</Text>}
        </View>
        {voice && <UserLimitField stage={type === 'STAGE'} value={userLimit} onChange={setUserLimit} error={errors.userLimit} />}
      </View>

      <Section>
        <LinkRow
          icon="folder"
          label={t('channelSettings.category')}
          value={category?.name ?? t('channelSettings.uncategorized')}
          onPress={() => setPickingCategory(true)}
        />
        {canPrivate && <ToggleRow label={t('channelSettings.private')} hint={t('channelSettings.privateHint')} value={isPrivate} onChange={setPrivate} />}
      </Section>

      {(errors[''] ?? errors.categoryId) && <ErrorText>{errors[''] ?? errors.categoryId}</ErrorText>}
      <Button title={t('channelSettings.create')} busy={busy} onPress={() => void create()} />

      <CategorySheet
        visible={pickingCategory}
        categories={server.categories}
        value={categoryId}
        onPick={setCategoryId}
        onClose={() => setPickingCategory(false)}
      />
    </SettingsScreen>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  type: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    minHeight: 64,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    borderWidth: 1.5,
    borderColor: 'transparent',
    borderRadius: radius.xl,
  },
  typeSelected: { borderColor: colors.accent },
  typeIcon: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' },
  typeTitle: { color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
  typeHint: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular, lineHeight: 16 },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: colors.fieldBorder, alignItems: 'center', justifyContent: 'center' },
  radioOn: { borderColor: colors.accent },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.accent },
  fields: { gap: space.lg },
  preview: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19 },
  slug: { color: colors.text, fontFamily: fonts.mono },
}));
