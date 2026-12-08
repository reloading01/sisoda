import type { Me, OnboardingPrompt, OnboardingResponse, ServerDetail, ServerResponse } from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { api, errorText, meKey, queryClient, useCurrentUser } from './api';
import { Button, ErrorText, Icon } from './components/ui';
import { apiUrl } from './config';
import { formatDateTime } from './format';
import { formatRemaining } from './serverSettings';
import { serverKeys, upsertServer } from './servers';
import { font, fonts, makeStyles, radius, space, useColors } from './theme';

// Same keys as the web client.
export const onboardingKey = (serverId: string) => ['onboarding', serverId] as const;
export const myBansKey = ['myBans'] as const;

export function useOnboarding(serverId: string | null) {
  return useQuery({
    queryKey: onboardingKey(serverId ?? ''),
    queryFn: () => api<OnboardingResponse>(`/api/servers/${serverId}/onboarding`),
    enabled: !!serverId,
  });
}

export async function saveAnswers(serverId: string, optionIds: string[], complete?: boolean) {
  await api<void>(`/api/servers/${serverId}/onboarding/me`, { method: 'PUT', body: { optionIds, complete } });
  queryClient.setQueryData<OnboardingResponse>(
    onboardingKey(serverId),
    (data) => data && { ...data, optionIds, completed: data.completed || !!complete },
  );
  await queryClient.invalidateQueries({ queryKey: serverKeys.detail(serverId) });
}

// Single-choice prompts keep only the new pick.
export function toggleAnswer(prompt: OnboardingPrompt, picked: string[], optionId: string) {
  if (picked.includes(optionId)) return picked.filter((id) => id !== optionId);
  const others = prompt.single ? picked.filter((id) => !prompt.options.some((o) => o.id === id)) : picked;
  return [...others, optionId];
}

export function PromptOptions({ prompt, picked, onToggle }: { prompt: OnboardingPrompt; picked: string[]; onToggle: (optionId: string) => void }) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <View accessibilityRole={prompt.single ? 'radiogroup' : undefined} style={styles.options}>
      {prompt.options.map((option) => {
        const on = picked.includes(option.id);
        return (
          <Pressable
            key={option.id}
            accessibilityRole={prompt.single ? 'radio' : 'checkbox'}
            accessibilityState={{ checked: on }}
            onPress={() => onToggle(option.id)}
            style={({ pressed }) => [styles.option, on && styles.optionOn, pressed && { backgroundColor: colors.hover }]}
          >
            {option.emoji && <Text style={styles.optionEmoji}>{option.emoji}</Text>}
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={styles.optionLabel}>{option.label}</Text>
              {option.description && <Text style={styles.optionHint}>{option.description}</Text>}
            </View>
            {on && <Icon name="check" size={18} color={colors.accent} />}
          </Pressable>
        );
      })}
    </View>
  );
}

// After the rules, new members answer the questions one at a time in place of the chat.
export function OnboardingGate({ server }: { server: ServerDetail }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const onboarding = useOnboarding(server.id);
  const [step, setStep] = useState(0);
  const [picked, setPicked] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const data = onboarding.data;
  if (!data) return onboarding.error ? <ErrorText>{onboarding.error.message}</ErrorText> : null;
  const answers = picked ?? data.optionIds;
  const prompt = data.prompts[step];
  const last = step >= data.prompts.length - 1;
  const answered = !prompt || prompt.options.some((o) => answers.includes(o.id));
  const finish = async () => {
    setBusy(true);
    setError(null);
    try {
      await saveAnswers(server.id, answers, true);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.gate}>
      <Text style={styles.kicker}>{t('serverAdmin.onboarding.dialogTitle', { name: server.name })}</Text>
      <View style={styles.progress}>
        {data.prompts.map((p, i) => (
          <View key={p.id} style={[styles.progressStep, i <= step && { backgroundColor: colors.accent }]} />
        ))}
      </View>
      {prompt && (
        <>
          <Text style={styles.title}>{prompt.title}</Text>
          <Text style={styles.hint}>
            {t(prompt.single ? 'serverAdmin.onboarding.pickOne' : 'serverAdmin.onboarding.pickMany')}
            {prompt.required ? ` · ${t('serverAdmin.onboarding.required')}` : ''}
          </Text>
          <PromptOptions prompt={prompt} picked={answers} onToggle={(id) => setPicked(toggleAnswer(prompt, answers, id))} />
        </>
      )}
      {error && <ErrorText>{error}</ErrorText>}
      <View style={styles.actions}>
        {step > 0 && <Button title={t('serverAdmin.onboarding.back')} variant="secondary" onPress={() => setStep(step - 1)} />}
        {last ? (
          <Button title={t('serverAdmin.onboarding.finish')} busy={busy} disabled={prompt?.required && !answered} onPress={() => void finish()} />
        ) : (
          <Button
            title={answered ? t('serverAdmin.onboarding.next') : t('serverAdmin.onboarding.skip')}
            disabled={prompt?.required && !answered}
            onPress={() => setStep(step + 1)}
          />
        )}
      </View>
    </ScrollView>
  );
}

