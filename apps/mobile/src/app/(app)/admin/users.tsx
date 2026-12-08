import { adminUserFilters, adminUserSorts, suspendUserSchema, type AdminUser, type AdminUsersResponse } from '@sisoda/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { Alert } from '../../../dialog';
import { AdminList, useAdminStyles, NotAdmin, refreshAdmin, Tag } from '../../../admin';
import { formatDateTime } from '../../../format';
import { api, errorText, meKey, queryClient, useCurrentUser } from '../../../api';
import { Option, Section } from '../../../components/SettingsList';
import { Avatar, BotBadge, Button, ErrorText, Field, Icon, Sheet, SheetGroup, SheetHeader, SheetItem, sheetScroll, type IconName } from '../../../components/ui';
import { issuesByField, requestErrors, type FieldErrors } from '../../../forms';
import { useColors } from '../../../theme';

type UserAction = 'grantAdmin' | 'revokeAdmin' | 'suspend' | 'unsuspend' | 'endSessions' | 'resetTwoFactor' | 'delete';

const userRequests: Record<UserAction, (user: AdminUser) => [string, 'PUT' | 'DELETE', unknown?]> = {
  grantAdmin: (u) => [`/api/admin/users/${u.id}/admin`, 'PUT', { isAdmin: true }],
  revokeAdmin: (u) => [`/api/admin/users/${u.id}/admin`, 'PUT', { isAdmin: false }],
  suspend: (u) => [`/api/admin/users/${u.id}/suspension`, 'PUT'],
  unsuspend: (u) => [`/api/admin/users/${u.id}/suspension`, 'DELETE'],
  endSessions: (u) => [`/api/admin/users/${u.id}/sessions`, 'DELETE'],
  resetTwoFactor: (u) => [`/api/admin/users/${u.id}/two-factor`, 'DELETE'],
  delete: (u) => [`/api/admin/users/${u.id}`, 'DELETE'],
};

async function runAction(user: AdminUser, action: UserAction, self: boolean, body?: unknown) {
  const [path, method, fixedBody] = userRequests[action](user);
  await api<void>(path, { method, body: fixedBody ?? body });
  if (self) await queryClient.invalidateQueries({ queryKey: meKey });
  await refreshAdmin();
}

function UserRow({ user, onPress }: { user: AdminUser; onPress: () => void }) {
  const colors = useColors();
  const adminStyles = useAdminStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityHint={t('admin.list.actions')}
      onPress={onPress}
      style={({ pressed }) => [adminStyles.row, pressed && { backgroundColor: colors.hover }]}
    >
      <Avatar user={user} presence={user.presence} />
      <View style={adminStyles.body}>
        <View style={adminStyles.titleLine}>
          <Text numberOfLines={1} style={adminStyles.title}>
            {user.username}
          </Text>
          {user.id === me.id && <Text style={adminStyles.meta}>({t('admin.users.you')})</Text>}
          {user.bot && <BotBadge />}
          {user.isAdmin && <Tag>{t('admin.roleAdmin')}</Tag>}
          {user.twoFactorEnabled && <Tag>{t('admin.users.twoFactorBadge')}</Tag>}
          {user.suspendedAt && <Tag tone="danger">{t('admin.users.suspendedBadge')}</Tag>}
        </View>
        <Text numberOfLines={1} style={adminStyles.sub}>
          {user.botOwner ? t('admin.users.botOwner', { name: user.botOwner.username }) : user.email}
        </Text>
        <Text numberOfLines={2} style={adminStyles.meta}>
          {[
            t('admin.users.joined', { date: formatDateTime(user.createdAt) }),
            !user.bot && (user.lastSeenAt ? t('admin.users.lastSeen', { date: formatDateTime(user.lastSeenAt) }) : t('admin.users.noSession')),
            user.ownedServers > 0 && t('admin.users.ownsServers', { count: user.ownedServers }),
          ]
            .filter(Boolean)
            .join(' · ')}
        </Text>
        {user.suspendedAt && (
          <Text style={adminStyles.danger}>
            {t('admin.users.suspendedSince', { date: formatDateTime(user.suspendedAt) })}
            {user.suspendedUntil && ` · ${t('security.adminSuspend.until', { date: formatDateTime(user.suspendedUntil) })}`}
            {user.suspensionReason && ` · ${t('admin.users.reason', { reason: user.suspensionReason })}`}
          </Text>
        )}
      </View>
      <View style={adminStyles.more}>
        <Icon name="more" size={18} color={colors.faint} />
      </View>
    </Pressable>
  );
}

const suspensionDurations = [
  { key: '1h', hours: 1 },
  { key: '1d', hours: 24 },
  { key: '7d', hours: 24 * 7 },
  { key: '30d', hours: 24 * 30 },
  { key: 'forever', hours: null },
] as const;

