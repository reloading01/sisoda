import {
  changeEmailSchema,
  changePasswordSchema,
  deleteAccountSchema,
  renamePasskeySchema,
  setBirthYearSchema,
  type AuthStatusResponse,
  type MeResponse,
  type OAuthAuthorizationsResponse,
  type Passkey,
  type PasskeysResponse,
  type PublicUser,
  type WebAuthnOptionsResponse,
} from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Directory } from 'expo-file-system';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Alert } from '../../../dialog';
import { api, errorText, meKey, queryClient, useCurrentUser } from '../../../api';
import { InfoRow, LinkRow, Section, SettingsScreen, useSettingsStyles } from '../../../components/SettingsList';
import { Avatar, Button, ErrorText, Field, Icon, pickerCancelled, Sheet, sheetScroll, ToggleRow } from '../../../components/ui';
import { formatDay } from '../../../format';
import { issuesByField, requestErrors, type FieldErrors } from '../../../forms';
import { updatePreferences } from '../../../organize';
import { createPasskey, passkeysSupported } from '../../../passkeys';
import { font, fonts, makeStyles, radius, space, useColors } from '../../../theme';

type Form = 'password' | 'email' | 'deactivate' | 'delete' | 'passkey' | null;

const resendCooldownSeconds = 60;

function maskEmail(email: string) {
  const at = email.lastIndexOf('@');
  const local = email.slice(0, at);
  return `${local.slice(0, 1)}${'•'.repeat(Math.max(local.length - 1, 3))}${email.slice(at)}`;
}

