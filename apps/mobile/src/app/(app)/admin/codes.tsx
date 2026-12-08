import {
  createRegistrationCodeSchema,
  type InstanceSettings,
  type RegistrationCode,
  type RegistrationCodeResponse,
  type RegistrationCodesResponse,
} from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Alert } from '../../../dialog';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { adminKey, ChipRow, useAdminStyles, NotAdmin, QueryError, refreshAdmin, Tag } from '../../../admin';
import { formatDateTime } from '../../../format';
import { api, errorText, queryClient, useCurrentUser } from '../../../api';
import { ScreenHeader } from '../../../components/ScreenHeader';
import { Section, useSettingsStyles } from '../../../components/SettingsList';
import {
  Button,
  copyText,
  EmptyState,
  ErrorText,
  Field,
  Icon,
  ListSkeleton,
  shareText,
  Sheet,
  SheetGroup,
  SheetHeader,
  SheetItem,
  sheetScroll,
  ToggleRow,
} from '../../../components/ui';
import { apiUrl } from '../../../config';
import { upper } from '../../../i18n';
import { font, fonts, makeStyles, radius, space, useColors } from '../../../theme';

const durations = [
  { key: '1h', hours: 1 },
  { key: '1d', hours: 24 },
  { key: '7d', hours: 24 * 7 },
  { key: '30d', hours: 24 * 30 },
  { key: 'forever', hours: null },
] as const;

const codesKey = [...adminKey, 'registration-codes'];
const settingsKey = [...adminKey, 'settings'];

type Status = 'active' | 'expired' | 'usedUp' | 'revoked';

function codeStatus(code: RegistrationCode, now: number): Status {
  if (code.revokedAt) return 'revoked';
  if (code.expiresAt && Date.parse(code.expiresAt) <= now) return 'expired';
  if (code.maxUses !== null && code.uses >= code.maxUses) return 'usedUp';
  return 'active';
}

const inviteUrl = (code: string) => `${apiUrl}/register?code=${encodeURIComponent(code)}`;

function RegistrationMode() {
  const { t } = useTranslation();
  const settings = useQuery({ queryKey: settingsKey, queryFn: () => api<InstanceSettings>('/api/admin/settings') });
  const save = (body: InstanceSettings) => {
    // The switch follows the tap at once; a failed save puts the stored value back.
    queryClient.setQueryData(settingsKey, body);
    api<InstanceSettings>('/api/admin/settings', { method: 'PUT', body })
      .catch((err: unknown) => Alert.alert(t('admin.codes.open'), t('admin.failed', { reason: errorText(err) })))
      .finally(() => void queryClient.invalidateQueries({ queryKey: settingsKey }));
  };
  if (settings.isPending) return <ListSkeleton rows={1} />;
  if (settings.isError) return <QueryError error={settings.error} onRetry={() => void settings.refetch()} />;
  return (
    <ToggleRow
      label={t('admin.codes.open')}
      hint={t('admin.codes.openHint')}
      value={settings.data.registrationOpen}
      onChange={(registrationOpen) => save({ registrationOpen })}
    />
  );
}

function CreateSheet({ onClose, onCreated }: { onClose: () => void; onCreated: (code: RegistrationCode) => void }) {
  const adminStyles = useAdminStyles();
  const styles = useStyles();
  const { t } = useTranslation();
  const [maxUses, setMaxUses] = useState('');
  const [duration, setDuration] = useState(2);
  const [invalid, setInvalid] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const create = async () => {
    const trimmed = maxUses.trim();
    const parsed = createRegistrationCodeSchema.safeParse({
      maxUses: trimmed === '' ? null : Number(trimmed),
      expiresInHours: durations[duration]!.hours,
    });
    setInvalid(!parsed.success);
    setError(null);
    if (!parsed.success) return;
    setBusy(true);
    try {
      const { code } = await api<RegistrationCodeResponse>('/api/admin/registration-codes', { method: 'POST', body: parsed.data });
      await queryClient.invalidateQueries({ queryKey: codesKey });
      onCreated(code);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet visible onClose={onClose}>
      <ScrollView showsVerticalScrollIndicator={false} style={sheetScroll} keyboardShouldPersistTaps="handled" contentContainerStyle={adminStyles.form}>
        <SheetHeader title={t('admin.codes.create')} />
        <Field
          label={t('admin.codes.maxUses')}
          placeholder={t('admin.codes.unlimited')}
          value={maxUses}
          onChangeText={setMaxUses}
          keyboardType="number-pad"
          maxLength={4}
          error={invalid ? t('admin.codes.maxUsesInvalid') : undefined}
        />
        <View style={{ gap: 6 }}>
          <Text style={styles.label}>{upper(t('admin.codes.validity'))}</Text>
          <View accessibilityRole="radiogroup" style={styles.durations}>
            {durations.map((d, i) => (
              <SheetItem key={d.key} label={t(`admin.codes.durations.${d.key}`)} selected={duration === i} onPress={() => setDuration(i)} />
            ))}
          </View>
        </View>
        {error && <ErrorText>{error}</ErrorText>}
        <Button title={t('admin.codes.create')} busy={busy} onPress={() => void create()} />
      </ScrollView>
    </Sheet>
  );
}

function CodeSheet({ code, onClose }: { code: RegistrationCode; onClose: () => void }) {
  const { t } = useTranslation();
  const active = codeStatus(code, Date.now()) === 'active';
  const revoke = () => {
    onClose();
    Alert.alert(t('admin.codes.revokeTitle'), t('admin.codes.revokeMessage', { code: code.code }), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('admin.codes.revoke'),
        style: 'destructive',
        onPress: () =>
          api<void>(`/api/admin/registration-codes/${code.id}`, { method: 'DELETE' })
            .then(() => queryClient.invalidateQueries({ queryKey: codesKey }))
            .catch((err: unknown) => Alert.alert(t('admin.codes.revokeTitle'), t('admin.failed', { reason: errorText(err) }))),
      },
    ]);
  };
  return (
    <Sheet visible onClose={onClose}>
      <SheetHeader title={code.code} subtitle={t('admin.codes.createdBy', { name: code.createdBy.username })} />
      <SheetGroup>
        <SheetItem
          icon="link"
          label={t('admin.codes.copyLink')}
          onPress={() => {
            onClose();
            void copyText(inviteUrl(code.code));
          }}
        />
        <SheetItem
          icon="share"
          label={t('admin.codes.shareLink')}
          onPress={() => {
            onClose();
            void shareText(inviteUrl(code.code));
          }}
        />
      </SheetGroup>
      {active && (
        <SheetGroup>
          <SheetItem icon="ban" label={t('admin.codes.revoke')} danger onPress={revoke} />
        </SheetGroup>
      )}
    </Sheet>
  );
}

