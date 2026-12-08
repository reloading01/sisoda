import type { SessionInfo, SessionsResponse } from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Alert } from '../../../dialog';
import { api, errorText, queryClient } from '../../../api';
import { Section, SettingsScreen, useSettingsStyles } from '../../../components/SettingsList';
import { Button, ErrorText, Icon, type IconName } from '../../../components/ui';
import { formatDateTime } from '../../../format';
import { font, fonts, makeStyles, radius, space, useColors } from '../../../theme';

const sessionsKey = ['sessions'];
const clientIcons: Record<SessionInfo['client'], IconName> = { web: 'external', desktop: 'screen', android: 'phone', ios: 'phone' };

export default function DevicesSettings() {
  const colors = useColors();
  const settingsStyles = useSettingsStyles();
  const styles = useStyles();
  const { t } = useTranslation();
  const list = useQuery({ queryKey: sessionsKey, queryFn: async () => (await api<SessionsResponse>('/api/users/me/sessions')).sessions });
  const logout = useMutation({
    mutationFn: (target: SessionInfo | 'all') =>
      api<void>(target === 'all' ? '/api/users/me/sessions' : `/api/users/me/sessions/${target.id}`, { method: 'DELETE' }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: sessionsKey }),
    onError: (err) => Alert.alert(t('security.devices.logout'), t('security.devices.failed', { reason: errorText(err) })),
  });

  const nameOf = (session: SessionInfo) => {
    const app = session.client === 'web' ? (session.browser ?? t('security.devices.unknownBrowser')) : t(`security.devices.clients.${session.client}`);
    return [app, session.os].filter(Boolean).join(', ');
  };
  const confirm = (target: SessionInfo | 'all') =>
    Alert.alert(
      target === 'all' ? t('security.devices.logoutAll') : t('security.devices.logout'),
      target === 'all' ? t('security.devices.logoutAllText') : t('security.devices.logoutOneText', { name: nameOf(target) }),
      [
        { text: t('actions.cancel'), style: 'cancel' },
        { text: target === 'all' ? t('security.devices.logoutAll') : t('security.devices.logout'), style: 'destructive', onPress: () => logout.mutate(target) },
      ],
    );

  const row = (session: SessionInfo) => (
    <View key={session.id} style={settingsStyles.row}>
      <Icon name={clientIcons[session.client]} size={20} color={colors.muted} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={1} style={settingsStyles.rowText}>
          {nameOf(session)}
        </Text>
        <Text numberOfLines={1} style={settingsStyles.rowSub}>
          {session.current
            ? t('security.devices.since', { date: formatDateTime(session.createdAt) })
            : t('security.devices.lastActive', { date: formatDateTime(session.lastActiveAt) })}
        </Text>
      </View>
      {!session.current && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${t('security.devices.logout')}: ${nameOf(session)}`}
          onPress={() => confirm(session)}
          style={({ pressed }) => [styles.chip, pressed && { backgroundColor: colors.hover }]}
        >
          <Text style={styles.chipText}>{t('security.devices.logout')}</Text>
        </Pressable>
      )}
    </View>
  );

  const current = list.data?.find((s) => s.current);
  const others = list.data?.filter((s) => !s.current) ?? [];
  return (
    <SettingsScreen title={t('security.nav.devices')}>
      <Text style={settingsStyles.sectionHint}>{t('security.devices.description')}</Text>
      {list.error && <ErrorText>{errorText(list.error)}</ErrorText>}
      {current && <Section title={t('security.devices.current')}>{row(current)}</Section>}
      {list.data && (
        <Section title={t('security.devices.others')}>
          {others.length === 0 ? (
            <View style={settingsStyles.row}>
              <Text style={settingsStyles.rowSub}>{t('security.devices.none')}</Text>
            </View>
          ) : (
            others.map(row)
          )}
        </Section>
      )}
      {others.length > 0 && <Button title={t('security.devices.logoutAll')} variant="danger" busy={logout.isPending} onPress={() => confirm('all')} />}
    </SettingsScreen>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  chip: { backgroundColor: colors.base, borderRadius: radius.pill, paddingHorizontal: space.md, minHeight: 32, justifyContent: 'center' },
  chipText: { color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold },
}));
