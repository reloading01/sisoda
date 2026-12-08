import { loginSchema, type LoginResponse, type PasskeyLoginOptionsResponse, type UserResponse, type WebAuthnOptionsResponse } from '@sisoda/shared';
import { Link } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { font, fonts, radius, space, useColors } from '../theme';
import { api, ApiError, meKey, queryClient } from '../api';
import { formatDateTime } from '../format';
import { AuthScreen, useAuthStyles } from '../components/AuthScreen';
import { Button, ErrorText, Field } from '../components/ui';
import { issuesByField, requestErrors, type FieldErrors } from '../forms';
import { getPasskey, passkeysSupported } from '../passkeys';

function SuspensionNotice({ error }: { error: ApiError }) {
  const colors = useColors();
  const { t } = useTranslation();
  const suspension = error.body.error.suspension;
  return (
    <View accessibilityRole="alert" style={{ gap: 4, borderWidth: 1, borderColor: colors.danger, borderRadius: radius.lg, padding: space.md }}>
      <Text style={{ color: colors.danger, fontFamily: fonts.semibold, fontSize: font.sm }}>{t('security.suspended.title')}</Text>
      <Text style={{ color: colors.text, fontFamily: fonts.regular, fontSize: font.sm }}>
        {suspension?.reason ? t('security.suspended.reason', { reason: suspension.reason }) : t('security.suspended.noReason')}
      </Text>
      <Text style={{ color: colors.muted, fontFamily: fonts.regular, fontSize: font.sm }}>
        {suspension?.until ? t('security.suspended.until', { date: formatDateTime(suspension.until) }) : t('security.suspended.indefinite')}
      </Text>
    </View>
  );
}

export default function Login() {
  const authStyles = useAuthStyles();
  const { t } = useTranslation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [ticket, setTicket] = useState<string | null>(null);
  const [ticketPasskey, setTicketPasskey] = useState(false);
  const [code, setCode] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [pending, setPending] = useState<'form' | 'passkey' | null>(null);
  const busy = pending === 'form';
  const [suspension, setSuspension] = useState<ApiError | null>(null);

  async function run(request: () => Promise<LoginResponse>, kind: 'form' | 'passkey' = 'form') {
    setPending(kind);
    setErrors({});
    setSuspension(null);
    try {
      const result = await request();
      if ('twoFactorRequired' in result) {
        setTicket(result.ticket);
        setTicketPasskey(result.passkey);
        setCode('');
      } else {
        queryClient.setQueryData(meKey, result.user);
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === 'ACCOUNT_SUSPENDED') setSuspension(err);
      else setErrors(requestErrors(err));
    } finally {
      setPending(null);
    }
  }

  function submitPassword() {
    const parsed = loginSchema.safeParse({ email, password });
    if (!parsed.success) return setErrors(issuesByField(parsed.error));
    void run(() => api<LoginResponse>('/api/auth/login', { method: 'POST', body: parsed.data }));
  }

  function signInWithPasskey() {
    void run(async () => {
      const { flow, options } = await api<PasskeyLoginOptionsResponse>('/api/auth/passkey/options', { method: 'POST' });
      const credential = await getPasskey(options);
      return api<UserResponse>('/api/auth/passkey', { method: 'POST', body: { flow, credential } });
    }, 'passkey');
  }

  function submitPasskey() {
    if (!ticket) return;
    void run(async () => {
      const { options } = await api<WebAuthnOptionsResponse>('/api/auth/login/2fa/passkey/options', { method: 'POST', body: { ticket } });
      const credential = await getPasskey(options);
      return api<UserResponse>('/api/auth/login/2fa/passkey', { method: 'POST', body: { ticket, credential } });
    }, 'passkey');
  }

  function submitCode() {
    const trimmed = code.replace(/\s+/g, '');
    if (!trimmed || !ticket) return setErrors({ code: t('twoFactor.codeRequired') });
    void run(() => api<UserResponse>('/api/auth/login/2fa', { method: 'POST', body: { ticket, code: trimmed } }));
  }

  if (ticket) {
    return (
      <AuthScreen title={t('twoFactor.title')} subtitle={t('twoFactor.hint')}>
        <Field
          label={t('twoFactor.code')}
          value={code}
          onChangeText={setCode}
          error={errors.code}
          autoFocus
          autoComplete="one-time-code"
          textContentType="oneTimeCode"
          keyboardType="number-pad"
          onSubmitEditing={submitCode}
        />
        {errors[''] && <ErrorText>{errors['']}</ErrorText>}
        <Button title={busy ? t('twoFactor.verifying') : t('twoFactor.verify')} busy={busy} disabled={pending !== null} onPress={submitCode} />
        {ticketPasskey && passkeysSupported && (
          <Button title={t('security.passkeys.useKey')} variant="secondary" busy={pending === 'passkey'} disabled={busy} onPress={submitPasskey} />
        )}
        <Text accessibilityRole="button" style={[authStyles.switchLink, { textAlign: 'center' }]} onPress={() => setTicket(null)}>
          {t('twoFactor.restart')}
        </Text>
      </AuthScreen>
    );
  }

  return (
    <AuthScreen title={t('auth.login')} subtitle={t('auth.loginSubtitle')}>
      <Field
        label={t('auth.emailOrUsername')}
        value={email}
        onChangeText={setEmail}
        error={errors.email}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="username"
        textContentType="username"
        returnKeyType="next"
      />
      <Field
        label={t('auth.password')}
        value={password}
        onChangeText={setPassword}
        error={errors.password}
        secureTextEntry
        autoComplete="current-password"
        textContentType="password"
        returnKeyType="go"
        onSubmitEditing={submitPassword}
      />
      {errors[''] && <ErrorText>{errors['']}</ErrorText>}
      {suspension && <SuspensionNotice error={suspension} />}
      <Button title={busy ? t('auth.loggingIn') : t('auth.login')} busy={busy} disabled={pending !== null} onPress={submitPassword} />
      {passkeysSupported && (
        <Button title={t('security.passkeys.signIn')} variant="secondary" busy={pending === 'passkey'} disabled={busy} onPress={signInWithPasskey} />
      )}
      <Link href="/forgot-password" style={[authStyles.switchLink, { textAlign: 'center' }]}>
        {t('auth.forgotPassword')}
      </Link>
      <View style={authStyles.switchRow}>
        <Text style={authStyles.switchText}>{t('auth.noAccount')}</Text>
        <Link href="/register" replace style={authStyles.switchLink}>
          {t('auth.register')}
        </Link>
      </View>
    </AuthScreen>
  );
}
