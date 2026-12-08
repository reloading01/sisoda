import { createAudioPlayer, type AudioPlayer } from 'expo-audio';
import { Image, Platform } from 'react-native';
import CallSounds from '../../modules/call-sounds';

// The web app's sounds (Google's Material Design product sounds, CC BY 4.0).
const cues = {
  join: require('../../assets/sounds/join.mp3'),
  leave: require('../../assets/sounds/leave.mp3'),
  peerJoin: require('../../assets/sounds/peer-join.mp3'),
  peerLeave: require('../../assets/sounds/peer-leave.mp3'),
  mute: require('../../assets/sounds/mute.mp3'),
  unmute: require('../../assets/sounds/unmute.mp3'),
  deafen: require('../../assets/sounds/deafen.mp3'),
  undeafen: require('../../assets/sounds/undeafen.mp3'),
  shareStart: require('../../assets/sounds/share-start.mp3'),
  shareStop: require('../../assets/sounds/share-stop.mp3'),
  focusWork: require('../../assets/sounds/share-start.mp3'),
  focusBreak: require('../../assets/sounds/share-stop.mp3'),
  ring: require('../../assets/sounds/ring.mp3'),
} as const;

type Cue = keyof typeof cues;

// On iOS any expo-audio playback during a LiveKit call takes over the shared audio session and the call
// goes silent (livekit/client-sdk-react-native#286), so while a room is connected sounds go through
// CallSounds, which plays inside the call's session without touching it.
let callAudioLive = false;
export function setCallAudioLive(live: boolean) {
  callAudioLive = live;
  if (!live) CallSounds?.release().catch((err: unknown) => console.warn('Releasing call sounds failed', err));
}
export const inCallOnIos = () => Platform.OS === 'ios' && callAudioLive && CallSounds !== null;

// Plays a local file:// sound during an iOS call.
export function playInCall(uri: string, level: number) {
  CallSounds?.play(uri, level).catch((err: unknown) => console.warn('Sound during the call failed', err));
}

const volume = 0.6;
const players = new Map<Cue, AudioPlayer>();

function playerOf(cue: Cue) {
  let player = players.get(cue);
  if (!player) {
    // Without this, expo-audio deactivates the iOS audio session when a cue ends and the call goes silent.
    player = createAudioPlayer(cues[cue], { keepAudioSessionActive: true });
    player.volume = volume;
    players.set(cue, player);
  }
  return player;
}

// Loading a sample on the first mute tap would hold that tap up, so a room loads its cues on joining.
export function preloadCues() {
  try {
    for (const cue of ['join', 'leave', 'peerJoin', 'peerLeave', 'mute', 'unmute', 'deafen', 'undeafen', 'shareStart', 'shareStop'] as const) playerOf(cue);
  } catch (err) {
    console.warn('Loading sound cues failed', err);
  }
}

// Each cue is an ExoPlayer with its own thread and buffers; outside a room none is needed.
export function releaseCues() {
  for (const player of players.values()) player.remove();
  players.clear();
}

export function playCue(cue: Cue) {
  if (inCallOnIos()) {
    const asset = Image.resolveAssetSource(cues[cue]);
    if (asset) playInCall(asset.uri, volume);
    return;
  }
  try {
    const player = playerOf(cue);
    if (player.currentTime > 0) void player.seekTo(0).then(() => player.play());
    else player.play();
  } catch (err) {
    console.warn(`Sound cue ${cue} failed`, err);
  }
}

// Loops until the returned function is first called. The player stays loaded for the call that may
// follow; releaseCues frees it.
export function playRingtone() {
  if (inCallOnIos()) return () => {};
  const player = playerOf('ring');
  player.loop = true;
  let stopped = false;
  void player.seekTo(0).then(() => {
    if (!stopped) player.play();
  });
  return () => {
    if (stopped) return;
    stopped = true;
    player.loop = false;
    player.pause();
  };
}
