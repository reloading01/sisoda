import { AudioSession, AndroidAudioTypePresets } from '@livekit/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  createAutoThreshold,
  hasVoiceRoom,
  type CallStateResponse,
  type Me,
  type StageState,
  type StageStatesResponse,
  type VoiceChannelState,
  type VoiceParticipant,
  type VoiceStatesResponse,
  type VoiceTokenResponse,
} from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import {
  ConnectionQuality,
  ConnectionState,
  DisconnectReason,
  LocalAudioTrack,
  LocalVideoTrack,
  Room,
  RoomEvent,
  ScreenSharePresets,
  Track,
  VideoPresets,
  VideoQuality,
  type RemoteParticipant,
  type VideoTrack,
} from 'livekit-client';
import { useSyncExternalStore } from 'react';
import { AppState, DeviceEventEmitter, NativeModules, PermissionsAndroid, Platform } from 'react-native';
import CallService from '../../modules/call-service';
import CallSounds from '../../modules/call-sounds';
import { api, ApiError, meKey, queryClient } from '../api';
import { lowDataActive, onLowDataChange } from '../appearance';
import { apiUrl } from '../config';
import { toast } from '../dialog';
import i18next from '../i18n';
import { socket } from '../socket';
import { playCue, preloadCues, releaseCues, setCallAudioLive } from './cues';
import { createRoomEncryption, type RoomEncryption } from './e2ee';
import { captureOptions, getPrefs, minThreshold, onPrefsChange, playbackVolumeOf, setPrefs } from './prefs';

export type VoiceErrorCode = 'connectFailed' | 'lost' | 'duplicate' | 'removed' | 'channelDeleted' | 'declined' | 'missed' | 'micDenied';

export interface VideoFeed {
  key: string;
  userId: string;
  source: 'camera' | 'screen';
  track: VideoTrack;
  local: boolean;
  // Only my own front camera shows as in a mirror; the back camera and others' feeds show as they are.
  mirror: boolean;
}

export type AudioOutput = 'speaker' | 'earpiece' | 'headset' | 'bluetooth';

export interface VoiceSnapshot {
  status: 'idle' | 'connecting' | 'connected' | 'reconnecting';
  joining: string | null;
  // null while in a DM call.
  serverId: string | null;
  channelId: string | null;
  // Shown in the bar and the system notification: the channel name, or the other person in a call.
  label: string | null;
  connectedAt: number | null;
  muted: boolean;
  deafened: boolean;
  serverMuted: boolean;
  serverDeafened: boolean;
  // Push to talk: the talk button is held.
  talking: boolean;
  // The room key's verification code once media is end-to-end encrypted; null while it is awaited.
  // The room's media is end-to-end encrypted (the server has it on).
  encrypted: boolean;
  e2eeCode: string | null;
  camera: boolean;
  facing: 'user' | 'environment';
  screen: boolean;
  videos: VideoFeed[];
  outputs: AudioOutput[];
  output: AudioOutput | null;
  deviceError: 'mic' | 'camera' | 'screen' | null;
  // `label` lets the dropped room be joined again from the error.
  error: { serverId: string | null; channelId: string; label: string | null; code: VoiceErrorCode; message: string | null } | null;
}

const nobody: ReadonlySet<string> = new Set();
const noVideos: VideoFeed[] = [];

let snapshot: VoiceSnapshot = {
  status: 'idle',
  joining: null,
  serverId: null,
  channelId: null,
  label: null,
  connectedAt: null,
  muted: false,
  deafened: false,
  serverMuted: false,
  serverDeafened: false,
  talking: false,
  encrypted: false,
  e2eeCode: null,
  camera: false,
  facing: 'user',
  screen: false,
  videos: noVideos,
  outputs: [],
  output: null,
  deviceError: null,
  error: null,
};
const listeners = new Set<() => void>();

function update(patch: Partial<VoiceSnapshot>) {
  snapshot = { ...snapshot, ...patch };
  for (const listener of listeners) listener();
}

export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const getVoice = () => snapshot;

export function useVoice() {
  return useSyncExternalStore(subscribe, () => snapshot);
}

// Re-renders only when the selected value changes, so a mute tap does not redraw the chat behind the room.
export function useVoiceSelect<T extends string | number | boolean | null>(select: (voice: VoiceSnapshot) => T) {
  return useSyncExternalStore(subscribe, () => select(snapshot));
}

// Kept out of the snapshot so a change of speakers re-renders only what shows them. LiveKit identities (user ids).
let speakers: ReadonlySet<string> = nobody;
let remoteSpeakers: ReadonlySet<string> = nobody;
let selfSpeaking = false;
let selfLoudAt = 0;
const speakerListeners = new Set<() => void>();

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((id) => b.has(id));

function setSpeakers(remote: ReadonlySet<string>, self: boolean) {
  if (self === selfSpeaking && sameSet(remote, remoteSpeakers)) return;
  remoteSpeakers = remote;
  selfSpeaking = self;
  const me = myId();
  const next = new Set(remote);
  if (self && me) next.add(me);
  speakers = next.size === 0 ? nobody : next;
  for (const listener of speakerListeners) listener();
  if (session && getPrefs().duckAmount > 0) for (const participant of session.room.remoteParticipants.values()) applyVolume(participant);
}

function subscribeSpeakers(listener: () => void) {
  speakerListeners.add(listener);
  return () => {
    speakerListeners.delete(listener);
  };
}

export function useSpeakers() {
  return useSyncExternalStore(subscribeSpeakers, () => speakers);
}

export function useIsSpeaking(userId: string) {
  return useSyncExternalStore(subscribeSpeakers, () => speakers.has(userId));
}

