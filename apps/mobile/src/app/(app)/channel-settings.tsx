import {
  canArchiveChannelType,
  hasPermission,
  hasVoiceRoom,
  isTextChannelType,
  normalizeTextChannelName,
  Permission,
  updateChannelSchema,
  type Channel,
  type ChannelResponse,
  type FollowerCountResponse,
  type ServerDetail,
  isForumType,
} from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import { Alert } from '../../dialog';
import { api, errorText } from '../../api';
import { refreshServer, ScopeFallback, userLimitOf, UserLimitField } from '../../channelSettings';
import { LinkRow, Section, SettingsScreen, useSettingsStyles } from '../../components/SettingsList';
import { Button, ErrorText, Field, Icon, Sheet, SheetGroup, SheetHeader, SheetItem, SheetScroll, ToggleRow } from '../../components/ui';
import { issuesByField, requestErrors, type FieldErrors } from '../../forms';
import { useServer } from '../../servers';
import { font, fonts, makeStyles, space, useColors } from '../../theme';

const slowModeOptions = [0, 5, 10, 30, 60, 300, 900, 3600, 21600] as const;

export default function ChannelSettings() {
  const { t } = useTranslation();
  const { serverId, channelId } = useLocalSearchParams<{ serverId: string; channelId: string }>();
  const server = useServer(serverId);
  const channel = server.data?.channels.find((c) => c.id === channelId);

  if (!server.data || !channel || !hasPermission(channel.permissions, Permission.MANAGE_CHANNELS)) {
    return <ScopeFallback title={t('channelSettings.channelTitle')} server={server} gone={t('channelSettings.gone')} />;
  }
  return <ChannelForm key={channel.id} server={server.data} channel={channel} />;
}

