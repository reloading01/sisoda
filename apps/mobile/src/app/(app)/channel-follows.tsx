import {
  displayNameOf,
  FOLLOWS_PER_CHANNEL,
  hasPermission,
  Permission,
  type Channel,
  type ChannelFollowInfo,
  type ChannelFollowsResponse,
  type FollowerCountResponse,
} from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import { Alert } from '../../dialog';
import { api, errorText, queryClient } from '../../api';
import { Section, SettingsScreen, useSettingsStyles } from '../../components/SettingsList';
import { Button, EmptyState, ErrorText, Icon, ListSkeleton, ServerIcon } from '../../components/ui';
import { formatDay, formatTime } from '../../format';
import { useServer } from '../../servers';
import { font, fonts, makeStyles, space, useColors } from '../../theme';

const followsKey = (channelId: string) => ['channel-follows', channelId];

export default function ChannelFollows() {
  const { t } = useTranslation();
  const { serverId, channelId } = useLocalSearchParams<{ serverId: string; channelId: string }>();
  const channel = useServer(serverId).data?.channels.find((c) => c.id === channelId);
  const announcement = channel?.type === 'ANNOUNCEMENT';
  const allowed = !!channel && hasPermission(channel.permissions, announcement ? Permission.MANAGE_CHANNELS : Permission.MANAGE_WEBHOOKS);
  return (
    <SettingsScreen
      title={announcement ? t('channelKinds.follow.followers.title') : t('channelKinds.follow.settings.title')}
      subtitle={channel ? `#${channel.name}` : undefined}
    >
      {!channel ? (
        <ListSkeleton rows={4} />
      ) : !allowed ? (
        <EmptyState title={t('channelKinds.follow.settings.noPermission')} />
      ) : announcement ? (
        <FollowerCount channel={channel} />
      ) : (
        <FollowList channel={channel} />
      )}
    </SettingsScreen>
  );
}

// An announcement channel learns how many servers follow it, never which.
function FollowerCount({ channel }: { channel: Channel }) {
  const colors = useColors();
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const followers = useQuery({
    queryKey: ['channel-followers', channel.id],
    queryFn: async () => (await api<FollowerCountResponse>(`/api/channels/${channel.id}/followers`)).servers,
  });
  if (followers.isPending) return <ListSkeleton rows={1} />;
  if (followers.isError) return <ErrorText>{errorText(followers.error)}</ErrorText>;
  return (
    <Section hint={t('channelKinds.follow.followers.private')}>
      <View style={settingsStyles.row}>
        <Icon name="megaphone" size={20} color={colors.muted} />
        <Text style={[settingsStyles.rowText, { flex: 1 }]}>
          {followers.data === 0 ? t('channelKinds.follow.followers.none') : t('channelKinds.follow.followers.count', { count: followers.data })}
        </Text>
      </View>
    </Section>
  );
}

// A text channel: the announcement channels publishing into it.
function FollowList({ channel }: { channel: Channel }) {
  const settingsStyles = useSettingsStyles();
  const styles = useStyles();
  const { t } = useTranslation();
  const follows = useQuery({
    queryKey: followsKey(channel.id),
    queryFn: async () => (await api<ChannelFollowsResponse>(`/api/channels/${channel.id}/follows`)).follows,
  });

  const remove = (follow: ChannelFollowInfo) => {
    const name = `${follow.source.serverName} #${follow.source.channelName}`;
    Alert.alert(t('channelKinds.follow.settings.removeTitle'), t('channelKinds.follow.settings.removeMessage', { name }), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('channelKinds.follow.settings.remove'),
        style: 'destructive',
        onPress: () => {
          api<void>(`/api/channel-follows/${follow.id}`, { method: 'DELETE' }).then(
            () => queryClient.setQueryData<ChannelFollowInfo[]>(followsKey(channel.id), (list) => list?.filter((f) => f.id !== follow.id)),
            (err: unknown) => {
              console.error('Removing the follow failed', err);
              Alert.alert(t('channelKinds.follow.settings.removeTitle'), errorText(err));
            },
          );
        },
      },
    ]);
  };

  if (follows.isPending) return <ListSkeleton rows={4} avatar />;
  if (follows.isError) {
    return (
      <EmptyState
        title={errorText(follows.error)}
        action={<Button title={t('actions.retry')} variant="secondary" onPress={() => void follows.refetch()} />}
      />
    );
  }
  return (
    <>
      <Text style={settingsStyles.sectionHint}>{t('channelKinds.follow.settings.description')}</Text>
      {follows.data.length === 0 ? (
        <EmptyState title={t('channelKinds.follow.settings.empty')} />
      ) : (
        <Section
          title={t('channelKinds.follow.settings.title')}
          hint={t('channelKinds.follow.settings.limit', { count: follows.data.length, max: FOLLOWS_PER_CHANNEL })}
        >
          {follows.data.map((follow) => (
            <View key={follow.id} style={[settingsStyles.row, styles.row]}>
              <ServerIcon server={{ name: follow.source.serverName, iconUrl: follow.source.serverIconUrl }} size={36} />
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text numberOfLines={1} style={settingsStyles.rowText}>
                  {follow.source.serverName}
                  <Text style={styles.channel}>{`  #${follow.source.channelName}`}</Text>
                </Text>
                <Text numberOfLines={1} style={settingsStyles.rowSub}>
                  {follow.createdBy
                    ? t('channelKinds.follow.settings.addedBy', {
                        name: displayNameOf(follow.createdBy),
                        date: `${formatDay(follow.createdAt)} ${formatTime(follow.createdAt)}`,
                      })
                    : `${formatDay(follow.createdAt)} ${formatTime(follow.createdAt)}`}
                </Text>
              </View>
              <Text accessibilityRole="button" onPress={() => remove(follow)} suppressHighlighting={false} style={styles.remove}>
                {t('channelKinds.follow.settings.remove')}
              </Text>
            </View>
          ))}
        </Section>
      )}
    </>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  row: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  channel: { color: colors.muted, fontFamily: fonts.regular },
  remove: { color: colors.danger, fontSize: font.sm, fontFamily: fonts.semibold, paddingVertical: space.md, paddingLeft: space.sm },
}));