export function isIn(voice: VoiceSnapshot, channelId: string) {
  return voice.channelId === channelId && voice.status !== 'idle';
}

const voiceKey = (serverId: string) => ['voice', serverId];

export function useVoiceStates(serverId: string | null) {
  return useQuery({
    queryKey: voiceKey(serverId ?? ''),
    queryFn: async () => (await api<VoiceStatesResponse>(`/api/servers/${serverId}/voice`)).channels,
    enabled: serverId !== null,
  });
}

const noParticipants: VoiceParticipant[] = [];

export const callKey = (channelId: string) => ['call', channelId];

export function useCallState(channelId: string | null) {
  return useQuery({
    queryKey: callKey(channelId ?? ''),
    queryFn: () => api<CallStateResponse>(`/api/dms/${channelId}/call`),
    enabled: channelId !== null,
  });
}

// Who is in a voice channel (serverId set) or a DM call (serverId null); nothing while channelId is null.
export function useRoomParticipants(serverId: string | null, channelId: string | null) {
  const states = useVoiceStates(channelId ? serverId : null).data;
  const call = useCallState(channelId && serverId === null ? channelId : null).data;
  const participants = serverId === null ? call?.participants : states?.find((c) => c.channelId === channelId)?.participants;
  return { participants: participants ?? noParticipants, ringing: !!call?.ringing };
}

const stageKey = (serverId: string) => ['stage', serverId];

export function useStageStates(serverId: string | null) {
  return useQuery({
    queryKey: stageKey(serverId ?? ''),
    queryFn: async () => (await api<StageStatesResponse>(`/api/servers/${serverId}/stages`)).stages,
    enabled: serverId !== null,
  });
}

// Every stage action answers 204; the change reaches everyone, us included, as stage:state.
export const stageAction = (channelId: string, path: string, method: 'POST' | 'PUT' | 'DELETE' | 'PATCH', body?: unknown) =>
  api<void>(`/api/stages/${channelId}${path ? `/${path}` : ''}`, { method, body });

interface Session {
  room: Room;
  micOp: Promise<void>;
  // Null while the server has encryption off.
  e2ee: RoomEncryption | null;
  stopMeter: (() => void) | null;
  // Whether the voice gate lets the microphone's sound out.
  gateOpen: boolean;
  // A real microphone is never digitally silent; a meter that only reads zeros is blind, not hearing silence.
  meterHeard: boolean;
  autoThreshold: (db: number, nowMs: number) => number;
  pings: PingSample[];
  pingTimer: ReturnType<typeof setInterval>;
}

export interface PingSample {
  at: number;
  ms: number;
}

export interface ConnectionInfo {
  pings: PingSample[];
  quality: ConnectionQuality;
  // How media reaches the server: straight over UDP, or through the TURN relay; null before any track flows.
  route: { relay: boolean; protocol: string } | null;
}

const pingEveryMs = 5_000;
const pingsKept = 60;

// The signal connection's round trip, which LiveKit measures with its own ping and pong; 0 until the first pong.
function samplePing(s: Session) {
  const ms = s.room.engine.client.rtt;
  if (ms <= 0) return;
  s.pings = [...s.pings.slice(1 - pingsKept), { at: Date.now(), ms }];
}

async function mediaRoute(room: Room): Promise<ConnectionInfo['route']> {
  const track =
    room.localParticipant.getTrackPublication(Track.Source.Microphone)?.track ??
    [...room.remoteParticipants.values()].flatMap((p) => [...p.trackPublications.values()]).find((p) => p.track)?.track;
  const stats = await track?.getRTCStatsReport();
  if (!stats) return null;
  for (const report of stats.values()) {
    if (report.type !== 'transport' || !report.selectedCandidatePairId) continue;
    const pair = stats.get(report.selectedCandidatePairId);
    const local = pair && stats.get(pair.localCandidateId);
    if (local) return { relay: local.candidateType === 'relay', protocol: local.relayProtocol ?? local.protocol };
  }
  return null;
}

export async function connectionInfo(): Promise<ConnectionInfo | null> {
  const s = session;
  if (!s) return null;
  return { pings: s.pings, quality: s.room.localParticipant.connectionQuality, route: await mediaRoute(s.room) };
}

let session: Session | null = null;
let joinAttempt = 0;

const myId = () => queryClient.getQueryData<Me | null>(meKey)?.id;

function emitSelf() {
  const { channelId, status, muted, deafened } = snapshot;
  if (channelId && (status === 'connected' || status === 'reconnecting')) socket.emit('voice:self', { channelId, muted, deafened });
}

function transmitting() {
  if (snapshot.muted || snapshot.deafened) return false;
  return getPrefs().mode === 'ptt' ? snapshot.talking : true;
}

// The server reports speakers a few hundred ms late by design, so our own ring follows the mic's level.
// The level is of the raw capture, before noise suppression.
const loudLevel = 0.02;
const quietHoldMs = 300;

// @livekit/react-native's own meter; its useTrackVolume hook would set React state a hundred times a second.
const liveKitNative = NativeModules.LivekitReactNativeModule as {
  createVolumeProcessor(pcId: number, trackId: string): string;
  deleteVolumeProcessor(tag: string, pcId: number, trackId: string): boolean;
};

// -1 is react-native-webrtc's peer connection id for local tracks.
const localPc = -1;

// Each platform's native module; only one of them exists.
const micGate = CallService ?? CallSounds;

const vadHangoverMs = 500;
let lastVoiceAt = 0;

