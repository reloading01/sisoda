import { displayNameOf, type VoiceParticipant } from '@sisoda/shared';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AppState, Pressable, StyleSheet, Text, Vibration, View } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useServer } from '../servers';
import { font, fonts, makeStyles, radius, saturationFilter, space, squircle, useColors, useTheme } from '../theme';
import { openProfile, openUserMenu } from '../sheets';
import SisodaPush from '../../modules/push-notifications';
import { acceptCall, declineCall, useIncomingCall } from '../voice/calls';
import { useCurrentUser } from '../api';
import { dismissError, leave, rejoinDropped, releaseCuesWhenIdle, toggleDeafen, toggleMute, useSpeakers, useVoice, type VoiceErrorCode, type VoiceSnapshot } from '../voice/connection';
import { playRingtone } from '../voice/cues';
import { Avatar, Button, Icon, IconButton, PressableScale, StackedModal, useReduceMotion, withHaptics } from './ui';
// Their socket handlers must run from app start, not only once the voice room screen has loaded.
import './FocusTimer';
import './Soundboard';

export function voiceErrorText(t: (key: string) => string, error: NonNullable<VoiceSnapshot['error']>) {
  return error.message ?? t(`voice.errors.${error.code satisfies VoiceErrorCode}`);
}

export function SpeakingFrame({ speaking, radius: corner }: { speaking: boolean; radius: number }) {
  const colors = useColors();
  const reduced = useReduceMotion();
  const opacity = useSharedValue(speaking ? 1 : 0);
  useEffect(() => {
    opacity.value = reduced ? (speaking ? 1 : 0) : withTiming(speaking ? 1 : 0, { duration: speaking ? 90 : 240 });
  }, [speaking, reduced, opacity]);
  const style = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: corner, borderWidth: 2, borderColor: colors.success }, style]} />;
}

// Shown wherever the user moves while connected; tapping it opens the full voice room.
// Docked, it is the top of the user panel's card, like the web's voice panel.
export function VoiceBar({ docked = false }: { docked?: boolean }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const voice = useVoice();
  const stage = useServer(voice.serverId).data?.channels.find((c) => c.id === voice.channelId)?.type === 'STAGE';
  if (voice.status === 'idle') {
    if (!voice.error) return null;
    return (
      <Pressable accessibilityRole="button" onPress={dismissError} style={({ pressed }) => [styles.bar, docked && styles.docked, styles.barError, pressed && { opacity: 0.8 }]}>
        <View style={[styles.signal, { backgroundColor: colors.dangerSoft }]}>
          <Icon name="speakerOff" size={18} color={colors.danger} />
        </View>
        <Text numberOfLines={2} style={styles.errorText}>
          {voiceErrorText(t, voice.error)}
        </Text>
        {(voice.error.code === 'lost' || voice.error.code === 'connectFailed') && (
          <Button small title={t('voice.rejoin')} onPress={rejoinDropped} />
        )}
        <Icon name="close" size={16} color={colors.muted} />
      </Pressable>
    );
  }
  const live = voice.status === 'connected';
  const tone = live ? colors.success : colors.warning;
  return (
    <View style={[styles.bar, docked && styles.docked]}>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={t('voice.openRoom', { name: voice.label })}
        onPress={() =>
          stage && voice.serverId && voice.channelId
            ? router.push({ pathname: '/stage', params: { serverId: voice.serverId, channelId: voice.channelId } })
            : router.push('/voice')
        }
        scaleTo={0.98}
        style={({ pressed }) => [styles.barMain, pressed && { opacity: 0.8 }]}
      >
        <View style={styles.signal}>
          <Icon name={voice.serverId === null ? 'phone' : stage ? 'stage' : 'speaker'} size={18} color={tone} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={[styles.barStatus, { color: tone }]}>
            {t(live ? (voice.serverId === null ? 'voice.inCall' : 'voice.connected') : voice.status === 'reconnecting' ? 'voice.reconnecting' : 'voice.connecting')}
          </Text>
          <Text numberOfLines={1} style={styles.barLabel}>
            {voice.label}
          </Text>
        </View>
      </PressableScale>
      <IconButton
        icon={voice.muted ? 'micOff' : 'mic'}
        label={t(voice.muted ? 'voice.unmute' : 'voice.mute')}
        onPress={toggleMute}
        size={20}
        color={voice.muted ? colors.danger : colors.text}
        fill={voice.muted ? colors.dangerSoft : undefined}
      />
      <IconButton
        icon={voice.deafened ? 'headphonesOff' : 'headphones'}
        label={t(voice.deafened ? 'voice.undeafen' : 'voice.deafen')}
        onPress={toggleDeafen}
        size={20}
        color={voice.deafened ? colors.danger : colors.text}
        fill={voice.deafened ? colors.dangerSoft : undefined}
      />
      <IconButton icon="hangup" label={t('voice.leave')} onPress={leave} size={20} color={colors.accentFg} fill={colors.danger} />
    </View>
  );
}

