import {
  DISCOVERY_MAX_TAGS,
  DISCOVERY_MIN_MEMBERS,
  DISCOVERY_OWNER_MIN_DAYS,
  discoveryLanguages,
  discoveryTags,
  type DiscoveryLanguage,
  type DiscoveryRequirement,
  type DiscoverySettingsResponse,
  type DiscoveryTag,
  type ServerDetail,
} from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { api, queryClient } from '../../../api';
import { Option, Section, SettingsScreen, useSettingsStyles } from '../../../components/SettingsList';
import { ErrorText, Icon, ListSkeleton, ToggleRow } from '../../../components/ui';
import { requestErrors } from '../../../forms';
import { upper } from '../../../i18n';
import { saveBarSpace, SaveBar, SettingsGate } from '../../../serverSettings';
import { Hint, QueryError } from '../../../serverTools';
import { font, fonts, makeStyles, radius, space, useColors } from '../../../theme';

interface Values {
  enabled: boolean;
  tags: DiscoveryTag[];
  language: DiscoveryLanguage;
}

const discoverySettingsKey = (serverId: string) => ['discovery', 'settings', serverId];
const requirementOrder: DiscoveryRequirement[] = ['members', 'description', 'rules', 'automod', 'ownerAge'];
const requirementPages: Partial<Record<DiscoveryRequirement, string>> = {
  description: 'overview',
  rules: 'overview',
  automod: 'automod',
  members: 'invites',
};

