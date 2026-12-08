import {
  isTextChannelType,
  questionLanguages,
  suggestQuestionSchema,
  type DailyQuestionResponse,
  type DailyQuestionsResponse,
  type ServerDetail,
  type ServerRituals,
  type ServerRitualsResponse,
  type UpdateRitualsInput,
} from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { getCalendars } from 'expo-localization';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { api, queryClient } from '../../../api';
import { questionsKey, ritualsKey } from '../../../components/Rituals';
import { Option, Section, SettingsScreen, useSettingsStyles } from '../../../components/SettingsList';
import { Button, ErrorText, Field, ListSkeleton } from '../../../components/ui';
import { SettingsGate } from '../../../serverSettings';
import { font, fonts, makeStyles, radius, space, useColors } from '../../../theme';

const deviceZone = () => getCalendars()[0]?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
const toTime = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const timePattern = /^([01]?\d|2[0-3]):([0-5]\d)$/;

function RitualForm({ server, rituals }: { server: ServerDetail; rituals: ServerRituals }) {
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const [time, setTime] = useState(toTime(rituals.questionMinute));
  const [timeError, setTimeError] = useState<string | undefined>();
  const [saved, setSaved] = useState(false);
  const save = useMutation({
    // Times follow the zone of whoever last set them up, so "09:00" means their 09:00.
    mutationFn: (body: UpdateRitualsInput) =>
      api<ServerRitualsResponse>(`/api/servers/${server.id}/rituals`, { method: 'PATCH', body: { ...body, timeZone: deviceZone() } }),
    onSuccess: ({ rituals: updated }) => queryClient.setQueryData(ritualsKey(server.id), updated),
  });
  const textChannels = server.channels.filter((c) => isTextChannelType(c.type)).sort((a, b) => a.position - b.position);
  const saveTime = () => {
    setSaved(false);
    const match = timePattern.exec(time.trim());
    setTimeError(match ? undefined : t('rituals.settings.invalidTime'));
    if (match) save.mutate({ questionMinute: Number(match[1]) * 60 + Number(match[2]) }, { onSuccess: () => setSaved(true) });
  };
  const zone = rituals.questionChannelId || rituals.birthdayChannelId ? rituals.timeZone : deviceZone();
  return (
    <>
      <Section title={t('rituals.settings.questionTitle')} hint={t('rituals.settings.questionHint')} radio>
        <Option label={t('rituals.settings.off')} selected={!rituals.questionChannelId} onPress={() => save.mutate({ questionChannelId: null })} />
        {textChannels.map((c) => (
          <Option key={c.id} label={`#${c.name}`} selected={rituals.questionChannelId === c.id} onPress={() => save.mutate({ questionChannelId: c.id })} />
        ))}
      </Section>
      {rituals.questionChannelId && (
        <>
          <Section title={t('rituals.settings.time')} hint={t('rituals.settings.timeZone', { zone })}>
            <View style={{ padding: space.lg, gap: space.md }}>
              <Field
                label={t('rituals.settings.time')}
                value={time}
                onChangeText={(value) => {
                  setSaved(false);
                  setTime(value);
                }}
                keyboardType="numbers-and-punctuation"
                maxLength={5}
                error={timeError}
              />
              {saved && <Text style={settingsStyles.rowSub}>{t('rituals.settings.saved')}</Text>}
              <Button title={t('rituals.settings.save')} variant="secondary" busy={save.isPending} disabled={time === toTime(rituals.questionMinute)} onPress={saveTime} />
            </View>
          </Section>
          <Section title={t('rituals.settings.language')} radio>
            {questionLanguages.map((language) => (
              <Option
                key={language}
                label={language === 'tr' ? 'Türkçe' : 'English'}
                selected={rituals.questionLanguage === language}
                onPress={() => save.mutate({ questionLanguage: language })}
              />
            ))}
          </Section>
        </>
      )}
      <Section title={t('rituals.settings.birthdayTitle')} hint={t('rituals.settings.birthdayHint')} radio>
        <Option label={t('rituals.settings.off')} selected={!rituals.birthdayChannelId} onPress={() => save.mutate({ birthdayChannelId: null })} />
        {textChannels.map((c) => (
          <Option key={c.id} label={`#${c.name}`} selected={rituals.birthdayChannelId === c.id} onPress={() => save.mutate({ birthdayChannelId: c.id })} />
        ))}
      </Section>
      {save.error && <ErrorText>{save.error.message}</ErrorText>}
    </>
  );
}