// The voice gate silences the mic instead of muting, since a LiveKit mute shows everyone a muted icon at each
// pause. Switching the encoding or the track off would stop WebRTC's recording, which the gate's level meter
// reads, so a native processor zeroes the sent audio after the meter has read it.
function gateMic(s: Session, db: number, now: number) {
  const publication = s.room.localParticipant.getTrackPublication(Track.Source.Microphone);
  if (!publication?.track || publication.isMuted) return false;
  const prefs = getPrefs();
  const auto = s.autoThreshold(db, now);
  const threshold = prefs.autoThreshold ? auto : prefs.threshold;
  if (db >= threshold) lastVoiceAt = now;
  const open = prefs.mode !== 'open' || !s.meterHeard || threshold <= minThreshold || now - lastVoiceAt < vadHangoverMs;
  if (open !== s.gateOpen) {
    s.gateOpen = open;
    micGate?.setMicGate(open);
  }
  return open;
}

let micDb: number | null = null;
let micDbShownAt = 0;
const micDbListeners = new Set<() => void>();

function showMicDb(db: number | null, now: number) {
  if (db !== null && now - micDbShownAt < 100) return;
  micDbShownAt = now;
  micDb = db;
  for (const listener of micDbListeners) listener();
}

// The microphone's raw level in dBFS while in a room, about ten times a second; null outside one.
export function useMicLevel() {
  return useSyncExternalStore(
    (listener) => {
      micDbListeners.add(listener);
      return () => {
        micDbListeners.delete(listener);
      };
    },
    () => micDb,
  );
}

function startMeter(s: Session, track: LocalAudioTrack) {
  const trackId = track.mediaStreamTrack.id;
  try {
    const tag = liveKitNative.createVolumeProcessor(localPc, trackId);
    const subscription = DeviceEventEmitter.addListener('LK_VOLUME_PROCESSED', (event: { id: string; volume: number }) => {
      if (event.id !== tag || session !== s) return;
      if (event.volume > 0) s.meterHeard = true;
      const now = Date.now();
      const db = event.volume > 0 ? Math.max(minThreshold, 20 * Math.log10(event.volume)) : minThreshold;
      showMicDb(db, now);
      const gateOpen = gateMic(s, db, now);
      if (event.volume >= loudLevel && transmitting() && gateOpen && !snapshot.serverMuted) selfLoudAt = now;
      setSpeakers(remoteSpeakers, now - selfLoudAt < quietHoldMs);
    });
    s.stopMeter = () => {
      s.stopMeter = null;
      showMicDb(null, Date.now());
      subscription.remove();
      liveKitNative.deleteVolumeProcessor(tag, localPc, trackId);
    };
  } catch (err) {
    console.error('Starting the microphone level meter failed', err);
  }
}

// Muted before it is published, so a muted or push-to-talk join sends nothing and unmuting only flips it on.
async function publishMic(s: Session, open: boolean) {
  const [track] = await s.room.localParticipant.createTracks({ audio: captureOptions(getPrefs()) });
  if (!(track instanceof LocalAudioTrack)) throw new Error('No microphone track was created');
  if (!open) await track.mute();
  if (session !== s) {
    track.stop();
    return;
  }
  await s.room.localParticipant.publishTrack(track);
  startMeter(s, track);
  micGate?.setDenoise(getPrefs().noiseSuppression);
}

// The track stays published once it is; mute() and unmute() only flip it, which is instant.
// Queued so a quick talk-button tap never runs mute() and unmute() at the same time.
function syncMic(s: Session) {
  if (!transmitting()) {
    selfLoudAt = 0;
    setSpeakers(remoteSpeakers, false);
  }
  s.micOp = s.micOp.then(async () => {
    if (session !== s) return;
    const publication = s.room.localParticipant.getTrackPublication(Track.Source.Microphone);
    const open = transmitting();
    try {
      if (!publication) {
        if (mayPublish(s, Track.Source.Microphone)) await publishMic(s, open);
      } else if (open === publication.isMuted) {
        await (open ? publication.unmute() : publication.mute());
      }
      if (session === s && snapshot.deviceError === 'mic') update({ deviceError: null });
    } catch (err) {
      console.error('Switching the microphone failed', err);
      if (session !== s) return;
      // The button already shows the mic open; it goes back to muted when it could not be.
      update({ deviceError: 'mic', ...(open && { muted: true }) });
      emitSelf();
    }
  });
}

function mayPublish(s: Session, source: Track.Source) {
  const permissions = s.room.localParticipant.permissions;
  if (!permissions) return true;
  if (!permissions.canPublish) return false;
  const sources = permissions.canPublishSources;
  return sources.length === 0 || sources.includes(Track.sourceToProto(source));
}

function refreshMedia(s: Session) {
  if (session !== s) return;
  const { localParticipant } = s.room;
  const videos: VideoFeed[] = [];
  for (const participant of [localParticipant, ...s.room.remoteParticipants.values()]) {
    for (const publication of participant.videoTrackPublications.values()) {
      const track = publication.videoTrack;
      const source = publication.source === Track.Source.Camera ? 'camera' : publication.source === Track.Source.ScreenShare ? 'screen' : null;
      if (!track || !source || publication.isMuted) continue;
      const local = participant === localParticipant;
      const mirror = local && source === 'camera' && snapshot.facing === 'user';
      videos.push({ key: `${participant.identity}:${source}`, userId: participant.identity, source, track, local, mirror });
    }
  }
  const camera = localParticipant.isCameraEnabled;
  const screen = localParticipant.isScreenShareEnabled;
  // A mic mute or an audio track fires this too; nothing shown changes then, so nothing re-renders.
  const sameVideos =
    videos.length === snapshot.videos.length &&
    videos.every((v, i) => v.key === snapshot.videos[i]?.key && v.track === snapshot.videos[i]?.track && v.mirror === snapshot.videos[i]?.mirror);
  if (sameVideos && camera === snapshot.camera && screen === snapshot.screen) return;
  update({ videos: sameVideos ? snapshot.videos : videos, camera, screen });
  showNotice();
}

