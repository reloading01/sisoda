import { Permission, hasPermission, VOICE_STATUS_MAX, type Channel, type VoiceChannelState } from '@sisoda/shared';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, PermissionsAndroid, Platform, StyleSheet, Text, View } from 'react-native';
import { api, errorText } from '../api';
import { font, fonts, makeStyles, radius, space, useColors } from '../theme';
import { VideoView } from '@livekit/react-native';
import { ConnectionQuality, createLocalVideoTrack, type LocalVideoTrack } from 'livekit-client';
import { connectionInfo, setCamera, useVoice, useVoiceStates, type ConnectionInfo } from '../voice/connection';
import { Button, ErrorText, Field, IconButton, Sheet, SheetGroup, SheetHeader } from './ui';

const highPingMs = 250;
const qualityKey = {
  [ConnectionQuality.Excellent]: 'excellent',
  [ConnectionQuality.Good]: 'good',
  [ConnectionQuality.Poor]: 'poor',
  [ConnectionQuality.Lost]: 'lost',
  [ConnectionQuality.Unknown]: 'unknown',
} as const;

// Ping, quality and media route of the current voice connection, refreshed every two seconds while open.
export function ConnectionSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const voice = useVoice();
  const [info, setInfo] = useState<ConnectionInfo | null>(null);

  useEffect(() => {
    if (!visible) return;
    let live = true;
    const refresh = () =>
      connectionInfo().then(
        (next) => {
          if (live) setInfo(next);
        },
        (err: unknown) => console.error('Reading voice connection stats failed', err),
      );
    void refresh();
    const timer = setInterval(refresh, 2_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [visible]);

  const pings = info?.pings ?? [];
  const last = pings.at(-1)?.ms;
  const average = pings.length ? Math.round(pings.reduce((sum, p) => sum + p.ms, 0) / pings.length) : null;
  const tone = (ms: number | null | undefined) => (ms == null ? colors.text : ms >= highPingMs ? colors.danger : ms >= 120 ? colors.warning : colors.success);
  const rows: { label: string; value: string; color?: string }[] = [
    { label: t('voiceExtras.connection.averagePing'), value: average === null ? t('voiceExtras.connection.noPing') : `${average} ms`, color: tone(average) },
    { label: t('voiceExtras.connection.lastPing'), value: last === undefined ? t('voiceExtras.connection.noPing') : `${last} ms`, color: tone(last) },
    { label: t('voiceExtras.connection.quality'), value: t(`voiceExtras.connection.qualities.${qualityKey[info?.quality ?? ConnectionQuality.Unknown]}`) },
  ];
  if (voice.encrypted) {
    rows.push({
      label: t('voiceExtras.e2ee.code'),
      value: voice.e2eeCode ?? t('voiceExtras.e2ee.pending'),
      color: voice.e2eeCode ? colors.success : colors.warning,
    });
  }
  if (info?.route) {
    const protocol = info.route.protocol.toUpperCase();
    rows.push({ label: t('voiceExtras.connection.route'), value: t(info.route.relay ? 'voiceExtras.connection.routeRelay' : 'voiceExtras.connection.routeDirect', { protocol }) });
  }
  return (
    <Sheet visible={visible} onClose={onClose}>
      <SheetHeader title={t('voiceExtras.connection.title')} />
      <SheetGroup>
        {rows.map((row) => (
          <View key={row.label} style={styles.statRow}>
            <Text style={styles.statLabel}>{row.label}</Text>
            <Text style={[styles.statValue, row.color !== undefined && { color: row.color }]}>{row.value}</Text>
          </View>
        ))}
      </SheetGroup>
      {last !== undefined && last >= highPingMs && (
        <View style={styles.form}>
          <Text style={styles.hint}>{t('voiceExtras.connection.highPing')}</Text>
        </View>
      )}
    </Sheet>
  );
}

// Nothing is sent until the picture has been seen and confirmed, as on the web.
export function CameraPreviewSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const voice = useVoice();
  const [facing, setFacing] = useState(voice.facing);
  const [track, setTrack] = useState<LocalVideoTrack | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!visible) return;
    let live = true;
    let created: LocalVideoTrack | null = null;
    setFailed(false);
    (async () => {
      // iOS asks on its own when the camera is first opened.
      if (Platform.OS === 'android' && (await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA)) !== PermissionsAndroid.RESULTS.GRANTED) throw new Error('Camera permission denied');
      created = await createLocalVideoTrack({ facingMode: facing });
      if (live) setTrack(created);
      else created.stop();
    })().catch((err: unknown) => {
      console.error('Starting the camera preview failed', err);
      if (live) setFailed(true);
    });
    return () => {
      live = false;
      created?.stop();
      setTrack(null);
    };
  }, [visible, facing]);

  return (
    <Sheet visible={visible} onClose={onClose}>
      <SheetHeader title={t('voiceExtras.cameraPreview.title')} />
      <View style={styles.form}>
        <View style={styles.preview}>
          {track ? (
            <VideoView videoTrack={track} style={StyleSheet.absoluteFill} objectFit="cover" mirror={facing === 'user'} />
          ) : failed ? (
            <Text style={[styles.hint, styles.previewText]}>{t('voice.deviceErrors.camera')}</Text>
          ) : (
            <ActivityIndicator color={colors.muted} />
          )}
          <View style={styles.previewFlip}>
            <IconButton icon="flip" label={t('voice.flip')} overlay fill={colors.scrim} diameter={44} onPress={() => setFacing((f) => (f === 'user' ? 'environment' : 'user'))} />
          </View>
        </View>
        <Button
          title={t('voiceExtras.cameraPreview.confirm')}
          disabled={!track}
          onPress={() => {
            // Released first: two captures of one camera fail on some phones.
            track?.stop();
            onClose();
            void setCamera(true, facing);
          }}
        />
        <Button title={t('actions.cancel')} variant="secondary" onPress={onClose} />
      </View>
    </Sheet>
  );
}

