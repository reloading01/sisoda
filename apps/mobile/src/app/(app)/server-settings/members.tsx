import { displayNameOf, Permission, PRUNE_DAY_OPTIONS, type PruneResponse, type ServerDetail } from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from 'react-native';
import { Alert } from '../../../dialog';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ScreenHeader } from '../../../components/ScreenHeader';
import { useSettingsStyles } from '../../../components/SettingsList';
import { Avatar, BotBadge, Button, EmptyState, ErrorText, Icon, IconButton, ListSkeleton, Sheet } from '../../../components/ui';
import { api, errorText, queryClient } from '../../../api';
import { Option, Section } from '../../../components/SettingsList';
import { currentLanguage } from '../../../i18n';
import { byRoleRank, RoleDot, SettingsGate } from '../../../serverSettings';
import { formatDateTime } from '../../../format';
import { canAny, displayName, serverKeys, useMembers, type Member } from '../../../servers';
import { openUserMenu } from '../../../sheets';
import { font, fonts, makeStyles, radius, space, useColors } from '../../../theme';

function MemberRow({ server, member }: { server: ServerDetail; member: Member }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const name = displayName(member);
  const roles = server.roles.filter((r) => !r.isDefault && member.roleIds.includes(r.id)).sort(byRoleRank);
  const timedOut = member.timeoutUntil && Date.parse(member.timeoutUntil) > Date.now() ? member.timeoutUntil : null;
  const via = member.joinedVia;
  const joinedVia =
    via &&
    (via.code === null
      ? t('serverSettings.joinedViaDiscovery')
      : via.inviter
        ? t('serverSettings.member.joinedVia', { code: via.code, inviter: displayNameOf(via.inviter) })
        : t('serverSettings.member.joinedViaCode', { code: via.code }));
  const open = () => openUserMenu(member.user, server.id);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={name}
      onPress={open}
      onLongPress={open}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.hover }]}
    >
      <Avatar user={member.user} size={40} />
      <View style={styles.body}>
        <View style={styles.nameRow}>
          <Text numberOfLines={1} style={styles.name}>
            {name}
          </Text>
          {member.user.bot && <BotBadge />}
          {member.user.id === server.ownerId && <Icon name="crown" size={14} color={colors.warning} />}
        </View>
        <Text numberOfLines={1} style={styles.meta}>
          @{member.user.username}
        </Text>
        {roles.length > 0 && (
          <View style={styles.chips}>
            {roles.map((role) => (
              <View key={role.id} style={styles.chip}>
                <RoleDot color={role.color} size={8} />
                <Text numberOfLines={1} style={styles.chipText}>
                  {role.name}
                </Text>
              </View>
            ))}
          </View>
        )}
        <Text style={styles.meta}>
          {[t('serverSettings.member.joined', { date: formatDateTime(member.joinedAt) }), joinedVia].filter(Boolean).join(' · ')}
        </Text>
        {timedOut && <Text style={styles.warning}>{t('serverSettings.member.timedOut', { date: formatDateTime(timedOut) })}</Text>}
      </View>
      <Icon name="more" size={18} color={colors.faint} />
    </Pressable>
  );
}

// Kicks members without a role who wrote nothing for the chosen days; shows the count first.
function PruneSheet({ server, visible, onClose }: { server: ServerDetail; visible: boolean; onClose: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [days, setDays] = useState<number>(30);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const preview = useQuery({
    queryKey: ['prune', server.id, days],
    queryFn: () => api<PruneResponse>(`/api/servers/${server.id}/prune?days=${days}`),
    enabled: visible,
  });
  const count = preview.data?.count ?? 0;
  const close = () => {
    setResult(null);
    onClose();
  };
  const prune = () =>
    Alert.alert(t('serverAdmin.prune.confirmTitle'), t('serverAdmin.prune.confirm', { count, days }), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('serverAdmin.prune.action', { count }),
        style: 'destructive',
        onPress: async () => {
          setBusy(true);
          try {
            const done = await api<PruneResponse>(`/api/servers/${server.id}/prune`, { method: 'POST', body: { days } });
            await queryClient.invalidateQueries({ queryKey: serverKeys.members(server.id) });
            setResult(t('serverAdmin.prune.done', { count: done.count }));
          } catch (err) {
            setResult(errorText(err));
          } finally {
            setBusy(false);
          }
        },
      },
    ]);
  return (
    <Sheet visible={visible} onClose={close}>
      <View style={styles.sheet}>
        <Text style={styles.sheetTitle}>{t('serverAdmin.prune.title')}</Text>
        <Text style={styles.sheetText}>{t('serverAdmin.prune.intro')}</Text>
        <Section title={t('serverAdmin.prune.inactive')} radio>
          {PRUNE_DAY_OPTIONS.map((option) => (
            <Option key={option} label={t('serverAdmin.prune.days', { count: option })} selected={days === option} onPress={() => setDays(option)} />
          ))}
        </Section>
        <Text accessibilityLiveRegion="polite" style={styles.sheetText}>
          {result ?? (preview.data ? t('serverAdmin.prune.preview', { count }) : t('serverAdmin.prune.counting'))}
        </Text>
        {preview.error && <ErrorText>{preview.error.message}</ErrorText>}
        <Button title={t('serverAdmin.prune.action', { count })} variant="danger" busy={busy} disabled={!count || !!result} onPress={prune} />
      </View>
    </Sheet>
  );
}