// While I speak others and streams get quieter; while someone else speaks, streams do (the web's attenuation).
function duckFactors() {
  const { duckAmount, duckWhenISpeak, duckWhenOthersSpeak } = getPrefs();
  const othersSpeak = remoteSpeakers.size > 0;
  return {
    voices: duckWhenISpeak && selfSpeaking ? 1 - duckAmount : 1,
    streams: (duckWhenISpeak && selfSpeaking) || (duckWhenOthersSpeak && othersSpeak) ? 1 - duckAmount : 1,
  };
}

function applyVolume(participant: RemoteParticipant) {
  const duck = duckFactors();
  participant.setVolume(playbackVolumeOf(participant.identity) * duck.voices);
  participant.setVolume(getPrefs().outputVolume * duck.streams, Track.Source.ScreenShareAudio);
}

function reapplyVolume(userId: string) {
  const participant = session?.room.remoteParticipants.get(userId);
  if (participant) applyVolume(participant);
}

export function setUserVolume(userId: string, volume: number) {
  setPrefs({ volumes: { ...getPrefs().volumes, [userId]: volume } });
  reapplyVolume(userId);
}

export function setUserMuted(userId: string, muted: boolean) {
  const rest = getPrefs().mutedUsers.filter((id) => id !== userId);
  setPrefs({ mutedUsers: muted ? [...rest, userId] : rest });
  reapplyVolume(userId);
}

function applyDeafen(s: Session) {
  for (const participant of s.room.remoteParticipants.values()) {
    for (const publication of participant.audioTrackPublications.values()) {
      if (publication.isSubscribed) publication.setEnabled(!snapshot.deafened);
    }
  }
}

// The ongoing notification keeps capture alive with the screen off; it is the foreground service's.
function showNotice() {
  if (!CallService || !session || snapshot.status === 'idle' || snapshot.status === 'connecting') return;
  try {
    CallService.start({
      title: snapshot.label ?? i18next.t('common.appName'),
      text: i18next.t(snapshot.serverId === null ? 'voice.noticeCall' : 'voice.noticeChannel'),
      hangUp: i18next.t('voice.leave'),
      channelName: i18next.t('voice.noticeChannelName'),
      camera: snapshot.camera,
      mute: i18next.t(snapshot.muted ? 'voice.unmute' : 'voice.mute'),
      deafen: i18next.t(snapshot.deafened ? 'voice.undeafen' : 'voice.deafen'),
      ...(snapshot.screen && { text: i18next.t('voice.noticeSharing'), stopShare: i18next.t('voice.stopShare') }),
    });
  } catch (err) {
    console.error('Starting the call service failed', err);
  }
}

function hideNotice() {
  if (!CallService) return;
  try {
    CallService.stop();
  } catch (err) {
    console.error('Stopping the call service failed', err);
  }
}

if (CallService) {
  CallService.addListener('onHangUp', () => leave());
  CallService.addListener('onStopShare', () => void setScreenShare(false));
  CallService.addListener('onToggleMute', () => toggleMute());
  CallService.addListener('onToggleDeafen', () => toggleDeafen());
}

micGate?.addListener('onDenoiseOverload', () => {
  setPrefs({ noiseSuppression: false });
  toast(i18next.t('voice.denoiseOverload'), true);
});

// Closes the room and frees its media; the snapshot is the caller's to reset.
function teardown(s: Session) {
  if (session === s) session = null;
  if (!session) {
    setCallAudioLive(false);
    deactivateKeepAwake('call').catch((err: unknown) => console.warn('Letting the screen sleep failed', err));
    micGate?.setMicGate(true);
    micGate?.setDenoise(false);
  }
  selfLoudAt = 0;
  setSpeakers(nobody, false);
  clearInterval(s.pingTimer);
  s.stopMeter?.();
  s.e2ee?.stop();
  s.room.disconnect().catch((err: unknown) => console.error('Closing the voice connection failed', err));
  AudioSession.stopAudioSession().catch((err: unknown) => console.error('Stopping the audio session failed', err));
}

// Long enough for the leave cue to finish playing.
const releaseCuesAfterMs = 3000;

// Frees the cue players once no room is open or being joined; until then they hold the iOS audio session.
export function releaseCuesWhenIdle() {
  setTimeout(() => {
    if (snapshot.status === 'idle' && !snapshot.joining) releaseCues();
  }, releaseCuesAfterMs);
}

function end(error: VoiceSnapshot['error']) {
  const s = session;
  if (snapshot.status === 'connected') playCue('leave');
  session = null;
  hideNotice();
  if (s) teardown(s);
  releaseCuesWhenIdle();
  update({
    status: 'idle',
    serverId: null,
    channelId: null,
    label: null,
    connectedAt: null,
    serverMuted: false,
    serverDeafened: false,
    talking: false,
    encrypted: false,
    e2eeCode: null,
    camera: false,
    screen: false,
    videos: noVideos,
    outputs: [],
    output: null,
    deviceError: null,
    error,
  });
}

export function leave() {
  joinAttempt++;
  if (snapshot.joining) update({ joining: null });
  // No session while a dropped room is being joined again.
  if (session || snapshot.status !== 'idle') end(null);
}

function fail(s: Session, code: VoiceErrorCode, message: string | null = null) {
  if (session !== s || !snapshot.channelId) return;
  if (code === 'lost' && snapshot.status !== 'connecting') {
    void rejoin(s);
    return;
  }
  const error = { serverId: snapshot.serverId, channelId: snapshot.channelId, label: snapshot.label, code, message };
  end(error);
  if (code === 'declined' || code === 'missed') {
    setTimeout(() => {
      if (snapshot.error === error) dismissError();
    }, 5000);
  }
}

