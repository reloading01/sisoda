import { twoFactorActionSchema, type TwoFactorBackupCodesResponse, type TwoFactorSetupResponse } from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Alert } from '../../../dialog';
import { api, errorText, meKey, queryClient, useCurrentUser } from '../../../api';
import { LinkRow, Section, SettingsScreen, useSettingsStyles } from '../../../components/SettingsList';
import { Button, copyText, ErrorText, Field, ListSkeleton, shareText, Sheet, sheetScroll, ToggleRow } from '../../../components/ui';
import { issuesByField, requestErrors, type FieldErrors } from '../../../forms';
import { font, fonts, makeStyles, space, useColors } from '../../../theme';

type Action = 'regenerate' | 'disable' | null;

// Turning 2FA on, new backup codes and turning it off all take the password and a code.
async function submitAction<T>(
  path: string,
  method: 'POST' | 'DELETE',
  values: { password: string; code: string },
  setErrors: (errors: FieldErrors) => void,
): Promise<{ data: T } | null> {
  const parsed = twoFactorActionSchema.safeParse({ password: values.password, code: values.code.replace(/\s+/g, '') });
  if (!parsed.success) {
    setErrors(issuesByField(parsed.error));
    return null;
  }
  setErrors({});
  try {
    const data = await api<T>(path, { method, body: parsed.data });
    await queryClient.invalidateQueries({ queryKey: meKey });
    return { data };
  } catch (err) {
    setErrors(requestErrors(err));
    return null;
  }
}

function useCopied() {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  return [copied, (text: string) => void copyText(text).then(() => setCopied(true))] as const;
}

function BackupCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const [saved, setSaved] = useState(false);
  const [copied, copy] = useCopied();
  const text = codes.join('\n');
  return (
    <>
      <Section title={t('userSettings.twoFactor.backupTitle')} hint={t('userSettings.twoFactor.backupHint')}>
        <View accessibilityLabel={t('userSettings.twoFactor.backupTitle')} style={styles.codes}>
          {codes.map((code) => (
            <Text key={code} selectable style={styles.code}>
              {code}
            </Text>
          ))}
        </View>
      </Section>
      <View style={styles.buttons}>
        <View style={{ flex: 1 }}>
          <Button
            title={copied ? t('userSettings.twoFactor.copied') : t('userSettings.twoFactor.copy')}
            variant="secondary"
            onPress={() => copy(text)}
          />
        </View>
        <View style={{ flex: 1 }}>
          <Button
            title={t('userSettings.twoFactor.share')}
            variant="secondary"
            onPress={() => void shareText(`${t('userSettings.twoFactor.fileHeader', { username: me.username })}\n\n${text}\n`)}
          />
        </View>
      </View>
      <Section>
        <ToggleRow label={t('userSettings.twoFactor.saved')} value={saved} onChange={setSaved} />
      </Section>
      <Button title={t('userSettings.twoFactor.done')} disabled={!saved} onPress={onDone} />
    </>
  );
}

function EnableForm({ onEnabled }: { onEnabled: (codes: string[]) => void }) {
  const settingsStyles = useSettingsStyles();
  const styles = useStyles();
  const { t } = useTranslation();
  const [copied, copy] = useCopied();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  // A query rather than a call per render so the screen keeps one secret until it is left.
  const setup = useQuery({
    queryKey: ['two-factor-setup'],
    queryFn: () => api<TwoFactorSetupResponse>('/api/users/me/two-factor/setup', { method: 'POST' }),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });

  if (setup.isPending) return <ListSkeleton rows={4} />;
  if (setup.isError) {
    return (
      <View style={{ gap: space.md }}>
        <ErrorText>{t('userSettings.twoFactor.setupFailed', { reason: errorText(setup.error) })}</ErrorText>
        <Button title={t('actions.retry')} variant="secondary" onPress={() => void setup.refetch()} />
      </View>
    );
  }

  const submit = async () => {
    setBusy(true);
    const result = await submitAction<TwoFactorBackupCodesResponse>('/api/users/me/two-factor', 'POST', { password, code }, setErrors);
    setBusy(false);
    if (result) onEnabled(result.data.backupCodes);
  };

  return (
    <>
      <Section title={t('userSettings.twoFactor.stepKey')} hint={t('userSettings.twoFactor.keyHint')}>
        <View style={settingsStyles.row}>
          <Text style={settingsStyles.rowLabel}>{t('userSettings.twoFactor.key')}</Text>
          <Text selectable style={styles.secret}>
            {setup.data.secret.match(/.{1,4}/g)?.join(' ')}
          </Text>
        </View>
      </Section>
      <View style={{ gap: space.sm }}>
        <Button
          title={t('userSettings.twoFactor.openApp')}
          onPress={() =>
            Linking.openURL(setup.data.uri).catch(() => Alert.alert(t('userSettings.twoFactor.openApp'), t('userSettings.twoFactor.noApp')))
          }
        />
        <Button
          title={copied ? t('userSettings.twoFactor.copied') : t('userSettings.twoFactor.copyKey')}
          variant="secondary"
          onPress={() => copy(setup.data.secret)}
        />
      </View>
      <Section title={t('userSettings.twoFactor.stepVerify')}>
        <View style={styles.fields}>
          <Text style={settingsStyles.rowSub}>{t('userSettings.twoFactor.verifyHint')}</Text>
          <Field
            label={t('twoFactor.code')}
            value={code}
            onChangeText={setCode}
            error={errors.code}
            keyboardType="number-pad"
            maxLength={6}
            autoComplete="one-time-code"
            textContentType="oneTimeCode"
          />
          <Field
            label={t('auth.password')}
            value={password}
            onChangeText={setPassword}
            error={errors.password}
            secureTextEntry
            autoComplete="current-password"
          />
          {errors[''] && <ErrorText>{errors['']}</ErrorText>}
          <Button title={t('userSettings.twoFactor.confirmEnable')} busy={busy} onPress={() => void submit()} />
        </View>
      </Section>
    </>
  );
}