function Members({ server }: { server: ServerDetail }) {
  const colors = useColors();
  const settingsStyles = useSettingsStyles();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const members = useMembers(server.id);
  const [query, setQuery] = useState('');
  const [pruning, setPruning] = useState(false);
  const locale = currentLanguage() === 'en' ? 'en' : 'tr-TR';
  const needle = query.trim().toLocaleLowerCase(locale);
  const list = [...(members.data ?? [])]
    .filter((m) => m.user.username.includes(needle) || displayName(m).toLocaleLowerCase(locale).includes(needle))
    .sort((a, b) => displayName(a).localeCompare(displayName(b), locale));

  return (
    <View style={[settingsStyles.root, { paddingTop: insets.top }]}>
      <ScreenHeader
        title={t('serverSettings.members')}
        subtitle={members.data ? t('serverSettings.memberCount', { count: members.data.length }) : server.name}
        actions={
          canAny(server.permissions, Permission.KICK_MEMBERS | Permission.ADMINISTRATOR) && (
            <IconButton icon="userMinus" label={t('serverAdmin.prune.open')} onPress={() => setPruning(true)} />
          )
        }
      />
      <PruneSheet server={server} visible={pruning} onClose={() => setPruning(false)} />
      <View style={styles.search}>
        <Icon name="search" size={18} color={colors.faint} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder={t('serverSettings.member.search')}
          accessibilityLabel={t('serverSettings.member.search')}
          placeholderTextColor={colors.faint}
          selectionColor={colors.accent}
          cursorColor={colors.accent}
          autoCapitalize="none"
          autoCorrect={false}
          style={styles.searchInput}
        />
      </View>
      {members.isPending ? (
        <ListSkeleton avatar />
      ) : members.isError ? (
        <View style={styles.error}>
          <ErrorText>{members.error.message}</ErrorText>
          <Button title={t('actions.retry')} variant="secondary" onPress={() => void members.refetch()} />
        </View>
      ) : (
        <FlatList
          showsVerticalScrollIndicator={false}
          data={list}
          keyExtractor={(m) => m.user.id}
          renderItem={({ item }) => <MemberRow server={server} member={item} />}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          ListHeaderComponent={<Text style={styles.hint}>{t('serverSettings.membersHint')}</Text>}
          ListEmptyComponent={<EmptyState title={t('serverSettings.member.empty')} />}
          contentContainerStyle={{ paddingBottom: insets.bottom + space.xl, flexGrow: 1 }}
          refreshControl={<RefreshControl refreshing={members.isRefetching} onRefresh={() => void members.refetch()} tintColor={colors.accent} colors={[colors.accent]} />}
        />
      )}
    </View>
  );
}

export default function ServerMembers() {
  const { t } = useTranslation();
  return (
    <SettingsGate section="members" title={t('serverSettings.members')}>
      {(server) => <Members server={server} />}
    </SettingsGate>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  sheet: { padding: space.lg, gap: space.md },
  sheetTitle: { color: colors.text, fontSize: font.lg, fontFamily: fonts.bold },
  sheetText: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 20 },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    margin: space.lg,
    marginBottom: space.sm,
    paddingHorizontal: space.md,
    minHeight: 44,
    borderRadius: radius.lg,
    backgroundColor: colors.field,
  },
  searchInput: { flex: 1, color: colors.text, fontSize: font.base, fontFamily: fonts.regular, paddingVertical: space.sm },
  hint: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, lineHeight: 16, paddingHorizontal: space.lg, paddingBottom: space.sm },
  error: { alignItems: 'center', gap: space.md, padding: space.xl },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.md },
  body: { flex: 1, minWidth: 0, gap: 2 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  name: { flexShrink: 1, color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
  meta: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, lineHeight: 16 },
  warning: { color: colors.warning, fontSize: font.xs, fontFamily: fonts.medium, lineHeight: 16 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, marginVertical: space.xs },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    maxWidth: '100%',
    paddingHorizontal: space.sm,
    height: 24,
    borderRadius: radius.md,
    backgroundColor: colors.raised,
  },
  chipText: { flexShrink: 1, color: colors.text, fontSize: font.xs, fontFamily: fonts.medium },
}));
