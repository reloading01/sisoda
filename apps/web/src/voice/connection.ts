import {
  createAutoThreshold,
  hasVoiceRoom,
  type CallStateResponse,
  type Me,
  type VoiceChannelState,
  type VoiceParticipant,
  type VoiceStatesResponse,
  type VoiceTokenResponse,
} from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import type {
  ConnectionQuality,
  DisconnectReason,
  LocalAudioTrack,
  LocalVideoTrack,
  Participant,
  RemoteParticipant,
  Room,
  ScreenShareCaptureOptions,
  Track,
  TrackPublishOptions,
  VideoPreset,
  VideoTrack,
} from 'livekit-client';
import { useSyncExternalStore } from 'react';
import { api, ApiError, meKey, queryClient } from '../api';
import { lowDataActive, onLowDataChange } from '../appearance';
import { desktop } from '../desktop';
import { onReconnect, socket } from '../socket';
import {
  captureOptions,
  getPrefs,
  isLocallyMuted,
  levelWithGain,
  mediaFailure,
  micProcessor,
  onPrefsChange,
  sameCapture,
  setPrefs,
  startLevelMeter,
  storedVolume,
  storeLocalMute,
  storeVolume,
  usesDenoiser,
  voiceAudioContext,
  type MediaFailure,
  type MicProcessor,
  type VoicePrefs,
} from './audio';
import { applyBackground } from './backgrounds';
import { createClipBuffer, type Clip, type ClipBuffer } from './clips';
import { playCue, stopClips } from './cues';
import type { RoomEncryption } from './e2ee';

// Loaded by the first join; everything that uses it runs while a session exists.
let lk: typeof import('livekit-client');

type VoiceErrorCode =
  | 'connectFailed'
  | 'lost'
  | 'duplicate'
  | 'removed'
  | 'channelDeleted'
  | 'declined'
  | 'missed'
  | 'e2eeUnsupported';

export interface VideoFeed {
  key: string;
  userId: string;
  source: 'camera' | 'screen';
  track: VideoTrack;
  local: boolean;
}

interface VoiceSnapshot {
  status: 'idle' | 'connecting' | 'connected' | 'reconnecting';
  // Channel whose token request is in flight; the current connection stays up until it succeeds.
  joining: string | null;
  // null while in a DM call.
  serverId: string | null;
  channelId: string | null;
  // DM calls only: the other person's name or the group name.
  callName: string | null;
  // When this connection was first established (ms since epoch); reconnects keep it.
  connectedAt: number | null;
  muted: boolean;
  deafened: boolean;
  // Set by a moderator for the current channel; LiveKit enforces them, these only drive the UI.
  serverMuted: boolean;
  serverDeafened: boolean;
  // A moderator moved us: views of `from` follow to the new channel, the notice clears itself.
  moved: { from: string; serverId: string; channelId: string } | null;
  notice: 'moved' | null;
  // LiveKit identities, which are user ids.
  speaking: ReadonlySet<string>;
  // Others and stream audio are turned down (the ducking setting) because someone speaks.
  ducked: boolean;
  // The room key's verification code once media is end-to-end encrypted; null while it is awaited.
  // The room's media is end-to-end encrypted (the server has it on).
  encrypted: boolean;
  e2eeCode: string | null;
  audioBlocked: boolean;
  camera: boolean;
  // The camera button was pressed with "preview first" on; the preview dialog decides.
  cameraPrompt: boolean;
  screen: boolean;
  videos: VideoFeed[];
  // 'denoiser': the microphone works, but without the denoiser.
  deviceError: { device: 'mic' | 'camera' | 'screen'; reason: MediaFailure } | { device: 'denoiser' } | null;
  // Why the last connection failed or ended; `message` is a localized API error that replaces the code.
  error: { serverId: string | null; channelId: string; code: VoiceErrorCode; message: string | null } | null;
}

const nobody: ReadonlySet<string> = new Set();
const noVideos: VideoFeed[] = [];

let snapshot: VoiceSnapshot = {
  status: 'idle',
  joining: null,
  serverId: null,
  channelId: null,
  callName: null,
  connectedAt: null,
  muted: getPrefs().muted || getPrefs().deafened,
  deafened: getPrefs().deafened,
  serverMuted: false,
  serverDeafened: false,
  moved: null,
  notice: null,
  speaking: nobody,
  ducked: false,
  encrypted: false,
  e2eeCode: null,
  audioBlocked: false,
  camera: false,
  cameraPrompt: false,
  screen: false,
  videos: noVideos,
  deviceError: null,
  error: null,
};
const listeners = new Set<() => void>();

// The server voice channel this tab is in, so a reload joins it again. Per tab, like the call itself.
const rejoinKey = 'sisoda-voice-rejoin';

function readRemembered() {
  try {
    return sessionStorage.getItem(rejoinKey);
  } catch (err) {
    console.warn('Reading the remembered voice channel failed', err);
    return null;
  }
}

let remembered = readRemembered();

// LiveKit disconnects the room as the page unloads; that end must not forget the channel to rejoin.
// Registered at module load, before any room adds its own unload handlers.
let leavingPage = false;
for (const event of ['beforeunload', 'pagehide'] as const) {
  window.addEventListener(event, () => {
    leavingPage = true;
  });
}

function remember(value: string | null) {
  if (value === remembered) return;
  remembered = value;
  try {
    if (value) sessionStorage.setItem(rejoinKey, value);
    else sessionStorage.removeItem(rejoinKey);
  } catch (err) {
    console.warn('Remembering the voice channel failed', err);
  }
}