export function dismissError() {
  update({ error: null });
}

// Caller side of a DM call nobody picked up: hang up unless someone already joined.
export function endUnansweredCall(channelId: string, code: 'declined' | 'missed') {
  if (session && isIn(snapshot, channelId) && session.room.remoteParticipants.size === 0) fail(session, code);
}

function disconnectCode(reason: DisconnectReason | undefined): VoiceErrorCode {
  switch (reason) {
    case DisconnectReason.DUPLICATE_IDENTITY:
      return 'duplicate';
    case DisconnectReason.PARTICIPANT_REMOVED:
      return 'removed';
    case DisconnectReason.ROOM_DELETED:
      return 'channelDeleted';
    default:
      return 'lost';
  }
}

const watchOnly = () => CallService?.bluetoothIsWearable() ?? false;

async function refreshOutputs() {
  try {
    const outputs = (await AudioSession.getAudioOutputs()).filter((o): o is AudioOutput =>
      ['speaker', 'earpiece', 'headset', 'bluetooth'].includes(o),
    );
    // A headset or Bluetooth device takes over by itself when it connects; a watch alone does not.
    const output = snapshot.output && outputs.includes(snapshot.output) ? snapshot.output : outputs.includes('bluetooth') && !watchOnly() ? 'bluetooth' : outputs.includes('headset') ? 'headset' : snapshot.serverId === null && !snapshot.camera ? 'earpiece' : 'speaker';
    update({ outputs, output });
  } catch (err) {
    console.error('Listing audio outputs failed', err);
  }
}

export async function selectOutput(output: AudioOutput) {
  try {
    await AudioSession.selectAudioOutput(output);
    update({ output });
  } catch (err) {
    console.error('Switching the audio output failed', err);
  }
}

// The stream shown large on the voice screen; null when the grid shows.
let watchedFeed: string | null = null;

// Low-data mode receives every video at its lowest layer, except the screen share being watched.
function applyVideoQuality(s: Session) {
  for (const participant of s.room.remoteParticipants.values()) {
    for (const publication of participant.videoTrackPublications.values()) {
      if (!publication.isSubscribed) continue;
      const watched = publication.source === Track.Source.ScreenShare && watchedFeed === `${participant.identity}:screen`;
      publication.setVideoQuality(lowDataActive() && !watched ? VideoQuality.LOW : VideoQuality.HIGH);
    }
  }
}

export function setWatchedFeed(key: string | null) {
  watchedFeed = key;
  if (session) applyVideoQuality(session);
}

// Low-data mode sends the camera at the lowest quality whatever the setting says.
const cameraResolution = () => VideoPresets[lowDataActive() ? 'h360' : getPrefs().cameraQuality].resolution;

function bindRoom(s: Session) {
  const { room } = s;
  room
    .on(RoomEvent.ConnectionStateChanged, (state) => {
      if (session !== s) return;
      if (state === ConnectionState.Reconnecting || state === ConnectionState.SignalReconnecting) update({ status: 'reconnecting' });
      else if (state === ConnectionState.Connected && snapshot.status === 'reconnecting') {
        update({ status: 'connected' });
        emitSelf();
      }
    })
    .on(RoomEvent.Disconnected, (reason) => fail(s, disconnectCode(reason)))
    .on(RoomEvent.ActiveSpeakersChanged, (active) => {
      if (session !== s) return;
      const remote = active.filter((p) => p !== room.localParticipant).map((p) => p.identity);
      setSpeakers(remote.length === 0 ? nobody : new Set(remote), selfSpeaking);
    })
    .on(RoomEvent.ParticipantConnected, (participant) => {
      applyVolume(participant);
      if (session !== s) return;
      void Haptics.selectionAsync();
      playCue('peerJoin');
    })
    .on(RoomEvent.ParticipantDisconnected, () => {
      if (session === s) playCue('peerLeave');
    })
    .on(RoomEvent.TrackPublished, (publication) => {
      if (publication.source === Track.Source.ScreenShare && session === s) playCue('shareStart');
    })
    .on(RoomEvent.LocalTrackPublished, (publication) => {
      if (publication.source === Track.Source.ScreenShare && session === s) playCue('shareStart');
    })
    .on(RoomEvent.TrackUnpublished, (publication) => {
      if (publication.source === Track.Source.ScreenShare && session === s) playCue('shareStop');
    })
    .on(RoomEvent.LocalTrackUnpublished, (publication) => {
      if (publication.source === Track.Source.ScreenShare && session === s) playCue('shareStop');
    })
    .on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
      if (track.kind === Track.Kind.Video) applyVideoQuality(s);
      if (track.kind !== Track.Kind.Audio) return;
      applyVolume(participant);
      if (snapshot.deafened) publication.setEnabled(false);
    })
    .on(RoomEvent.MediaDevicesChanged, () => void refreshOutputs())
    .on(RoomEvent.ParticipantPermissionsChanged, (_previous, participant) => {
      if (participant === room.localParticipant && session === s && snapshot.status === 'connected') syncMic(s);
    });
  const refresh = () => refreshMedia(s);
  for (const event of [
    RoomEvent.TrackSubscribed,
    RoomEvent.TrackUnsubscribed,
    RoomEvent.TrackMuted,
    RoomEvent.TrackUnmuted,
    RoomEvent.LocalTrackPublished,
    RoomEvent.LocalTrackUnpublished,
    RoomEvent.ParticipantDisconnected,
  ] as const) {
    room.on(event, refresh);
  }
}

const bluetoothAskedKey = 'sisoda-bluetooth-asked';