function UserSheet({ user, onClose }: { user: AdminUser; onClose: () => void }) {
  const colors = useColors();
  const adminStyles = useAdminStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const [suspending, setSuspending] = useState(false);
  const [reason, setReason] = useState('');
  const [duration, setDuration] = useState<(typeof suspensionDurations)[number]>(suspensionDurations[suspensionDurations.length - 1]!);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const close = () => {
    setSuspending(false);
    setReason('');
    setErrors({});
    onClose();
  };
  const self = user.id === me.id;
  const name = user.username;
  const texts: Record<Exclude<UserAction, 'suspend'>, { title: string; message: string; confirm: string }> = {
    grantAdmin: { title: t('admin.users.makeAdmin'), message: t('admin.users.makeAdminMessage', { name }), confirm: t('admin.users.makeAdmin') },
    revokeAdmin: {
      title: t('admin.users.removeAdmin'),
      message: self ? t('admin.users.removeSelfMessage') : t('admin.users.removeAdminMessage', { name }),
      confirm: t('admin.users.removeAdmin'),
    },
    unsuspend: { title: t('admin.users.unsuspendTitle'), message: t('admin.users.unsuspendMessage', { name }), confirm: t('admin.users.unsuspend') },
    endSessions: { title: t('admin.users.endSessionsTitle'), message: t('admin.users.endSessionsMessage', { name }), confirm: t('admin.users.endSessions') },
    resetTwoFactor: {
      title: t('admin.users.resetTwoFactorTitle'),
      message: t('admin.users.resetTwoFactorMessage', { name }),
      confirm: t('admin.users.resetTwoFactor'),
    },
    delete: { title: t('admin.users.deleteTitle', { name }), message: t('admin.users.deleteMessage'), confirm: t('admin.users.delete') },
  };

  const confirm = (action: Exclude<UserAction, 'suspend'>) => {
    const text = texts[action];
    close();
    Alert.alert(text.title, text.message, [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: text.confirm,
        style: action === 'delete' || action === 'revokeAdmin' ? 'destructive' : 'default',
        onPress: () => runAction(user, action, self).catch((err: unknown) => Alert.alert(text.title, t('admin.failed', { reason: errorText(err) }))),
      },
    ]);
  };

  const suspend = async () => {
    const parsed = suspendUserSchema.safeParse({ reason, durationHours: duration.hours });
    if (!parsed.success) return setErrors(issuesByField(parsed.error));
    setBusy(true);
    setErrors({});
    try {
      await runAction(user, 'suspend', self, parsed.data);
      close();
    } catch (err) {
      setErrors(requestErrors(err));
    } finally {
      setBusy(false);
    }
  };

  const item = (action: Exclude<UserAction, 'suspend'>, icon: IconName, danger?: boolean) => (
    <SheetItem icon={icon} label={texts[action].confirm} danger={danger} onPress={() => confirm(action)} />
  );

  return (
    <Sheet visible onClose={close}>
      {suspending ? (
        <ScrollView showsVerticalScrollIndicator={false} style={sheetScroll} keyboardShouldPersistTaps="handled" contentContainerStyle={adminStyles.form}>
          <SheetHeader title={t('admin.users.suspendTitle', { name })} onBack={() => setSuspending(false)} />
          <Text style={adminStyles.message}>{t('admin.users.suspendMessage')}</Text>
          <Field
            label={t('admin.users.suspendReason')}
            placeholder={t('admin.users.suspendReasonHint')}
            value={reason}
            onChangeText={setReason}
            maxLength={500}
            multiline
            style={adminStyles.multiline}
            error={errors.reason}
          />
          <Section title={t('security.adminSuspend.duration')} radio>
            {suspensionDurations.map((option) => (
              <Option
                key={option.key}
                label={t(`security.adminSuspend.durations.${option.key}`)}
                selected={duration.key === option.key}
                onPress={() => setDuration(option)}
              />
            ))}
          </Section>
          {errors[''] && <ErrorText>{errors['']}</ErrorText>}
          <Button title={t('admin.users.suspend')} variant="danger" busy={busy} onPress={() => void suspend()} />
        </ScrollView>
      ) : (
        <>
          <SheetHeader leading={<Avatar user={user} size={36} ring={colors.surface} />} title={name} subtitle={user.botOwner ? null : user.email} />
          {!user.bot && <SheetGroup>{user.isAdmin ? item('revokeAdmin', 'shield') : item('grantAdmin', 'shieldCheck')}</SheetGroup>}
          {!self && (
            <>
              <SheetGroup>
                {user.suspendedAt ? (
                  item('unsuspend', 'userCheck')
                ) : (
                  <SheetItem icon="ban" label={t('admin.users.suspend')} danger more onPress={() => setSuspending(true)} />
                )}
                {!user.bot && item('endSessions', 'logout')}
                {user.twoFactorEnabled && item('resetTwoFactor', 'key')}
              </SheetGroup>
              <SheetGroup>{item('delete', 'trash', true)}</SheetGroup>
            </>
          )}
        </>
      )}
    </Sheet>
  );
}

export default function AdminUsers() {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const [selected, setSelected] = useState<AdminUser | null>(null);
  if (!me.isAdmin) return <NotAdmin />;
  return (
    <AdminList<AdminUsersResponse, AdminUser>
      kind="users"
      title={t('admin.nav.users')}
      searchPlaceholder={t('admin.users.searchPlaceholder')}
      groups={[
        { name: 'filter', label: t('admin.list.filter'), options: adminUserFilters.map((o) => ({ value: o, label: t(`admin.users.filters.${o}`) })) },
        { name: 'sort', label: t('admin.list.sort'), options: adminUserSorts.map((o) => ({ value: o, label: t(`admin.users.sorts.${o}`) })) },
      ]}
      empty={t('admin.users.empty')}
      items={(response) => response.users}
      renderItem={(user) => <UserRow user={user} onPress={() => setSelected(user)} />}
    >
      {selected && <UserSheet user={selected} onClose={() => setSelected(null)} />}
    </AdminList>
  );
}