const roomState = (states: VoiceChannelState[] | undefined, channelId: string) => states?.find((c) => c.channelId === channelId) ?? null;

function useMinuteClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

// At the end of an occupied voice channel's row: how long the room has been open.
export function RoomOpenTime({ serverId, channelId }: { serverId: string; channelId: string }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const state = roomState(useVoiceStates(serverId).data, channelId);
  const now = useMinuteClock();
  if (!state?.activeSince || state.participants.length === 0) return null;
  const minutes = Math.max(1, Math.ceil((now - Date.parse(state.activeSince)) / 60_000));
  return (
    <Text numberOfLines={1} style={styles.statusTime}>
      {minutes < 60 ? t('voiceExtras.status.minutes', { count: minutes }) : t('voiceExtras.status.hours', { count: Math.floor(minutes / 60) })}
    </Text>
  );
}

// Under an occupied voice channel in the channel list: its status.
export function VoiceStatusLine({ serverId, channelId }: { serverId: string; channelId: string }) {
  const styles = useStyles();
  const state = roomState(useVoiceStates(serverId).data, channelId);
  if (!state?.status || state.participants.length === 0) return null;
  return (
    <Text numberOfLines={1} style={styles.statusLine}>
      {state.status}
    </Text>
  );
}

export function useRoomStatus(serverId: string | null, channelId: string | null) {
  const states = useVoiceStates(serverId).data;
  return channelId ? (roomState(states, channelId)?.status ?? null) : null;
}

export function mayUseActivities(channel: Channel) {
  return hasPermission(channel.permissions, Permission.USE_ACTIVITIES);
}

export function maySetStatus(channel: Channel) {
  return channel.type === 'VOICE' && hasPermission(channel.permissions, Permission.SET_VOICE_CHANNEL_STATUS);
}

export function StatusSheet({ channelId, current, visible, onClose }: { channelId: string; current: string | null; visible: boolean; onClose: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [text, setText] = useState(current ?? '');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (visible) setText(current ?? '');
  }, [visible, current]);

  async function save(status: string | null) {
    setPending(true);
    setError(null);
    try {
      await api<void>(`/api/voice/${channelId}/status`, { method: 'PUT', body: { status } });
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <Sheet visible={visible} onClose={onClose}>
      <SheetHeader title={t('voiceExtras.status.title')} subtitle={t('voiceExtras.status.hint')} />
      <View style={styles.form}>
        <Field
          label={t('voiceExtras.status.label')}
          value={text}
          onChangeText={setText}
          maxLength={VOICE_STATUS_MAX}
          placeholder={t('voiceExtras.status.placeholder')}
          autoFocus
        />
        {error && <ErrorText>{error}</ErrorText>}
        <Button title={t('voiceExtras.status.save')} busy={pending} onPress={() => void save(text.trim() || null)} />
        {current && <Button title={t('voiceExtras.status.clear')} variant="secondary" disabled={pending} onPress={() => void save(null)} />}
      </View>
    </Sheet>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  preview: { aspectRatio: 3 / 4, maxHeight: 360, alignSelf: 'center', width: '100%', borderRadius: radius.card, overflow: 'hidden', backgroundColor: colors.sunken, alignItems: 'center', justifyContent: 'center' },
  previewText: { textAlign: 'center', padding: space.lg },
  previewFlip: { position: 'absolute', right: space.md, bottom: space.md },
  statRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.md, minHeight: 48, paddingHorizontal: space.lg },
  statLabel: { color: colors.text, fontSize: font.base, fontFamily: fonts.medium },
  statValue: { color: colors.text, fontSize: font.sm, fontFamily: fonts.mono, flexShrink: 1, textAlign: 'right' },
  form: { paddingHorizontal: space.lg, paddingTop: space.sm, gap: space.md },
  hint: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular },
  statusLine: { paddingLeft: 44, paddingRight: space.md, marginTop: -2, marginBottom: 2, color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular },
  statusTime: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, fontVariant: ['tabular-nums'] },
}));
