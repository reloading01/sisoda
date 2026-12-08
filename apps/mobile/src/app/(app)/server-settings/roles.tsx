import type { Role, RoleResponse, ServerDetail } from '@sisoda/shared';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Alert } from '../../../dialog';
import { api, errorText, queryClient, useCurrentUser } from '../../../api';
import { LinkRow, Section, SettingsScreen, useSettingsStyles } from '../../../components/SettingsList';
import { EmptyState, IconButton } from '../../../components/ui';
import { byRoleRank, RoleDot, setRoles, SettingsGate } from '../../../serverSettings';
import { hierarchy, serverKeys, useMembers } from '../../../servers';
import { font, fonts, makeStyles, space, useColors } from '../../../theme';

const openRole = (serverId: string, roleId: string) => router.push({ pathname: '/server-settings/role', params: { serverId, roleId } });

function Roles({ server }: { server: ServerDetail }) {
  const colors = useColors();
  const styles = useStyles();
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const members = useMembers(server.id).data;
  const { outranksRole } = hierarchy(server, members, me.id);
  const [reordering, setReordering] = useState(false);
  const [creating, setCreating] = useState(false);
  const ranked = server.roles.filter((r) => !r.isDefault).sort(byRoleRank);
  const everyone = server.roles.find((r) => r.isDefault);
  const countOf = (role: Role) => members?.filter((m) => m.roleIds.includes(role.id)).length;

  const create = async () => {
    setCreating(true);
    try {
      const { role } = await api<RoleResponse>(`/api/servers/${server.id}/roles`, { method: 'POST', body: { name: t('serverSettings.role.newRole') } });
      setRoles(server.id, (roles) => (roles.some((r) => r.id === role.id) ? roles : [...roles, role]));
      openRole(server.id, role.id);
    } catch (err) {
      Alert.alert(t('serverSettings.role.create'), errorText(err));
    } finally {
      setCreating(false);
    }
  };

  // Swaps a role with its neighbour; the API takes every non-default role id, lowest first.
  const move = (index: number, by: -1 | 1) => {
    const next = ranked.map((r) => r.id);
    const [id] = next.splice(index, 1);
    next.splice(index + by, 0, id!);
    const lowestFirst = [...next].reverse();
    const previous = server.roles;
    setRoles(server.id, (roles) => roles.map((r) => (r.isDefault ? r : { ...r, position: lowestFirst.indexOf(r.id) + 1 })));
    api<void>(`/api/servers/${server.id}/roles/order`, { method: 'PUT', body: { roleIds: lowestFirst } }).catch((err: unknown) => {
      setRoles(server.id, () => previous);
      void queryClient.invalidateQueries({ queryKey: serverKeys.detail(server.id) });
      Alert.alert(t('serverSettings.reorder'), errorText(err));
    });
  };

  const actions = (
    <>
      {ranked.length > 1 && (
        <Pressable accessibilityRole="button" onPress={() => setReordering((r) => !r)} hitSlop={6} style={styles.textAction}>
          <Text style={[styles.textActionLabel, reordering && { color: colors.accent }]}>
            {t(reordering ? 'serverSettings.reorderDone' : 'serverSettings.reorder')}
          </Text>
        </Pressable>
      )}
      {!reordering &&
        (creating ? (
          <ActivityIndicator style={styles.spinner} color={colors.accent} />
        ) : (
          <IconButton icon="plus" label={t('serverSettings.role.create')} color={colors.text} onPress={() => void create()} />
        ))}
    </>
  );

  return (
    <SettingsScreen title={t('serverSettings.roles')} subtitle={server.name} actions={actions}>
      {ranked.length === 0 ? (
        <EmptyState title={t('serverSettings.roles')} text={t('serverSettings.noRoles')} />
      ) : (
        <Section
          title={t('serverSettings.rolesCount', { count: ranked.length })}
          hint={reordering ? t('serverSettings.reorderHint') : t('serverSettings.rolesHint')}
        >
          {ranked.map((role, index) =>
            reordering ? (
              <View key={role.id} style={[settingsStyles.row, !outranksRole(role) && styles.locked]}>
                <RoleDot color={role.color} size={14} />
                <Text numberOfLines={1} style={[settingsStyles.rowText, { flex: 1 }]}>
                  {role.name}
                </Text>
                <IconButton
                  icon="arrowUp"
                  label={t('serverSettings.moveUp', { name: role.name })}
                  disabled={index === 0 || !outranksRole(role) || !outranksRole(ranked[index - 1]!)}
                  onPress={() => move(index, -1)}
                />
                <IconButton
                  icon="arrowDown"
                  label={t('serverSettings.moveDown', { name: role.name })}
                  disabled={index === ranked.length - 1 || !outranksRole(role)}
                  onPress={() => move(index, 1)}
                />
              </View>
            ) : (
              <LinkRow
                key={role.id}
                leading={<RoleDot color={role.color} size={14} />}
                label={role.name}
                value={countOf(role) === undefined ? undefined : t('serverSettings.role.members', { count: countOf(role) })}
                onPress={() => openRole(server.id, role.id)}
              />
            ),
          )}
        </Section>
      )}
      {everyone && !reordering && (
        <Section hint={t('serverSettings.role.everyoneHint')}>
          <LinkRow icon="users" label={t('serverSettings.role.everyone')} onPress={() => openRole(server.id, everyone.id)} />
        </Section>
      )}
    </SettingsScreen>
  );
}

export default function ServerRoles() {
  const { t } = useTranslation();
  return (
    <SettingsGate section="roles" title={t('serverSettings.roles')}>
      {(server) => <Roles server={server} />}
    </SettingsGate>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  textAction: { minHeight: 40, justifyContent: 'center', paddingHorizontal: space.md },
  textActionLabel: { color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
  spinner: { width: 40, height: 40 },
  locked: { opacity: 0.45 },
}));