function ChannelForm({ server, channel }: { server: ServerDetail; channel: Channel }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const isText = !hasVoiceRoom(channel.type);
  const [name, setName] = useState(channel.name);
  const [topic, setTopic] = useState(channel.topic ?? '');
  const [userLimit, setUserLimit] = useState(String(channel.userLimit));
  const [slowMode, setSlowMode] = useState(channel.slowModeSeconds);
  const [nsfw, setNsfw] = useState(channel.nsfw);
  const [archived, setArchived] = useState(channel.archived);
  const [pickingSlowMode, setPickingSlowMode] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const category = server.categories.find((c) => c.id === channel.categoryId);
  const normalized = normalizeTextChannelName(name);
  const slowModeLabel = (seconds: number) =>
    (slowModeOptions as readonly number[]).includes(seconds)
      ? t(`channelSettings.slowModes.${seconds}`)
      : t('channelSettings.slowModeSeconds', { count: seconds });

  const save = async () => {
    setSaved(false);
    const parsed = updateChannelSchema.safeParse({
      ...(isText
        ? { name, ...(channel.type === 'TEXT' && { topic }), slowModeSeconds: slowMode, nsfw }
        : { name, userLimit: userLimitOf(userLimit), slowModeSeconds: slowMode }),
      ...(canArchiveChannelType(channel.type) && { archived }),
    });
    const fields = parsed.success ? {} : issuesByField(parsed.error);
    if (parsed.success && isText && !normalized) fields.name = t('channelSettings.nameEmpty');
    setErrors(fields);
    if (!parsed.success || fields.name) return;
    setBusy(true);
    try {
      const { channel: updated } = await api<ChannelResponse>(`/api/servers/${server.id}/channels/${channel.id}`, {
        method: 'PATCH',
        body: parsed.data,
      });
      setName(updated.name);
      await refreshServer(server.id);
      setSaved(true);
    } catch (err) {
      setErrors(requestErrors(err));
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = () =>
    Alert.alert(
      t('channelSettings.deleteChannel'),
      t('channelSettings.deleteChannelMessage', { name: `${isTextChannelType(channel.type) ? '#' : ''}${channel.name}` }),
      [
        { text: t('actions.cancel'), style: 'cancel' },
        {
          text: t('actions.delete'),
          style: 'destructive',
          onPress: () =>
            api<void>(`/api/servers/${server.id}/channels/${channel.id}`, { method: 'DELETE' }).then(
              () => {
                router.back();
                void refreshServer(server.id);
              },
              (err: unknown) => Alert.alert(t('channelSettings.deleteChannel'), errorText(err)),
            ),
        },
      ],
    );

  const canRoles = hasPermission(server.permissions, Permission.MANAGE_ROLES);
  const canWebhooks = channel.type === 'TEXT' && hasPermission(channel.permissions, Permission.MANAGE_WEBHOOKS);
  const params = { serverId: server.id, channelId: channel.id };

  return (
    <SettingsScreen title={t('channelSettings.channelTitle')} subtitle={`${channel.name} · ${category?.name ?? t('channelSettings.uncategorized')}`}>
      <Section title={t('channelSettings.general')}>
        <View style={styles.form}>
          <View style={{ gap: space.xs }}>
            <Field
              label={t('channelSettings.channelName')}
              value={name}
              onChangeText={(value) => {
                setName(value);
                setSaved(false);
              }}
              autoCapitalize={isText ? 'none' : 'sentences'}
              autoCorrect={false}
              maxLength={100}
              error={errors.name}
            />
            {isText && normalized && normalized !== name.trim() && (
              <Text style={styles.preview}>
                {t('channelSettings.namePreview')} <Text style={styles.slug}>#{normalized}</Text>
              </Text>
            )}
          </View>
          {channel.type === 'TEXT' && (
            <Field
              label={t('channelSettings.topic')}
              value={topic}
              onChangeText={(value) => {
                setTopic(value);
                setSaved(false);
              }}
              multiline
              maxLength={1024}
              error={errors.topic}
            />
          )}
          {!isText && (
            <UserLimitField
              stage={channel.type === 'STAGE'}
              value={userLimit}
              onChange={(value) => {
                setUserLimit(value);
                setSaved(false);
              }}
              error={errors.userLimit}
            />
          )}
        </View>
      </Section>
      <Section hint={t('channelSettings.slowModeHint')}>
        <LinkRow icon="clock" label={t('channelSettings.slowMode')} value={slowModeLabel(slowMode)} onPress={() => setPickingSlowMode(true)} />
        {isText && (
          <ToggleRow label={t('serverAdmin.ageGate.channelSetting')} hint={t('serverAdmin.ageGate.channelSettingHint')} value={nsfw} onChange={setNsfw} />
        )}
      </Section>
      {canArchiveChannelType(channel.type) && (
        <Section>
          <ToggleRow
            label={t('serverAdmin.archive.channelToggle')}
            hint={t('serverAdmin.archive.channelToggleHint')}
            value={archived}
            onChange={(value) => {
              setArchived(value);
              setSaved(false);
            }}
          />
        </Section>
      )}
      {(errors[''] ?? errors.slowModeSeconds) && <ErrorText>{errors[''] ?? errors.slowModeSeconds}</ErrorText>}
      <View style={{ gap: space.sm }}>
        <Button title={t('actions.save')} busy={busy} onPress={() => void save()} />
        {saved && (
          <View accessibilityLiveRegion="polite" style={styles.saved}>
            <Icon name="check" size={16} color={colors.success} />
            <Text style={styles.savedText}>{t('channelSettings.saved')}</Text>
          </View>
        )}
      </View>

      {(canRoles || isForumType(channel.type) || canWebhooks) && (
        <Section>
          {canRoles && (
            <LinkRow
              icon="shield"
              label={t('channelSettings.permissions')}
              hint={t('channelSettings.permissionsHint')}
              onPress={() => router.push({ pathname: '/channel-permissions', params })}
            />
          )}
          {isForumType(channel.type) && (
            <LinkRow icon="forum" label={t('channelSettings.forumSettings')} onPress={() => router.push({ pathname: '/forum-settings', params })} />
          )}
          {canWebhooks && <LinkRow icon="webhook" label={t('channelSettings.webhooks')} onPress={() => router.push({ pathname: '/webhooks', params })} />}
          {canWebhooks && <LinkRow icon="megaphone" label={t('channelSettings.follows')} onPress={() => router.push({ pathname: '/channel-follows', params })} />}
        </Section>
      )}
      {channel.type === 'ANNOUNCEMENT' && <FollowerCount channelId={channel.id} />}

      <Section>
        <LinkRow icon="trash" label={t('channelSettings.deleteChannel')} danger onPress={confirmDelete} />
      </Section>

      <Sheet visible={pickingSlowMode} onClose={() => setPickingSlowMode(false)}>
        <SheetHeader title={t('channelSettings.slowMode')} subtitle={t('channelSettings.slowModeHint')} />
        <SheetScroll>
          <SheetGroup>
            {!(slowModeOptions as readonly number[]).includes(slowMode) && (
              <SheetItem label={slowModeLabel(slowMode)} selected onPress={() => setPickingSlowMode(false)} />
            )}
            {slowModeOptions.map((seconds) => (
              <SheetItem
                key={seconds}
                label={slowModeLabel(seconds)}
                selected={slowMode === seconds}
                onPress={() => {
                  setSlowMode(seconds);
                  setSaved(false);
                  setPickingSlowMode(false);
                }}
              />
            ))}
          </SheetGroup>
        </SheetScroll>
      </Sheet>
    </SettingsScreen>
  );
}

function FollowerCount({ channelId }: { channelId: string }) {
  const colors = useColors();
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const followers = useQuery({
    queryKey: ['channel-followers', channelId],
    queryFn: async () => (await api<FollowerCountResponse>(`/api/channels/${channelId}/followers`)).servers,
  });
  const text = followers.isError
    ? errorText(followers.error)
    : followers.data === undefined
      ? t('common.loading')
      : followers.data === 0
        ? t('channelSettings.followers.none')
        : t('channelSettings.followers.count', { count: followers.data });
  return (
    <Section title={t('channelSettings.followers.title')} hint={t('channelSettings.followers.private')}>
      <View style={settingsStyles.row}>
        <Icon name="megaphone" size={20} color={colors.muted} />
        <Text style={[settingsStyles.rowText, { flex: 1 }, followers.isError && { color: colors.danger }]}>{text}</Text>
      </View>
    </Section>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  form: { padding: space.lg, gap: space.lg },
  preview: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular },
  slug: { color: colors.text, fontFamily: fonts.mono },
  saved: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.xs },
  savedText: { color: colors.success, fontSize: font.sm, fontFamily: fonts.medium },
}));