function CodeRow({ code, now, onPress }: { code: RegistrationCode; now: number; onPress: () => void }) {
  const colors = useColors();
  const settingsStyles = useSettingsStyles();
  const adminStyles = useAdminStyles();
  const styles = useStyles();
  const { t } = useTranslation();
  const status = codeStatus(code, now);
  const active = status === 'active';
  const uses = t('admin.codes.uses', { uses: code.uses, max: code.maxUses ?? t('admin.codes.unlimitedLower') });
  const expires = code.expiresAt ? t('admin.codes.expires', { date: formatDateTime(code.expiresAt) }) : t('admin.codes.never');
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityHint={t('admin.list.actions')}
      onPress={onPress}
      style={({ pressed }) => [settingsStyles.row, pressed && { backgroundColor: colors.hover }]}
    >
      <View style={adminStyles.body}>
        <View style={adminStyles.titleLine}>
          <Text numberOfLines={1} style={[styles.code, !active && styles.inactive]}>
            {code.code}
          </Text>
          <Tag tone={active ? 'success' : undefined}>{t(`admin.codes.statuses.${status}`)}</Tag>
        </View>
        <Text numberOfLines={1} style={adminStyles.meta}>
          {uses} · {expires}
        </Text>
      </View>
      <Icon name="more" size={18} color={colors.faint} />
    </Pressable>
  );
}

export default function AdminCodes() {
  const colors = useColors();
  const settingsStyles = useSettingsStyles();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const me = useCurrentUser();
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<RegistrationCode | null>(null);
  const [pulling, setPulling] = useState(false);
  const [filter, setFilter] = useState('all');
  const codes = useQuery({
    queryKey: codesKey,
    queryFn: async () => (await api<RegistrationCodesResponse>('/api/admin/registration-codes')).codes,
    enabled: me.isAdmin,
  });
  if (!me.isAdmin) return <NotAdmin />;

  const now = Date.now();
  const shown = codes.data?.filter((code) => filter === 'all' || (codeStatus(code, now) === 'active') === (filter === 'active'));
  const refresh = () => {
    setPulling(true);
    refreshAdmin().finally(() => setPulling(false));
  };

  return (
    <View style={[settingsStyles.root, { paddingTop: insets.top }]}>
      <ScreenHeader title={t('admin.nav.codes')} />
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[settingsStyles.content, { paddingBottom: insets.bottom + space.xl }]}
        refreshControl={<RefreshControl refreshing={pulling} onRefresh={refresh} tintColor={colors.accent} colors={[colors.accent]} progressBackgroundColor={colors.raised} />}
      >
        <Section title={t('admin.codes.registration')} hint={t('admin.codes.description')}>
          <RegistrationMode />
        </Section>
        <Button title={t('admin.codes.create')} onPress={() => setCreating(true)} />
        {codes.isPending ? (
          <ListSkeleton rows={4} />
        ) : codes.isError ? (
          <QueryError error={codes.error} onRetry={() => void codes.refetch()} />
        ) : codes.data.length === 0 ? (
          <EmptyState title={t('admin.codes.empty')} />
        ) : (
          <>
            <View style={styles.filter}>
              <ChipRow
                label={t('admin.list.filter')}
                options={(['all', 'active', 'ended'] as const).map((o) => ({ value: o, label: t(`admin.codes.filter.${o}`) }))}
                value={filter}
                onChange={setFilter}
              />
            </View>
            {shown!.length === 0 ? (
              <EmptyState title={t('admin.codes.none')} />
            ) : (
              <Section title={t('admin.codes.list')} hint={t('admin.total', { count: shown!.length })}>
                {shown!.map((code, i) => (
                  <View key={code.id} style={i > 0 && styles.divider}>
                    <CodeRow code={code} now={now} onPress={() => setSelected(code)} />
                  </View>
                ))}
              </Section>
            )}
          </>
        )}
      </ScrollView>
      {creating && (
        <CreateSheet
          onClose={() => setCreating(false)}
          onCreated={(code) => {
            setCreating(false);
            setSelected(code);
          }}
        />
      )}
      {selected && <CodeSheet code={selected} onClose={() => setSelected(null)} />}
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  label: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5 },
  durations: { borderRadius: radius.xl, backgroundColor: colors.base, overflow: 'hidden' },
  code: { flexShrink: 1, color: colors.text, fontSize: font.base, fontFamily: fonts.mono },
  inactive: { color: colors.faint, textDecorationLine: 'line-through' },
  filter: { marginHorizontal: -space.lg },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
}));