// Called on every snapshot change (speaking updates included); a connected voice channel or DM call is
// stored (serverId null for calls). It is forgotten when a connection ends or a join fails, not by
// updates made while idle at start-up.
function rememberChannel() {
  if (snapshot.status === 'connected' && snapshot.channelId) {
    remember(JSON.stringify({ serverId: snapshot.serverId, channelId: snapshot.channelId }));
  }
}

function update(patch: Partial<VoiceSnapshot>) {
  snapshot = { ...snapshot, ...patch };
  rememberChannel();
  for (const listener of listeners) listener();
}

// Without a click the browser may keep audio paused; the panel then offers to start it.
export function rejoinAfterReload() {
  const saved = remembered ? (JSON.parse(remembered) as { serverId: string | null; channelId: string }) : null;
  if (saved && snapshot.status === 'idle' && !snapshot.joining) void join(saved.serverId, saved.channelId);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getVoice() {
  return snapshot;
}

export function useVoice() {
  return useSyncExternalStore(subscribe, () => snapshot);
}

export function isIn(voice: VoiceSnapshot, channelId: string) {
  return voice.channelId === channelId && voice.status !== 'idle';
}

interface Session {
  room: Room;
  ctx: AudioContext;
  mic: LocalAudioTrack | null;
  processor: MicProcessor | null;
  stopGate: (() => void) | null;
  vadOpen: boolean;
  pttHeld: boolean;
  micOp: Promise<void>;
  pings: PingSample[];
  pingTimer: ReturnType<typeof setInterval> | null;
  // Null while the server has encryption off.
  e2ee: RoomEncryption | null;
  clips: ClipBuffer | null;
}

let session: Session | null = null;
let joinAttempt = 0;

// The microphone's dBFS level after gain while connected, from the voice gate; null without a microphone.
let micLevel: number | null = null;
const micLevelListeners = new Set<() => void>();

function setMicLevel(db: number | null) {
  if (db === micLevel) return;
  micLevel = db;
  for (const listener of micLevelListeners) listener();
}

function subscribeMicLevel(listener: () => void) {
  micLevelListeners.add(listener);
  return () => {
    micLevelListeners.delete(listener);
  };
}

export function useMicLevel() {
  return useSyncExternalStore(subscribeMicLevel, () => micLevel);
}

const voiceKey = (serverId: string) => ['voice', serverId];

export function useVoiceStates(serverId: string, enabled = true) {
  return useQuery({
    queryKey: voiceKey(serverId),
    queryFn: async () => (await api<VoiceStatesResponse>(`/api/servers/${serverId}/voice`)).channels,
    enabled,
  });
}

const noParticipants: VoiceParticipant[] = [];

export function useChannelParticipants(serverId: string, channelId: string) {
  const channels = useVoiceStates(serverId).data;
  return channels?.find((c) => c.channelId === channelId)?.participants ?? noParticipants;
}

export const callKey = (channelId: string) => ['call', channelId];

export function useCallState(channelId: string, enabled = true) {
  return useQuery({
    queryKey: callKey(channelId),
    queryFn: () => api<CallStateResponse>(`/api/dms/${channelId}/call`),
    enabled,
  });
}

function myId() {
  return queryClient.getQueryData<Me | null>(meKey)?.id;
}

function emitSelf() {
  const { channelId, status, muted, deafened } = snapshot;
  if (channelId && (status === 'connected' || status === 'reconnecting')) {
    socket.emit('voice:self', { channelId, muted, deafened });
  }
}

function transmitting(s: Session) {
  if (snapshot.muted || snapshot.deafened) return false;
  return getPrefs().mode === 'ptt' ? s.pttHeld : s.vadOpen;
}

// With the processor, talking only opens its gate and the track mutes for mute and deafen alone.
function micLive(s: Session) {
  return s.processor ? !snapshot.muted && !snapshot.deafened : transmitting(s);
}

// Queued so a fast VAD/PTT flip never runs mute() and unmute() concurrently on the same track.
function syncMic(s: Session) {
  s.processor?.setOpen(transmitting(s));
  s.micOp = s.micOp
    .then(async () => {
      const mic = s.mic;
      if (!mic || session !== s) return;
      const live = micLive(s);
      if (live === mic.isMuted) await (live ? mic.unmute() : mic.mute());
    })
    .catch((err: unknown) => console.error('Switching the microphone failed', err));
}

const vadHangoverMs = 500;

// With the denoiser on, the level is read from its output, so noise alone doesn't open the gate.
// Otherwise the analysed track is a clone: muting the published track disables it, which would silence
// the meter. clone() copies `enabled`, so it is switched back on.
async function startGate(s: Session) {
  s.stopGate?.();
  s.stopGate = null;
  if (!s.mic) return;
  const denoised = s.processor?.denoised ?? null;
  const probe = denoised ? null : (s.processor?.input ?? s.mic.mediaStreamTrack).clone();
  if (probe) probe.enabled = true;
  let lastLoud = 0;
  const autoThreshold = createAutoThreshold();
  try {
    const stopMeter = await startLevelMeter(s.ctx, denoised ?? probe!, (raw) => {
      const prefs = getPrefs();
      const db = levelWithGain(raw, prefs.inputGain);
      if (session === s) setMicLevel(db);
      const now = performance.now();
      const threshold = autoThreshold(db, now);
      if (db >= (prefs.autoThreshold ? threshold : prefs.threshold)) lastLoud = now;
      const open = now - lastLoud < vadHangoverMs;
      if (open !== s.vadOpen) {
        s.vadOpen = open;
        syncMic(s);
      }
    });
    s.stopGate = () => {
      stopMeter();
      probe?.stop();
      setMicLevel(null);
    };
  } catch (err) {
    probe?.stop();
    throw err;
  }
  if (session !== s) s.stopGate();
}

// Without SPEAK, while server-muted or timed out, LiveKit refuses the microphone.
// Camera and screen are not pre-checked: a refused publish shows as a device error.
function mayPublish(s: Session, source: Track.Source) {
  const permissions = s.room.localParticipant.permissions;
  if (!permissions) return true;
  if (!permissions.canPublish) return false;
  const sources = permissions.canPublishSources;
  return sources.length === 0 || sources.includes(lk.Track.sourceToProto(source));
}

// Gain, the denoiser and the talk gate run in one processor. The microphone works raw while the model
// loads; once it runs, the gate restarts on its output. A failed model start says so and stays raw.
async function applyProcessing(s: Session, track: LocalAudioTrack, prefs: VoicePrefs) {
  if (snapshot.deviceError?.device === 'denoiser') update({ deviceError: null });
  const denoise = usesDenoiser(prefs);
  if (s.processor?.denoise === denoise) {
    s.processor.setGain(prefs.inputGain);
    s.processor.setEffect(prefs.voiceEffect);
    return;
  }
  try {
    if (s.processor) {
      s.processor = null;
      await track.stopProcessor();
    }
    const processor = micProcessor(denoise, prefs.inputGain, prefs.voiceEffect, transmitting(s), (err) => {
      if (session !== s || s.processor !== processor) return;
      if (err) return update({ deviceError: { device: 'denoiser' } });
      s.micOp = s.micOp
        .then(() => (session === s && s.processor === processor ? startGate(s) : undefined))
        .catch((gateErr: unknown) => console.error('Restarting the voice gate failed', gateErr));
    });
    // Set before the processor starts, so a model that loads at once still finds it.
    s.processor = processor;
    await track.setAudioContext(s.ctx);
    await track.setProcessor(processor);
  } catch (err) {
    s.processor = null;
    console.error('Switching the microphone processing failed', err);
    if (session === s) update({ deviceError: denoise ? { device: 'denoiser' } : { device: 'mic', reason: 'failed' } });
  }
}

// The track is muted before it is published, so a muted user never sends a single frame.
async function enableMic(s: Session) {
  if (!mayPublish(s, lk.Track.Source.Microphone)) return;
  let track: LocalAudioTrack | null = null;
  try {
    track = await lk.createLocalAudioTrack(captureOptions(getPrefs()));
    if (session !== s) return track.stop();
    if (snapshot.deviceError?.device === 'mic') update({ deviceError: null });
    s.processor = null;
    await applyProcessing(s, track, getPrefs());
    if (session !== s) return track.stop();
    if (!micLive(s)) await track.mute();
    await s.room.localParticipant.publishTrack(track, { source: lk.Track.Source.Microphone });
    if (session !== s) return track.stop();
    s.mic = track;
    await startGate(s);
    // livekit-client re-acquires an ended mic on its own (a tab back from the background) and rebuilds
    // the processor; the gate's meter would keep listening to the dead nodes.
    const mic = track;
    mic.on(lk.TrackEvent.Restarted, () => {
      s.micOp = s.micOp
        .then(() => (session === s && s.mic === mic ? startGate(s) : undefined))
        .catch((err: unknown) => console.error('Restarting the voice gate failed', err));
    });
  } catch (err) {
    if (session !== s) return;
    console.error('Microphone could not be published', err);
    if (track && !s.mic) track.stop();
    update({ deviceError: { device: 'mic', reason: mediaFailure(err) }, muted: true });
    emitSelf();
  }
}

function refreshMedia(s: Session) {
  if (session !== s) return;
  const { localParticipant } = s.room;
  const videos: VideoFeed[] = [];
  for (const participant of [localParticipant, ...s.room.remoteParticipants.values()]) {
    for (const publication of participant.videoTrackPublications.values()) {
      const track = publication.videoTrack;
      const source =
        publication.source === lk.Track.Source.Camera ? 'camera' : publication.source === lk.Track.Source.ScreenShare ? 'screen' : null;
      if (!track || !source || publication.isMuted) continue;
      videos.push({
        key: `${participant.identity}:${source}`,
        userId: participant.identity,
        source,
        track,
        local: participant === localParticipant,
      });
    }
  }
  update({ videos, camera: localParticipant.isCameraEnabled, screen: localParticipant.isScreenShareEnabled });
}

function cameraOptions(p: Pick<VoicePrefs, 'videoDeviceId' | 'cameraQuality'>) {
  return { deviceId: p.videoDeviceId || undefined, resolution: lk.VideoPresets[p.cameraQuality].resolution };
}

// LiveKit's default lower layers (180p, 360p) leave too wide a gap below 1080p.
function cameraPublishOptions(p: Pick<VoicePrefs, 'cameraQuality'>): TrackPublishOptions {
  return p.cameraQuality === 'h1080' ? { videoSimulcastLayers: [lk.VideoPresets.h180, lk.VideoPresets.h540] } : {};
}

const screenPresets = (): Record<VoicePrefs['screenQuality'], VideoPreset> => ({
  '720p30': lk.ScreenSharePresets.h720fps30,
  '1080p15': lk.ScreenSharePresets.h1080fps15,
  '1080p30': lk.ScreenSharePresets.h1080fps30,
  '1080p60': new lk.VideoPreset(1920, 1080, 8_000_000, 60, 'medium'),
});

// 60 fps is for games and video: keep the frame rate and let resolution drop. The others trade a little of
// both when the sender's upload or CPU falls short, instead of freezing on a sharp frame.
function screenShareOptions(quality: VoicePrefs['screenQuality']) {
  const preset = screenPresets()[quality];
  const motion = quality === '1080p60';
  const capture: ScreenShareCaptureOptions = {
    // Audio is offered for tabs (and the whole screen where the OS allows it); the picker decides.
    audio: true,
    systemAudio: 'include',
    selfBrowserSurface: 'exclude',
    surfaceSwitching: 'include',
    resolution: preset.resolution,
    contentHint: motion ? 'motion' : 'detail',
  };
  // Shared audio is usually music or a video's sound, so it goes in stereo without DTX cutting quiet parts.
  const publish: TrackPublishOptions = {
    screenShareEncoding: preset.encoding,
    degradationPreference: motion ? 'maintain-framerate' : 'balanced',
    audioPreset: lk.AudioPresets.musicHighQualityStereo,
    forceStereo: true,
    dtx: false,
  };
  return { capture, publish };
}

// Low-data mode sends the camera at the lowest quality whatever the setting says.
const cameraPrefs = (prefs: VoicePrefs): VoicePrefs => (lowDataActive() ? { ...prefs, cameraQuality: 'h360' } : prefs);

// Low-data mode receives every video at its lowest layer, except the screen share being watched.
function applyVideoQuality(s: Session) {
  for (const participant of s.room.remoteParticipants.values()) {
    for (const publication of participant.videoTrackPublications.values()) {
      if (!publication.isSubscribed) continue;
      const watched = publication.source === lk.Track.Source.ScreenShare && watchedFeed === `${participant.identity}:screen`;
      publication.setVideoQuality(lowDataActive() && !watched ? lk.VideoQuality.LOW : lk.VideoQuality.HIGH);
    }
  }
}

// Turning the camera off unpublishes it, so the next start picks up the current device and quality.
async function setCamera(s: Session, enabled: boolean) {
  const { localParticipant } = s.room;
  try {
    const published = localParticipant.getTrackPublication(lk.Track.Source.Camera)?.track;
    if (enabled) {
      const prefs = cameraPrefs(getPrefs());
      const publication = await localParticipant.setCameraEnabled(true, cameraOptions(prefs), cameraPublishOptions(prefs));
      const track = publication?.videoTrack as LocalVideoTrack | undefined;
      if (track) await applyBackground(track, getPrefs().cameraBackground);
    } else if (published) await localParticipant.unpublishTrack(published);
    if (session === s && snapshot.deviceError?.device === 'camera') update({ deviceError: null });
  } catch (err) {
    if (session !== s) return;
    console.error('Switching the camera failed', err);
    update({ deviceError: { device: 'camera', reason: mediaFailure(err) } });
  }
  refreshMedia(s);
}

function startCamera(s: Session) {
  if (getPrefs().cameraPreview) update({ cameraPrompt: true });
  else void setCamera(s, true);
}

export function toggleCamera() {
  if (!session || snapshot.status !== 'connected') return;
  if (snapshot.camera) void setCamera(session, false);
  else startCamera(session);
}

export function answerCameraPrompt(start: boolean) {
  update({ cameraPrompt: false });
  if (start && session && snapshot.status === 'connected') void setCamera(session, true);
}

export const screenShareSupported = typeof navigator.mediaDevices?.getDisplayMedia === 'function';

// Without a quality the share stops. Call from a click handler: the browser's picker needs the user's gesture.
export async function setScreenShare(quality: VoicePrefs['screenQuality'] | null) {
  const s = session;
  if (!s || snapshot.status !== 'connected') return;
  if (quality) setPrefs({ screenQuality: quality });
  const options = quality ? screenShareOptions(quality) : null;
  try {
    await s.room.localParticipant.setScreenShareEnabled(quality !== null, options?.capture, options?.publish);
    if (session === s && snapshot.deviceError?.device === 'screen') update({ deviceError: null });
  } catch (err) {
    if (session !== s) return;
    // Closing the browser's picker rejects with NotAllowedError; that is a choice, not a failure.
    if (mediaFailure(err) !== 'denied') {
      console.error('Screen sharing failed', err);
      update({ deviceError: { device: 'screen', reason: mediaFailure(err) } });
    }
  }
  refreshMedia(s);
}

function teardown(s: Session) {
  stopClips();
  s.stopGate?.();
  s.e2ee?.stop();
  s.clips?.stop();
  if (s.pingTimer) clearInterval(s.pingTimer);
  s.room
    .disconnect()
    .then(() => s.ctx.close())
    .catch((err: unknown) => console.error('Closing the voice connection failed', err));
}

function end(error: VoiceSnapshot['error']) {
  if (!leavingPage) remember(null);
  const wasConnected = snapshot.status === 'connected' || snapshot.status === 'reconnecting';
  if (session) teardown(session);
  session = null;
  update({
    status: 'idle',
    cameraPrompt: false,
    serverId: null,
    channelId: null,
    callName: null,
    connectedAt: null,
    serverMuted: false,
    serverDeafened: false,
    speaking: nobody,
    ducked: false,
    encrypted: false,
    e2eeCode: null,
    audioBlocked: false,
    camera: false,
    screen: false,
    videos: noVideos,
    deviceError: null,
    error,
  });
  if (wasConnected) playCue('leave');
}

export function leave() {
  joinAttempt++;
  if (snapshot.joining) update({ joining: null });
  if (session) end(null);
}

const briefErrorMs = 5000;

function fail(s: Session, code: VoiceErrorCode, message: string | null = null) {
  if (session !== s || !snapshot.channelId) return;
  const error = { serverId: snapshot.serverId, channelId: snapshot.channelId, code, message };
  end(error);
  if (code === 'declined' || code === 'missed') {
    setTimeout(() => {
      if (snapshot.error === error) dismissError();
    }, briefErrorMs);
  }
}

// Caller side of a DM call that nobody picked up: hang up unless someone is already in the room.
export function endUnansweredCall(channelId: string, code: 'declined' | 'missed') {
  if (session && isIn(snapshot, channelId) && session.room.remoteParticipants.size === 0) fail(session, code);
}

export function dismissError() {
  update({ error: null });
}

function disconnectCode(reason: DisconnectReason | undefined): VoiceErrorCode {
  switch (reason) {
    case lk.DisconnectReason.DUPLICATE_IDENTITY:
      return 'duplicate';
    case lk.DisconnectReason.PARTICIPANT_REMOVED:
      return 'removed';
    case lk.DisconnectReason.ROOM_DELETED:
      return 'channelDeleted';
    default:
      return 'lost';
  }
}

function bindRoom(s: Session) {
  const { room } = s;
  room
    .on(lk.RoomEvent.ConnectionStateChanged, (state) => {
      if (session !== s) return;
      if (state === lk.ConnectionState.Reconnecting || state === lk.ConnectionState.SignalReconnecting) {
        update({ status: 'reconnecting' });
      } else if (state === lk.ConnectionState.Connected && snapshot.status === 'reconnecting') {
        update({ status: 'connected' });
        emitSelf();
      }
    })
    .on(lk.RoomEvent.Disconnected, (reason) => fail(s, disconnectCode(reason)))
    .on(lk.RoomEvent.ActiveSpeakersChanged, (speakers) => {
      if (session !== s) return;
      update({ speaking: new Set(speakers.map((p) => p.identity)) });
      applyDucking(s);
    })
    .on(lk.RoomEvent.AudioPlaybackStatusChanged, () => {
      if (session === s) update({ audioBlocked: !room.canPlaybackAudio });
    })
    .on(lk.RoomEvent.ParticipantConnected, (participant) => {
      applyVolume(participant);
      if (session === s) playCue('peerJoin');
    })
    .on(lk.RoomEvent.ParticipantDisconnected, () => {
      if (session === s) playCue('peerLeave');
    })
    .on(lk.RoomEvent.LocalTrackPublished, (publication) => {
      if (publication.source === lk.Track.Source.ScreenShare && session === s) playCue('shareStart');
    })
    .on(lk.RoomEvent.TrackPublished, (publication) => {
      if (publication.source === lk.Track.Source.ScreenShare && session === s) playCue('shareStart');
    })
    .on(lk.RoomEvent.TrackUnpublished, (publication) => {
      if (publication.source === lk.Track.Source.ScreenShare && session === s) playCue('shareStop');
    })
    .on(lk.RoomEvent.TrackSubscribed, (track, publication) => {
      if (track.kind === lk.Track.Kind.Video) applyVideoQuality(s);
      if (track.kind !== lk.Track.Kind.Audio) return;
      document.body.append(track.attach());
      if (snapshot.deafened) publication.setEnabled(false);
      refreshClipAudio(s);
    })
    .on(lk.RoomEvent.TrackUnsubscribed, (track) => {
      if (track.kind === lk.Track.Kind.Audio) for (const element of track.detach()) element.remove();
      refreshClipAudio(s);
    })
    // A server mute unpublishes the microphone; it is published again once LiveKit allows it.
    .on(lk.RoomEvent.LocalTrackUnpublished, (publication) => {
      if (publication.source === lk.Track.Source.ScreenShare && session === s) playCue('shareStop');
      if (publication.source !== lk.Track.Source.Microphone || session !== s) return;
      s.stopGate?.();
      s.stopGate = null;
      s.mic = null;
      refreshClipAudio(s);
    })
    .on(lk.RoomEvent.ParticipantPermissionsChanged, (_previous, participant) => {
      if (participant === room.localParticipant && session === s && !s.mic && snapshot.status === 'connected') {
        void enableMic(s);
      }
    });
  const refresh = () => refreshMedia(s);
  for (const event of [
    lk.RoomEvent.TrackSubscribed,
    lk.RoomEvent.TrackUnsubscribed,
    lk.RoomEvent.TrackMuted,
    lk.RoomEvent.TrackUnmuted,
    lk.RoomEvent.LocalTrackPublished,
    lk.RoomEvent.LocalTrackUnpublished,
    lk.RoomEvent.ParticipantDisconnected,
  ] as const) {
    room.on(event, refresh);
  }
}

function livekitUrl() {
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/livekit`;
}

function closeContext(ctx: AudioContext) {
  ctx.close().catch((err: unknown) => console.error('Closing the voice audio context failed', err));
}

interface JoinOptions {
  // DM calls: the label shown while connected, and whether to ring the others once connected.
  callName?: string;
  ring?: boolean;
  video?: boolean;
}

// Call from a click handler: the AudioContext is created synchronously so the autoplay policy lets it run.
// The token comes first, so a full or forbidden channel leaves the current connection alone.
export async function join(serverId: string | null, channelId: string, options: JoinOptions = {}) {
  if (isIn(snapshot, channelId) || snapshot.joining === channelId) return;
  const userId = myId();
  if (!userId) return;
  const attempt = ++joinAttempt;
  const ctx = voiceAudioContext();
  update({ joining: channelId, error: null });
  let token: string;
  let encrypted: boolean;
  let e2eeModule: typeof import('./e2ee');
  try {
    [lk, e2eeModule] = await Promise.all([import('livekit-client'), import('./e2ee')]);
    ({ token, e2ee: encrypted } = await api<VoiceTokenResponse>(`/api/voice/${channelId}/token`, {
      method: 'POST',
      body: { e2ee: e2eeModule.e2eeSupported },
    }));
  } catch (err) {
    closeContext(ctx);
    if (attempt !== joinAttempt) return;
    console.error('Preparing the voice connection failed', err);
    remember(null);
    update({
      joining: null,
      error: { serverId, channelId, code: 'connectFailed', message: err instanceof ApiError ? err.message : null },
    });
    return;
  }
  if (attempt !== joinAttempt) return closeContext(ctx);
  if (encrypted && !e2eeModule.e2eeSupported) {
    closeContext(ctx);
    update({ joining: null, error: { serverId, channelId, code: 'e2eeUnsupported', message: null } });
    return;
  }
  leave();

  const prefs = getPrefs();
  const e2ee = encrypted
    ? e2eeModule.createRoomEncryption(channelId, userId, ({ code }) => {
        if (session?.e2ee === e2ee) update({ e2eeCode: code });
      })
    : null;
  const room = new lk.Room({
    ...(e2ee && { e2ee: e2ee.options }),
    webAudioMix: { audioContext: ctx },
    audioCaptureDefaults: captureOptions(prefs),
    videoCaptureDefaults: cameraOptions(cameraPrefs(prefs)),
    audioOutput: prefs.outputDeviceId ? { deviceId: prefs.outputDeviceId } : undefined,
    adaptiveStream: true,
    dynacast: true,
  });
  const s: Session = {
    room,
    ctx,
    mic: null,
    processor: null,
    stopGate: null,
    vadOpen: false,
    pttHeld: false,
    micOp: Promise.resolve(),
    pings: [],
    pingTimer: null,
    e2ee,
    clips: null,
  };
  session = s;
  update({
    status: 'connecting',
    serverId,
    channelId,
    callName: options.callName ?? null,
    joining: null,
    encrypted: e2ee !== null,
    muted: prefs.muted || prefs.deafened,
    deafened: prefs.deafened,
    speaking: nobody,
    audioBlocked: false,
    deviceError: null,
  });
  bindRoom(s);

  try {
    // Before connecting, so no frame ever leaves unencrypted: without the room key LiveKit drops them.
    if (e2ee) await room.setE2EEEnabled(true);
    await room.connect(livekitUrl(), token);
  } catch (err) {
    if (session !== s) return;
    console.error('Connecting to LiveKit failed', err);
    fail(s, 'connectFailed');
    return;
  }
  if (session !== s) return;
  for (const participant of room.remoteParticipants.values()) applyVolume(participant);
  update({ status: 'connected', connectedAt: Date.now(), audioBlocked: !room.canPlaybackAudio });
  s.pingTimer = setInterval(() => samplePing(s), pingEveryMs);
  e2ee?.start(room).catch((err: unknown) => console.error('Starting end-to-end encryption failed', err));
  syncClips(s);
  playCue('join');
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
  await enableMic(s);
  if (options.video && session === s) startCamera(s);
}

export interface PingSample {
  at: number;
  ms: number;
}

export interface ConnectionInfo {
  pings: PingSample[];
  quality: `${ConnectionQuality}`;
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
    room.localParticipant.getTrackPublication(lk.Track.Source.Microphone)?.track ??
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

export function setCallName(channelId: string, callName: string) {
  if (snapshot.channelId === channelId && snapshot.serverId === null && snapshot.callName !== callName) update({ callName });
}

export function startAudio() {
  session?.room.startAudio().catch((err: unknown) => console.error('Starting voice playback failed', err));
}

function applyDeafen(s: Session) {
  for (const participant of s.room.remoteParticipants.values()) {
    for (const publication of participant.audioTrackPublications.values()) {
      if (publication.isSubscribed) publication.setEnabled(!snapshot.deafened);
    }
  }
}

function micChanged() {
  if (session) {
    if (!snapshot.muted && !session.mic && snapshot.status === 'connected') void enableMic(session);
    else syncMic(session);
  }
  emitSelf();
}

// The snapshot's `muted` also covers a failed microphone; the stored one is only the user's choice.
export function toggleMute() {
  if (snapshot.deafened) {
    update({ deafened: false, muted: false });
    setPrefs({ deafened: false, muted: false });
    if (session) applyDeafen(session);
    playCue('undeafen');
  } else {
    update({ muted: !snapshot.muted });
    setPrefs({ muted: snapshot.muted });
    playCue(snapshot.muted ? 'mute' : 'unmute');
  }
  micChanged();
}

export function toggleDeafen() {
  if (snapshot.deafened) {
    update({ deafened: false, muted: getPrefs().muted });
    setPrefs({ deafened: false });
  } else {
    update({ deafened: true, muted: true });
    setPrefs({ deafened: true });
  }
  playCue(snapshot.deafened ? 'deafen' : 'undeafen');
  if (session) applyDeafen(session);
  micChanged();
}

// While I speak, others and streams get quieter; while someone else speaks, streams do.
function duckFactors(s: Session) {
  const { duckAmount, duckWhenISpeak, duckWhenOthersSpeak } = getPrefs();
  const me = s.room.localParticipant.identity;
  const iSpeak = snapshot.speaking.has(me);
  const othersSpeak = [...snapshot.speaking].some((id) => id !== me);
  const voices = duckWhenISpeak && iSpeak ? 1 - duckAmount : 1;
  const streams = (duckWhenISpeak && iSpeak) || (duckWhenOthersSpeak && othersSpeak) ? 1 - duckAmount : 1;
  return { voices, streams };
}

function applyVolume(participant: RemoteParticipant) {
  const { outputVolume } = getPrefs();
  const duck = session ? duckFactors(session) : { voices: 1, streams: 1 };
  participant.setVolume(isLocallyMuted(participant.identity) ? 0 : storedVolume(participant.identity) * outputVolume * duck.voices);
  participant.setVolume(storedVolume(participant.identity, true) * outputVolume * duck.streams, lk.Track.Source.ScreenShareAudio);
}

function applyDucking(s: Session) {
  const { streams } = duckFactors(s);
  if (streams < 1 !== snapshot.ducked) update({ ducked: streams < 1 });
  if (getPrefs().duckAmount === 0) return;
  for (const participant of s.room.remoteParticipants.values()) applyVolume(participant);
}

// The ducking factor for other audio the page plays (watch together), 1 when nothing is ducked.
export function streamDuckFactor() {
  return session && snapshot.ducked ? duckFactors(session).streams : 1;
}

// Clips: the room's audio (people who allow it, and ourselves) plus the watched stream's video.
let watchedFeed: string | null = null;

function allowsClips(userId: string) {
  const { serverId, channelId } = snapshot;
  if (!channelId) return false;
  const participants = serverId
    ? queryClient.getQueryData<VoiceChannelState[]>(voiceKey(serverId))?.find((c) => c.channelId === channelId)?.participants
    : queryClient.getQueryData<CallStateResponse>(callKey(channelId))?.participants;
  return participants?.find((p) => p.user.id === userId)?.allowClips ?? false;
}

function audioTracksOf(participant: Participant) {
  return [...participant.audioTrackPublications.values()].flatMap((p) => (p.track ? [p.track.mediaStreamTrack] : []));
}

function refreshClipAudio(s: Session) {
  if (!s.clips || session !== s) return;
  const remote = [...s.room.remoteParticipants.values()].filter((p) => allowsClips(p.identity));
  s.clips.setAudio([...audioTracksOf(s.room.localParticipant), ...remote.flatMap(audioTracksOf)]);
  const feed = snapshot.videos.find((v) => v.key === watchedFeed);
  s.clips.setVideo(feed && feedClippable(feed) ? feed.track.mediaStreamTrack : null);
}

function syncClips(s: Session) {
  const wanted = getPrefs().clipsEnabled && snapshot.status === 'connected';
  if (wanted && !s.clips) {
    s.clips = createClipBuffer(s.ctx);
    refreshClipAudio(s);
  } else if (!wanted && s.clips) {
    s.clips.stop();
    s.clips = null;
  }
}

// The focused stream tile tells which video a clip should carry; null for the whole room.
export function setWatchedFeed(key: string | null) {
  watchedFeed = key;
  if (!session) return;
  refreshClipAudio(session);
  applyVideoQuality(session);
}

onLowDataChange(() => {
  const s = session;
  if (!s) return;
  applyVideoQuality(s);
  if (s.room.localParticipant.isCameraEnabled && getPrefs().cameraQuality !== 'h360') {
    void setCamera(s, false).then(() => {
      if (session === s) return setCamera(s, true);
    });
  }
});

// A clip may show this feed: the person allows it (always for our own).
const feedClippable = (feed: VideoFeed) => feed.local || allowsClips(feed.userId);

export async function saveClip(): Promise<Clip | null> {
  return session?.clips ? session.clips.save() : null;
}

export function setUserVolume(userId: string, volume: number, screen = false) {
  storeVolume(userId, volume, screen);
  const participant = session?.room.remoteParticipants.get(userId);
  if (participant) applyVolume(participant);
}

export function setLocalMute(userId: string, muted: boolean) {
  storeLocalMute(userId, muted);
  const participant = session?.room.remoteParticipants.get(userId);
  if (participant) applyVolume(participant);
}

// Whether this person is in the room we are connected to, so their volume can be set.
export const inRoomWith = (userId: string) => !!session?.room.remoteParticipants.has(userId);

onPrefsChange((next, prev) => {
  const s = session;
  if (!s) return;
  if (next.outputDeviceId !== prev.outputDeviceId) {
    s.room
      .switchActiveDevice('audiooutput', next.outputDeviceId || 'default')
      .catch((err: unknown) => console.error('Switching the speaker failed', err));
  }
  if (
    next.outputVolume !== prev.outputVolume ||
    next.duckAmount !== prev.duckAmount ||
    next.duckWhenISpeak !== prev.duckWhenISpeak ||
    next.duckWhenOthersSpeak !== prev.duckWhenOthersSpeak
  ) {
    applyDucking(s);
    for (const participant of s.room.remoteParticipants.values()) applyVolume(participant);
  }
  if (next.clipsEnabled !== prev.clipsEnabled) syncClips(s);
  if (s.mic && !sameCapture(next, prev)) {
    const mic = s.mic;
    s.micOp = s.micOp
      .then(async () => {
        await mic.restartTrack(captureOptions(next));
        if (session !== s) return;
        await applyProcessing(s, mic, next);
        await startGate(s);
      })
      .catch((err: unknown) => {
        console.error('Restarting the microphone failed', err);
        if (session === s) update({ deviceError: { device: 'mic', reason: mediaFailure(err) } });
      });
  } else if (s.mic && (next.inputGain !== prev.inputGain || next.voiceEffect !== prev.voiceEffect)) {
    const mic = s.mic;
    s.micOp = s.micOp
      .then(() => applyProcessing(s, mic, next))
      .catch((err: unknown) => console.error('Changing the microphone processing failed', err));
  }
  const camera = s.room.localParticipant.getTrackPublication(lk.Track.Source.Camera)?.videoTrack as LocalVideoTrack | undefined;
  if (camera && next.cameraBackground !== prev.cameraBackground) {
    applyBackground(camera, next.cameraBackground).catch((err: unknown) => console.error('Switching the camera background failed', err));
  }
  // Simulcast layers are fixed when a track is published, so a new quality needs a new publication.
  if (camera && next.cameraQuality !== prev.cameraQuality) {
    void setCamera(s, false).then(() => {
      if (session === s) return setCamera(s, true);
    });
  } else if (camera && next.videoDeviceId !== prev.videoDeviceId) {
    camera.restartTrack(cameraOptions(cameraPrefs(next))).catch((err: unknown) => {
      console.error('Restarting the camera failed', err);
      if (session === s) update({ deviceError: { device: 'camera', reason: mediaFailure(err) } });
    });
  }
  syncMic(s);
});

function typingInto(target: EventTarget | null) {
  return target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select') !== null);
}

function setPtt(held: boolean) {
  if (!session || session.pttHeld === held) return;
  session.pttHeld = held;
  syncMic(session);
}

window.addEventListener('keydown', (e) => {
  const prefs = getPrefs();
  if (prefs.mode === 'ptt' && e.code === prefs.pttKey.code && !e.repeat && !typingInto(e.target)) setPtt(true);
});
window.addEventListener('keyup', (e) => {
  if (e.code === getPrefs().pttKey.code) setPtt(false);
});

// The desktop app hears the key in other apps too; while focused the listeners above handle it.
if (desktop) {
  const syncKey = () => {
    const prefs = getPrefs();
    void desktop?.setPushToTalkKey(prefs.mode === 'ptt' ? prefs.pttKey.code : null);
  };
  syncKey();
  onPrefsChange(syncKey);
  desktop.onPushToTalk((pressed) => {
    if (!document.hasFocus()) setPtt(pressed);
  });
} else {
  window.addEventListener('blur', () => setPtt(false));
}

socket.on('voice:state', ({ serverId, ...state }) => {
  const { channelId, participants } = state;
  if (serverId === null) {
    queryClient.setQueryData<CallStateResponse>(callKey(channelId), (call) => call && { ...call, participants });
  } else {
    queryClient.setQueryData<VoiceChannelState[]>(
      voiceKey(serverId),
      (channels) => channels && [...channels.filter((c) => c.channelId !== channelId), state],
    );
  }
  // The API ignores voice:self until LiveKit reports the join, so re-send when the relayed state lags behind.
  if (isIn(snapshot, channelId)) {
    if (session) refreshClipAudio(session);
    const self = participants.find((p) => p.user.id === myId());
    if (self && (self.muted !== snapshot.muted || self.deafened !== snapshot.deafened)) emitSelf();
    if (self && (self.serverMuted !== snapshot.serverMuted || self.serverDeafened !== snapshot.serverDeafened)) {
      update({ serverMuted: self.serverMuted, serverDeafened: self.serverDeafened });
    }
  }
});

const noticeMs = 5000;

socket.on('voice:move', ({ serverId, channelId }) => {
  const from = snapshot.channelId;
  if (!from || from === channelId) return;
  update({ moved: { from, serverId, channelId }, notice: 'moved' });
  void join(serverId, channelId);
  setTimeout(() => {
    if (snapshot.notice === 'moved') update({ notice: null, moved: null });
  }, noticeMs);
});

export function followedMove() {
  update({ moved: null });
}

socket.on('connect', emitSelf);
onReconnect(() => void queryClient.invalidateQueries({ predicate: ({ queryKey }) => ['voice', 'call'].includes(String(queryKey[0])) }));

socket.on('server:deleted', ({ serverId }) => {
  if (snapshot.serverId === serverId) leave();
});
socket.on('server:left', ({ serverId }) => {
  if (snapshot.serverId === serverId) leave();
});
socket.on('member:left', ({ serverId, userId }) => {
  if (snapshot.serverId === serverId && userId === myId()) leave();
});
socket.on('server:layout', ({ serverId, channels }) => {
  const { channelId } = snapshot;
  if (session && snapshot.serverId === serverId && !channels.some((c) => c.id === channelId && hasVoiceRoom(c.type))) {
    fail(session, 'channelDeleted');
  }
});

queryClient.getQueryCache().subscribe((event) => {
  if (event.type === 'updated' && event.query.queryKey[0] === meKey[0] && event.query.state.data === null) leave();
});
