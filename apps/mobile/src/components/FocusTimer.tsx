import type { FocusTimer } from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import { api, queryClient } from '../api';
import { socket } from '../socket';
import { font, fonts, makeStyles, radius, space, useColors } from '../theme';
import { playCue } from '../voice/cues';
import { withAck } from './games/common';
import { Button, ErrorText, Field, Icon, Sheet, SheetGroup, SheetHeader, SheetItem } from './ui';

const focusKey = (channelId: string) => ['focus', channelId];

socket.on('focus:state', ({ channelId, focus }) => queryClient.setQueryData(focusKey(channelId), focus));

// null: not in a server voice channel.
export function useFocus(channelId: string | null) {
  return useQuery({
    queryKey: focusKey(channelId ?? ''),
    queryFn: async () => (await api<{ focus: FocusTimer | null }>(`/api/voice/${channelId}/focus`)).focus,
    enabled: channelId !== null,
  });
}

function useErrorText() {
  const { t } = useTranslation();
  return (code: string) => t(`voiceExtras.focus.errors.${code}`, { defaultValue: t('voiceExtras.focus.errors.INTERNAL') });
}

function useSecondsLeft(endsAt: string) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [endsAt]);
  return Math.max(0, Math.ceil((Date.parse(endsAt) - now) / 1000));
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

// The running timer; only people connected to the channel may skip or stop it.
export function FocusTimerCard({ focus, canControl }: { focus: FocusTimer; canControl: boolean }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const errorOf = useErrorText();
  const seconds = useSecondsLeft(focus.endsAt);
  const [error, setError] = useState<string | null>(null);
  const work = focus.phase === 'work';
  const phase = t(`voiceExtras.focus.${focus.phase}`);
  const previous = useRef(focus.phase);

  useEffect(() => {
    if (previous.current !== focus.phase) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      playCue(focus.phase === 'work' ? 'focusWork' : 'focusBreak');
    }
    previous.current = focus.phase;
  }, [focus.phase]);

  const act = async (event: 'focus:skip' | 'focus:stop') => {
    setError(null);
    const code = await withAck((ack) => socket.timeout(5000).emit(event, { channelId: focus.channelId }, ack));
    if (code) setError(errorOf(code));
  };

  return (
    <View accessibilityLabel={t('voiceExtras.focus.label')} style={styles.card}>
      <View style={styles.cardTop}>
        <View style={[styles.phasePill, { backgroundColor: work ? colors.accentSoft : colors.base }]}>
          <Icon name="clock" size={14} color={work ? colors.accent : colors.success} />
          <Text style={[styles.phase, { color: work ? colors.accent : colors.success }]}>{phase}</Text>
        </View>
        <Text accessibilityLabel={`${t('voiceExtras.focus.remaining')} ${clock(seconds)}`} style={styles.clock}>
          {clock(seconds)}
        </Text>
        <Text numberOfLines={1} style={styles.plan}>
          {t('voiceExtras.focus.round', { count: work ? focus.round + 1 : focus.round })} ·{' '}
          {t('voiceExtras.focus.plan', { work: focus.workMinutes, break: focus.breakMinutes })}
        </Text>
      </View>
      {canControl && (
        <View style={styles.cardActions}>
          <View style={{ flex: 1 }}>
            <Button small variant="secondary" icon="forward" title={t(work ? 'voiceExtras.focus.skipToBreak' : 'voiceExtras.focus.skipToWork')} onPress={() => void act('focus:skip')} />
          </View>
          <View style={{ flex: 1 }}>
            <Button small variant="secondary" icon="stop" title={t('voiceExtras.focus.stop')} onPress={() => void act('focus:stop')} />
          </View>
        </View>
      )}
      {error && <ErrorText>{error}</ErrorText>}
    </View>
  );
}

const presets = [
  { id: 'short', work: 25, break: 5 },
  { id: 'long', work: 50, break: 10 },
] as const;

type PresetId = (typeof presets)[number]['id'] | 'custom';

// Starting replaces a running timer, so the same sheet restarts it with other durations.
export function FocusStartSheet({ channelId, running, visible, onClose }: { channelId: string; running: boolean; visible: boolean; onClose: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const errorOf = useErrorText();
  const [preset, setPreset] = useState<PresetId>('short');
  const [work, setWork] = useState('25');
  const [rest, setRest] = useState('5');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const start = async () => {
    const chosen = presets.find((p) => p.id === preset);
    const workMinutes = chosen ? chosen.work : Number(work);
    const breakMinutes = chosen ? chosen.break : Number(rest);
    setPending(true);
    setError(null);
    const code = await withAck((ack) => socket.timeout(5000).emit('focus:start', { channelId, workMinutes, breakMinutes }, ack));
    setPending(false);
    if (code) setError(errorOf(code));
    else onClose();
  };

  return (
    <Sheet visible={visible} onClose={onClose}>
      <SheetHeader
        leading={
          <View style={styles.headIcon}>
            <Icon name="clock" color={colors.muted} />
          </View>
        }
        title={t(running ? 'voiceExtras.focus.restartTitle' : 'voiceExtras.focus.startTitle')}
        subtitle={t('voiceExtras.focus.hint')}
      />
      <SheetGroup>
        {presets.map((p) => (
          <SheetItem
            key={p.id}
            icon="clock"
            label={t('voiceExtras.focus.preset', { work: p.work, break: p.break })}
            selected={preset === p.id}
            onPress={() => setPreset(p.id)}
          />
        ))}
        <SheetItem icon="sliders" label={t('voiceExtras.focus.custom')} selected={preset === 'custom'} onPress={() => setPreset('custom')} />
      </SheetGroup>
      <View style={styles.form}>
        {preset === 'custom' && (
          <View style={styles.fields}>
            <View style={{ flex: 1 }}>
              <Field label={t('voiceExtras.focus.workMinutes')} value={work} onChangeText={setWork} keyboardType="number-pad" maxLength={3} />
            </View>
            <View style={{ flex: 1 }}>
              <Field label={t('voiceExtras.focus.breakMinutes')} value={rest} onChangeText={setRest} keyboardType="number-pad" maxLength={2} />
            </View>
          </View>
        )}
        {error && <ErrorText>{error}</ErrorText>}
        <Button title={t('voiceExtras.focus.start')} busy={pending} onPress={() => void start()} />
      </View>
    </Sheet>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  card: { gap: space.md, padding: space.md, borderRadius: radius.card, backgroundColor: colors.surface },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  phasePill: { flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: radius.pill, paddingHorizontal: space.sm, paddingVertical: 3 },
  phase: { fontSize: font.sm, fontFamily: fonts.semibold },
  clock: { color: colors.text, fontSize: 22, fontFamily: fonts.bold, fontVariant: ['tabular-nums'] },
  plan: { flexShrink: 1, color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular },
  cardActions: { flexDirection: 'row', gap: space.sm },
  headIcon: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' },
  form: { paddingHorizontal: space.lg, paddingTop: space.sm, gap: space.md },
  fields: { flexDirection: 'row', gap: space.md },
}));