function AccountForm({ form, emailEnabled, onClose }: { form: Form; emailEnabled: boolean; onClose: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const [values, setValues] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const set = (key: string) => (value: string) => setValues((v) => ({ ...v, [key]: value }));
  const close = () => {
    setValues({});
    setErrors({});
    onClose();
  };
  const code = me.twoFactorEnabled ? { code: values.code ?? '' } : {};

  const signedOut = () => {
    queryClient.setQueryData(meKey, null);
    queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== meKey[0] });
  };

  const submit = async () => {
    const parsed =
      form === 'password'
        ? changePasswordSchema.safeParse({ currentPassword: values.currentPassword ?? '', newPassword: values.newPassword ?? '', ...code })
        : form === 'email'
          ? changeEmailSchema.safeParse({ email: values.email ?? '', password: values.password ?? '', ...code })
          : deleteAccountSchema.safeParse({ password: values.password ?? '', ...code });
    if (!parsed.success) return setErrors(issuesByField(parsed.error));
    setBusy(true);
    setErrors({});
    try {
      if (form === 'password') {
        await api<void>('/api/users/me/password', { method: 'PATCH', body: parsed.data });
        Alert.alert(t('userSettings.account.changePassword'), t('userSettings.account.passwordChanged'));
      } else if (form === 'email') {
        const { user } = await api<MeResponse>('/api/users/me/email', { method: 'POST', body: parsed.data });
        queryClient.setQueryData(meKey, user);
        Alert.alert(t('security.email.change'), user.pendingEmail ? t('security.email.sent', { email: user.pendingEmail }) : t('security.email.changed'));
      } else if (form === 'passkey') {
        const { options } = await api<WebAuthnOptionsResponse>('/api/users/me/passkeys/options', { method: 'POST', body: parsed.data });
        const credential = await createPasskey(options);
        await api<void>('/api/users/me/passkeys', { method: 'POST', body: { credential } });
        void queryClient.invalidateQueries({ queryKey: passkeysKey });
      } else if (form === 'deactivate') {
        await api<void>('/api/users/me/deactivate', { method: 'POST', body: parsed.data });
        signedOut();
      } else {
        await api<void>('/api/users/me', { method: 'DELETE', body: parsed.data });
        signedOut();
      }
      close();
    } catch (err) {
      setErrors(requestErrors(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet visible={form !== null} onClose={close}>
      <ScrollView showsVerticalScrollIndicator={false} style={sheetScroll} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.form}>
        <Text style={styles.formTitle}>
          {form === 'delete'
            ? t('userSettings.account.deleteTitle')
            : form === 'email'
              ? t('security.email.change')
              : form === 'deactivate'
                ? t('security.deactivate.title')
                : form === 'passkey'
                  ? t('security.passkeys.add')
                  : t('userSettings.account.changePassword')}
        </Text>
        {form === 'email' && (
          <>
            <Text style={styles.hint}>{emailEnabled ? t('security.email.hint') : t('security.email.hintNoMail')}</Text>
            <Field
              label={t('security.email.newEmail')}
              value={values.email ?? ''}
              onChangeText={set('email')}
              error={errors.email}
              autoCapitalize="none"
              autoComplete="email"
              keyboardType="email-address"
            />
          </>
        )}
        {form === 'password' ? (
          <>
            <Field
              label={t('account.currentPassword')}
              secureTextEntry
              value={values.currentPassword ?? ''}
              onChangeText={set('currentPassword')}
              error={errors.currentPassword}
              autoComplete="current-password"
            />
            <Field
              label={t('account.newPassword')}
              secureTextEntry
              value={values.newPassword ?? ''}
              onChangeText={set('newPassword')}
              error={errors.newPassword}
              autoComplete="new-password"
            />
          </>
        ) : (
          <>
            {form === 'delete' && <Text style={styles.warning}>{t('userSettings.account.deleteText')}</Text>}
            {form === 'deactivate' && <Text style={styles.hint}>{t('security.deactivate.hint')}</Text>}
            {form === 'passkey' && <Text style={styles.hint}>{t('security.passkeys.addText')}</Text>}
            <Field
              label={t('auth.password')}
              secureTextEntry
              value={values.password ?? ''}
              onChangeText={set('password')}
              error={errors.password}
              autoComplete="current-password"
            />
          </>
        )}
        {me.twoFactorEnabled && (
          <Field
            label={t('userSettings.account.codeOrBackup')}
            value={values.code ?? ''}
            onChangeText={set('code')}
            error={errors.code}
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={11}
            autoComplete="one-time-code"
          />
        )}
        {errors[''] && <ErrorText>{errors['']}</ErrorText>}
        <Button
          title={
            form === 'delete'
              ? t('userSettings.account.deleteConfirm')
              : form === 'email'
                ? emailEnabled
                  ? t('security.email.submit')
                  : t('security.email.change')
                : form === 'deactivate'
                  ? t('security.deactivate.confirm')
                  : form === 'passkey'
                    ? t('security.passkeys.continue')
                    : t('userSettings.account.changePassword')
          }
          variant={form === 'delete' || form === 'deactivate' ? 'danger' : 'primary'}
          busy={busy}
          onPress={() => void submit()}
        />
      </ScrollView>
    </Sheet>
  );
}

function EmailVerification() {
  const colors = useColors();
  const settingsStyles = useSettingsStyles();
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const [cooldown, setCooldown] = useState(0);
  const resend = useMutation({
    mutationFn: () => api<void>('/api/auth/resend-verification', { method: 'POST' }),
    onSuccess: () => setCooldown(resendCooldownSeconds),
    onError: (err) => Alert.alert(t('userSettings.account.resend'), errorText(err)),
  });
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  return (
    <View style={settingsStyles.row}>
      <Icon name={me.emailVerified ? 'check' : 'alert'} size={18} color={me.emailVerified ? colors.success : colors.warning} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={[settingsStyles.rowSub, { color: me.emailVerified ? colors.success : colors.warning }]}>
          {me.emailVerified ? t('userSettings.account.emailVerified') : t('userSettings.account.emailNotVerified')}
        </Text>
        {resend.isSuccess && <Text style={settingsStyles.rowSub}>{t('userSettings.account.verificationSent')}</Text>}
      </View>
      {!me.emailVerified && (
        <Pressable
          accessibilityRole="button"
          disabled={resend.isPending || cooldown > 0}
          onPress={() => resend.mutate()}
          style={({ pressed }) => [styles.chip, pressed && { backgroundColor: colors.hover }, (resend.isPending || cooldown > 0) && { opacity: 0.6 }]}
        >
          <Text style={styles.chipText}>
            {cooldown > 0 ? t('userSettings.account.resendIn', { seconds: cooldown }) : t('userSettings.account.resend')}
          </Text>
        </Pressable>
      )}
    </View>
  );
}

function PendingEmail() {
  const colors = useColors();
  const settingsStyles = useSettingsStyles();
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const cancel = useMutation({
    mutationFn: () => api<MeResponse>('/api/users/me/email', { method: 'DELETE' }),
    onSuccess: ({ user }) => queryClient.setQueryData(meKey, user),
    onError: (err) => Alert.alert(t('security.email.cancel'), errorText(err)),
  });
  if (!me.pendingEmail) return null;
  return (
    <View style={settingsStyles.row}>
      <Icon name="clock" size={18} color={colors.warning} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={[settingsStyles.rowSub, { color: colors.warning }]}>{t('security.email.pending', { email: me.pendingEmail })}</Text>
        <Text style={settingsStyles.rowSub}>{t('security.email.pendingHint')}</Text>
      </View>
      <Pressable
        accessibilityRole="button"
        disabled={cancel.isPending}
        onPress={() => cancel.mutate()}
        style={({ pressed }) => [styles.chip, pressed && { backgroundColor: colors.hover }]}
      >
        <Text style={styles.chipText}>{t('security.email.cancel')}</Text>
      </Pressable>
    </View>
  );
}

// Shown once set; until then it can be added a single time.
function BirthYear() {
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const [open, setOpen] = useState(false);
  const [year, setYear] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  if (me.birthYear !== null) return <InfoRow label={t('userSettings.account.birthYear')} value={String(me.birthYear)} />;
  const close = () => {
    setYear('');
    setErrors({});
    setOpen(false);
  };
  const save = async () => {
    const parsed = setBirthYearSchema.safeParse({ birthYear: year ? Number(year) : Number.NaN });
    if (!parsed.success) return setErrors(issuesByField(parsed.error));
    setBusy(true);
    setErrors({});
    try {
      const { user } = await api<MeResponse>('/api/users/me/birth-year', { method: 'PUT', body: parsed.data });
      queryClient.setQueryData(meKey, user);
      close();
    } catch (err) {
      setErrors(requestErrors(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <LinkRow icon="calendar" label={t('userSettings.account.addBirthYear')} onPress={() => setOpen(true)} />
      <Sheet visible={open} onClose={close}>
        <ScrollView showsVerticalScrollIndicator={false} style={sheetScroll} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.form}>
          <Text style={styles.formTitle}>{t('userSettings.account.addBirthYear')}</Text>
          <Text style={styles.hint}>{t('auth.birthYearHint')}</Text>
          <Field
            label={t('userSettings.account.birthYear')}
            value={year}
            onChangeText={(value) => setYear(value.replace(/\D/g, ''))}
            error={errors.birthYear}
            keyboardType="number-pad"
            maxLength={4}
            autoFocus
          />
          <Text style={styles.warning}>{t('userSettings.account.birthYearWarning')}</Text>
          {errors[''] && <ErrorText>{errors['']}</ErrorText>}
          <Button title={t('userSettings.account.birthYearSave')} busy={busy} onPress={() => void save()} />
        </ScrollView>
      </Sheet>
    </>
  );
}

const passkeysKey = ['passkeys'];

const authorizationsKey = ['oauth2', 'authorizations'];

// OAuth2 apps allowed to read the account; the section is hidden until there is one, as on the web.
function AuthorizedApps() {
  const { t } = useTranslation();
  const list = useQuery({
    queryKey: authorizationsKey,
    queryFn: async () => (await api<OAuthAuthorizationsResponse>('/api/oauth2/authorizations')).authorizations,
  });
  const revoke = (application: PublicUser) =>
    Alert.alert(application.username, t('security.authorized.revokeText', { name: application.username }), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('security.authorized.revoke'),
        style: 'destructive',
        onPress: () =>
          api<void>(`/api/oauth2/authorizations/${application.id}`, { method: 'DELETE' }).then(
            () => void queryClient.invalidateQueries({ queryKey: authorizationsKey }),
            (err: unknown) => Alert.alert(t('security.authorized.revoke'), errorText(err)),
          ),
      },
    ]);
  if (list.error) return <ErrorText>{errorText(list.error)}</ErrorText>;
  if (!list.data?.length) return null;
  return (
    <Section title={t('security.authorized.title')} hint={t('security.authorized.hint')}>
      {list.data.map(({ application, scopes }) => (
        <LinkRow
          key={application.id}
          leading={<Avatar user={application} size={28} />}
          label={application.displayName ?? application.username}
          hint={scopes.join(', ')}
          onPress={() => revoke(application)}
        />
      ))}
    </Section>
  );
}

function Passkeys({ onAdd }: { onAdd: () => void }) {
  const settingsStyles = useSettingsStyles();
  const styles = useStyles();
  const { t } = useTranslation();
  const list = useQuery({ queryKey: passkeysKey, queryFn: async () => (await api<PasskeysResponse>('/api/users/me/passkeys')).passkeys });
  const [renaming, setRenaming] = useState<Passkey | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | undefined>();
  const refresh = () => void queryClient.invalidateQueries({ queryKey: passkeysKey });
  const rename = useMutation({
    mutationFn: (input: { id: string; name: string }) => api<void>(`/api/users/me/passkeys/${input.id}`, { method: 'PATCH', body: { name: input.name } }),
    onSuccess: () => {
      refresh();
      setRenaming(null);
    },
    onError: (err) => setError(errorText(err)),
  });
  const remove = (passkey: Passkey) =>
    Alert.alert(t('security.passkeys.removeTitle'), t('security.passkeys.removeText', { name: passkey.name }), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('security.passkeys.remove'),
        style: 'destructive',
        onPress: () =>
          api<void>(`/api/users/me/passkeys/${passkey.id}`, { method: 'DELETE' }).then(refresh, (err: unknown) =>
            Alert.alert(t('security.passkeys.remove'), errorText(err)),
          ),
      },
    ]);
  const open = (passkey: Passkey) =>
    Alert.alert(passkey.name, undefined, [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('security.passkeys.rename'),
        onPress: () => {
          setName(passkey.name);
          setError(undefined);
          setRenaming(passkey);
        },
      },
      { text: t('security.passkeys.remove'), style: 'destructive', onPress: () => remove(passkey) },
    ]);
  const save = () => {
    const parsed = renamePasskeySchema.safeParse({ name });
    if (!parsed.success) return setError(issuesByField(parsed.error).name);
    if (renaming) rename.mutate({ id: renaming.id, name: parsed.data.name });
  };

  return (
    <Section title={t('security.passkeys.title')} hint={t('security.passkeys.mobileHint')}>
      {list.data?.length === 0 && (
        <View style={settingsStyles.row}>
          <Text style={settingsStyles.rowSub}>{t('security.passkeys.empty')}</Text>
        </View>
      )}
      {list.data?.map((passkey) => (
        <LinkRow
          key={passkey.id}
          icon="key"
          label={passkey.name}
          hint={
            passkey.lastUsedAt
              ? t('security.passkeys.lastUsed', { date: formatDay(passkey.lastUsedAt) })
              : t('security.passkeys.added', { date: formatDay(passkey.createdAt) })
          }
          onPress={() => open(passkey)}
        />
      ))}
      {list.error && <ErrorText>{errorText(list.error)}</ErrorText>}
      <LinkRow icon="plus" label={t('security.passkeys.add')} onPress={onAdd} />
      <Sheet visible={renaming !== null} onClose={() => setRenaming(null)}>
        <ScrollView showsVerticalScrollIndicator={false} style={sheetScroll} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.form}>
          <Text style={styles.formTitle}>{t('security.passkeys.rename')}</Text>
          <Field label={t('security.passkeys.name')} value={name} onChangeText={setName} maxLength={64} error={error} />
          <Button title={t('security.passkeys.save')} busy={rename.isPending} onPress={save} />
        </ScrollView>
      </Sheet>
    </Section>
  );
}

