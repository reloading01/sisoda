import type { Connection, ConnectionsResponse } from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import { Alert } from '../../../dialog';
import { api, errorText, queryClient } from '../../../api';
import { LinkRow, Section, SettingsScreen, useSettingsStyles } from '../../../components/SettingsList';
import { Button, ErrorText, Field, ListSkeleton, openWeb, ToggleRow } from '../../../components/ui';
import { apiUrl } from '../../../config';
import { font, fonts, makeStyles, space } from '../../../theme';

const connectionsKey = ['connections'];

function ConnectionCard({ connection }: { connection: Connection }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const provider = t(`looks.connections.providers.${connection.provider}`);
  const path = `/api/connections/${connection.provider.toLowerCase()}`;
  const update = useMutation({
    mutationFn: (change: Partial<Pick<Connection, 'visible' | 'showActivity'>>) => api<{ connection: Connection }>(path, { method: 'PATCH', body: change }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: connectionsKey }),
    onError: (err) => Alert.alert(provider, errorText(err)),
  });
  const remove = () =>
    Alert.alert(t('looks.connections.removeTitle', { provider }), t('looks.connections.removeMessage', { name: connection.name }), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('looks.connections.remove'),
        style: 'destructive',
        onPress: () =>
          api<void>(path, { method: 'DELETE' }).then(
            () => queryClient.invalidateQueries({ queryKey: connectionsKey }),
            (err: unknown) => Alert.alert(provider, errorText(err)),
          ),
      },
    ]);
  const pending = update.isPending ? update.variables : undefined;
  return (
    <Section title={provider}>
      <View style={styles.head}>
        <Text numberOfLines={1} style={styles.name}>
          {connection.name}
        </Text>
        <Button title={t('looks.connections.remove')} variant="secondary" onPress={remove} />
      </View>
      <ToggleRow label={t('looks.connections.visible')} value={pending?.visible ?? connection.visible} onChange={(visible) => update.mutate({ visible })} />
      {(connection.provider === 'SPOTIFY' || connection.provider === 'LASTFM') && (
        <ToggleRow
          label={t('looks.connections.showActivity')}
          value={pending?.showActivity ?? connection.showActivity}
          onChange={(showActivity) => update.mutate({ showActivity })}
        />
      )}
    </Section>
  );
}

// Last.fm needs no sign-in page, only the name, so it links here.
function LastfmCard() {
  const styles = useStyles();
  const { t } = useTranslation();
  const [username, setUsername] = useState('');
  const link = useMutation({
    mutationFn: () => api<{ connection: Connection }>('/api/connections/lastfm', { method: 'POST', body: { username: username.trim() } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: connectionsKey }),
  });
  return (
    <Section title={t('looks.connections.lastfm.add')} hint={t('looks.connections.lastfm.hint')}>
      <View style={styles.form}>
        <Field
          label={t('looks.connections.lastfm.username')}
          value={username}
          onChangeText={setUsername}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          maxLength={15}
          returnKeyType="done"
          onSubmitEditing={() => username.trim() && link.mutate()}
          error={link.isError ? errorText(link.error) : undefined}
        />
        <Button title={t('looks.connections.lastfm.save')} busy={link.isPending} disabled={username.trim().length < 2} onPress={() => link.mutate()} />
        <Text style={styles.howTitle}>{t('looks.connections.lastfm.howTitle')}</Text>
        <Text style={styles.how}>{t('looks.connections.lastfm.howSteps')}</Text>
        <Text style={styles.how}>{t('looks.connections.lastfm.howNote')}</Text>
      </View>
    </Section>
  );
}

// Other providers need their sign-in page in a browser signed in to Sisoda, so they link on the web.
export default function ConnectionSettings() {
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const connections = useQuery({ queryKey: connectionsKey, queryFn: () => api<ConnectionsResponse>('/api/connections') });
  return (
    <SettingsScreen title={t('looks.nav.connections')} subtitle={t('looks.connections.description')}>
      {connections.isPending && <ListSkeleton rows={3} />}
      {connections.isError && <ErrorText>{errorText(connections.error)}</ErrorText>}
      {connections.data && (
        <>
          <Section hint={t('looks.connections.linkOnWebHint')}>
            <LinkRow icon="link" label={t('looks.connections.linkOnWeb')} onPress={() => openWeb(`${apiUrl}/app/settings/connections`)} />
          </Section>
          {connections.data.available.includes('LASTFM') && !connections.data.connections.some((c) => c.provider === 'LASTFM') && <LastfmCard />}
          {connections.data.connections.length === 0 ? (
            <Text style={settingsStyles.sectionHint}>{t('looks.connections.none')}</Text>
          ) : (
            connections.data.connections.map((connection) => <ConnectionCard key={connection.provider} connection={connection} />)
          )}
        </>
      )}
    </SettingsScreen>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.md },
  name: { flex: 1, color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
  form: { gap: space.md, padding: space.lg },
  howTitle: { color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold },
  how: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular },
}));
