import { AudioSession, VideoView } from '@livekit/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { displayNameOf, Permission, type PublicUser, type VoiceActivity, type VoiceParticipant } from '@sisoda/shared';
import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AccessibilityInfo,
  ActivityIndicator,
  BackHandler,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import { GestureDetector, useExclusiveGestures, usePanGesture, usePinchGesture, useSimultaneousGestures, useTapGesture } from 'react-native-gesture-handler';
import { KeyboardAvoidingView, useKeyboardState } from 'react-native-keyboard-controller';
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCurrentUser } from '../../api';
import { upper } from '../../i18n';
import { ActivityPicker, ActivityStage, activityTitle, useActivity, type PersonOf } from '../../components/Activities';
import { FocusStartSheet, FocusTimerCard, useFocus } from '../../components/FocusTimer';
import { maySoundboard, SoundboardActivity, SoundboardSheet } from '../../components/Soundboard';
import { SpeakingFrame, voiceErrorText } from '../../components/Voice';
import { openInviteSheet } from '../../components/InviteSheet';
import { ScreenShareSheet, SharingBar } from '../../components/ScreenShare';
import { LinkRow, Section, useSettingsStyles } from '../../components/SettingsList';
import { CameraPreviewSheet, ConnectionSheet, mayUseActivities, maySetStatus, StatusSheet, useRoomStatus } from '../../components/VoiceExtras';
import { Avatar, Button, EmptyState, Icon, IconButton, MentionBadge, PressableScale, Sheet, SheetItem, ToggleRow, withHaptics, type IconName } from '../../components/ui';
import { openLocation } from '../../navigation';
import { canAny, displayName, useMembers, useNotificationSettings, useServer } from '../../servers';
import { openUserMenu } from '../../sheets';
import { useDms } from '../../social';
import { font, fonts, makeStyles, radius, space, useColors } from '../../theme';
import { channelBadge, useUnread } from '../../unread';
import {
  flipCamera,
  leave,
  rejoinDropped,
  selectOutput,
  setCamera,
  setScreenShare,
  setTalking,
  setWatchedFeed,
  toggleDeafen,
  toggleMute,
  useCallState,
  useIsSpeaking,
  useRoomParticipants,
  useVoice,
  type AudioOutput,
  type VideoFeed,
} from '../../voice/connection';
import { setPrefs, useVoicePrefs } from '../../voice/prefs';

const outputIcons: Record<AudioOutput, IconName> = { speaker: 'speaker', earpiece: 'ear', headset: 'headphones', bluetooth: 'bluetooth' };
const activityIcons: Record<VoiceActivity['kind'], IconName> = { watch: 'play', connect4: 'grip', draw: 'pencil', tavla: 'layers', pisti: 'layers', chess: 'grip', dama: 'grip', okey: 'grip', okey101: 'grip', words: 'type', telephone: 'pencil', whiteboard: 'pencil' };
const panelHintKey = 'sisoda-voice-panel-hint';
// Header and controls fade out after this long without a touch.
const immersiveDelay = 5000;

function useScreenReader() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    AccessibilityInfo.isScreenReaderEnabled().then(setOn, (err: unknown) => console.error('Reading the screen reader setting failed', err));
    const subscription = AccessibilityInfo.addEventListener('screenReaderChanged', setOn);
    return () => subscription.remove();
  }, []);
  return on;
}