const livekitUrl = () => `${apiUrl.replace(/^http/, 'ws')}/livekit`;

async function askPermission(permission: (typeof PermissionsAndroid.PERMISSIONS)[keyof typeof PermissionsAndroid.PERMISSIONS]) {
  if (Platform.OS !== 'android') return true;
  return (await PermissionsAndroid.request(permission)) === PermissionsAndroid.RESULTS.GRANTED;
}

interface JoinOptions {
  label: string;
  // DM calls: ring the others once connected.
  ring?: boolean;
  video?: boolean;
}

// The token comes first, so a full or forbidden channel leaves the current connection alone.
export async function join(serverId: string | null, channelId: string, options: JoinOptions) {
  if (isIn(snapshot, channelId) || snapshot.joining === channelId) return;
  const userId = myId();
  if (!userId) return;
  const attempt = ++joinAttempt;
  update({ joining: channelId, error: null });
  const micAllowed = await askPermission(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
  if (attempt !== joinAttempt) return;
  if (!micAllowed) {
    update({ joining: null, error: { serverId, channelId, label: options.label, code: 'micDenied', message: null } });
    return;
  }
  // Bluetooth headsets need it; asked once, a "no" is not asked again on every join.
  if (Platform.OS === 'android' && Number(Platform.Version) >= 31 && !(await AsyncStorage.getItem(bluetoothAskedKey))) {
    await AsyncStorage.setItem(bluetoothAskedKey, '1');
    await askPermission(PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT);
  }
  let token: VoiceTokenResponse;
  try {
    token = await voiceToken(channelId);
  } catch (err) {
    if (attempt !== joinAttempt) return;
    console.error('Requesting a voice token failed', err);
    update({ joining: null, error: { serverId, channelId, label: options.label, code: 'connectFailed', message: err instanceof ApiError ? err.message : null } });
    return;
  }
  if (attempt !== joinAttempt) return;
  leave();
  const s = await connect(serverId, channelId, options.label, token, { again: false, video: options.video ?? false });
  if (!s) return;
  if (options.ring) {
    try {
      await api<void>(`/api/dms/${channelId}/call`, { method: 'POST', body: { video: options.video ?? false } });
    } catch (err) {
      if (session !== s) return;
      console.error('Starting the call failed', err);
      fail(s, 'connectFailed', err instanceof ApiError ? err.message : null);
      return;
    }
    if (session !== s) return;
    void queryClient.invalidateQueries({ queryKey: callKey(channelId) });
  }
  emitSelf();
  if (options.video && session === s) void setCamera(true);
}

const voiceToken = (channelId: string) =>
  api<VoiceTokenResponse>(`/api/voice/${channelId}/token`, { method: 'POST', body: { e2ee: true } });

// `again`: a dropped room joined again, which keeps the mic state and the call clock.
async function connect(
  serverId: string | null,
  channelId: string,
  label: string | null,
  { token, e2ee: encrypted }: VoiceTokenResponse,
  { again, video }: { again: boolean; video: boolean },
) {
  const userId = myId();
  if (!userId) return null;
  const prefs = getPrefs();
  const e2ee = encrypted
    ? createRoomEncryption(channelId, userId, (e2eeCode) => {
        if (session?.e2ee === e2ee) update({ e2eeCode });
      })
    : null;
  const room = new Room({ ...(e2ee && { e2ee: e2ee.options }), audioCaptureDefaults: captureOptions(prefs), adaptiveStream: true, dynacast: true });
  const s: Session = {
    room,
    micOp: Promise.resolve(),
    e2ee,
    stopMeter: null,
    gateOpen: true,
    meterHeard: false,
    autoThreshold: createAutoThreshold(),
    pings: [],
    pingTimer: setInterval(() => samplePing(s), pingEveryMs),
  };
  session = s;
  update({
    status: again ? 'reconnecting' : 'connecting',
    serverId,
    channelId,
    label,
    joining: null,
    encrypted: e2ee !== null,
    ...(!again && { muted: prefs.muted || prefs.deafened, deafened: prefs.deafened, connectedAt: null }),
    talking: false,
    facing: 'user',
    deviceError: null,
    output: null,
  });
  bindRoom(s);
  preloadCues();

  setCallAudioLive(true);
  // Phones lock the screen on their idle timer even mid-call; the call keeps it on, like a phone call does.
  activateKeepAwakeAsync('call').catch((err: unknown) => console.warn('Keeping the screen on failed', err));
  try {
    const wired: AudioOutput[] = serverId === null && !video ? ['headset', 'earpiece', 'speaker'] : ['headset', 'speaker'];
    await AudioSession.configureAudio({
      android: {
        preferredOutputList: watchOnly() ? [...wired, 'bluetooth'] : ['bluetooth', ...wired],
        audioTypeOptions: AndroidAudioTypePresets.communication,
      },
    });
    await AudioSession.startAudioSession();
    // Before connecting, so no frame ever leaves unencrypted: without the room key nothing is sent.
    if (e2ee) await room.setE2EEEnabled(true);
    await room.connect(livekitUrl(), token);
  } catch (err) {
    if (session !== s) return null;
    console.error('Connecting to LiveKit failed', err);
    if (again) teardown(s);
    else fail(s, 'connectFailed');
    return null;
  }
  if (session !== s) return null;
  for (const participant of room.remoteParticipants.values()) applyVolume(participant);
  update({ status: 'connected', connectedAt: snapshot.connectedAt ?? Date.now() });
  syncMic(s);
  playCue('join');
  e2ee?.start(room);
  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  showNotice();
  void refreshOutputs();
  return s;
}

const rejoinDelaysMs = [1000, 2000, 5000];

// LiveKit gave up on a dropped connection: join the same room again with a fresh token, keeping the
// room on screen as reconnecting, before telling the user it ended.
async function rejoin(dropped: Session) {
  const { serverId, channelId, label, camera } = snapshot;
  if (!channelId) return;
  const attempt = ++joinAttempt;
  teardown(dropped);
  update({ status: 'reconnecting', videos: noVideos, camera: false, screen: false, talking: false });
  for (const delay of rejoinDelaysMs) {
    await new Promise((resolve) => setTimeout(resolve, delay));
    if (attempt !== joinAttempt) return;
    let token: VoiceTokenResponse;
    try {
      token = await voiceToken(channelId);
    } catch (err) {
      if (attempt !== joinAttempt) return;
      console.error('Requesting a voice token to rejoin failed', err);
      // A refusal (no access, full, gone) will not change by retrying; a network (status 0), rate limit or server error might.
      if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 429) {
        end({ serverId, channelId, label, code: 'connectFailed', message: err.message });
        return;
      }
      continue;
    }
    if (attempt !== joinAttempt) return;
    const s = await connect(serverId, channelId, label, token, { again: true, video: camera });
    if (attempt !== joinAttempt) return;
    if (s) {
      emitSelf();
      if (camera) void setCamera(true);
      return;
    }
  }
  end({ serverId, channelId, label, code: 'lost', message: null });
}

