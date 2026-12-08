import { Permission, type Role, type ServerDetail } from '@sisoda/shared';
import { useLocalSearchParams } from 'expo-router';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { KeyboardStickyView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { queryClient, useCurrentUser } from './api';
import { SettingsScreen } from './components/SettingsList';
import { Button, EmptyState, ErrorText, ListSkeleton } from './components/ui';
import i18next from './i18n';
import { canAny, serverKeys, useServer } from './servers';
import { font, fonts, makeStyles, space, useColors } from './theme';

// Same keys as the web client.
export const settingsKeys = {
  invites: (id: string) => ['invites', id],
  bans: (id: string) => ['bans', id],
  audit: (id: string) => ['audit', id],
  vanity: (id: string) => ['vanity', id],
};

// Who may open each page; the web's settingsSections.
const sectionBits = {
  overview: Permission.MANAGE_SERVER,
  invites: Permission.MANAGE_SERVER,
  roles: Permission.MANAGE_ROLES,
  members: Permission.KICK_MEMBERS | Permission.BAN_MEMBERS | Permission.MODERATE_MEMBERS | Permission.MANAGE_ROLES,
  bans: Permission.BAN_MEMBERS,
  'audit-log': Permission.VIEW_AUDIT_LOG,
  emojis: Permission.MANAGE_EMOJIS,
  stickers: Permission.MANAGE_EMOJIS,
  soundboard: Permission.MANAGE_EMOJIS,
  reports: Permission.MANAGE_MESSAGES | Permission.KICK_MEMBERS,
  automod: Permission.MANAGE_SERVER,
  template: Permission.MANAGE_SERVER,
  'discord-import': Permission.MANAGE_SERVER,
  discovery: Permission.MANAGE_SERVER,
  safety: Permission.MANAGE_SERVER,
  onboarding: Permission.MANAGE_SERVER,
  rituals: Permission.MANAGE_SERVER,
  insights: Permission.VIEW_INSIGHTS,
  appeals: Permission.BAN_MEMBERS,
};

export type SettingsSection = keyof typeof sectionBits;

// App Store guidelines 4.1/5.2: the iOS app never offers to connect to or import from Discord.
export const canOpen = (server: ServerDetail, section: SettingsSection) =>
  !(section === 'discord-import' && Platform.OS === 'ios') && canAny(server.permissions, sectionBits[section] | Permission.ADMINISTRATOR);

// Bot managers and anyone managing a text channel's webhooks (web: canManageIntegrations).
export const canManageIntegrations = (server: ServerDetail) =>
  canAny(server.permissions, Permission.MANAGE_SERVER | Permission.ADMINISTRATOR) ||
  server.channels.some((c) => c.type === 'TEXT' && canAny(c.permissions, Permission.MANAGE_WEBHOOKS | Permission.ADMINISTRATOR));

// Whether the server settings open at all: some page, the integrations or the ownership transfer.
export const canOpenSettings = (server: ServerDetail, meId: string) =>
  server.ownerId === meId || canManageIntegrations(server) || (Object.keys(sectionBits) as SettingsSection[]).some((s) => canOpen(server, s));

export function setRoles(serverId: string, update: (roles: Role[]) => Role[]) {
  queryClient.setQueryData<ServerDetail>(serverKeys.detail(serverId), (detail) => detail && { ...detail, roles: update(detail.roles) });
}

export const byRoleRank = (a: Role, b: Role) => b.position - a.position;

// Rough length of a duration: "45 saniye", "12 dakika", "3 saat", "2 gün".
export function formatRemaining(ms: number) {
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  const t = (unit: string, count: number) => i18next.t(`serverSettings.time.${unit}`, { count });
  if (seconds < 60) return t('seconds', seconds);
  if (seconds < 3600) return t('minutes', Math.ceil(seconds / 60));
  if (seconds < 86400) return t('hours', Math.ceil(seconds / 3600));
  return t('days', Math.ceil(seconds / 86400));
}

// The page's server, once loaded and once the viewer may open `section` ('ownership' pages are the owner's alone).
export function SettingsGate({
  section,
  title,
  children,
}: {
  section: SettingsSection | 'ownership' | 'hub';
  title: string;
  children: (server: ServerDetail) => ReactNode;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const { serverId } = useLocalSearchParams<{ serverId: string }>();
  const server = useServer(serverId);
  if (server.data) {
    const allowed =
      section === 'hub' ? true : section === 'ownership' ? server.data.ownerId === me.id : canOpen(server.data, section);
    if (allowed) return children(server.data);
  }
  return (
    <SettingsScreen title={title} subtitle={server.data?.name}>
      {server.isPending ? (
        <ListSkeleton rows={6} />
      ) : server.isError ? (
        <View style={styles.error}>
          <ErrorText>{server.error.message}</ErrorText>
          <Button title={t('actions.retry')} variant="secondary" onPress={() => void server.refetch()} />
        </View>
      ) : (
        <EmptyState title={t('serverSettings.noAccess')} />
      )}
    </SettingsScreen>
  );
}

// Pinned above the keyboard while a form has unsaved changes.
export function SaveBar({ visible, busy, onSave, onReset }: { visible: boolean; busy: boolean; onSave: () => void; onReset: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  if (!visible) return null;
  return (
    <KeyboardStickyView offset={{ opened: insets.bottom }} style={[styles.bar, { paddingBottom: insets.bottom + space.sm }]}>
      <Text numberOfLines={2} style={styles.barText}>
        {t('serverSettings.unsaved')}
      </Text>
      <Button title={t('serverSettings.reset')} variant="secondary" disabled={busy} onPress={onReset} />
      <Button title={t('actions.save')} busy={busy} onPress={onSave} />
    </KeyboardStickyView>
  );
}

// Room at the end of a form so its last field can scroll clear of the save bar.
export const saveBarSpace = 88;

export function RoleDot({ color, size = 12 }: { color: string | null; size?: number }) {
  const colors = useColors();
  return (
    <View
      style={[
        { width: size, height: size, borderRadius: size / 2 },
        color ? { backgroundColor: color } : { borderWidth: 1.5, borderColor: colors.faint },
      ]}
    />
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  error: { alignItems: 'center', gap: space.md, paddingVertical: space.xl },
  bar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingTop: space.sm,
    backgroundColor: colors.sunken,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  barText: { flex: 1, color: colors.text, fontSize: font.sm, fontFamily: fonts.medium },
}));
