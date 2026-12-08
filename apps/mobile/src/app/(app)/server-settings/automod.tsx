import {
  AUTOMOD_RULES_PER_SERVER,
  automodRuleTypes,
  Permission,
  type AutoModRule,
  type AutoModRuleResponse,
  type AutoModRuleType,
  type ServerDetail,
} from '@sisoda/shared';
import { router } from 'expo-router';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Alert } from '../../../dialog';
import { api, errorText } from '../../../api';
import { LinkRow, Section, SettingsScreen, useSettingsStyles } from '../../../components/SettingsList';
import { EmptyState, ListSkeleton, type IconName } from '../../../components/ui';
import { SettingsGate } from '../../../serverSettings';
import { canAny } from '../../../servers';
import { automodKey, Hint, QueryError, updateList, upsertIn, useAutoModRules } from '../../../serverTools';
import { makeStyles, space, useColors } from '../../../theme';

const typeIcons: Record<AutoModRuleType, IconName> = { KEYWORD: 'type', LINK: 'link', MENTION_SPAM: 'at', SPAM: 'zap' };

function summary(rule: AutoModRule, t: TFunction) {
  switch (rule.type) {
    case 'KEYWORD':
      return t('serverTools.automod.summary.keywords', { count: rule.config.keywords.length });
    case 'LINK':
      return [
        rule.config.blockLinks &&
          t(rule.config.allowedDomains.length ? 'serverTools.automod.summary.unlistedLinks' : 'serverTools.automod.summary.allLinks'),
        rule.config.blockInvites && t('serverTools.automod.summary.invites'),
      ]
        .filter(Boolean)
        .join(', ');
    case 'MENTION_SPAM':
      return t('serverTools.automod.summary.mentions', { count: rule.config.maxMentions });
    case 'SPAM':
      return [
        rule.config.duplicates && t('serverTools.automod.summary.duplicates', rule.config.duplicates),
        rule.config.rate && t('serverTools.automod.summary.rate', rule.config.rate),
      ]
        .filter(Boolean)
        .join(', ');
  }
}

function RuleRow({ rule, serverId }: { rule: AutoModRule; serverId: string }) {
  const colors = useColors();
  const settingsStyles = useSettingsStyles();
  const styles = useStyles();
  const { t } = useTranslation();
  const toggle = async () => {
    const enabled = !rule.enabled;
    const key = automodKey(serverId);
    updateList<AutoModRule>(key, (list) => upsertIn(list, { ...rule, enabled }));
    const { id, createdAt, updatedAt, ...input } = rule;
    try {
      const { rule: saved } = await api<AutoModRuleResponse>(`/api/servers/${serverId}/automod/rules/${id}`, {
        method: 'PUT',
        body: { ...input, enabled },
      });
      updateList<AutoModRule>(key, (list) => upsertIn(list, saved));
    } catch (err) {
      updateList<AutoModRule>(key, (list) => upsertIn(list, rule));
      Alert.alert(rule.name, errorText(err));
    }
  };
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.push({ pathname: '/server-settings/automod-rule', params: { serverId, ruleId: rule.id } })}
      style={({ pressed }) => [settingsStyles.row, pressed && { backgroundColor: colors.hover }]}
    >
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={1} style={settingsStyles.rowText}>
          {rule.name}
        </Text>
        <Text numberOfLines={2} style={settingsStyles.rowSub}>
          {`${t(`serverTools.automod.types.${rule.type}`)} · ${summary(rule, t)}`}
        </Text>
      </View>
      <Pressable
        accessibilityRole="switch"
        accessibilityLabel={t('serverTools.automod.toggle', { name: rule.name })}
        accessibilityState={{ checked: rule.enabled }}
        hitSlop={8}
        onPress={() => void toggle()}
        style={styles.switchHit}
      >
        <View style={[styles.switch, rule.enabled && styles.switchOn]}>
          <View style={[styles.knob, rule.enabled && styles.knobOn]} />
        </View>
      </Pressable>
    </Pressable>
  );
}

function AutoMod({ server }: { server: ServerDetail }) {
  const { t } = useTranslation();
  const rules = useAutoModRules(server.id);
  const count = rules.data?.length ?? 0;
  const full = count >= AUTOMOD_RULES_PER_SERVER;
  const add = (type: AutoModRuleType) => {
    if (full) return Alert.alert(t('serverTools.automod.add'), t('serverTools.automod.full'));
    router.push({ pathname: '/server-settings/automod-rule', params: { serverId: server.id, type } });
  };

  return (
    <SettingsScreen title={t('serverTools.automod.title')} subtitle={server.name}>
      <Hint>{t('serverTools.automod.description')}</Hint>
      {canAny(server.permissions, Permission.VIEW_AUDIT_LOG | Permission.ADMINISTRATOR) && (
        <Section>
          <LinkRow
            icon="history"
            label={t('serverTools.automod.recent')}
            onPress={() => router.push({ pathname: '/server-settings/audit-log', params: { serverId: server.id, action: 'AUTOMOD_BLOCK' } })}
          />
        </Section>
      )}
      {rules.isPending ? (
        <ListSkeleton rows={3} />
      ) : rules.isError ? (
        <QueryError error={rules.error} onRetry={() => void rules.refetch()} />
      ) : count === 0 ? (
        <EmptyState title={t('serverTools.automod.empty')} />
      ) : (
        <Section title={t('serverTools.automod.rules')} hint={t('serverTools.automod.count', { count, max: AUTOMOD_RULES_PER_SERVER })}>
          {rules.data.map((rule) => (
            <RuleRow key={rule.id} rule={rule} serverId={server.id} />
          ))}
        </Section>
      )}
      {rules.data && (
        <Section title={t('serverTools.automod.add')} hint={full ? t('serverTools.automod.full') : undefined}>
          {automodRuleTypes.map((type) => (
            <LinkRow
              key={type}
              icon={typeIcons[type]}
              label={t(`serverTools.automod.types.${type}`)}
              hint={t(`serverTools.automod.typeHints.${type}`)}
              onPress={() => add(type)}
            />
          ))}
        </Section>
      )}
      <View style={{ height: space.sm }} />
    </SettingsScreen>
  );
}

export default function AutoModSettings() {
  const { t } = useTranslation();
  return (
    <SettingsGate section="automod" title={t('serverTools.automod.title')}>
      {(server) => <AutoMod server={server} />}
    </SettingsGate>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  switchHit: { minHeight: 48, justifyContent: 'center', paddingLeft: space.sm },
  switch: { width: 44, height: 26, borderRadius: 13, backgroundColor: colors.raised, borderWidth: 1, borderColor: colors.fieldBorder, padding: 2 },
  switchOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  knob: { width: 20, height: 20, borderRadius: 10, backgroundColor: colors.muted },
  knobOn: { backgroundColor: colors.accentFg, transform: [{ translateX: 18 }] },
}));
