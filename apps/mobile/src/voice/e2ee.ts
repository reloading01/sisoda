import { RNE2EEManager, RNKeyProvider } from '@livekit/react-native';
import { gcm } from '@noble/ciphers/aes.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { e2eeAad, e2eeCode, E2EE_INFO, type E2eeKeyMessage } from '@sisoda/shared';
import { getRandomBytes } from 'expo-crypto';
import { RoomEvent, type Room } from 'livekit-client';
import { socket } from '../socket';

// The same exchange as the web app (apps/web/src/voice/e2ee.ts; the protocol is in @sisoda/shared),
// with JS crypto because React Native has no WebCrypto. Randomness comes from the OS through expo-crypto.

interface RoomKey {
  secret: Uint8Array;
  createdAt: number;
  keyId: string;
}

const encode = (text: string) => new TextEncoder().encode(text);
const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const older = (a: RoomKey, b: Pick<RoomKey, 'createdAt' | 'keyId'>) => a.createdAt < b.createdAt || (a.createdAt === b.createdAt && a.keyId < b.keyId);

const helloEveryMs = 2000;
const roundsBeforeOwnKey = 2;
// Hellos a key holder still sends so a newcomer whose hellos were lost (the API relays only once
// LiveKit reported them) or who made a key of their own ends up on the oldest key.
const announceRounds = 5;

export function createRoomEncryption(channelId: string, myId: string, onCode: (code: string) => void) {
  const keyProvider = new RNKeyProvider({});
  const e2eeManager = new RNE2EEManager(keyProvider);
  const secretKey = getRandomBytes(32);
  const publicKey = toBase64(x25519.getPublicKey(secretKey));
  const peers = new Map<string, string>();
  let room: Room | null = null;
  let key: RoomKey | null = null;
  let rounds = 0;
  let announce = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;

  const sealingKey = (theirs: string) =>
    hkdf(sha256, x25519.getSharedSecret(secretKey, fromBase64(theirs)), encode(channelId), encode(E2EE_INFO), 32);

  // The passphrase form keeps the key derivation the same as the web app's ExternalE2EEKeyProvider.
  async function adopt(next: RoomKey) {
    const replaced = key !== null;
    key = next;
    await keyProvider.setSharedKey(toBase64(next.secret));
    if (replaced) for (const [userId, theirs] of peers) sendKey(userId, theirs);
    if (!stopped && key === next) onCode(e2eeCode(sha256(next.secret)));
  }

  function sendKey(to: string, theirPublicKey: string) {
    if (!key) return;
    const iv = getRandomBytes(12);
    const aad = encode(e2eeAad({ channelId, from: myId, to, createdAt: key.createdAt, keyId: key.keyId }));
    const sealed = gcm(sealingKey(theirPublicKey), iv, aad).encrypt(key.secret);
    socket.emit('e2ee:key', { channelId, to, publicKey, iv: toBase64(iv), sealed: toBase64(sealed), createdAt: key.createdAt, keyId: key.keyId });
  }

  const onHello = ({ channelId: id, userId, publicKey: theirs }: { channelId: string; userId: string; publicKey: string }) => {
    if (id !== channelId || stopped) return;
    peers.set(userId, theirs);
    try {
      sendKey(userId, theirs);
    } catch (err) {
      console.error('Sending the room key failed', err);
    }
  };

  const onJoined = () => {
    if (key) announce = announceRounds;
  };

  // A key that fails to open (tampered, or sealed for an older connection) is dropped.
  const onKey = (message: E2eeKeyMessage) => {
    if (message.channelId !== channelId || stopped) return;
    peers.set(message.from, message.publicKey);
    try {
      const aad = encode(e2eeAad({ ...message, to: myId }));
      const secret = gcm(sealingKey(message.publicKey), fromBase64(message.iv), aad).decrypt(fromBase64(message.sealed));
      const incoming: RoomKey = { secret, createdAt: message.createdAt, keyId: message.keyId };
      if (!key || older(incoming, key)) void adopt(incoming);
      else if (older(key, incoming)) sendKey(message.from, message.publicKey);
    } catch (err) {
      console.warn('A room key could not be opened', err);
    }
  };

  function hello() {
    if (stopped || !room) return;
    if (key) {
      if (announce > 0) {
        announce--;
        socket.emit('e2ee:hello', { channelId, publicKey });
      }
      return;
    }
    rounds++;
    const others = [...room.remoteParticipants.keys()];
    if (others.length === 0 || (rounds > roundsBeforeOwnKey && others.every((id) => myId < id))) {
      void adopt({ secret: getRandomBytes(32), createdAt: Date.now(), keyId: hex(getRandomBytes(8)) });
      if (others.length > 0) announce = announceRounds;
      return;
    }
    socket.emit('e2ee:hello', { channelId, publicKey });
  }

  return {
    options: { e2eeManager },
    start(connected: Room) {
      room = connected;
      if (stopped) return;
      socket.on('e2ee:hello', onHello);
      socket.on('e2ee:key', onKey);
      connected.on(RoomEvent.ParticipantConnected, onJoined);
      hello();
      timer = setInterval(hello, helloEveryMs);
    },
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      socket.off('e2ee:hello', onHello);
      socket.off('e2ee:key', onKey);
      room?.off(RoomEvent.ParticipantConnected, onJoined);
    },
  };
}

export type RoomEncryption = ReturnType<typeof createRoomEncryption>;
