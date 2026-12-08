import { forgotPasswordSchema } from '@sisoda/shared';
import { Link } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import { api } from '../api';
import { AuthScreen, useAuthStyles } from '../components/AuthScreen';
import { Button, ErrorText, Field } from '../components/ui';
import { issuesByField, requestErrors, type FieldErrors } from '../forms';
import { font, fonts, makeStyles } from '../theme';

export default function ForgotPassword() {
  const styles = useStyles();
  const authStyles = useAuthStyles();
  const { t } = useTranslation();
  const [email, setEmail] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  async function submit() {
    const parsed = forgotPasswordSchema.safeParse({ email });
    if (!parsed.success) return setErrors(issuesByField(parsed.error));
    setBusy(true);
    setErrors({});
    try {
      await api<void>('/api/auth/forgot-password', { method: 'POST', body: parsed.data });
      setSent(true);
    } catch (err) {
      setErrors(requestErrors(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthScreen title={t('userSettings.forgot.title')} subtitle={sent ? undefined : t('userSettings.forgot.hint')}>
      {sent ? (
        <Text accessibilityLiveRegion="polite" style={styles.sent}>
          {t('userSettings.forgot.sent')}
        </Text>
      ) : (
        <>
          <Field
            label={t('auth.email')}
            value={email}
            onChangeText={setEmail}
            error={errors.email}
            autoFocus
            autoCapitalize="none"
            autoComplete="email"
            keyboardType="email-address"
            textContentType="emailAddress"
            returnKeyType="send"
            onSubmitEditing={() => void submit()}
          />
          {errors[''] && <ErrorText>{errors['']}</ErrorText>}
          <Button title={busy ? t('userSettings.forgot.sending') : t('userSettings.forgot.sendLink')} busy={busy} onPress={() => void submit()} />
        </>
      )}
      <View style={authStyles.switchRow}>
        <Link href="/login" replace style={authStyles.switchLink}>
          {t('userSettings.forgot.backToLogin')}
        </Link>
      </View>
    </AuthScreen>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  sent: { color: colors.text, fontSize: font.lg, fontFamily: fonts.regular, lineHeight: 22 },
}));
