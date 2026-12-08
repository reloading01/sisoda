import { isBirthdayOn, suggestQuestionSchema, type Birthday, type DailyQuestionResponse, type Role } from '@sisoda/shared';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { api, queryClient } from '../api';
import { currentLanguage } from '../i18n';
import { font, fonts, makeStyles, space, useColors } from '../theme';
import { Button, ErrorText, Field, Icon, Sheet, sheetScroll } from './ui';

// Same keys as the web client.
export const ritualsKey = (serverId: string) => ['rituals', serverId];
export const questionsKey = (serverId: string) => ['dailyQuestions', serverId];
export const newcomersKey = (serverId: string) => ['newcomers', serverId];

// Whether the viewer holds a greeter role in the server; the API checks the same.
export const isGreeterIn = (roles: Role[], myRoleIds: string[]) => roles.some((role) => role.greeter && myRoleIds.includes(role.id));

function birthdayToday(birthday: Birthday | null, now = new Date()) {
  return !!birthday && isBirthdayOn(birthday, now.getDate(), now.getMonth() + 1, now.getFullYear());
}

const birthdayDate = (birthday: Birthday) =>
  new Intl.DateTimeFormat(currentLanguage(), { day: 'numeric', month: 'long' }).format(new Date(2000, birthday.month - 1, birthday.day));

export function SuggestQuestionSheet({ serverId, visible, onClose }: { serverId: string; visible: boolean; onClose: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | undefined>();
  const send = useMutation({
    mutationFn: (body: { text: string }) => api<DailyQuestionResponse>(`/api/servers/${serverId}/questions`, { method: 'POST', body }),
    onSuccess: () => {
      setText('');
      return queryClient.invalidateQueries({ queryKey: questionsKey(serverId) });
    },
  });
  const close = () => {
    send.reset();
    setError(undefined);
    onClose();
  };
  const submit = () => {
    const parsed = suggestQuestionSchema.safeParse({ text });
    setError(parsed.success ? undefined : parsed.error.issues[0]?.message);
    if (parsed.success) send.mutate(parsed.data);
  };
  return (
    <Sheet visible={visible} onClose={close}>
      <ScrollView showsVerticalScrollIndicator={false} style={sheetScroll} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.sheet}>
        <Text style={styles.title}>{t('rituals.suggest.title')}</Text>
        {send.isSuccess ? (
          <>
            <Text style={styles.text}>{send.data.question.status === 'APPROVED' ? t('rituals.suggest.added') : t('rituals.suggest.sent')}</Text>
            <Button title={t('actions.close')} variant="secondary" onPress={close} />
          </>
        ) : (
          <>
            <Text style={styles.text}>{t('rituals.suggest.hint')}</Text>
            <Field label={t('rituals.suggest.label')} value={text} onChangeText={setText} maxLength={200} multiline autoFocus error={error} />
            {send.error && <ErrorText>{send.error.message}</ErrorText>}
            <Button title={t('rituals.suggest.send')} busy={send.isPending} disabled={!text.trim()} onPress={submit} />
          </>
        )}
      </ScrollView>
    </Sheet>
  );
}

// The birthday line on a profile; on the day itself it carries the cake.
export function BirthdayLine({ birthday }: { birthday: Birthday | null }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  if (!birthday) return null;
  if (birthdayToday(birthday)) {
    return (
      <View style={styles.today}>
        <Icon name="cake" size={16} color={colors.accent} />
        <Text style={styles.todayText}>{t('rituals.birthday.today')}</Text>
      </View>
    );
  }
  return <Text style={styles.text}>{t('rituals.birthday.on', { date: birthdayDate(birthday) })}</Text>;
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    sheet: { padding: space.lg, gap: space.md },
    title: { color: colors.text, fontSize: font.lg, fontFamily: fonts.bold },
    text: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular },
    today: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
    todayText: { color: colors.accent, fontSize: font.sm, fontFamily: fonts.semibold },
  }),
);