function elapsed(since: number | null, now: number) {
  if (!since) return '';
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const two = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${two(m)}:${two(s)}`;
}

// Its own component, so the ticking clock re-renders only itself and not the whole room.
function Elapsed({ since }: { since: number | null }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return elapsed(since, now);
}

interface Tile {
  key: string;
  user: PublicUser;
  name: string;
  participant: VoiceParticipant;
  feed: VideoFeed | undefined;
  // Being rung in our DM call and not joined yet.
  ringing?: boolean;
}

function ParticipantTile({
  tile,
  width,
  height,
  onPress,
  onLongPress,
}: {
  tile: Tile;
  width: number;
  height: number;
  onPress: () => void;
  onLongPress: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const p = tile.participant;
  const screen = tile.feed?.source === 'screen';
  const speaking = useIsSpeaking(tile.user.id);
  const locallyMuted = useVoicePrefs().mutedUsers.includes(tile.user.id);
  const muted = !screen && !tile.ringing && (p.muted || p.serverMuted);
  const deafened = !screen && !tile.ringing && (p.deafened || p.serverDeafened);
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={screen ? t('voice.screenOf', { name: tile.name }) : tile.name}
      onPress={onPress}
      onLongPress={onLongPress}
      delayLongPress={300}
      scaleTo={0.98}
      style={[styles.tile, { width, height }, tile.ringing && styles.tileRinging]}
    >
      {tile.feed ? (
        <VideoView
          videoTrack={tile.feed.track}
          style={StyleSheet.absoluteFill}
          objectFit={screen ? 'contain' : 'cover'}
          mirror={tile.feed.mirror}
        />
      ) : (
        <View style={styles.tileAvatar}>
          <Avatar user={tile.user} size={Math.min(96, Math.round(Math.min(width, height) * 0.42))} ring={colors.surface} />
        </View>
      )}
      <View style={styles.tileLabel}>
        {screen && <Icon name="screen" size={14} color={colors.white} />}
        {muted && <Icon name="micOff" size={14} color={p.serverMuted ? colors.scrimDanger : colors.white} />}
        <Text numberOfLines={1} style={styles.tileName}>
          {screen ? t('voice.screenOf', { name: tile.name }) : tile.ringing ? `${tile.name} · ${t('voice.ringing')}` : tile.name}
        </Text>
      </View>
      {(deafened || (!screen && locallyMuted)) && (
        <View style={styles.tileBadges}>
          {deafened && (
            <View style={styles.tileBadge}>
              <Icon name="headphonesOff" size={14} color={p.serverDeafened ? colors.scrimDanger : colors.white} />
            </View>
          )}
          {!screen && locallyMuted && (
            <View style={styles.tileBadge}>
              <Icon name="speakerOff" size={14} color={colors.white} />
            </View>
          )}
        </View>
      )}
      {!screen && <SpeakingFrame speaking={speaking} radius={radius.card} />}
    </PressableScale>
  );
}

const maxZoom = 6;

// Pinch to zoom a focused stream, drag to look around, double tap to fit; the picture never leaves its frame.
function Zoomable({ children, onTap }: { children: React.ReactNode; onTap: () => void }) {
  const size = useSharedValue({ width: 0, height: 0 });
  const scale = useSharedValue(1);
  const startScale = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const startX = useSharedValue(0);
  const startY = useSharedValue(0);
  const clamp = (value: number, axis: 'width' | 'height') => {
    'worklet';
    const max = ((scale.value - 1) * size.value[axis]) / 2;
    return Math.min(max, Math.max(-max, value));
  };
  const pinch = usePinchGesture({
    onActivate: () => {
      'worklet';
      startScale.value = scale.value;
    },
    onUpdate: (e) => {
      'worklet';
      scale.value = Math.min(maxZoom, Math.max(1, startScale.value * e.scale));
      x.value = clamp(x.value, 'width');
      y.value = clamp(y.value, 'height');
    },
  });
  const pan = usePanGesture({
    maxPointers: 2,
    onActivate: () => {
      'worklet';
      startX.value = x.value;
      startY.value = y.value;
    },
    onUpdate: (e) => {
      'worklet';
      x.value = clamp(startX.value + e.translationX, 'width');
      y.value = clamp(startY.value + e.translationY, 'height');
    },
  });
  const reset = useTapGesture({
    numberOfTaps: 2,
    onActivate: () => {
      'worklet';
      scale.value = withTiming(1);
      x.value = withTiming(0);
      y.value = withTiming(0);
    },
  });
  const tap = useTapGesture({ runOnJS: true, onActivate: onTap });
  const gesture = useSimultaneousGestures(pinch, pan, useExclusiveGestures(reset, tap));
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }] }));
  const onLayout = (e: LayoutChangeEvent) => {
    size.value = { width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height };
  };
  return (
    <GestureDetector gesture={gesture}>
      <Animated.View onLayout={onLayout} style={[StyleSheet.absoluteFill, style]}>
        {children}
      </Animated.View>
    </GestureDetector>
  );
}

// The voice channel's own chat, like a channel row: a dot for unread messages, a count for mentions.
// `ring` cuts it out of the header's background where it overlaps the button.
function ChatBadge({ unread, mentions, ring }: { unread: boolean; mentions: number; ring?: boolean }) {
  const styles = useStyles();
  if (mentions > 0) return <MentionBadge count={mentions} style={ring && styles.mentionRing} />;
  return unread ? <View style={[styles.chatDot, ring && styles.dotRing]} /> : null;
}

// `off`: a muted mic or deafened ears, red like Discord, so it never reads as a camera that is off.
function Control({ icon, label, onPress, on, off, danger, disabled }: { icon: IconName; label: string; onPress: () => void; on?: boolean; off?: boolean; danger?: boolean; disabled?: boolean }) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: on ?? off, disabled }}
      disabled={disabled}
      onPress={onPress}
      scaleTo={0.92}
      style={({ pressed }) => [
        styles.control,
        on && styles.controlOn,
        off && styles.controlOff,
        danger && { backgroundColor: colors.danger },
        pressed && { opacity: 0.8 },
        disabled && { opacity: 0.35 },
      ]}
    >
      <Icon name={icon} size={24} color={danger ? colors.accentFg : on ? colors.base : off ? colors.danger : colors.text} />
    </PressableScale>
  );
}

function ControlRow({ calling, more, onLeave, onShare, onMore }: { calling: boolean; more: boolean; onLeave: () => void; onShare: () => void; onMore: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const voice = useVoice();
  const connected = voice.status === 'connected';
  const [previewing, setPreviewing] = useState(false);
  return (
    <View style={styles.controlRow}>
      <CameraPreviewSheet visible={previewing && connected} onClose={() => setPreviewing(false)} />
      <Control
        icon={voice.camera ? 'video' : 'videoOff'}
        label={t(voice.camera ? 'voice.cameraOff' : 'voice.cameraOn')}
        on={voice.camera}
        onPress={() => (voice.camera ? void setCamera(false) : setPreviewing(true))}
        disabled={!connected}
      />
      {voice.camera && <Control icon="flip" label={t('voice.flip')} onPress={() => void flipCamera()} />}
      <Control icon={voice.muted ? 'micOff' : 'mic'} label={t(voice.muted ? 'voice.unmute' : 'voice.mute')} off={voice.muted} onPress={toggleMute} />
      <Control icon={voice.deafened ? 'headphonesOff' : 'headphones'} label={t(voice.deafened ? 'voice.undeafen' : 'voice.deafen')} off={voice.deafened} onPress={toggleDeafen} />
      {/* iOS needs a Broadcast Upload Extension for this, which the app does not ship yet. */}
      {Platform.OS === 'android' && (
        <Control icon="screen" label={t(voice.screen ? 'voice.stopShare' : 'voice.share')} on={voice.screen} onPress={voice.screen ? () => void setScreenShare(false) : onShare} disabled={!connected} />
      )}
      <Control icon="more" label={t(more ? 'actions.close' : 'voiceExtras.panel.open')} on={more} onPress={onMore} />
      <Control icon="hangup" label={t(calling ? 'voiceExtras.room.cancelCall' : 'voice.leave')} danger onPress={onLeave} />
    </View>
  );
}

export default function VoiceRoom() {
  const colors = useColors();
  const styles = useStyles();
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const me = useCurrentUser();
  const voice = useVoice();
  const prefs = useVoicePrefs();
  const members = useMembers(voice.serverId).data;
  const { participants, ringing } = useRoomParticipants(voice.serverId, voice.channelId);
  const dmCall = voice.serverId === null ? voice.channelId : null;
  const caller = useCallState(dmCall).data?.ringing?.caller.id;
  const recipients = useDms().data?.find((c) => c.id === dmCall)?.recipients;
  const calling = caller === me.id && participants.every((p) => p.user.id === me.id);
  const connected = voice.status === 'connected';
  const [focused, setFocused] = useState<string | null>(null);
  const [outputsOpen, setOutputsOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareNote, setShareNote] = useState<string | null>(null);
  const [tool, setTool] = useState<'soundboard' | 'focus' | 'status' | 'activity' | null>(null);
  const [stage, setStage] = useState<{ width: number; height: number } | null>(null);
  const channel = useServer(voice.serverId).data?.channels.find((c) => c.id === voice.channelId);
  const focus = useFocus(voice.serverId ? voice.channelId : null).data ?? null;
  const roomStatus = useRoomStatus(voice.serverId, voice.channelId);
  const activityData = useActivity(channel?.type === 'VOICE' ? channel.id : null).data;
  const activity = activityData?.activity ?? null;
  const screenReader = useScreenReader();
  const keyboardOpen = useKeyboardState((state) => state.isVisible);
  useEffect(() => {
    if (!shareNote) return;
    const timer = setTimeout(() => setShareNote(null), 5000);
    return () => clearTimeout(timer);
  }, [shareNote]);
  const chat = channelBadge(useUnread().data?.find((s) => s.channelId === voice.channelId), useNotificationSettings().data);

  const nameOf = useMemo(() => {
    const names = new Map(members?.map((m) => [m.user.id, displayName(m)]));
    return (user: PublicUser) => names.get(user.id) ?? displayNameOf(user);
  }, [members]);
  const nameOfId = (userId: string) => {
    const user = participants.find((p) => p.user.id === userId)?.user;
    return user && nameOf(user);
  };
  const personOf: PersonOf = (userId) => {
    const participant = participants.find((p) => p.user.id === userId)?.user;
    const user = participant ?? members?.find((m) => m.user.id === userId)?.user ?? (userId === me.id ? me : null);
    return user ? { user, name: nameOf(user), present: !!participant || userId === me.id } : null;
  };

  const tiles = useMemo(() => {
    const list: Tile[] = [];
    // LiveKit's join reaches the API a moment after we connect; until then we show ourselves from local state.
    const self: VoiceParticipant = {
      user: me,
      muted: voice.muted,
      deafened: voice.deafened,
      serverMuted: false,
      serverDeafened: false,
      camera: voice.camera,
      screen: voice.screen,
      joinedAt: '',
      allowClips: me.allowClips,
    };
    const people = participants.some((p) => p.user.id === me.id) ? participants : [...participants, self];
    for (const listed of people) {
      const p = listed.user.id === me.id ? { ...listed, muted: voice.muted, deafened: voice.deafened } : listed;
      const camera = voice.videos.find((v) => v.userId === p.user.id && v.source === 'camera' && (prefs.showOwnCamera || !v.local));
      list.push({ key: p.user.id, user: p.user, name: nameOf(p.user), participant: p, feed: camera });
      const screen = voice.videos.find((v) => v.userId === p.user.id && v.source === 'screen');
      if (screen) list.push({ key: screen.key, user: p.user, name: nameOf(p.user), participant: p, feed: screen });
    }
    // While our call rings, the people being rung, so the room never starts empty.
    if (calling) {
      for (const user of recipients ?? []) {
        if (user.id === me.id || people.some((p) => p.user.id === user.id)) continue;
        list.push({ key: `ring:${user.id}`, user, name: nameOf(user), participant: { ...self, user, muted: false, deafened: false }, feed: undefined, ringing: true });
      }
    }
    return list;
  }, [participants, voice.videos, voice.muted, voice.deafened, voice.camera, voice.screen, me, nameOf, calling, recipients, prefs.showOwnCamera]);
  const shownTiles = prefs.videoOnly ? tiles.filter((tile) => tile.feed) : tiles;

  useEffect(() => {
    if (focused === 'activity' ? !activity : focused && !tiles.some((tile) => tile.key === focused && tile.feed)) setFocused(null);
  }, [focused, tiles, activity]);

  // A newly started activity takes the stage.
  const activityId = activity ? `${activity.kind}:${activity.startedBy}` : null;
  useEffect(() => {
    if (activityId) setFocused('activity');
  }, [activityId]);

  // Immersive: header and controls hide after a while without touches, or on a tap on the empty stage.
  // Games other than the video and Dört Taş need the whole stage and steady controls while played.
  // An audio-only room has nothing to watch, so its controls never hide.
  const drawFocused = focused === 'activity' && !!activity && activity.kind !== 'watch' && activity.kind !== 'connect4';
  const watching = voice.videos.length > 0 || !!activity;
  const hold = !connected || !watching || screenReader || panelOpen || outputsOpen || tool !== null || keyboardOpen || drawFocused;
  const [chrome, setChrome] = useState(true);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const arm = useCallback(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setChrome(false), immersiveDelay);
  }, []);
  useEffect(() => {
    setChrome(true);
    if (!hold) arm();
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
  }, [hold, arm]);
  const shown = chrome || hold;
  // Faded rather than unmounted: an exiting layout animation that never finished left a dead copy of the
  // header and dock over the room, eating every touch after a dropped call.
  const chromeOpacity = useSharedValue(1);
  useEffect(() => {
    chromeOpacity.value = withTiming(shown ? 1 : 0, { duration: 160 });
  }, [shown, chromeOpacity]);
  const chromeStyle = useAnimatedStyle(() => ({ opacity: chromeOpacity.value }));
  // Set when the touch that is under way brought the header and controls back, so its tap does not hide them again.
  const woke = useRef(false);
  const touched = () => {
    if (hold) return;
    woke.current = !chrome;
    setChrome(true);
    arm();
  };
  const toggleChrome = () => {
    if (hold || woke.current) return;
    if (hideTimer.current) clearTimeout(hideTimer.current);
    setChrome(false);
  };
  // A tap that only brought the controls back keeps the stream enlarged; the next one shrinks it.
  const unfocus = () => {
    if (hold || !woke.current) setFocused(null);
  };

  // The control bar is the top of a sheet that follows the finger up and snaps open or shut, as on Discord.
  const sheetHeight = Math.round(window.height * 0.88);
  const [bar, setBar] = useState(0);
  const peek = bar + insets.bottom + space.md;
  const lift = useSharedValue(0);
  const range = useSharedValue(sheetHeight);
  const dragStart = useSharedValue(0);
  // The pull-up panel is easy to miss, so its first opening is invited once on this phone.
  const [panelHint, setPanelHint] = useState(false);
  useEffect(() => {
    AsyncStorage.getItem(panelHintKey).then(
      (seen) => setPanelHint(!seen),
      (err: unknown) => console.error('Reading the voice panel hint failed', err),
    );
  }, []);
  const setPanel = (open: boolean, velocity = 0) => {
    lift.value = withSpring(open ? range.value : 0, { damping: 32, stiffness: 320, overshootClamping: true, velocity });
    setPanelOpen(open);
    if (open && panelHint) {
      setPanelHint(false);
      AsyncStorage.setItem(panelHintKey, '1').catch((err: unknown) => console.error('Saving the voice panel hint failed', err));
    }
  };
  // Opening and closing animate in setPanel; this only re-aims the sheet when its size changes.
  useEffect(() => {
    range.value = Math.max(0, sheetHeight - peek);
    if (lift.value > 0) lift.value = range.value;
  }, [sheetHeight, peek, range, lift]);
  useEffect(() => {
    if (!panelOpen || voice.status === 'idle') return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      setPanel(false);
      return true;
    });
    return () => back.remove();
  });
  // An ended session starts the next one, joined again from this screen, with a closed panel.
  const ended = voice.status === 'idle';
  useEffect(() => {
    if (!ended) return;
    lift.value = 0;
    setPanelOpen(false);
    setTool(null);
    setFocused(null);
    setOutputsOpen(false);
    setDetailsOpen(false);
  }, [ended, lift]);
  const sheetDrag = usePanGesture({
    activeOffsetY: [-8, 8],
    failOffsetX: [-24, 24],
    onActivate: () => {
      'worklet';
      dragStart.value = lift.value;
    },
    onUpdate: (e) => {
      'worklet';
      lift.value = Math.min(range.value, Math.max(0, dragStart.value - e.translationY));
    },
    onDeactivate: (e) => {
      'worklet';
      const open = e.velocityY < -600 || (e.velocityY < 600 && lift.value > range.value / 2);
      scheduleOnRN(setPanel, open, -e.velocityY);
    },
  });
  const sheetStyle = useAnimatedStyle(() => ({ transform: [{ translateY: range.value - lift.value }] }));
  const openness = useAnimatedStyle(() => ({ opacity: range.value > 0 ? lift.value / range.value : 0 }));

  // Low-data mode sends the enlarged stream at full quality; hooks stay above the idle return.
  const watched = tiles.find((tile) => tile.key === focused)?.feed?.key ?? null;
  useEffect(() => {
    setWatchedFeed(watched);
    return () => setWatchedFeed(null);
  }, [watched]);

  if (voice.status === 'idle') {
    return (
      <View style={[styles.root, { paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }]}>
        <View style={styles.header}>
          <IconButton icon="chevronDown" label={t('voice.minimize')} color={colors.text} onPress={() => router.back()} />
        </View>
        {voice.joining ? (
          <EmptyState title={t('voice.connecting')} action={<ActivityIndicator color={colors.muted} />} />
        ) : (
          <EmptyState
            title={voice.error ? t('voice.endedTitle') : t('voice.notConnected')}
            text={voice.error ? voiceErrorText(t, voice.error) : undefined}
            action={
              <View style={styles.endedActions}>
                {voice.error && voice.error.code !== 'duplicate' && voice.error.code !== 'removed' && voice.error.code !== 'channelDeleted' && (
                  <Button title={t('voice.rejoin')} onPress={rejoinDropped} />
                )}
                <Button title={t('actions.close')} variant="secondary" onPress={() => router.back()} />
              </View>
            }
          />
        )}
      </View>
    );
  }

  const gap = space.sm;
  const area = { width: (stage?.width ?? window.width) - space.md * 2, height: (stage?.height ?? window.height - 240) - space.sm * 2 };
  const activityHeight = activity ? Math.min((area.width * 9) / 16, area.height * 0.55) : 0;
  const tilesHeight = area.height - (activity ? activityHeight + gap : 0);
  const columns = shownTiles.length <= 2 ? 1 : 2;
  const rows = Math.max(1, Math.ceil(shownTiles.length / columns));
  const tileWidth = (area.width - gap * (columns - 1)) / columns;
  const tileHeight = Math.max(120, Math.min(tileWidth * (columns === 1 ? 0.75 : 1.1), (tilesHeight - gap * (rows - 1)) / rows));
  const focusTile = tiles.find((tile) => tile.key === focused);
  const ptt = prefs.mode === 'ptt';
  const status =
    voice.status === 'connecting'
      ? t('voice.connecting')
      : voice.status === 'reconnecting'
        ? t('voice.reconnecting')
        : (
          <>
            <Elapsed since={voice.connectedAt} />
            {` · ${
              channel?.userLimit
                ? t('voiceExtras.room.limit', { count: participants.length || 1, limit: channel.userLimit })
                : t('voice.people', { count: participants.length || 1 })
            }`}
          </>
        );
  const canControl = connected && !!channel && mayUseActivities(channel);
  const chatLabel = `${t('voiceExtras.room.chat')}${chat.mentions > 0 ? `, ${t('shell.mentions', { count: chat.mentions })}` : chat.unread ? `, ${t('shell.unread')}` : ''}`;
  const openChat =
    voice.serverId && voice.channelId
      ? () => {
          openLocation({ serverId: voice.serverId, channelId: voice.channelId! });
          router.dismissTo('/');
        }
      : null;
  const startShare = () =>
    void setScreenShare(true).then((result) => {
      if (result === 'declined') setShareNote(t('voiceExtras.share.declined'));
    });
  const openShare = () => {
    setPanel(false);
    setShareNote(null);
    setShareOpen(true);
  };
  const hangUp = () => {
    setPanel(false);
    leave();
    router.back();
  };
  const openTool = (next: NonNullable<typeof tool>) => {
    setPanel(false);
    setTool(next);
  };
  const strip = (except: string | null) => (
    <ScrollView horizontal contentContainerStyle={{ gap }} showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }}>
      {shownTiles
        .filter((tile) => tile.key !== except)
        .map((tile) => (
          <ParticipantTile
            key={tile.key}
            tile={tile}
            width={120}
            height={90}
            onPress={() => tile.feed && setFocused(tile.key)}
            onLongPress={withHaptics(() => openUserMenu(tile.user, voice.serverId))}
          />
        ))}
    </ScrollView>
  );
  const mayInvite = !!channel && canAny(channel.permissions, Permission.CREATE_INVITE | Permission.ADMINISTRATOR);
  const side = { marginLeft: insets.left, marginRight: insets.right };

  return (
    <KeyboardAvoidingView
      behavior="padding"
      style={[styles.root, { paddingTop: insets.top }]}
      onTouchStart={touched}
    >
      {/* Backgrounds reach the screen edges; controls and video keep out of the side safe areas. */}
      <Animated.View pointerEvents={shown ? 'auto' : 'none'} style={[styles.header, side, chromeStyle]}>
        <IconButton icon="chevronDown" label={t('voice.minimize')} color={colors.text} onPress={() => router.back()} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={styles.titleRow}>
            <Icon name={voice.serverId === null ? 'phone' : 'speaker'} size={16} color={colors.muted} />
            <Text numberOfLines={1} accessibilityRole="header" style={styles.title}>
              {voice.label}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${status}, ${t('voiceExtras.connection.title')}`}
            disabled={!connected}
            onPress={() => setDetailsOpen(true)}
            hitSlop={6}
          >
            <Text style={[styles.status, !connected && { color: colors.warning }]}>{status}</Text>
          </Pressable>
          {roomStatus && (
            <Text numberOfLines={1} style={styles.status}>
              {roomStatus}
            </Text>
          )}
        </View>
        {openChat && (
          <View>
            <IconButton icon="chat" label={chatLabel} color={colors.text} onPress={openChat} />
            <View pointerEvents="none" style={styles.chatBadge}>
              <ChatBadge unread={chat.unread} mentions={chat.mentions} ring />
            </View>
          </View>
        )}
        {mayInvite && voice.serverId && voice.channelId && (
          <IconButton
            icon="userPlus"
            label={t('voiceExtras.panel.invite')}
            color={colors.text}
            onPress={() => openInviteSheet({ serverId: voice.serverId!, channelId: voice.channelId! })}
          />
        )}
        {voice.output && (
          <IconButton
            icon={outputIcons[voice.output]}
            label={t('voice.output')}
            color={colors.text}
            // iOS lists no outputs to pick from; its own route picker covers speaker, AirPods and AirPlay.
            onPress={() =>
              Platform.OS === 'ios'
                ? void AudioSession.showAudioRoutePicker().catch((err: unknown) => console.error('Opening the audio route picker failed', err))
                : setOutputsOpen(true)
            }
          />
        )}
      </Animated.View>

      {focus && (
        <View style={[styles.focusCard, side]}>
          <FocusTimerCard focus={focus} canControl={connected} />
        </View>
      )}

      <View style={[{ flex: 1 }, side]} onLayout={(e: LayoutChangeEvent) => setStage({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}>
        {focused === 'activity' && activityData && activity ? (
          <View style={[styles.focusArea, drawFocused && { paddingHorizontal: space.sm }]}>
            <View style={drawFocused ? { flex: 1 } : styles.focus}>
              <ActivityStage data={{ ...activityData, activity }} focused canControl={canControl} personOf={personOf} onUnfocus={() => setFocused(null)} />
            </View>
            {!drawFocused && strip(null)}
          </View>
        ) : focusTile?.feed ? (
          <View style={styles.focusArea}>
            <View style={[styles.focus, styles.stage]}>
              <Zoomable onTap={unfocus}>
                <VideoView
                  videoTrack={focusTile.feed.track}
                  style={StyleSheet.absoluteFill}
                  objectFit="contain"
                  mirror={focusTile.feed.mirror}
                />
              </Zoomable>
              <View style={styles.focusClose}>
                <IconButton icon="close" label={t('voice.unfocus')} overlay onPress={() => setFocused(null)} />
              </View>
              <View style={styles.tileLabel}>
                <Text numberOfLines={1} style={styles.tileName}>
                  {focusTile.feed.source === 'screen' ? t('voice.screenOf', { name: focusTile.name }) : focusTile.name}
                </Text>
              </View>
            </View>
            {strip(focusTile.key)}
          </View>
        ) : (
          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ flexGrow: 1 }}>
            <Pressable accessible={false} onPress={toggleChrome} style={[styles.grid, { gap, flexGrow: 1 }]}>
              {activityData && activity && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={activityTitle(t, activity, personOf)}
                  onPress={() => setFocused('activity')}
                  style={[styles.tile, { width: (activityHeight * 16) / 9, height: activityHeight }]}
                >
                  <View pointerEvents="none" style={StyleSheet.absoluteFill}>
                    <ActivityStage data={{ ...activityData, activity }} focused={false} canControl={canControl} personOf={personOf} onUnfocus={() => setFocused(null)} />
                  </View>
                  <View style={styles.tileLabel}>
                    <Icon name={activityIcons[activity.kind]} size={14} color={colors.white} />
                    <Text numberOfLines={1} style={styles.tileName}>
                      {activityTitle(t, activity, personOf)}
                    </Text>
                  </View>
                </Pressable>
              )}
              {shownTiles.map((tile) => (
                <ParticipantTile
                  key={tile.key}
                  tile={tile}
                  width={tileWidth}
                  height={tileHeight}
                  onPress={() => tile.feed && setFocused(tile.key)}
                  onLongPress={withHaptics(() => openUserMenu(tile.user, voice.serverId))}
                />
              ))}
              {prefs.videoOnly && shownTiles.length === 0 && <Text style={styles.alone}>{t('voiceExtras.panel.noVideo')}</Text>}
              {!prefs.videoOnly && tiles.filter((tile) => !tile.ringing).length === 1 && connected && (
                <Text style={styles.alone}>{t(ringing ? 'voice.ringing' : voice.serverId === null ? 'voice.aloneCall' : 'voice.alone')}</Text>
              )}
            </Pressable>
          </ScrollView>
        )}
      </View>

      {voice.screen && <SharingBar others={participants.filter((p) => p.user.id !== me.id).length} onStop={() => void setScreenShare(false)} />}
      {shareNote && <Text style={styles.shareNote}>{shareNote}</Text>}
      {voice.deviceError && <Text style={styles.deviceError}>{t(`voice.deviceErrors.${voice.deviceError}`)}</Text>}
      {(voice.serverMuted || voice.serverDeafened) && (
        <Text style={styles.deviceError}>{t(voice.serverDeafened ? 'voice.serverDeafened' : 'voice.serverMuted')}</Text>
      )}

      {voice.channelId && <SoundboardActivity channelId={voice.channelId} nameOf={nameOfId} />}

      {!keyboardOpen && (
        <>
          <View style={{ height: peek }} />
          <Animated.View pointerEvents={panelOpen ? 'auto' : 'none'} style={[styles.sheetBackdrop, openness]}>
            <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel={t('actions.close')} onPress={() => setPanel(false)} />
          </Animated.View>
          <Animated.View pointerEvents={shown ? 'box-none' : 'none'} style={[styles.sheet, { height: sheetHeight, paddingLeft: insets.left, paddingRight: insets.right }, sheetStyle, chromeStyle]}>
            <GestureDetector gesture={sheetDrag}>
              <Animated.View onLayout={(e) => setBar(Math.round(e.nativeEvent.layout.height))} style={styles.dock}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t(panelOpen ? 'actions.close' : 'voiceExtras.panel.open')}
                  onPress={() => setPanel(!panelOpen)}
                  style={styles.grabArea}
                >
                  <View style={styles.grab} />
                  {panelHint && !panelOpen && <Text style={styles.grabHint}>{t('voiceExtras.panel.swipeHint')}</Text>}
                </Pressable>
                {ptt && (
                  <PressableScale
                    accessibilityRole="button"
                    accessibilityLabel={t('voice.holdToTalk')}
                    disabled={voice.muted || voice.deafened}
                    onPressIn={() => setTalking(true)}
                    onPressOut={() => setTalking(false)}
                    style={[styles.ptt, voice.talking && styles.pttOn, (voice.muted || voice.deafened) && { opacity: 0.4 }]}
                  >
                    <Icon name="mic" size={20} color={voice.talking ? colors.accentFg : colors.text} />
                    <Text style={[styles.pttText, voice.talking && { color: colors.accentFg }]}>{t(voice.talking ? 'voice.talking' : 'voice.holdToTalk')}</Text>
                  </PressableScale>
                )}
                <ControlRow calling={calling} more={panelOpen} onLeave={hangUp} onShare={openShare} onMore={() => setPanel(!panelOpen)} />
              </Animated.View>
            </GestureDetector>
            <Animated.ScrollView showsVerticalScrollIndicator={false} style={openness} contentContainerStyle={[settingsStyles.content, { paddingTop: space.sm, paddingBottom: insets.bottom + space.lg }]}>
              {(channel && connected) || openChat ? (
                <Section>
                  {channel && connected && mayUseActivities(channel) && channel.type === 'VOICE' && (
                    <LinkRow
                      icon="sparkle"
                      label={t('voiceExtras.panel.activities')}
                      value={activity ? activityTitle(t, activity, personOf) : undefined}
                      onPress={() => openTool('activity')}
                    />
                  )}
                  {channel && connected && maySoundboard(channel) && !voice.serverMuted && (
                    <LinkRow icon="music" label={t('voiceExtras.soundboard.button')} onPress={() => openTool('soundboard')} />
                  )}
                  {channel && connected && (
                    <LinkRow
                      icon="clock"
                      label={t('voiceExtras.focus.open')}
                      value={focus ? t(`voiceExtras.focus.${focus.phase}`) : undefined}
                      onPress={() => openTool('focus')}
                    />
                  )}
                  {channel && connected && maySetStatus(channel) && (
                    <LinkRow icon="pencil" label={t('voiceExtras.status.button')} hint={roomStatus} onPress={() => openTool('status')} />
                  )}
                  {openChat && (
                    <LinkRow
                      icon="chat"
                      label={t('voiceExtras.panel.showChat')}
                      trailing={<ChatBadge unread={chat.unread} mentions={chat.mentions} />}
                      onPress={() => {
                        setPanel(false);
                        openChat();
                      }}
                    />
                  )}
                </Section>
              ) : null}
              <Section title={t('voiceExtras.panel.av')}>
                <ToggleRow label={t('voice.deafen')} hint={t('voiceExtras.panel.deafenHint')} value={voice.deafened} onChange={toggleDeafen} />
                {voice.outputs.length > 0 && (
                  <LinkRow
                    icon={voice.output ? outputIcons[voice.output] : 'speaker'}
                    label={t('voiceExtras.panel.output')}
                    value={voice.output ? t(`voice.outputs.${voice.output}`) : undefined}
                    onPress={() => {
                      setPanel(false);
                      setOutputsOpen(true);
                    }}
                  />
                )}
                <ToggleRow label={t('voiceExtras.panel.videoOnly')} hint={t('voiceExtras.panel.videoOnlyHint')} value={prefs.videoOnly} onChange={(v) => setPrefs({ videoOnly: v })} />
                <ToggleRow label={t('voiceExtras.panel.ownCamera')} hint={t('voiceExtras.panel.ownCameraHint')} value={prefs.showOwnCamera} onChange={(v) => setPrefs({ showOwnCamera: v })} />
              </Section>
              <Section title={t('userSettings.voice.processing')}>
                <ToggleRow
                  label={t('settings.noiseSuppression')}
                  hint={t('userSettings.voice.noiseHint')}
                  value={prefs.noiseSuppression}
                  onChange={(v) => setPrefs({ noiseSuppression: v })}
                />
              </Section>
              <Section>
                <LinkRow
                  icon="sliders"
                  label={t('voiceExtras.panel.voiceSettings')}
                  onPress={() => {
                    setPanel(false);
                    router.push('/settings/voice');
                  }}
                />
              </Section>
            </Animated.ScrollView>
          </Animated.View>
        </>
      )}

      {channel && voice.serverId && (
        <>
          <SoundboardSheet serverId={voice.serverId} channel={channel} visible={tool === 'soundboard'} onClose={() => setTool(null)} />
          <FocusStartSheet channelId={channel.id} running={!!focus} visible={tool === 'focus'} onClose={() => setTool(null)} />
          <StatusSheet channelId={channel.id} current={roomStatus} visible={tool === 'status'} onClose={() => setTool(null)} />
          <ActivityPicker channelId={channel.id} running={!!activity} visible={tool === 'activity'} onClose={() => setTool(null)} />
        </>
      )}

      <ScreenShareSheet visible={shareOpen} onClose={() => setShareOpen(false)} onStart={startShare} />

      <ConnectionSheet visible={detailsOpen && connected} onClose={() => setDetailsOpen(false)} />
      <Sheet visible={outputsOpen} onClose={() => setOutputsOpen(false)}>
        <Text style={styles.sheetTitle}>{upper(t('voice.output'))}</Text>
        {voice.outputs.map((output) => (
          <SheetItem
            key={output}
            icon={outputIcons[output]}
            label={`${t(`voice.outputs.${output}`)}${voice.output === output ? `  ·  ${t('voice.current')}` : ''}`}
            onPress={() => {
              setOutputsOpen(false);
              void selectOutput(output);
            }}
          />
        ))}
      </Sheet>
    </KeyboardAvoidingView>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.sunken },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.xs, minHeight: 60 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  title: { flexShrink: 1, color: colors.text, fontSize: font.lg, fontFamily: fonts.bold },
  status: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.medium, fontVariant: ['tabular-nums'] },
  grid: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: space.md, paddingVertical: space.sm, justifyContent: 'center' },
  tile: { borderRadius: radius.card, backgroundColor: colors.surface, overflow: 'hidden' },
  tileRinging: { opacity: 0.55 },
  tileAvatar: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  tileLabel: {
    position: 'absolute',
    left: space.sm,
    bottom: space.sm,
    maxWidth: '90%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.scrim,
    borderRadius: radius.pill,
    paddingHorizontal: space.sm,
    paddingVertical: 3,
  },
  tileBadges: { position: 'absolute', top: space.sm, right: space.sm, flexDirection: 'row', gap: space.xs },
  tileBadge: { width: 26, height: 26, borderRadius: 13, backgroundColor: colors.scrim, alignItems: 'center', justifyContent: 'center' },
  tileName: { flexShrink: 1, color: colors.white, fontSize: font.sm, fontFamily: fonts.semibold },
  focusCard: { paddingHorizontal: space.md, paddingBottom: space.sm },
  focusArea: { flex: 1, paddingHorizontal: space.md, paddingBottom: space.sm, gap: space.sm },
  focus: { flex: 1, borderRadius: radius.card, backgroundColor: colors.sunken, overflow: 'hidden' },
  // Edge to edge like a video player, so letterboxing reads as part of the stage rather than a frame the picture misses.
  stage: { marginHorizontal: -space.md, borderRadius: 0, backgroundColor: '#000000' },
  chatBadge: { position: 'absolute', top: 2, right: 0 },
  chatDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.text },
  dotRing: { width: 14, height: 14, borderRadius: 7, borderWidth: 2, borderColor: colors.sunken },
  mentionRing: { height: 22, minWidth: 22, borderRadius: 11, borderWidth: 2, borderColor: colors.sunken },
  focusClose: { position: 'absolute', top: space.xs, right: space.xs, borderRadius: 20, backgroundColor: colors.scrim },
  alone: { width: '100%', color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, textAlign: 'center', marginTop: space.lg },
  shareNote: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, textAlign: 'center', paddingHorizontal: space.lg, paddingBottom: space.sm },
  deviceError: { color: colors.danger, fontSize: font.sm, fontFamily: fonts.medium, textAlign: 'center', paddingHorizontal: space.lg, paddingBottom: space.sm },
  sheetBackdrop: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: colors.backdrop },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: colors.base, borderTopLeftRadius: radius.sheet, borderTopRightRadius: radius.sheet, overflow: 'hidden' },
  dock: { paddingHorizontal: space.md, gap: space.md, paddingBottom: space.xs },
  grabArea: { alignSelf: 'stretch', alignItems: 'center', gap: space.xs, paddingTop: space.sm, paddingBottom: 0 },
  grabHint: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.medium },
  grab: { width: 36, height: 4, borderRadius: 2, backgroundColor: colors.fieldBorder },
  controlRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.xs },
  control: { flex: 1, maxWidth: 52, aspectRatio: 1, borderRadius: 26, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' },
  controlOn: { backgroundColor: colors.text },
  controlOff: { backgroundColor: colors.dangerSoft },
  ptt: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    minHeight: 52,
    borderRadius: radius.pill,
    backgroundColor: colors.raised,
  },
  pttOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  pttText: { color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
  endedActions: { alignSelf: 'stretch', gap: space.sm, marginTop: space.sm },
  sheetTitle: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5, paddingHorizontal: space.xl, paddingVertical: space.sm },
}));
