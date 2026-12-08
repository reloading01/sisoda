import { displayNameOf, type BanInfo, type BansResponse, type ServerDetail } from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { Alert } from '../../../dialog';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, errorText, queryClient } from '../../../api';
import { ScreenHeader } from '../../../components/ScreenHeader';
import { useSettingsStyles } from '../../../components/SettingsList';
import { Avatar, Button, EmptyState, ErrorText, ListSkeleton } from '../../../components/ui';
import { settingsKeys, SettingsGate } from '../../../serverSettings';
import { formatDateTime } from '../../../format';
import { font, fonts, makeStyles, radius, space, useColors } from '../../../theme';

function Bans({ server }: { server: ServerDetail }) {
  const colors = useColors();
  const settingsStyles = useSettingsStyles();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const [lifting, setLifting] = useState<string | null>(null);
  const bans = useQuery({
    queryKey: settingsKeys.bans(server.id),
    queryFn: async () => (await api<BansResponse>(`/api/servers/${server.id}/bans`)).bans,
  });

  const unban = (ban: BanInfo) =>
    Alert.alert(t('serverSettings.ban.unban'), t('serverSettings.banConfirm', { name: displayNameOf(ban.user) }), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('serverSettings.ban.unban'),
        onPress: async () => {
          setLifting(ban.user.id);
          try {
            await api<void>(`/api/servers/${server.id}/bans/${ban.user.id}`, { method: 'DELETE' });
            await queryClient.invalidateQueries({ queryKey: settingsKeys.bans(server.id) });
          } catch (err) {
            Alert.alert(t('serverSettings.ban.unban'), errorText(err));
          } finally {
            setLifting(null);
          }
        },
      },
    ]);

  return (
    <View style={[settingsStyles.root, { paddingTop: insets.top }]}>
      <ScreenHeader title={t('serverSettings.bans')} subtitle={server.name} />
      {bans.isPending ? (
        <ListSkeleton avatar />
      ) : bans.isError ? (
        <View style={styles.error}>
          <ErrorText>{bans.error.message}</ErrorText>
          <Button title={t('actions.retry')} variant="secondary" onPress={() => void bans.refetch()} />
        </View>
      ) : (
        <FlatList
          showsVerticalScrollIndicator={false}
          data={bans.data}
          keyExtractor={(ban) => ban.user.id}
          ListHeaderComponent={<Text style={styles.hint}>{t('serverSettings.ban.description')}</Text>}
          ListEmptyComponent={<EmptyState title={t('serverSettings.ban.empty')} />}
          contentContainerStyle={{ paddingBottom: insets.bottom + space.xl, flexGrow: 1 }}
          refreshControl={<RefreshControl refreshing={bans.isRefetching} onRefresh={() => void bans.refetch()} tintColor={colors.accent} colors={[colors.accent]} />}
          renderItem={({ item: ban }) => (
            <View style={styles.row}>
              <Avatar user={ban.user} size={40} />
              <View style={styles.body}>
                <Text numberOfLines={1} style={styles.name}>
                  {displayNameOf(ban.user)}
                </Text>
                <Text style={styles.reason}>{ban.reason ?? t('serverSettings.ban.noReason')}</Text>
                <Text style={styles.meta}>
                  {ban.bannedBy
                    ? t('serverSettings.ban.bannedBy', { name: displayNameOf(ban.bannedBy), date: formatDateTime(ban.createdAt) })
                    : formatDateTime(ban.createdAt)}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${t('serverSettings.ban.unban')}: ${displayNameOf(ban.user)}`}
                disabled={lifting !== null}
                hitSlop={6}
                onPress={() => unban(ban)}
                style={({ pressed }) => [styles.unban, pressed && { backgroundColor: colors.hover }]}
              >
                {lifting === ban.user.id ? (
                  <ActivityIndicator size="small" color={colors.text} />
                ) : (
                  <Text style={styles.unbanText}>{t('serverSettings.ban.unban')}</Text>
                )}
              </Pressable>
            </View>
          )}
        />
      )}
    </View>
  );
}

export default function ServerBans() {
  const { t } = useTranslation();
  return (
    <SettingsGate section="bans" title={t('serverSettings.bans')}>
      {(server) => <Bans server={server} />}
    </SettingsGate>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  hint: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, lineHeight: 16, padding: space.lg, paddingBottom: space.sm },
  error: { alignItems: 'center', gap: space.md, padding: space.xl },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.md },
  body: { flex: 1, minWidth: 0, gap: 2 },
  name: { color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
  reason: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19 },
  meta: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, lineHeight: 16 },
  unban: {
    minHeight: 36,
    minWidth: 48,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: space.md,
    borderRadius: radius.lg,
    backgroundColor: colors.raised,
    alignSelf: 'center',
  },
  unbanText: { color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold },
}));