// The "Rejoin" button after a dropped room.
export function rejoinDropped() {
  const error = snapshot.error;
  if (!error) return;
  void join(error.serverId, error.channelId, { label: error.label ?? '' });
}

export async function setCamera(enabled: boolean, facing = snapshot.facing) {
  const s = session;
  if (!s || snapshot.status !== 'connected') return;
  if (enabled && !(await askPermission(PermissionsAndroid.PERMISSIONS.CAMERA))) {
    update({ deviceError: 'camera' });
    return;
  }
  try {
    const { localParticipant } = s.room;
    if (enabled) {
      // The service must allow camera use before capture starts, or Android stops it in the background.
      update({ camera: true, facing });
      showNotice();
      await localParticipant.setCameraEnabled(true, { facingMode: facing, resolution: cameraResolution() });
    } else {
      const published = localParticipant.getTrackPublication(Track.Source.Camera)?.track;
      if (published) await localParticipant.unpublishTrack(published);
    }
    if (session === s && snapshot.deviceError === 'camera') update({ deviceError: null });
  } catch (err) {
    if (session !== s) return;
    console.error('Switching the camera failed', err);
    update({ deviceError: 'camera' });
  }
  refreshMedia(s);
}

export async function flipCamera() {
  const s = session;
  const track = s?.room.localParticipant.getTrackPublication(Track.Source.Camera)?.track;
  if (!s || !(track instanceof LocalVideoTrack)) return;
  const facing = snapshot.facing === 'user' ? 'environment' : 'user';
  try {
    await track.restartTrack({ facingMode: facing, resolution: cameraResolution() });
    update({ facing });
    refreshMedia(s);
  } catch (err) {
    console.error('Switching to the other camera failed', err);
  }
}

// Android captures the whole display at its own size and 30 fps whatever is asked, so the quality
// can only set what is sent: the frame rate and bitrate of the encoding.
const screenEncodings = { smooth: ScreenSharePresets.h720fps30.encoding, sharp: ScreenSharePresets.h1080fps15.encoding };

// Android's capture dialog rejects with this when the user declines it.
const declined = (err: unknown) => typeof err === 'object' && err !== null && 'message' in err && err.message === 'NotAllowedError';

// LiveKit cancels a publication that a reconnect interrupts, with this message.
const interrupted = (err: unknown) => err instanceof Error && err.message === 'Cancelled publication by calling unpublish';

// Resolves true once the room is connected again, false if it isn't within 15 s.
function reconnected(room: Room) {
  if (room.state === ConnectionState.Connected) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    const done = (ok: boolean) => {
      clearTimeout(timer);
      room.off(RoomEvent.Reconnected, onReconnected);
      resolve(ok);
    };
    const onReconnected = () => done(true);
    const timer = setTimeout(() => done(false), 15_000);
    room.on(RoomEvent.Reconnected, onReconnected);
  });
}

// Android asks for the screen capture itself; the media projection service is react-native-webrtc's.
// 'declined': the user said no to Android's dialog, which is not an error.
export async function setScreenShare(enabled: boolean, retried = false): Promise<'ok' | 'declined' | 'failed'> {
  const s = session;
  // The room's own state, since the snapshot can still say 'reconnecting' right after a retry's reconnect.
  if (!s || s.room.state !== ConnectionState.Connected) return 'failed';
  let result: 'ok' | 'declined' | 'failed' = 'ok';
  try {
    await s.room.localParticipant.setScreenShareEnabled(enabled, undefined, { screenShareEncoding: screenEncodings[getPrefs().screenQuality] });
    if (session === s && snapshot.deviceError === 'screen') update({ deviceError: null });
  } catch (err) {
    if (session !== s) return 'failed';
    if (enabled && declined(err)) {
      result = 'declined';
    } else if (enabled && !retried && interrupted(err) && (await reconnected(s.room)) && session === s) {
      // The capture was stopped with the cancelled publication, so Android asks once more.
      return setScreenShare(true, true);
    } else {
      console.error('Screen sharing failed', err);
      update({ deviceError: 'screen' });
      result = 'failed';
    }
  }
  refreshMedia(s);
  return result;
}

function micChanged() {
  if (session) syncMic(session);
  emitSelf();
}

