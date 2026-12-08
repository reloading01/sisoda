import { registerSchema, type AuthStatusResponse, type UserResponse } from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { api, errorText, meKey, queryClient } from '../api';
import { AuthScreen, useAuthStyles } from '../components/AuthScreen';
import { Button, ErrorText, Field, Icon } from '../components/ui';
import { issuesByField, requestErrors, type FieldErrors } from '../forms';
import { font, fonts, makeStyles, radius, space, useColors } from '../theme';

export default function Register() {
  const colors = useColors();
  const styles = useStyles();
  const authStyles = useAuthStyles();
  const { t } = useTranslation();
  const status = useQuery({ queryKey: ['auth-status'], queryFn: () => api<AuthStatusResponse>('/api/auth/status'), staleTime: Infinity });
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [birthYear, setBirthYear] = useState('');
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const needsCode = status.data ? !status.data.registrationOpen || status.data.needsSetup : false;

  async function submit() {
    const parsed = registerSchema.safeParse({
      email,
      username,
      password,
      inviteCode: inviteCode.trim() || undefined,
      // Asked of everyone signing up here; NaN makes the schema say the year is missing.
      birthYear: birthYear ? Number(birthYear) : Number.NaN,
      acceptTerms,
    });
    if (!parsed.success) return setErrors(issuesByField(parsed.error));
    if (needsCode && !parsed.data.inviteCode) return setErrors({ inviteCode: t('auth.registrationCodeRequired') });
    setBusy(true);
    setErrors({});
    try {
      const { user } = await api<UserResponse>('/api/auth/register', { method: 'POST', body: parsed.data });
      queryClient.setQueryData(meKey, user);
    } catch (err) {
      setErrors(requestErrors(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthScreen title={t('auth.register')} subtitle={t('auth.registerSubtitle')}>
      {status.isError && <ErrorText>{errorText(status.error)}</ErrorText>}
      {/* Signing up is invite-only, so the code comes first. */}
      {needsCode && (
        <View style={{ gap: space.xs }}>
          <Field
            label={t('auth.registrationCode')}
            value={inviteCode}
            onChangeText={setInviteCode}
            error={errors.inviteCode}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Text style={styles.hint}>{t('auth.registrationCodeHint')}</Text>
        </View>
      )}
      <Field
        label={t('auth.email')}
        value={email}
        onChangeText={setEmail}
        error={errors.email}
        autoCapitalize="none"
        autoComplete="email"
        keyboardType="email-address"
        textContentType="emailAddress"
      />
      <Field
        label={t('auth.username')}
        value={username}
        onChangeText={setUsername}
        error={errors.username}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="username-new"
        textContentType="username"
      />
      <Field
        label={t('auth.password')}
        value={password}
        onChangeText={setPassword}
        error={errors.password}
        secureTextEntry
        autoComplete="new-password"
        textContentType="newPassword"
      />
      <View style={{ gap: space.xs }}>
        <Field
          label={t('auth.birthYear')}
          value={birthYear}
          onChangeText={(value) => setBirthYear(value.replace(/\D/g, ''))}
          error={errors.birthYear}
          keyboardType="number-pad"
          maxLength={4}
          autoComplete="birthdate-year"
        />
        <Text style={styles.hint}>{t('auth.birthYearHint')}</Text>
      </View>
      <View style={{ gap: space.xs }}>
        <Pressable
          accessibilityRole="checkbox"
          accessibilityState={{ checked: acceptTerms }}
          onPress={() => setAcceptTerms((value) => !value)}
          style={styles.consent}
        >
          <View style={[styles.box, acceptTerms && styles.boxChecked]}>{acceptTerms && <Icon name="check" size={14} color={colors.accentFg} />}</View>
          <Text style={styles.consentText}>
            {t('legal.consentPrefix')}
            <Text accessibilityRole="link" style={authStyles.switchLink} onPress={() => router.push('/legal/terms')}>
              {t('legal.terms')}
            </Text>
            {', '}
            <Text accessibilityRole="link" style={authStyles.switchLink} onPress={() => router.push('/legal/guidelines')}>
              {t('legal.guidelines')}
            </Text>
            {', '}
            <Text accessibilityRole="link" style={authStyles.switchLink} onPress={() => router.push('/legal/privacy')}>
              {t('legal.privacy')}
            </Text>
          </Text>
        </Pressable>
        {errors.acceptTerms && <ErrorText>{errors.acceptTerms}</ErrorText>}
      </View>
      {errors[''] && <ErrorText>{errors['']}</ErrorText>}
      <Button title={busy ? t('auth.creatingAccount') : t('auth.createAccount')} busy={busy} onPress={() => void submit()} />
      <View style={authStyles.switchRow}>
        <Text style={authStyles.switchText}>{t('auth.haveAccount')}</Text>
        <Link href="/login" replace style={authStyles.switchLink}>
          {t('auth.login')}
        </Link>
      </View>
    </AuthScreen>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  hint: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19 },
  consent: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md },
  box: {
    width: 22,
    height: 22,
    borderRadius: radius.sm,
    borderWidth: 1.5,
    borderColor: colors.fieldBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxChecked: { backgroundColor: colors.accent, borderColor: colors.accent },
  consentText: { flex: 1, color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 20 },
}));