// Age-restricted channels ask once per account. App Store guideline 1.2: the iOS app never unlocks
// them itself; the answer is given on the website and then holds here too.
export function AgeGate({ serverId, channelId, onBack }: { serverId: string; channelId: string; onBack?: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const { minor } = useCurrentUser();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = async () => {
    setBusy(true);
    try {
      const { user } = await api<{ user: Me }>('/api/users/me/age-confirm', { method: 'POST' });
      queryClient.setQueryData(meKey, user);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <View style={styles.ageGate}>
      <View style={styles.ageIcon}>
        <Icon name="lock" size={22} color={colors.muted} />
      </View>
      <Text style={[styles.title, { textAlign: 'center' }]}>{t('serverAdmin.ageGate.title')}</Text>
      <Text style={[styles.hint, { textAlign: 'center' }]}>{t(Platform.OS === 'ios' ? 'serverAdmin.ageGate.webOnly' : 'serverAdmin.ageGate.body')}</Text>
      {error && <ErrorText>{error}</ErrorText>}
      <View style={styles.actions}>
        {onBack && <Button title={t('serverAdmin.ageGate.back')} variant="secondary" onPress={onBack} />}
        {!minor &&
          (Platform.OS === 'ios' ? (
            <Button
              title={t('serverAdmin.ageGate.openWeb')}
              variant="secondary"
              onPress={() => Linking.openURL(`${apiUrl}/app/servers/${serverId}/${channelId}`).catch((err: unknown) => setError(errorText(err)))}
            />
          ) : (
            <Button title={t('serverAdmin.ageGate.confirm')} busy={busy} onPress={() => void confirm()} />
          ))}
      </View>
      {minor && <Text style={[styles.hint, { textAlign: 'center' }]}>{t('serverAdmin.ageGate.minor')}</Text>}
    </View>
  );
}

// One server setting changed right away (the mobile settings save per change, like Discord's app).
export async function patchServer(serverId: string, body: Record<string, unknown>) {
  const { server } = await api<ServerResponse>(`/api/servers/${serverId}`, { method: 'PATCH', body });
  upsertServer(server);
  await queryClient.invalidateQueries({ queryKey: serverKeys.detail(serverId) });
}

export async function pauseSafety(serverId: string, body: { invitesPausedHours?: number; dmsPausedHours?: number }) {
  await api<void>(`/api/servers/${serverId}/safety`, { method: 'PUT', body });
  await queryClient.invalidateQueries({ queryKey: serverKeys.detail(serverId) });
}

// Shown to members who may pause invites while a raid alert is up.
export function RaidBanner({ server }: { server: ServerDetail }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!server.raidDetectedAt) return null;
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View accessibilityRole="alert" style={styles.raid}>
      <Text style={styles.raidText}>
        <Text style={{ fontFamily: fonts.semibold, color: colors.text }}>{t('serverAdmin.raid.title')} </Text>
        {t('serverAdmin.raid.body', { date: formatDateTime(server.raidDetectedAt) })}
      </Text>
      {error && <ErrorText>{error}</ErrorText>}
      <View style={styles.actions}>
        <Button title={t('serverAdmin.raid.pause')} busy={busy} onPress={() => void run(() => pauseSafety(server.id, { invitesPausedHours: 6, dmsPausedHours: 6 }))} />
        <Button
          title={t('serverAdmin.raid.dismiss')}
          variant="secondary"
          disabled={busy}
          onPress={() =>
            void run(async () => {
              await api<void>(`/api/servers/${server.id}/safety/raid`, { method: 'DELETE' });
              await queryClient.invalidateQueries({ queryKey: serverKeys.detail(server.id) });
            })
          }
        />
      </View>
    </View>
  );
}

// What the verification level still asks; the server detail is refetched when the wait is over.
export function VerificationLine({ server }: { server: ServerDetail }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const gate = server.verificationGate;
  const end = gate?.until ? Date.parse(gate.until) : 0;
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!end) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [end]);
  useEffect(() => {
    if (end && now >= end) void queryClient.invalidateQueries({ queryKey: serverKeys.detail(server.id) });
  }, [end, now, server.id]);
  if (!gate) return null;
  return (
    <Text style={styles.readOnly}>
      {gate.reason === 'EMAIL'
        ? t('serverAdmin.verification.gate.EMAIL')
        : t(`serverAdmin.verification.gate.${gate.reason}`, { time: formatRemaining(Math.max(0, end - now)) })}
    </Text>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  gate: { padding: space.lg, gap: space.md },
  kicker: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.medium },
  title: { color: colors.text, fontSize: font.xl, fontFamily: fonts.bold },
  hint: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 20 },
  progress: { flexDirection: 'row', gap: 4 },
  progressStep: { flex: 1, height: 4, borderRadius: 2, backgroundColor: colors.raised },
  options: { gap: space.sm },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    minHeight: 52,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  optionOn: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  optionEmoji: { fontSize: 20 },
  optionLabel: { color: colors.text, fontSize: font.base, fontFamily: fonts.medium },
  optionHint: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, justifyContent: 'flex-end' },
  ageGate: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl, gap: space.md },
  ageIcon: { width: 52, height: 52, borderRadius: 26, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' },
  raid: {
    gap: space.sm,
    padding: space.md,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.warning,
  },
  raidText: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular },
  readOnly: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, textAlign: 'center', padding: space.lg },
}));
