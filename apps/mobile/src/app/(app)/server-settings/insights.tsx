import { INSIGHTS_RANGES, type InsightsDay, type InsightsResponse, type ServerDetail } from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Polyline, Rect } from 'react-native-svg';
import { api } from '../../../api';
import { SettingsScreen } from '../../../components/SettingsList';
import { ErrorText, ListSkeleton } from '../../../components/ui';
import { currentLanguage } from '../../../i18n';
import { SettingsGate } from '../../../serverSettings';
import { font, fonts, makeStyles, radius, space, useColors } from '../../../theme';

const shortDay = (day: string) =>
  new Intl.DateTimeFormat(currentLanguage(), { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));

function Chart({ title, total, days, values, line, color: colorProp }: { title: string; total: string; days: InsightsDay[]; values: number[]; line?: boolean; color?: string }) {
  const colors = useColors();
  const color = colorProp ?? colors.muted;
  const styles = useStyles();
  const width = 300;
  const height = 90;
  const max = Math.max(1, ...values);
  const min = line ? Math.min(...values) : 0;
  const span = Math.max(1, max - min);
  const step = width / Math.max(1, values.length);
  const y = (v: number) => height - 3 - ((v - min) / span) * (height - 9);
  return (
    <View accessible accessibilityLabel={`${title}: ${total}`} style={styles.card}>
      <View style={styles.cardHead}>
        <Text style={styles.cardTitle}>{title}</Text>
        <Text style={styles.cardTotal}>{total}</Text>
      </View>
      <Svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
        {line ? (
          <Polyline points={values.map((v, i) => `${i * step + step / 2},${y(v)}`).join(' ')} fill="none" stroke={color} strokeWidth={2} />
        ) : (
          values.map((v, i) => <Rect key={i} x={i * step + step * 0.15} width={step * 0.7} y={y(v)} height={Math.max(0, height - 3 - y(v))} rx={1.5} fill={color} />)
        )}
      </Svg>
      {days.length > 0 && (
        <View style={styles.axis}>
          <Text style={styles.axisText}>{shortDay(days[0]!.day)}</Text>
          <Text style={styles.axisText}>{shortDay(days.at(-1)!.day)}</Text>
        </View>
      )}
    </View>
  );
}

function Insights({ server }: { server: ServerDetail }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [range, setRange] = useState<(typeof INSIGHTS_RANGES)[number]>(30);
  const insights = useQuery({
    queryKey: ['insights', server.id, range],
    queryFn: () => api<InsightsResponse>(`/api/servers/${server.id}/insights?days=${range}`),
  });
  const days = insights.data?.days ?? [];
  const sum = (key: 'joins' | 'leaves' | 'messages' | 'voiceMinutes') => days.reduce((all, d) => all + d[key], 0);
  const number = (n: number) => n.toLocaleString(currentLanguage());
  const top = insights.data?.topChannels ?? [];
  return (
    <SettingsScreen title={t('serverAdmin.insights.title')} subtitle={server.name}>
      <View accessibilityRole="radiogroup" style={styles.ranges}>
        {INSIGHTS_RANGES.map((r) => (
          <Pressable
            key={r}
            accessibilityRole="radio"
            accessibilityState={{ checked: range === r }}
            onPress={() => setRange(r)}
            style={[styles.range, range === r && styles.rangeOn]}
          >
            <Text style={[styles.rangeText, range === r && { color: colors.text }]}>{t('serverAdmin.insights.days', { count: r })}</Text>
          </Pressable>
        ))}
      </View>
      {insights.isPending && <ListSkeleton rows={4} />}
      {insights.error && <ErrorText>{insights.error.message}</ErrorText>}
      {insights.data && (
        <>
          <Chart title={t('serverAdmin.insights.members')} total={number(days.at(-1)?.members ?? 0)} days={days} values={days.map((d) => d.members)} line color={colors.accent} />
          <Chart title={t('serverAdmin.insights.messages')} total={number(sum('messages'))} days={days} values={days.map((d) => d.messages)} />
          <Chart title={t('serverAdmin.insights.joins')} total={sum('joins') ? `+${number(sum('joins'))}` : '0'} days={days} values={days.map((d) => d.joins)} color={colors.success} />
          <Chart title={t('serverAdmin.insights.leaves')} total={sum('leaves') ? `−${number(sum('leaves'))}` : '0'} days={days} values={days.map((d) => d.leaves)} color={colors.danger} />
          <Chart
            title={t('serverAdmin.insights.voice')}
            total={t('serverAdmin.insights.minutes', { count: sum('voiceMinutes') })}
            days={days}
            values={days.map((d) => d.voiceMinutes)}
          />
          <View style={styles.card}>
            <Text style={styles.cardTitle}>{t('serverAdmin.insights.topChannels')}</Text>
            {top.length === 0 && <Text style={styles.axisText}>{t('serverAdmin.insights.noMessages')}</Text>}
            {top.map((channel) => (
              <View key={channel.id} style={{ gap: 4 }}>
                <View style={styles.cardHead}>
                  <Text numberOfLines={1} style={styles.channel}>
                    #{channel.name}
                  </Text>
                  <Text style={styles.axisText}>{number(channel.messages)}</Text>
                </View>
                <View style={styles.bar}>
                  <View style={[styles.barFill, { width: `${(channel.messages / (top[0]?.messages ?? 1)) * 100}%` }]} />
                </View>
              </View>
            ))}
          </View>
          <Text style={styles.axisText}>{t('serverAdmin.insights.limits')}</Text>
        </>
      )}
    </SettingsScreen>
  );
}

export default function InsightsSettings() {
  const { t } = useTranslation();
  return (
    <SettingsGate section="insights" title={t('serverAdmin.insights.title')}>
      {(server) => <Insights server={server} />}
    </SettingsGate>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  ranges: { flexDirection: 'row', gap: space.xs },
  range: { minHeight: 36, justifyContent: 'center', paddingHorizontal: space.md, borderRadius: radius.md },
  rangeOn: { backgroundColor: colors.accentSoft },
  rangeText: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.medium },
  card: { gap: space.sm, padding: space.lg, borderRadius: radius.card, backgroundColor: colors.raised, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  cardHead: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: space.sm },
  cardTitle: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.medium },
  cardTotal: { color: colors.text, fontSize: font.lg, fontFamily: fonts.bold },
  axis: { flexDirection: 'row', justifyContent: 'space-between' },
  axisText: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, lineHeight: 16 },
  channel: { flex: 1, color: colors.text, fontSize: font.sm, fontFamily: fonts.medium },
  bar: { height: 4, borderRadius: 2, backgroundColor: colors.base, overflow: 'hidden' },
  barFill: { height: 4, backgroundColor: colors.muted },
}));
