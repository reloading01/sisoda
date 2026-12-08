import type { TemplateOutline, TemplatePreviewResponse } from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, ApiError, errorText } from '../../../api';
import { ScreenHeader } from '../../../components/ScreenHeader';
import { useSettingsStyles } from '../../../components/SettingsList';
import { Button, EmptyState, Icon, ListSkeleton } from '../../../components/ui';
import { formatDay } from '../../../format';
import { upper, upperName } from '../../../i18n';
import { font, fonts, makeStyles, radius, space, useColors } from '../../../theme';

// Also used by create-server for a server built from a shared template; same key as the web client.
export function useTemplate(code: string | null) {
  return useQuery({
    queryKey: ['template', code ?? ''],
    queryFn: async () => (await api<TemplatePreviewResponse>(`/api/templates/${encodeURIComponent(code ?? '')}`)).template,
    enabled: code !== null,
  });
}

export default function TemplatePreviewScreen() {
  const styles = useStyles();
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { code } = useLocalSearchParams<{ code: string }>();
  const template = useTemplate(code);
  const invalid = template.error instanceof ApiError && [400, 404].includes(template.error.status);

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <ScreenHeader title={t('explore.template.pageTitle')} close />
      {template.isPending ? (
        <ListSkeleton rows={6} />
      ) : template.isError ? (
        <EmptyState
          title={invalid ? t('explore.template.invalid') : t('explore.template.loadFailed')}
          text={invalid ? undefined : errorText(template.error)}
          action={invalid ? undefined : <Button title={t('actions.retry')} variant="secondary" onPress={() => void template.refetch()} />}
        />
      ) : (
        <>
          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
            <View style={{ gap: space.xs }}>
              <Text style={styles.kicker}>{upper(t('explore.template.kicker'))}</Text>
              <Text style={styles.name}>{template.data.name}</Text>
              {template.data.description && <Text style={styles.description}>{template.data.description}</Text>}
              <Text style={styles.meta}>
                {t('explore.template.used', { count: template.data.usageCount })} ·{' '}
                {t('explore.template.synced', { date: formatDay(template.data.syncedAt) })}
              </Text>
            </View>
            <Outline outline={template.data.outline} />
            <Text style={settingsStyles.sectionHint}>{t('explore.template.notIncluded')}</Text>
          </ScrollView>
          <View style={[styles.actions, { paddingBottom: insets.bottom + space.lg }]}>
            <Button title={t('explore.template.use')} onPress={() => router.push({ pathname: '/create-server', params: { templateCode: code } })} />
          </View>
        </>
      )}
    </View>
  );
}

export function Outline({ outline }: { outline: TemplateOutline }) {
  const colors = useColors();
  const styles = useStyles();
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const channel = (c: TemplateOutline['channels'][number], index: number) => (
    <View key={index} style={styles.channel}>
      <Icon name={c.type === 'VOICE' ? 'speaker' : 'hash'} size={16} color={colors.faint} />
      <Text numberOfLines={1} style={styles.channelName}>
        {c.name}
      </Text>
    </View>
  );
  return (
    <>
      <View style={{ gap: space.sm }}>
        <Text style={settingsStyles.section}>{upper(t('explore.template.channels'))}</Text>
        <View style={styles.block}>
          {outline.channels.map(channel)}
          {outline.categories.map((category, index) => (
            <View key={index} style={styles.category}>
              <Text numberOfLines={1} style={styles.categoryName}>
                {upperName(category.name)}
              </Text>
              {category.channels.map(channel)}
            </View>
          ))}
        </View>
      </View>
      <View style={{ gap: space.sm }}>
        <Text style={settingsStyles.section}>{upper(t('explore.template.roles'))}</Text>
        <View style={styles.block}>
          {outline.roles.length === 0 ? (
            <Text style={styles.channelName}>{t('explore.template.noRoles')}</Text>
          ) : (
            <View style={styles.roles}>
              {outline.roles.map((role, index) => (
                <View key={index} style={styles.role}>
                  <View style={[styles.roleDot, { backgroundColor: role.color ?? colors.faint }]} />
                  <Text numberOfLines={1} style={styles.roleName}>
                    {role.name}
                  </Text>
                </View>
              ))}
            </View>
          )}
          <View style={styles.extras}>
            <Text style={styles.channelName}>{outline.rulesText ? t('explore.template.hasRules') : t('explore.template.noRules')}</Text>
            {outline.automodRuleCount > 0 && <Text style={styles.channelName}>{t('explore.template.automod', { count: outline.automodRuleCount })}</Text>}
          </View>
        </View>
      </View>
    </>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.base },
  content: { padding: space.lg, gap: space.xl },
  kicker: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5 },
  name: { color: colors.text, fontSize: 24, fontFamily: fonts.bold },
  description: { color: colors.muted, fontSize: font.base, fontFamily: fonts.regular, lineHeight: 21 },
  meta: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular },
  block: { backgroundColor: colors.surface, borderRadius: radius.xl, padding: space.md, gap: space.xs },
  channel: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 28 },
  channelName: { flexShrink: 1, color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular },
  category: { gap: space.xs, marginTop: space.sm },
  categoryName: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5 },
  roles: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  role: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%', backgroundColor: colors.raised, borderRadius: radius.md, paddingHorizontal: space.sm, paddingVertical: space.xs },
  roleDot: { width: 10, height: 10, borderRadius: 5 },
  roleName: { flexShrink: 1, color: colors.text, fontSize: font.sm, fontFamily: fonts.medium },
  extras: { gap: space.xs, marginTop: space.sm },
  actions: { paddingHorizontal: space.lg, paddingTop: space.md, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
}));