export default function AccountSettings() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const status = useQuery({ queryKey: ['auth-status'], queryFn: () => api<AuthStatusResponse>('/api/auth/status'), staleTime: Infinity });
  const [emailShown, setEmailShown] = useState(false);
  const [form, setForm] = useState<Form>(null);
  const [exporting, setExporting] = useState(false);

  const exportData = async () => {
    setExporting(true);
    try {
      const directory = await Directory.pickDirectoryAsync();
      const data = await api<unknown>('/api/users/me/export');
      const file = directory.createFile(`sisoda-verilerim-${new Date().toISOString().slice(0, 10)}.json`, 'application/json');
      await file.write(JSON.stringify(data, null, 2));
      Alert.alert(t('userSettings.account.exportTitle'), t('userSettings.account.exportSaved', { name: file.name }));
    } catch (err) {
      if (pickerCancelled(err)) return;
      console.error('Exporting account data failed', err);
      Alert.alert(t('userSettings.account.exportTitle'), t('userSettings.account.exportFailed', { reason: errorText(err) }));
    } finally {
      setExporting(false);
    }
  };

  return (
    <SettingsScreen title={t('userSettings.nav.account')}>
      <Section>
        <LinkRow icon="at" label={t('auth.username')} value={me.username} onPress={() => router.push('/profile')} />
        <InfoRow
          label={t('auth.email')}
          value={emailShown ? me.email : maskEmail(me.email)}
          trailing={
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={emailShown ? t('userSettings.account.hideEmail') : t('userSettings.account.showEmail')}
              hitSlop={space.sm}
              onPress={() => setEmailShown((shown) => !shown)}
              style={({ pressed }) => [styles.chip, pressed && { backgroundColor: colors.hover }]}
            >
              <Text style={styles.chipText}>{emailShown ? t('userSettings.account.hide') : t('userSettings.account.show')}</Text>
            </Pressable>
          }
        />
        {status.data?.emailEnabled && <EmailVerification />}
        <PendingEmail />
        <LinkRow icon="at" label={t('security.email.change')} onPress={() => setForm('email')} />
        <InfoRow label={t('userSettings.account.role')} value={me.isAdmin ? t('userSettings.account.roles.admin') : t('userSettings.account.roles.member')} />
        <InfoRow label={t('userSettings.account.joined')} value={formatDay(me.createdAt)} />
        <BirthYear />
      </Section>

      <Section title={t('userSettings.account.security')}>
        <LinkRow icon="lock" label={t('userSettings.account.changePassword')} onPress={() => setForm('password')} />
        <LinkRow icon="screen" label={t('security.nav.devices')} onPress={() => router.push('/settings/devices')} />
        {(status.data?.twoFactorAvailable || me.twoFactorEnabled) && (
          <LinkRow
            icon="shieldCheck"
            label={t('twoFactor.title')}
            hint={me.twoFactorEnabled ? t('userSettings.twoFactor.hintOn') : t('userSettings.twoFactor.hintOff')}
            value={me.twoFactorEnabled ? t('userSettings.twoFactor.on') : t('userSettings.twoFactor.off')}
            onPress={() => router.push('/settings/two-factor')}
          />
        )}
      </Section>

      {status.data?.emailEnabled && (
        <ToggleRow
          label={t('userSettings.account.emailNewLogin')}
          hint={t('userSettings.account.emailNewLoginHint')}
          value={me.preferences.emailNewLogin}
          onChange={(emailNewLogin) =>
            updatePreferences({ emailNewLogin }).catch((err: unknown) => Alert.alert(t('userSettings.nav.account'), errorText(err)))
          }
        />
      )}

      <Section title={t('userSettings.account.data')} hint={t('userSettings.account.exportHint')}>
        <LinkRow
          icon="download"
          label={t('userSettings.account.exportTitle')}
          value={exporting ? t('userSettings.account.exporting') : undefined}
          onPress={() => {
            if (!exporting) void exportData();
          }}
        />
      </Section>

      {passkeysSupported && <Passkeys onAdd={() => setForm('passkey')} />}

      <AuthorizedApps />

      <Section hint={t('security.deactivate.hint')}>
        <LinkRow icon="pause" label={t('security.deactivate.title')} danger onPress={() => setForm('deactivate')} />
      </Section>

      <Section hint={t('userSettings.account.deleteHint')}>
        <LinkRow icon="trash" label={t('userSettings.account.deleteTitle')} danger onPress={() => setForm('delete')} />
      </Section>

      <AccountForm form={form} emailEnabled={status.data?.emailEnabled ?? false} onClose={() => setForm(null)} />
    </SettingsScreen>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  form: { paddingHorizontal: space.lg, paddingBottom: space.md, gap: space.md },
  formTitle: { color: colors.text, fontSize: font.lg, fontFamily: fonts.bold },
  warning: { color: colors.danger, fontSize: font.sm, fontFamily: fonts.medium, lineHeight: 19 },
  hint: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19 },
  chip: { backgroundColor: colors.base, borderRadius: radius.pill, paddingHorizontal: space.md, minHeight: 32, justifyContent: 'center' },
  chipText: { color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold },
}));