// The mic switch is queued before the cue and haptics.
export function toggleMute() {
  const undeafen = snapshot.deafened;
  if (undeafen) {
    update({ deafened: false, muted: false });
    if (session) applyDeafen(session);
  } else {
    update({ muted: !snapshot.muted });
  }
  micChanged();
  setPrefs(undeafen ? { deafened: false, muted: false } : { muted: snapshot.muted });
  playCue(undeafen ? 'undeafen' : snapshot.muted ? 'mute' : 'unmute');
  void Haptics.selectionAsync();
  showNotice();
}

export function toggleDeafen() {
  if (snapshot.deafened) update({ deafened: false, muted: getPrefs().muted });
  else update({ deafened: true, muted: true });
  if (session) applyDeafen(session);
  micChanged();
  setPrefs({ deafened: snapshot.deafened });
  playCue(snapshot.deafened ? 'deafen' : 'undeafen');
  void Haptics.selectionAsync();
  showNotice();
}

export function setTalking(talking: boolean) {
  if (snapshot.talking === talking) return;
  update({ talking });
  if (session) syncMic(session);
}

// iOS stops the camera while the app is in the background, so others would see a frozen frame;
// the track is muted then (they see the avatar) and resumes when the app is back.
if (Platform.OS === 'ios') {
  AppState.addEventListener('change', (state) => {
    const camera = session?.room.localParticipant.getTrackPublication(Track.Source.Camera)?.track;
    if (!(camera instanceof LocalVideoTrack)) return;
    if (state === 'inactive') return;
    const paused = state === 'background';
    if (paused === camera.isMuted) return;
    (paused ? camera.mute() : camera.unmute()).catch((err: unknown) => console.warn('Pausing the camera in the background failed', err));
  });
}

onLowDataChange(() => {
  const s = session;
  if (!s) return;
  applyVideoQuality(s);
  const camera = s.room.localParticipant.getTrackPublication(Track.Source.Camera)?.track;
  if (camera instanceof LocalVideoTrack && getPrefs().cameraQuality !== 'h360') {
    camera
      .restartTrack({ facingMode: snapshot.facing, resolution: cameraResolution() })
      .catch((err: unknown) => console.error('Restarting the camera for low-data mode failed', err));
  }
});

onPrefsChange((next, prev) => {
  const s = session;
  if (!s) return;
  if (next.mode !== prev.mode) syncMic(s);
  if (next.outputVolume !== prev.outputVolume || next.duckAmount !== prev.duckAmount) {
    for (const participant of s.room.remoteParticipants.values()) applyVolume(participant);
  }
  const mic = s.room.localParticipant.getTrackPublication(Track.Source.Microphone)?.audioTrack;
  if (mic && next.noiseSuppression !== prev.noiseSuppression) micGate?.setDenoise(next.noiseSuppression);
  if (mic && next.autoGain !== prev.autoGain) {
    // The meter is bound to the capture track, which the restart replaces.
    s.stopMeter?.();
    mic
      .restartTrack(captureOptions(next))
      .catch((err: unknown) => console.error('Restarting the microphone failed', err))
      .finally(() => {
        if (session === s && !s.stopMeter) startMeter(s, mic);
      });
  }
});

socket.on('voice:state', ({ serverId, ...state }) => {
  const { channelId, participants } = state;
  if (serverId === null) {
    queryClient.setQueryData<CallStateResponse>(callKey(channelId), (call) => call && { ...call, participants });
  } else {
    queryClient.setQueryData<VoiceChannelState[]>(voiceKey(serverId), (channels) => channels && [...channels.filter((c) => c.channelId !== channelId), state]);
  }
  // The API ignores voice:self until LiveKit reports the join, so it is sent again when the relayed state lags.
  if (isIn(snapshot, channelId)) {
    const self = participants.find((p) => p.user.id === myId());
    if (self && (self.muted !== snapshot.muted || self.deafened !== snapshot.deafened)) emitSelf();
    if (self && (self.serverMuted !== snapshot.serverMuted || self.serverDeafened !== snapshot.serverDeafened)) {
      update({ serverMuted: self.serverMuted, serverDeafened: self.serverDeafened });
    }
  }
});

socket.on('stage:state', ({ serverId, ...state }) => {
  queryClient.setQueryData<StageState[]>(stageKey(serverId), (stages) => stages && [...stages.filter((s) => s.channelId !== state.channelId), state]);
});

socket.on('voice:move', ({ serverId, channelId }) => {
  if (!snapshot.channelId || snapshot.channelId === channelId) return;
  void join(serverId, channelId, { label: snapshot.label ?? '' }).then(() => {
    const name = queryClient
      .getQueryData<{ channels: { id: string; name: string }[] }>(['server', serverId])
      ?.channels.find((c) => c.id === channelId)?.name;
    if (name && snapshot.channelId === channelId) {
      update({ label: name });
      showNotice();
    }
  });
});

socket.on('connect', () => {
  void queryClient.invalidateQueries({ predicate: ({ queryKey }) => ['voice', 'call', 'stage'].includes(String(queryKey[0])) });
  emitSelf();
});

for (const event of ['server:deleted', 'server:left'] as const) {
  socket.on(event, ({ serverId }) => {
    if (snapshot.serverId === serverId) leave();
  });
}
socket.on('member:left', ({ serverId, userId }) => {
  if (snapshot.serverId === serverId && userId === myId()) leave();
});
socket.on('server:layout', ({ serverId, channels }) => {
  if (session && snapshot.serverId === serverId && !channels.some((c) => c.id === snapshot.channelId && hasVoiceRoom(c.type))) {
    fail(session, 'channelDeleted');
  }
});

queryClient.getQueryCache().subscribe((event) => {
  if (event.type === 'updated' && event.query.queryKey[0] === meKey[0] && event.query.state.data === null) leave();
});
