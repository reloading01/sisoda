import { displayNameOf, hasPermission, Permission, type PublicUser, type Report, type ReportsResponse, type ServerDetail } from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { Alert } from '../dialog';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, errorText, queryClient, useCurrentUser } from '../api';
import { plainSnippet } from '../chat';
import { openLocation } from '../navigation';
import { formatDateTime } from '../format';
import { hierarchy, useMembers, useServer, type Member } from '../servers';
import { openProfile, openUserMenu } from '../sheets';
import { font, fonts, makeStyles, radius, space, useColors } from '../theme';
import { Avatar, Button, EmptyState, ErrorText, Icon, ListSkeleton } from './ui';

const reportStatuses = ['OPEN', 'RESOLVED', 'DISMISSED'] as const;

function Action({ label, danger, onPress }: { label: string; danger?: boolean; onPress: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <Pressable accessibilityRole="button" hitSlop={4} onPress={onPress} style={({ pressed }) => [styles.action, pressed && { backgroundColor: colors.hover }]}>
      <Text style={[styles.actionText, danger && { color: colors.danger }]}>{label}</Text>
    </Pressable>
  );
}

function ReportItem({ report, server, members }: { report: Report; server: ServerDetail | undefined; members: Member[] | undefined }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const [busy, setBusy] = useState(false);
  const users = new Map<string, PublicUser>(members?.map((m) => [m.user.id, m.user]));
  const message = report.message;
  const channel = message && server?.channels.find((c) => c.id === message.channelId);
  const target = report.targetUser;
  const targetMember = target && members?.find((m) => m.user.id === target.id);
  const open = report.status === 'OPEN';
  const canModerate =
    !!server &&
    !!targetMember &&
    hierarchy(server, members, me.id).outranksMember(targetMember) &&
    (hasPermission(server.permissions, Permission.MODERATE_MEMBERS) || hasPermission(server.permissions, Permission.BAN_MEMBERS));
  const reporter = report.reporter ? displayNameOf(report.reporter) : t('chat.deletedUser');

  const setStatus = async (status: 'RESOLVED' | 'DISMISSED') => {
    setBusy(true);
    try {
      await api<unknown>(`/api/reports/${report.id}`, { method: 'PATCH', body: { status } });
      await queryClient.invalidateQueries({ queryKey: ['reports'] });
    } catch (err) {
      Alert.alert(t(`serverSettings.report.statuses.${status}`), errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const deleteMessage = () =>
    message &&
    Alert.alert(t('serverSettings.report.deleteMessage'), t('chat.deleteMessage'), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('actions.delete'),
        style: 'destructive',
        onPress: () =>
          api<void>(`/api/channels/${message.channelId}/messages/${message.id}`, { method: 'DELETE' }).then(
            () => queryClient.invalidateQueries({ queryKey: ['reports'] }),
            (err: unknown) => Alert.alert(t('serverSettings.report.deleteMessage'), errorText(err)),
          ),
      },
    ]);

  return (
    <View style={styles.card}>
      <View style={styles.head}>
        {report.reporter ? <Avatar user={report.reporter} size={24} ring={colors.surface} /> : <Icon name="flag" size={18} color={colors.faint} />}
        <Text numberOfLines={1} style={styles.reporter}>
          {t('serverSettings.report.reportedBy', { name: reporter })}
        </Text>
        <Text style={styles.time}>{formatDateTime(report.createdAt)}</Text>
      </View>
      {!report.serverId && <Text style={styles.tag}>{t('serverSettings.report.dm')}</Text>}
      <Text style={styles.body}>
        <Text style={styles.muted}>{t('serverSettings.report.reason')} </Text>
        {report.reason}
      </Text>
      {target && (
        <Pressable
          accessibilityRole="button"
          onPress={() => openProfile(target.id, report.serverId)}
          style={({ pressed }) => [styles.target, pressed && { backgroundColor: colors.hover }]}
        >
          <Text style={styles.muted}>{t('serverSettings.report.target')}</Text>
          <Avatar user={target} size={24} ring={colors.base} />
          <Text numberOfLines={1} style={styles.targetName}>
            {displayNameOf(target)}
          </Text>
        </Pressable>
      )}
      {report.messageContent !== null && (
        <View style={{ gap: space.xs }}>
          <Text style={styles.small}>{t('serverSettings.report.snapshot')}</Text>
          <View style={styles.quote}>
            <Text style={styles.body}>{plainSnippet(report.messageContent, users, t('chat.unknownUser'))}</Text>
          </View>
          {!message && <Text style={styles.small}>{t('serverSettings.report.messageGone')}</Text>}
          {message && message.content !== report.messageContent && <Text style={styles.small}>{t('serverSettings.report.messageEdited')}</Text>}
        </View>
      )}
      {open ? (
        <View style={styles.actions}>
          <View style={styles.statusButtons}>
            <View style={{ flex: 1 }}>
              <Button title={t('serverSettings.report.resolve')} variant="secondary" busy={busy} onPress={() => void setStatus('RESOLVED')} />
            </View>
            <View style={{ flex: 1 }}>
              <Button title={t('serverSettings.report.dismiss')} variant="secondary" disabled={busy} onPress={() => void setStatus('DISMISSED')} />
            </View>
          </View>
          <View style={styles.quick}>
            {message && report.serverId && (
              <Action
                label={t('serverSettings.report.openMessage')}
                onPress={() => {
                  openLocation({ serverId: report.serverId, channelId: message.channelId });
                  router.dismissTo('/');
                }}
              />
            )}
            {message && channel && hasPermission(channel.permissions, Permission.MANAGE_MESSAGES) && (
              <Action label={t('serverSettings.report.deleteMessage')} danger onPress={deleteMessage} />
            )}
            {canModerate && server && target && <Action label={t('serverSettings.reportModerate')} onPress={() => openUserMenu(target, server.id)} />}
          </View>
        </View>
      ) : (
        report.resolvedAt && (
          <Text style={styles.small}>
            {t('serverSettings.report.closedBy', {
              name: report.resolvedBy ? displayNameOf(report.resolvedBy) : t('chat.deletedUser'),
              date: formatDateTime(report.resolvedAt),
            })}
          </Text>
        )
      )}
    </View>
  );
}

// Server reports (with quick moderation actions) or, without a server, the platform-wide list for admins.
export function ReportsList({ serverId }: { serverId?: string }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const [status, setStatus] = useState<(typeof reportStatuses)[number]>('OPEN');
  const server = useServer(serverId ?? null).data;
  const members = useMembers(serverId ?? null).data;
  const path = serverId ? `/api/servers/${serverId}/reports` : '/api/admin/reports';
  const reports = useQuery({
    queryKey: ['reports', serverId ?? 'admin', status],
    queryFn: async () => (await api<ReportsResponse>(`${path}?status=${status}`)).reports,
  });

  return (
    <View style={{ flex: 1 }}>
      <View accessibilityRole="tablist" accessibilityLabel={t('serverSettings.report.filter')} style={styles.tabs}>
        {reportStatuses.map((option) => (
          <Pressable
            key={option}
            accessibilityRole="tab"
            accessibilityState={{ selected: status === option }}
            onPress={() => setStatus(option)}
            style={[styles.tab, status === option && styles.tabSelected]}
          >
            <Text numberOfLines={1} style={[styles.tabText, status === option && styles.tabTextSelected]}>
              {t(`serverSettings.report.statuses.${option}`)}
            </Text>
          </Pressable>
        ))}
      </View>
      {reports.isPending ? (
        <ListSkeleton avatar rows={5} />
      ) : reports.isError ? (
        <View style={styles.error}>
          <ErrorText>{reports.error.message}</ErrorText>
          <Button title={t('actions.retry')} variant="secondary" onPress={() => void reports.refetch()} />
        </View>
      ) : (
        <FlatList
          showsVerticalScrollIndicator={false}
          data={reports.data}
          keyExtractor={(report) => report.id}
          renderItem={({ item }) => <ReportItem report={item} server={server} members={members} />}
          ListHeaderComponent={
            <Text style={styles.description}>{t(serverId ? 'serverSettings.report.description' : 'serverSettings.report.adminDescription')}</Text>
          }
          ListEmptyComponent={<EmptyState title={t(`serverSettings.report.empty.${status}`)} />}
          contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: insets.bottom + space.xl, gap: space.md, flexGrow: 1 }}
          refreshControl={<RefreshControl refreshing={reports.isRefetching} onRefresh={() => void reports.refetch()} tintColor={colors.accent} colors={[colors.accent]} />}
        />
      )}
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  tabs: { flexDirection: 'row', gap: 2, margin: space.lg, marginBottom: space.sm, padding: 3, borderRadius: radius.pill, backgroundColor: colors.surface },
  tab: { flex: 1, minHeight: 36, alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill, paddingHorizontal: space.sm },
  tabSelected: { backgroundColor: colors.raised },
  tabText: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.medium },
  tabTextSelected: { color: colors.text, fontFamily: fonts.semibold },
  error: { alignItems: 'center', gap: space.md, padding: space.xl },
  description: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, lineHeight: 16, paddingTop: space.xs },
  card: { backgroundColor: colors.raised, borderRadius: radius.card, padding: space.lg, gap: space.sm, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  reporter: { flex: 1, color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold },
  time: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular },
  tag: {
    alignSelf: 'flex-start',
    color: colors.muted,
    fontSize: font.xs,
    fontFamily: fonts.medium,
    paddingHorizontal: space.sm,
    paddingVertical: 2,
    borderRadius: radius.pill,
    backgroundColor: colors.base,
  },
  body: { color: colors.text, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19 },
  muted: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular },
  small: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, lineHeight: 16 },
  target: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    minHeight: 40,
    paddingHorizontal: space.sm,
    marginHorizontal: -space.sm,
    borderRadius: radius.lg,
  },
  targetName: { flexShrink: 1, color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold },
  quote: { borderLeftWidth: 3, borderLeftColor: colors.fieldBorder, paddingLeft: space.md, paddingVertical: 2 },
  actions: { gap: space.sm, marginTop: space.xs },
  statusButtons: { flexDirection: 'row', gap: space.sm },
  quick: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  action: { minHeight: 40, justifyContent: 'center', paddingHorizontal: space.md + 2, borderRadius: radius.pill, backgroundColor: colors.base },
  actionText: { color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold },
}));
