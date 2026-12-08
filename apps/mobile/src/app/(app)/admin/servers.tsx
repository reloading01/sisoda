import { adminServerFilters, adminServerSorts, delistServerSchema, type AdminServer, type AdminServersResponse } from '@sisoda/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { Alert } from '../../../dialog';
import { AdminList, useAdminStyles, NotAdmin, refreshAdmin, Tag } from '../../../admin';
import { formatDateTime } from '../../../format';
import { api, errorText, useCurrentUser } from '../../../api';
import { Button, ErrorText, Field, Icon, ServerIcon, Sheet, SheetGroup, SheetHeader, SheetItem, sheetScroll } from '../../../components/ui';
import { issuesByField, requestErrors, type FieldErrors } from '../../../forms';
import { useColors } from '../../../theme';

function ServerRow({ server, onPress }: { server: AdminServer; onPress: () => void }) {
  const colors = useColors();
  const adminStyles = useAdminStyles();
  const { t } = useTranslation();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityHint={t('admin.list.actions')}
      onPress={onPress}
      style={({ pressed }) => [adminStyles.row, pressed && { backgroundColor: colors.hover }]}
    >
      <ServerIcon server={server} size={40} />
      <View style={adminStyles.body}>
        <View style={adminStyles.titleLine}>
          <Text numberOfLines={1} style={adminStyles.title}>
            {server.name}
          </Text>
          {server.discovery?.delisted ? (
            <Tag tone="danger">{t('admin.servers.delisted')}</Tag>
          ) : (
            server.discovery?.enabled && <Tag tone="success">{t('admin.servers.listed')}</Tag>
          )}
        </View>
        <Text numberOfLines={1} style={adminStyles.sub}>
          {t('admin.servers.owner', { name: server.owner.username })} · {t('admin.servers.members', { count: server.memberCount })}
        </Text>
        <Text numberOfLines={1} style={adminStyles.meta}>
          {t('admin.servers.created', { date: formatDateTime(server.createdAt) })}
        </Text>
      </View>
      <View style={adminStyles.more}>
        <Icon name="more" size={18} color={colors.faint} />
      </View>
    </Pressable>
  );
}

function ServerSheet({ server, onClose }: { server: AdminServer; onClose: () => void }) {
  const adminStyles = useAdminStyles();
  const { t } = useTranslation();
  const [delisting, setDelisting] = useState(false);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);

  const relist = () => {
    onClose();
    api<void>(`/api/admin/servers/${server.id}/delist`, { method: 'DELETE' })
      .then(refreshAdmin)
      .catch((err: unknown) => Alert.alert(t('admin.servers.relist'), t('admin.failed', { reason: errorText(err) })));
  };

  const remove = () => {
    const title = t('admin.servers.deleteTitle', { name: server.name });
    onClose();
    Alert.alert(title, t('admin.servers.deleteMessage'), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('admin.servers.delete'),
        style: 'destructive',
        onPress: () =>
          api<void>(`/api/admin/servers/${server.id}`, { method: 'DELETE' })
            .then(refreshAdmin)
            .catch((err: unknown) => Alert.alert(title, t('admin.failed', { reason: errorText(err) }))),
      },
    ]);
  };

  const delist = async () => {
    const parsed = delistServerSchema.safeParse({ reason });
    if (!parsed.success) return setErrors(issuesByField(parsed.error));
    setBusy(true);
    setErrors({});
    try {
      await api<void>(`/api/admin/servers/${server.id}/delist`, { method: 'PUT', body: { reason } });
      await refreshAdmin();
      onClose();
    } catch (err) {
      setErrors(requestErrors(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet visible onClose={onClose}>
      {delisting ? (
        <ScrollView showsVerticalScrollIndicator={false} style={sheetScroll} keyboardShouldPersistTaps="handled" contentContainerStyle={adminStyles.form}>
          <SheetHeader title={t('admin.servers.delistTitle', { name: server.name })} onBack={() => setDelisting(false)} />
          <Text style={adminStyles.message}>{t('admin.servers.delistMessage')}</Text>
          <Field
            label={t('admin.servers.reason')}
            value={reason}
            onChangeText={setReason}
            maxLength={500}
            multiline
            style={adminStyles.multiline}
            error={errors.reason}
          />
          {errors[''] && <ErrorText>{errors['']}</ErrorText>}
          <Button title={t('admin.servers.delist')} variant="danger" busy={busy} onPress={() => void delist()} />
        </ScrollView>
      ) : (
        <>
          <SheetHeader
            leading={<ServerIcon server={server} size={36} />}
            title={server.name}
            subtitle={t('admin.servers.owner', { name: server.owner.username })}
          />
          <SheetGroup>
            {server.discovery?.delisted ? (
              <SheetItem icon="compass" label={t('admin.servers.relist')} onPress={relist} />
            ) : (
              <SheetItem icon="eyeOff" label={t('admin.servers.delist')} more onPress={() => setDelisting(true)} />
            )}
          </SheetGroup>
          <SheetGroup>
            <SheetItem icon="trash" label={t('admin.servers.delete')} danger onPress={remove} />
          </SheetGroup>
        </>
      )}
    </Sheet>
  );
}

export default function AdminServers() {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const [selected, setSelected] = useState<AdminServer | null>(null);
  if (!me.isAdmin) return <NotAdmin />;
  return (
    <AdminList<AdminServersResponse, AdminServer>
      kind="servers"
      title={t('admin.nav.servers')}
      searchPlaceholder={t('admin.servers.searchPlaceholder')}
      groups={[
        { name: 'filter', label: t('admin.list.filter'), options: adminServerFilters.map((o) => ({ value: o, label: t(`admin.servers.filters.${o}`) })) },
        { name: 'sort', label: t('admin.list.sort'), options: adminServerSorts.map((o) => ({ value: o, label: t(`admin.servers.sorts.${o}`) })) },
      ]}
      empty={t('admin.servers.empty')}
      items={(response) => response.servers}
      renderItem={(server) => <ServerRow server={server} onPress={() => setSelected(server)} />}
    >
      {selected && <ServerSheet server={selected} onClose={() => setSelected(null)} />}
    </AdminList>
  );
}
