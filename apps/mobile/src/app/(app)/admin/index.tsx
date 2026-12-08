import type { AdminOverview } from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { adminKey, NotAdmin, QueryError, refreshAdmin } from '../../../admin';
import { api, useCurrentUser } from '../../../api';
import { ScreenHeader } from '../../../components/ScreenHeader';
import { LinkRow, Section, useSettingsStyles } from '../../../components/SettingsList';
import { ListSkeleton } from '../../../components/ui';
import { formatBytes } from '../../../format';
import i18next, { upper } from '../../../i18n';
import { font, fonts, makeStyles, radius, space, useColors } from '../../../theme';

type Stat = { label: string; value: string };

// Two tiles per row; an odd last tile keeps its half width.
function StatGrid({ title, stats }: { title: string; stats: Stat[] }) {
  const settingsStyles = useSettingsStyles();
  const styles = useStyles();
  const rows = Array.from({ length: Math.ceil(stats.length / 2) }, (_, i) => stats.slice(i * 2, i * 2 + 2));
  return (
    <View style={{ gap: space.sm }}>
      <Text style={settingsStyles.section}>{upper(title)}</Text>
      {rows.map((row) => (
        <View key={row[0]!.label} style={styles.statRow}>
          {row.map((stat) => (
            <View key={stat.label} accessible accessibilityLabel={`${stat.label}: ${stat.value}`} style={styles.stat}>
              <Text numberOfLines={1} adjustsFontSizeToFit style={styles.statValue}>
                {stat.value}
              </Text>
              <Text numberOfLines={2} style={styles.statLabel}>
                {stat.label}
              </Text>
            </View>
          ))}
          {row.length === 1 && <View style={{ flex: 1 }} />}
        </View>
      ))}
    </View>
  );
}

function Overview({ data }: { data: AdminOverview }) {
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const number = (value: number) => new Intl.NumberFormat(i18next.language).format(value);
  return (
    <>
      <StatGrid
        title={t('admin.overview.users')}
        stats={[
          { label: t('admin.overview.totalUsers'), value: number(data.users.total) },
          { label: t('admin.overview.active7d'), value: number(data.users.activeLast7Days) },
          { label: t('admin.overview.connectedNow'), value: number(data.users.connectedNow) },
          { label: t('admin.overview.bots'), value: number(data.users.bots) },
          { label: t('admin.overview.suspended'), value: number(data.users.suspended) },
        ]}
      />
      <StatGrid
        title={t('admin.overview.content')}
        stats={[
          { label: t('admin.overview.servers'), value: number(data.servers) },
          { label: t('admin.overview.messages'), value: number(data.messages.total) },
          { label: t('admin.overview.messages24h'), value: number(data.messages.last24Hours) },
          {
            label: t('admin.overview.attachments'),
            value: t('admin.overview.attachmentsValue', { size: formatBytes(data.attachments.bytes), count: data.attachments.count }),
          },
        ]}
      />
      <StatGrid
        title={t('admin.overview.queues')}
        stats={[
          { label: t('admin.overview.openReports'), value: number(data.openReports) },
          { label: t('admin.overview.activeCodes'), value: number(data.activeRegistrationCodes) },
          { label: t('admin.overview.feedback'), value: number(data.feedback) },
        ]}
      />
      <Text style={settingsStyles.sectionHint}>{t('admin.overview.activityNote')}</Text>
    </>
  );
}

export default function AdminHome() {
  const colors = useColors();
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const me = useCurrentUser();
  const [pulling, setPulling] = useState(false);
  const overview = useQuery({
    queryKey: [...adminKey, 'overview'],
    queryFn: () => api<AdminOverview>('/api/admin/overview'),
    enabled: me.isAdmin,
  });
  if (!me.isAdmin) return <NotAdmin />;

  const refresh = () => {
    setPulling(true);
    refreshAdmin().finally(() => setPulling(false));
  };

  return (
    <View style={[settingsStyles.root, { paddingTop: insets.top }]}>
      <ScreenHeader title={t('admin.title')} subtitle={t('admin.overview.description')} />
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[settingsStyles.content, { paddingBottom: insets.bottom + space.xl }]}
        refreshControl={<RefreshControl refreshing={pulling} onRefresh={refresh} tintColor={colors.accent} colors={[colors.accent]} progressBackgroundColor={colors.raised} />}
      >
        {overview.isPending ? (
          <ListSkeleton rows={5} />
        ) : overview.isError ? (
          <QueryError error={overview.error} onRetry={() => void overview.refetch()} />
        ) : (
          <Overview data={overview.data} />
        )}
        <Section>
          <LinkRow icon="users" label={t('admin.nav.users')} onPress={() => router.push('/admin/users')} />
          <LinkRow icon="layers" label={t('admin.nav.servers')} onPress={() => router.push('/admin/servers')} />
          <LinkRow icon="ticket" label={t('admin.nav.codes')} onPress={() => router.push('/admin/codes')} />
          <LinkRow icon="flag" label={t('admin.nav.reports')} onPress={() => router.push('/admin/reports')} />
          <LinkRow icon="chat" label={t('admin.nav.feedback')} onPress={() => router.push('/admin/feedback')} />
        </Section>
      </ScrollView>
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  statRow: { flexDirection: 'row', gap: space.sm },
  stat: { flex: 1, minWidth: 0, gap: 2, backgroundColor: colors.surface, borderRadius: radius.xl, paddingHorizontal: space.md, paddingVertical: space.md },
  statValue: { color: colors.text, fontSize: font.xl, fontFamily: fonts.semibold, fontVariant: ['tabular-nums'] },
  statLabel: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular, lineHeight: 16 },
}));
