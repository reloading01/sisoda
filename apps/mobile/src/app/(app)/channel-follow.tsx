import { hasPermission, Permission, type ChannelFollowResponse } from '@sisoda/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { api, queryClient } from '../../api';
import { Option, Section, SettingsScreen, useSettingsStyles } from '../../components/SettingsList';
import { Button, EmptyState, ErrorText, Icon, ListSkeleton, ServerIcon } from '../../components/ui';
import { requestErrors, type FieldErrors } from '../../forms';
import { useServer, useServerDetails, useServers } from '../../servers';
import { space, useColors } from '../../theme';

export default function ChannelFollow() {
  const colors = useColors();
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const { serverId, channelId } = useLocalSearchParams<{ serverId: string; channelId: string }>();
  const channel = useServer(serverId).data?.channels.find((c) => c.id === channelId);
  const servers = useServers().data;
  const details = useServerDetails(servers?.map((s) => s.id) ?? []);
  const [pickedServer, setPickedServer] = useState<string | null>(null);
  const [pickedChannel, setPickedChannel] = useState<string | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  // Text channels the viewer may add a follow to; other servers first, following into the same one is rarely the point.
  const targets = details
    .flatMap(({ data: server }) => {
      if (!server) return [];
      const channels = server.channels.filter((c) => c.type === 'TEXT' && hasPermission(c.permissions, Permission.MANAGE_WEBHOOKS));
      return channels.length > 0 ? [{ server, channels }] : [];
    })
    .sort((a, b) => Number(a.server.id === serverId) - Number(b.server.id === serverId));
  const picked = targets.find((target) => target.server.id === pickedServer) ?? targets[0];
  const target = picked?.channels.find((c) => c.id === pickedChannel) ?? picked?.channels[0];
  const loading = !servers || details.some((d) => d.isPending);
  const title = t('channelKinds.follow.follow.title', { name: channel?.name ?? '' });

  const follow = async () => {
    if (!target) return;
    setBusy(true);
    setErrors({});
    try {
      const { follow: created } = await api<ChannelFollowResponse>(`/api/channels/${channelId}/followers`, { method: 'POST', body: { channelId: target.id } });
      void queryClient.invalidateQueries({ queryKey: ['channel-follows', created.channelId] });
      setDone(target.name);
    } catch (err) {
      setErrors(requestErrors(err));
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <SettingsScreen title={title} close>
        <EmptyState
          title={t('channelKinds.follow.follow.done', { channel: done })}
          action={<Button title={t('actions.close')} onPress={() => router.back()} />}
        />
      </SettingsScreen>
    );
  }

  return (
    <SettingsScreen title={title} close>
      <Text style={settingsStyles.sectionHint}>{t('channelKinds.follow.follow.description')}</Text>
      {loading ? (
        <ListSkeleton rows={5} avatar />
      ) : !picked ? (
        <EmptyState title={t('channelKinds.follow.follow.noServers')} />
      ) : (
        <>
          <Section title={t('channelKinds.follow.follow.server')} radio>
            {targets.map(({ server }) => (
              <Option
                key={server.id}
                leading={<ServerIcon server={server} size={32} />}
                label={server.name}
                selected={server.id === picked.server.id}
                onPress={() => {
                  setPickedServer(server.id);
                  setPickedChannel(null);
                  setErrors({});
                }}
              />
            ))}
          </Section>
          <Section title={t('channelKinds.follow.follow.channel')} radio>
            {picked.channels.map((c) => (
              <Option
                key={c.id}
                leading={<Icon name="hash" size={18} color={colors.faint} />}
                label={c.name}
                selected={c.id === target?.id}
                onPress={() => {
                  setPickedChannel(c.id);
                  setErrors({});
                }}
              />
            ))}
          </Section>
          {Object.values(errors).map((message) => (
            <ErrorText key={message}>{message}</ErrorText>
          ))}
          <View style={{ paddingTop: space.xs }}>
            <Button title={t('channelKinds.follow.follow.submit')} busy={busy} disabled={!target} onPress={() => void follow()} />
          </View>
        </>
      )}
    </SettingsScreen>
  );
}