function ActionSheet({ action, onClose, onCodes }: { action: Action; onClose: () => void; onCodes: (codes: string[]) => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const close = () => {
    setPassword('');
    setCode('');
    setErrors({});
    onClose();
  };

  const submit = async () => {
    setBusy(true);
    const result =
      action === 'regenerate'
        ? await submitAction<TwoFactorBackupCodesResponse>('/api/users/me/two-factor/backup-codes', 'POST', { password, code }, setErrors)
        : await submitAction<void>('/api/users/me/two-factor', 'DELETE', { password, code }, setErrors);
    setBusy(false);
    if (!result) return;
    close();
    if (result.data) onCodes(result.data.backupCodes);
  };

  return (
    <Sheet visible={action !== null} onClose={close}>
      <ScrollView showsVerticalScrollIndicator={false} style={sheetScroll} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.form}>
        <Text style={styles.formTitle}>{action === 'disable' ? t('userSettings.twoFactor.disable') : t('userSettings.twoFactor.regenerate')}</Text>
        <Text style={styles.formText}>{action === 'disable' ? t('userSettings.twoFactor.disableText') : t('userSettings.twoFactor.regenerateText')}</Text>
        <Field label={t('auth.password')} value={password} onChangeText={setPassword} error={errors.password} secureTextEntry autoComplete="current-password" />
        <Field
          label={t('userSettings.account.codeOrBackup')}
          value={code}
          onChangeText={setCode}
          error={errors.code}
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={11}
          autoComplete="one-time-code"
        />
        {errors[''] && <ErrorText>{errors['']}</ErrorText>}
        <Button
          title={action === 'disable' ? t('userSettings.twoFactor.disableConfirm') : t('userSettings.twoFactor.regenerate')}
          variant={action === 'disable' ? 'danger' : 'primary'}
          busy={busy}
          onPress={() => void submit()}
        />
      </ScrollView>
    </Sheet>
  );
}

export default function TwoFactorSettings() {
  const colors = useColors();
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const [settingUp, setSettingUp] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [action, setAction] = useState<Action>(null);

  return (
    <SettingsScreen title={t('twoFactor.title')}>
      {codes ? (
        <BackupCodes
          codes={codes}
          onDone={() => {
            setCodes(null);
            setSettingUp(false);
          }}
        />
      ) : me.twoFactorEnabled ? (
        <Section hint={t('userSettings.twoFactor.hintOn')}>
          <View style={settingsStyles.row}>
            <Text style={settingsStyles.rowLabel}>{t('twoFactor.title')}</Text>
            <Text style={[settingsStyles.rowValue, { color: colors.success }]}>{t('userSettings.twoFactor.on')}</Text>
          </View>
          <LinkRow icon="key" label={t('userSettings.twoFactor.regenerate')} onPress={() => setAction('regenerate')} />
          <LinkRow icon="shield" label={t('userSettings.twoFactor.disable')} danger onPress={() => setAction('disable')} />
        </Section>
      ) : settingUp ? (
        <EnableForm onEnabled={setCodes} />
      ) : (
        <>
          <Section hint={t('userSettings.twoFactor.hintOff')}>
            <View style={settingsStyles.row}>
              <Text style={settingsStyles.rowLabel}>{t('twoFactor.title')}</Text>
              <Text style={settingsStyles.rowValue}>{t('userSettings.twoFactor.off')}</Text>
            </View>
          </Section>
          <Button title={t('userSettings.twoFactor.enable')} onPress={() => setSettingUp(true)} />
        </>
      )}
      <ActionSheet action={action} onClose={() => setAction(null)} onCodes={setCodes} />
    </SettingsScreen>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  secret: { flex: 1, color: colors.text, fontSize: font.base, fontFamily: fonts.mono, textAlign: 'right', letterSpacing: 0.5 },
  codes: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: space.lg, paddingVertical: space.md, rowGap: space.sm },
  code: { width: '50%', color: colors.text, fontSize: font.base, fontFamily: fonts.mono },
  buttons: { flexDirection: 'row', gap: space.sm },
  fields: { padding: space.lg, gap: space.md },
  form: { paddingHorizontal: space.lg, paddingBottom: space.md, gap: space.md },
  formTitle: { color: colors.text, fontSize: font.lg, fontFamily: fonts.bold },
  formText: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19 },
}));