function Discovery({ server }: { server: ServerDetail }) {
  const colors = useColors();
  const styles = useStyles();
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const key = discoverySettingsKey(server.id);
  const query = useQuery({ queryKey: key, queryFn: () => api<DiscoverySettingsResponse>(`/api/servers/${server.id}/discovery`) });
  const [draft, setDraft] = useState<Values | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const data = query.data;
  const values: Values | null = data ? (draft ?? { enabled: data.settings.enabled, tags: data.settings.tags, language: data.settings.language }) : null;
  const edit = (patch: Partial<Values>) => {
    if (!values) return;
    setSaved(false);
    setError(null);
    setDraft({ ...values, ...patch });
  };
  const tagsError = values?.enabled && values.tags.length === 0 ? t('serverTools.discovery.pickTag') : undefined;

  const save = async () => {
    if (!draft || tagsError) return;
    setBusy(true);
    setError(null);
    try {
      queryClient.setQueryData(key, await api<DiscoverySettingsResponse>(`/api/servers/${server.id}/discovery`, { method: 'PUT', body: draft }));
      setDraft(null);
      setSaved(true);
    } catch (err) {
      const fields = requestErrors(err);
      setError(fields[''] ?? Object.values(fields)[0] ?? null);
    } finally {
      setBusy(false);
    }
  };

  const ready = data?.unmet.length === 0;
  const blocked = !!data && (data.settings.delisted || (!ready && !values?.enabled));

  return (
    <View style={{ flex: 1 }}>
      <SettingsScreen title={t('serverTools.discovery.title')} subtitle={server.name}>
        <Hint>{t('serverTools.discovery.description')}</Hint>
        {query.isPending ? (
          <ListSkeleton rows={5} />
        ) : query.isError ? (
          <QueryError error={query.error} onRetry={() => void query.refetch()} />
        ) : (
          values &&
          data && (
            <>
              {data.settings.delisted && (
                <View accessibilityRole="alert" style={styles.delisted}>
                  <Icon name="alert" size={18} color={colors.danger} />
                  <Text style={styles.delistedText}>{t('serverTools.discovery.delisted')}</Text>
                </View>
              )}
              <Section title={t('serverTools.discovery.requirements')}>
                {requirementOrder.map((requirement) => {
                  const met = !data.unmet.includes(requirement);
                  const page = requirementPages[requirement];
                  const label = t(`serverTools.discovery.requirementsList.${requirement}`, {
                    count: DISCOVERY_MIN_MEMBERS,
                    days: DISCOVERY_OWNER_MIN_DAYS,
                    current: data.memberCount,
                  });
                  return (
                    <View
                      key={requirement}
                      accessible
                      accessibilityLabel={`${label}, ${met ? t('serverTools.discovery.met') : t('serverTools.discovery.unmet')}`}
                      style={settingsStyles.row}
                    >
                      <View style={[styles.mark, met && styles.markMet]}>
                        <Icon name={met ? 'check' : 'close'} size={12} color={met ? colors.success : colors.faint} />
                      </View>
                      <Text style={[styles.requirement, met && { color: colors.muted }]}>{label}</Text>
                      {!met && page && (
                        <Pressable
                          accessibilityRole="link"
                          hitSlop={8}
                          onPress={() => router.push({ pathname: `/server-settings/${page}`, params: { serverId: server.id } })}
                          style={styles.fix}
                        >
                          <Text style={styles.fixText}>{t('serverTools.discovery.fix')}</Text>
                        </Pressable>
                      )}
                    </View>
                  );
                })}
              </Section>

              <Section title={t('serverTools.discovery.listing')}>
                <View pointerEvents={blocked ? 'none' : 'auto'} style={blocked && { opacity: 0.5 }}>
                  <ToggleRow
                    label={t('serverTools.discovery.enabled')}
                    hint={ready || values.enabled ? t('serverTools.discovery.enabledHint') : t('serverTools.discovery.enabledBlocked')}
                    value={values.enabled}
                    onChange={(enabled) => edit({ enabled })}
                  />
                </View>
              </Section>

              <View style={{ gap: space.sm }}>
                <Text style={settingsStyles.section}>{upper(t('serverTools.discovery.tags', { max: DISCOVERY_MAX_TAGS }))}</Text>
                <View style={styles.tags}>
                  {discoveryTags.map((tag) => {
                    const checked = values.tags.includes(tag);
                    const disabled = !checked && values.tags.length >= DISCOVERY_MAX_TAGS;
                    return (
                      <Pressable
                        key={tag}
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked, disabled }}
                        disabled={disabled}
                        onPress={() => edit({ tags: checked ? values.tags.filter((v) => v !== tag) : [...values.tags, tag] })}
                        style={({ pressed }) => [styles.tag, checked && styles.tagOn, pressed && { backgroundColor: colors.hover }, disabled && { opacity: 0.4 }]}
                      >
                        {checked && <Icon name="check" size={14} color={colors.accent} />}
                        <Text style={[styles.tagText, checked && { color: colors.text }]}>{t(`serverTools.discovery.tagNames.${tag}`)}</Text>
                      </Pressable>
                    );
                  })}
                </View>
                {tagsError && <ErrorText>{tagsError}</ErrorText>}
              </View>

              <Section title={t('serverTools.discovery.language')} radio>
                {discoveryLanguages.map((code) => (
                  <Option
                    key={code}
                    label={t(`serverTools.discovery.languages.${code}`)}
                    selected={values.language === code}
                    onPress={() => edit({ language: code })}
                  />
                ))}
              </Section>
              {error && <ErrorText>{error}</ErrorText>}
              {saved && <Text style={styles.success}>{t('serverTools.discovery.saved')}</Text>}
            </>
          )
        )}
        {draft && <View style={{ height: saveBarSpace }} />}
      </SettingsScreen>
      <SaveBar
        visible={draft !== null}
        busy={busy}
        onSave={() => void save()}
        onReset={() => {
          setError(null);
          setDraft(null);
        }}
      />
    </View>
  );
}

export default function DiscoverySettings() {
  const { t } = useTranslation();
  return (
    <SettingsGate section="discovery" title={t('serverTools.discovery.title')}>
      {(server) => <Discovery server={server} />}
    </SettingsGate>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  delisted: {
    flexDirection: 'row',
    gap: space.sm,
    alignItems: 'flex-start',
    padding: space.md,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.danger,
  },
  delistedText: { flex: 1, color: colors.danger, fontSize: font.sm, fontFamily: fonts.medium, lineHeight: 19 },
  mark: { width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.raised },
  markMet: { backgroundColor: 'transparent', borderWidth: 1.5, borderColor: colors.success },
  requirement: { flex: 1, minWidth: 0, color: colors.text, fontSize: font.sm, fontFamily: fonts.medium, lineHeight: 19 },
  fix: { minHeight: 36, justifyContent: 'center' },
  fixText: { color: colors.accent, fontSize: font.sm, fontFamily: fonts.semibold },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  tag: {
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    paddingHorizontal: space.md,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  tagOn: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  tagText: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.medium },
  success: { color: colors.success, fontSize: font.sm, fontFamily: fonts.medium, paddingHorizontal: space.xs },
}));
