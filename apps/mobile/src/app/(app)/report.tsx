import { createReportSchema, reportCategories, type ReportCategory } from '@sisoda/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import { Alert } from '../../dialog';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api } from '../../api';
import { ScreenHeader } from '../../components/ScreenHeader';
import { Option, Section } from '../../components/SettingsList';
import { Button, ErrorText, Field } from '../../components/ui';
import { issuesByField, requestErrors, type FieldErrors } from '../../forms';
import { font, fonts, makeStyles, space } from '../../theme';

export default function Report() {
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ userId?: string; messageId?: string; serverId?: string; subject?: string }>();
  const [reason, setReason] = useState('');
  const [category, setCategory] = useState<ReportCategory>('GENERAL');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);

  const send = async () => {
    const parsed = createReportSchema.safeParse({
      reason: [params.subject, reason.trim()].filter(Boolean).join(' · '),
      category,
      ...(params.messageId ? { messageId: params.messageId } : { userId: params.userId }),
      ...(params.serverId && !params.messageId && { serverId: params.serverId }),
    });
    if (!parsed.success) return setErrors(issuesByField(parsed.error));
    setBusy(true);
    setErrors({});
    try {
      await api<unknown>('/api/reports', { method: 'POST', body: parsed.data });
      Alert.alert(t('report.title'), t(category === 'CHILD_SAFETY' ? 'report.sentChildSafety' : 'report.sent'));
      router.back();
    } catch (err) {
      setErrors(requestErrors(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <ScreenHeader title={t(params.messageId ? 'report.message' : 'report.title')} close />
      <KeyboardAwareScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" bottomOffset={space.lg}>
        <Text style={styles.hint}>{t('report.hint')}</Text>
        <Section title={t('report.category')} radio>
          {reportCategories.map((value) => (
            <Option
              key={value}
              label={t(`report.categories.${value}`)}
              hint={t(`report.categoryHints.${value}`)}
              selected={category === value}
              onPress={() => setCategory(value)}
            />
          ))}
        </Section>
        <Field
          label={t('report.reason')}
          value={reason}
          onChangeText={setReason}
          multiline
          maxLength={1000}
          style={styles.reason}
          error={errors.reason}
        />
        {errors[''] && <ErrorText>{errors['']}</ErrorText>}
        <Button title={t('report.send')} busy={busy} onPress={() => void send()} />
      </KeyboardAwareScrollView>
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.base },
  content: { padding: space.lg, gap: space.lg },
  hint: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19 },
  reason: {
    minHeight: 140,
    textAlignVertical: 'top',
    paddingTop: space.md,
    backgroundColor: colors.field,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: space.md,
    color: colors.text,
    fontSize: font.base,
    fontFamily: fonts.regular,
  },
}));