function QuestionQueue({ serverId }: { serverId: string }) {
  const colors = useColors();
  const styles = useStyles();
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | undefined>();
  const questions = useQuery({
    queryKey: questionsKey(serverId),
    queryFn: async () => (await api<DailyQuestionsResponse>(`/api/servers/${serverId}/questions`)).questions,
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: questionsKey(serverId) });
  const add = useMutation({
    mutationFn: (body: { text: string }) => api<DailyQuestionResponse>(`/api/servers/${serverId}/questions`, { method: 'POST', body }),
    onSuccess: () => {
      setText('');
      return refresh();
    },
  });
  const approve = useMutation({
    mutationFn: (id: string) => api<DailyQuestionResponse>(`/api/servers/${serverId}/questions/${id}/approve`, { method: 'POST' }),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api<void>(`/api/servers/${serverId}/questions/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });
  const submit = () => {
    const parsed = suggestQuestionSchema.safeParse({ text });
    setError(parsed.success ? undefined : parsed.error.issues[0]?.message);
    if (parsed.success) add.mutate(parsed.data);
  };
  const busy = approve.isPending || remove.isPending;
  const failure = add.error ?? approve.error ?? remove.error ?? questions.error;
  return (
    <Section title={t('rituals.settings.suggestionsTitle')} hint={t('rituals.settings.suggestionsHint')}>
      <View style={{ padding: space.lg, gap: space.md }}>
        <Field label={t('rituals.settings.add')} placeholder={t('rituals.settings.addPlaceholder')} value={text} onChangeText={setText} maxLength={200} error={error} />
        <Button title={t('rituals.settings.addButton')} variant="secondary" busy={add.isPending} disabled={!text.trim()} onPress={submit} />
        {failure && <ErrorText>{failure.message}</ErrorText>}
      </View>
      {questions.isPending && <ListSkeleton rows={2} />}
      {questions.data?.length === 0 && <Text style={[settingsStyles.rowSub, styles.empty]}>{t('rituals.settings.suggestionsEmpty')}</Text>}
      {questions.data?.map((question) => (
        <View key={question.id} style={styles.question}>
          <Text style={settingsStyles.rowText}>{question.text}</Text>
          <Text style={settingsStyles.rowSub}>
            <Text style={question.status === 'PENDING' ? { color: colors.warning } : null}>
              {question.status === 'PENDING' ? t('rituals.settings.pending') : t('rituals.settings.approved')}
            </Text>
            {question.author ? ` · ${t('rituals.settings.suggestedBy', { name: question.author.displayName ?? question.author.username })}` : ''}
          </Text>
          <View style={styles.actions}>
            {question.status === 'PENDING' && (
              <Pressable accessibilityRole="button" disabled={busy} onPress={() => approve.mutate(question.id)} style={({ pressed }) => [styles.action, pressed && { backgroundColor: colors.hover }]}>
                <Text style={styles.actionText}>{t('rituals.settings.approve')}</Text>
              </Pressable>
            )}
            <Pressable accessibilityRole="button" disabled={busy} onPress={() => remove.mutate(question.id)} style={({ pressed }) => [styles.action, pressed && { backgroundColor: colors.hover }]}>
              <Text style={[styles.actionText, { color: colors.danger }]}>{t('rituals.settings.remove')}</Text>
            </Pressable>
          </View>
        </View>
      ))}
    </Section>
  );
}

function Rituals({ server }: { server: ServerDetail }) {
  const { t } = useTranslation();
  const rituals = useQuery({
    queryKey: ritualsKey(server.id),
    queryFn: async () => (await api<ServerRitualsResponse>(`/api/servers/${server.id}/rituals`)).rituals,
  });
  return (
    <SettingsScreen title={t('rituals.settings.nav')} subtitle={server.name}>
      {rituals.isPending && <ListSkeleton rows={4} />}
      {rituals.error && <ErrorText>{rituals.error.message}</ErrorText>}
      {rituals.data && <RitualForm server={server} rituals={rituals.data} />}
      <QuestionQueue serverId={server.id} />
    </SettingsScreen>
  );
}

export default function RitualSettings() {
  const { t } = useTranslation();
  return (
    <SettingsGate section="rituals" title={t('rituals.settings.nav')}>
      {(server) => <Rituals server={server} />}
    </SettingsGate>
  );
}

const useStyles = makeStyles((colors) =>
  StyleSheet.create({
    empty: { paddingHorizontal: space.lg, paddingBottom: space.lg },
    question: { paddingHorizontal: space.lg, paddingVertical: space.md, gap: 4 },
    actions: { flexDirection: 'row', gap: space.sm, marginTop: space.xs },
    action: { borderRadius: radius.pill, backgroundColor: colors.base, paddingHorizontal: space.md, minHeight: 36, justifyContent: 'center' },
    actionText: { color: colors.text, fontSize: font.sm, fontFamily: fonts.medium },
  }),
);
