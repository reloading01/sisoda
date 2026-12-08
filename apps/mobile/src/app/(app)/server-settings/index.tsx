import type { ServerDetail } from '@sisoda/shared';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import { useCurrentUser } from '../../../api';
import { LinkRow, Section, SettingsScreen } from '../../../components/SettingsList';
import { EmptyState, ServerIcon, type IconName } from '../../../components/ui';
import { canManageIntegrations, canOpen, canOpenSettings, SettingsGate, type SettingsSection } from '../../../serverSettings';
import { useMembers } from '../../../servers';
import { font, fonts, makeStyles, space } from '../../../theme';

interface Row {
  route: string;
  icon: IconName;
  label: string;
  value?: string | undefined;
  visible: boolean;
}

function Hub({ server }: { server: ServerDetail }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const members = useMembers(server.id).data;
  const roleCount = server.roles.filter((r) => !r.isDefault).length;
  const row = (section: SettingsSection, icon: IconName, label: string, value?: string): Row => ({
    route: section,
    icon,
    label,
    value,
    visible: canOpen(server, section),
  });

  const groups: { key: string; title: string; rows: Row[] }[] = [
    {
      key: 'server',
      title: t('serverSettings.groups.server'),
      rows: [
        row('overview', 'sliders', t('serverSettings.general')),
        row('roles', 'shield', t('serverSettings.roles'), String(roleCount)),
        row('emojis', 'smile', t('serverSettings.emojis')),
        row('stickers', 'sticker', t('serverSettings.stickers')),
        row('soundboard', 'music', t('serverSettings.soundboard')),
        row('template', 'layers', t('serverSettings.template')),
        row('discord-import', 'upload', t('serverAdmin.discordImport.nav')),
        row('discovery', 'compass', t('serverSettings.discovery')),
        row('onboarding', 'list', t('serverAdmin.nav.onboarding')),
        row('rituals', 'cake', t('rituals.settings.nav')),
        row('insights', 'history', t('serverAdmin.insights.title')),
        { route: 'integrations', icon: 'webhook' as const, label: t('serverSettings.integrations'), visible: canManageIntegrations(server) },
      ],
    },
    {
      key: 'people',
      title: t('serverSettings.groups.people'),
      rows: [
        row('members', 'users', t('serverSettings.members'), members && String(members.length)),
        row('invites', 'link', t('serverSettings.invites')),
        row('bans', 'ban', t('serverSettings.bans')),
      ],
    },
    {
      key: 'moderation',
      title: t('serverSettings.groups.moderation'),
      rows: [
        row('audit-log', 'history', t('serverSettings.audit')),
        row('reports', 'flag', t('serverSettings.reports')),
        row('automod', 'shieldCheck', t('serverSettings.automod')),
        row('safety', 'lock', t('serverAdmin.nav.safety')),
        row('appeals', 'mail', t('serverAdmin.appeals.title')),
      ],
    },
    {
      key: 'owner',
      title: t('serverSettings.ownerGroup'),
      rows: [
        { route: 'export', icon: 'archive' as const, label: t('serverAdmin.archive.nav'), visible: server.ownerId === me.id },
        { route: 'ownership', icon: 'crown' as const, label: t('serverSettings.ownership'), visible: server.ownerId === me.id },
      ],
    },
  ]
    .map((group) => ({ ...group, rows: group.rows.filter((r) => r.visible) }))
    .filter((group) => group.rows.length > 0);

  return (
    <SettingsScreen title={t('serverSettings.title')}>
      <View style={styles.hero}>
        <ServerIcon server={server} size={64} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={2} style={styles.name}>
            {server.name}
          </Text>
          {members && (
            <Text numberOfLines={1} style={styles.meta}>
              {t('serverSettings.memberCount', { count: members.length })}
            </Text>
          )}
        </View>
      </View>
      {!canOpenSettings(server, me.id) && <EmptyState title={t('serverSettings.noAccess')} />}
      {groups.map((group) => (
        <Section key={group.key} title={group.title}>
          {group.rows.map((r) => (
            <LinkRow
              key={r.route}
              icon={r.icon}
              label={r.label}
              value={r.value}
              onPress={() => router.push({ pathname: `/server-settings/${r.route}`, params: { serverId: server.id } })}
            />
          ))}
        </Section>
      ))}
    </SettingsScreen>
  );
}

export default function ServerSettingsHub() {
  const { t } = useTranslation();
  return (
    <SettingsGate section="hub" title={t('serverSettings.title')}>
      {(server) => <Hub server={server} />}
    </SettingsGate>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  hero: { flexDirection: 'row', alignItems: 'center', gap: space.lg, paddingHorizontal: space.xs },
  name: { color: colors.text, fontSize: font.xl, fontFamily: fonts.bold },
  meta: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, marginTop: 2 },
}));