// The people in a voice channel, under its row in the channel list.
export function ChannelParticipants({
  serverId,
  participants,
  live,
  nameOf,
}: {
  serverId: string;
  participants: VoiceParticipant[];
  // We are in this channel, so its speakers are known.
  live: boolean;
  nameOf: (p: VoiceParticipant) => string;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const speakers = useSpeakers();
  const me = useCurrentUser().id;
  if (participants.length === 0) return null;
  return (
    <View style={styles.participants}>
      {participants.map((p) => {
        // Our own speaking already follows our mute; the relayed state lags behind it.
        const talking = live && speakers.has(p.user.id) && (p.user.id === me || (!p.muted && !p.serverMuted));
        return (
          <Pressable
            key={p.user.id}
            accessibilityRole="button"
            accessibilityLabel={nameOf(p)}
            onPress={() => openProfile(p.user.id, serverId)}
            onLongPress={withHaptics(() => openUserMenu(p.user, serverId))}
            style={({ pressed }) => [styles.participant, pressed && { backgroundColor: colors.hover }]}
          >
            <View style={styles.participantRing}>
              <Avatar user={p.user} size={24} />
              <SpeakingFrame speaking={talking} radius={14} />
            </View>
            <Text numberOfLines={1} style={[styles.participantName, talking && { color: colors.text }]}>
              {nameOf(p)}
            </Text>
            {p.camera && <Icon name="video" size={14} color={colors.faint} />}
            {p.screen && <Text style={styles.live}>{t('voice.live')}</Text>}
            {(p.muted || p.serverMuted) && <Icon name="micOff" size={14} color={p.serverMuted ? colors.danger : colors.faint} />}
            {(p.deafened || p.serverDeafened) && <Icon name="headphonesOff" size={14} color={p.serverDeafened ? colors.danger : colors.faint} />}
          </Pressable>
        );
      })}
    </View>
  );
}

const ringPattern = [0, 800, 1200];

// Full screen while someone calls and the app is on screen. In the background the call notification
// rings instead (modules/push-notifications); coming back to the app takes the ring over from it.
export function IncomingCall() {
  const colors = useColors();
  const styles = useStyles();
  const { saturation } = useTheme();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const call = useIncomingCall();
  const reduced = useReduceMotion();
  const pulse = useSharedValue(0);
  const pulseStyle = useAnimatedStyle(() => ({ opacity: 0.6 * (1 - pulse.value), transform: [{ scale: 1 + pulse.value * 0.5 }] }));
  const [active, setActive] = useState(AppState.currentState === 'active');

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => setActive(state === 'active'));
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (!call || !active) return;
    SisodaPush?.endCall(call.channelId, null);
    Vibration.vibrate(ringPattern, true);
    const stopRing = playRingtone();
    if (!reduced) pulse.value = withRepeat(withTiming(1, { duration: 1600, easing: Easing.out(Easing.quad) }), -1, false);
    const timeout = setTimeout(() => {
      Vibration.cancel();
      stopRing();
    }, Math.max(0, Date.parse(call.expiresAt) - Date.now()));
    return () => {
      Vibration.cancel();
      stopRing();
      releaseCuesWhenIdle();
      cancelAnimation(pulse);
      pulse.value = 0;
      clearTimeout(timeout);
    };
  }, [call, active, pulse, reduced]);

  if (!call) return null;
  const name = displayNameOf(call.caller);
  const decline = () => declineCall(call.channelId).catch((err: unknown) => console.error('Declining the call failed', err));
  return (
    <StackedModal visible transparent={false} animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={() => void decline()}>
      <View style={[styles.incoming, { paddingTop: insets.top + space.xl * 2, paddingBottom: insets.bottom + space.xl * 2, paddingLeft: insets.left, paddingRight: insets.right }, saturationFilter(saturation)]}>
        <View style={styles.incomingTop}>
          <Text style={styles.incomingKind}>{t(call.video ? 'voice.incomingVideo' : 'voice.incomingVoice')}</Text>
          <View style={styles.callerWrap}>
            {!reduced && <Animated.View style={[styles.callerPulse, pulseStyle]} />}
            <Avatar user={call.caller} size={120} ring={colors.sunken} />
          </View>
          <Text accessibilityRole="header" numberOfLines={2} style={styles.callerName}>
            {name}
          </Text>
          <Text style={styles.callerHandle}>@{call.caller.username}</Text>
        </View>
        <View style={styles.incomingActions}>
          <View style={styles.incomingAction}>
            <IconButton icon="hangup" label={t('voice.decline')} onPress={() => void decline()} diameter={72} size={30} color={colors.accentFg} fill={colors.danger} />
            <Text style={styles.actionLabel}>{t('voice.decline')}</Text>
          </View>
          <View style={styles.incomingAction}>
            <IconButton
              icon={call.video ? 'video' : 'phone'}
              label={t('voice.accept')}
              onPress={() => {
                acceptCall(call);
                router.push('/voice');
              }}
              diameter={72}
              size={30}
              color={colors.accentFg}
              fill={colors.success}
            />
            <Text style={styles.actionLabel}>{t('voice.accept')}</Text>
          </View>
        </View>
      </View>
    </StackedModal>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    marginHorizontal: space.sm,
    marginTop: space.sm,
    paddingLeft: space.sm,
    paddingRight: space.xs,
    paddingVertical: space.xs,
    borderRadius: radius.card,
    backgroundColor: colors.raised,
  },
  docked: { marginHorizontal: 0, marginTop: 0, borderRadius: 0, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  barError: { gap: space.sm, paddingRight: space.md },
  errorText: { flex: 1, color: colors.text, fontSize: font.sm, fontFamily: fonts.medium },
  barMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 44 },
  signal: { width: 36, height: 36, borderRadius: squircle(36), alignItems: 'center', justifyContent: 'center', backgroundColor: colors.base },
  barStatus: { fontSize: font.sm, fontFamily: fonts.bold },
  barLabel: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.medium },
  participants: { paddingLeft: 30, paddingRight: space.xs, paddingBottom: space.xs, gap: 2 },
  participant: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 34, paddingHorizontal: space.xs, borderRadius: radius.lg },
  participantRing: { padding: 2 },
  participantName: { flex: 1, color: colors.muted, fontSize: font.sm, fontFamily: fonts.medium },
  live: {
    color: colors.accentFg,
    backgroundColor: colors.danger,
    fontSize: 10,
    fontFamily: fonts.bold,
    letterSpacing: 0.4,
    borderRadius: radius.pill,
    paddingHorizontal: 6,
    paddingVertical: 1,
    overflow: 'hidden',
  },
  incoming: { flex: 1, backgroundColor: colors.sunken, justifyContent: 'space-between', alignItems: 'center' },
  incomingTop: { alignItems: 'center', gap: space.xs, paddingHorizontal: space.xl },
  incomingKind: { color: colors.muted, fontSize: font.base, fontFamily: fonts.medium, marginBottom: space.xl },
  callerWrap: { width: 180, height: 180, alignItems: 'center', justifyContent: 'center', marginBottom: space.lg },
  callerPulse: { position: 'absolute', width: 128, height: 128, borderRadius: 64, borderWidth: 2, borderColor: colors.accent },
  callerName: { color: colors.text, fontSize: 28, fontFamily: fonts.bold, textAlign: 'center' },
  callerHandle: { color: colors.muted, fontSize: font.base, fontFamily: fonts.regular },
  incomingActions: { flexDirection: 'row', justifyContent: 'space-around', alignSelf: 'stretch', paddingHorizontal: space.xl },
  incomingAction: { alignItems: 'center', gap: space.sm },
  actionLabel: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.medium },
}));
