import { e2eeAad, e2eeCode, E2EE_INFO, type E2eeKeyMessage } from '@sisoda/shared';
import { ExternalE2EEKeyProvider, isE2EESupported, RoomEvent, type Room } from 'livekit-client';
import E2eeWorker from 'livekit-client/e2ee-worker?worker';
import { socket } from '../socket';

export const e2eeSupported = isE2EESupported() && typeof crypto.subtle !== 'undefined';

interface RoomKey {
  secret: Uint8Array<ArrayBuffer>;
  createdAt: number;
  keyId: string;
}

interface E2eeState {
  // Ten digits everyone with the same room key sees; null until this connection has the key.
  code: string | null;
}

const encode = (text: string) => new TextEncoder().encode(text);
const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));
const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const older = (a: RoomKey, b: Pick<RoomKey, 'createdAt' | 'keyId'>) => a.createdAt < b.createdAt || (a.createdAt === b.createdAt && a.keyId < b.keyId);

const helloEveryMs = 2000;
// Without an answer after this many hellos, the participant with the smallest id makes the key.
const roundsBeforeOwnKey = 2;
// Hellos a key holder still sends so a newcomer whose hellos were lost (the API relays only once
// LiveKit reported them) or who made a key of their own ends up on the oldest key.
const announceRounds = 5;

// One per connection. The X25519 pair lives only in this tab; the room key never leaves it unsealed.
export function createRoomEncryption(channelId: string, myId: string, onChange: (state: E2eeState) => void) {
  const keyProvider = new ExternalE2EEKeyProvider();
  const worker = new E2eeWorker();
  let room: Room | null = null;
  let pair: CryptoKeyPair | null = null;
  let publicKey = '';
  let key: RoomKey | null = null;
  let rounds = 0;
  let announce = 0;
  // Public keys of the other connections, from their hellos and keys.
  const peers = new Map<string, string>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;

  async function sealingKey(theirs: string) {
    const peer = await crypto.subtle.importKey('raw', fromBase64(theirs), { name: 'X25519' }, false, []);
    const shared = await crypto.subtle.deriveBits({ name: 'X25519', public: peer }, pair!.privateKey, 256);
    const material = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: encode(channelId), info: encode(E2EE_INFO) },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
  }

  // Replacing a key we already handed out: the people who got it switch to the older one too.
  async function adopt(next: RoomKey) {
    const replaced = key !== null;
    key = next;
    await keyProvider.setKey(toBase64(next.secret));
    if (replaced) for (const [userId, theirs] of peers) await sendKey(userId, theirs);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', next.secret));
    if (!stopped && key === next) onChange({ code: e2eeCode(digest) });
  }

  async function sendKey(to: string, theirPublicKey: string) {
    if (!key) return;
    const iv = randomBytes(12);
    const sealed = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: encode(e2eeAad({ channelId, from: myId, to, createdAt: key.createdAt, keyId: key.keyId })) },
      await sealingKey(theirPublicKey),
      key.secret,
    );
    socket.emit('e2ee:key', {
      channelId,
      to,
      publicKey,
      iv: toBase64(iv),
      sealed: toBase64(new Uint8Array(sealed)),
      createdAt: key.createdAt,
      keyId: key.keyId,
    });
  }

  const onHello = ({ channelId: id, userId, publicKey: theirs }: { channelId: string; userId: string; publicKey: string }) => {
    if (id !== channelId || stopped) return;
    peers.set(userId, theirs);
    sendKey(userId, theirs).catch((err: unknown) => console.error('Sending the room key failed', err));
  };

  const onJoined = () => {
    if (key) announce = announceRounds;
  };

  // A key that fails to open (tampered, or sealed for an older connection) is dropped.
  const onKey = (message: E2eeKeyMessage) => {
    if (message.channelId !== channelId || stopped) return;
    peers.set(message.from, message.publicKey);
    void (async () => {
      const opened = await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: fromBase64(message.iv),
          additionalData: encode(e2eeAad({ ...message, to: myId })),
        },
        await sealingKey(message.publicKey),
        fromBase64(message.sealed),
      );
      const incoming: RoomKey = { secret: new Uint8Array(opened), createdAt: message.createdAt, keyId: message.keyId };
      if (!key || older(incoming, key)) await adopt(incoming);
      // They hold a newer key made at the same time as ours: hand them the one everyone keeps.
      else if (older(key, incoming)) await sendKey(message.from, message.publicKey);
    })().catch((err: unknown) => console.warn('A room key could not be opened', err));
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
      void adopt({ secret: randomBytes(32), createdAt: Date.now(), keyId: hex(randomBytes(8)) });
      if (others.length > 0) announce = announceRounds;
      return;
    }
    socket.emit('e2ee:hello', { channelId, publicKey });
  }

  return {
    options: { keyProvider, worker },
    // After the room connected: the API relays only between participants LiveKit reported.
    async start(connected: Room) {
      room = connected;
      pair = (await crypto.subtle.generateKey({ name: 'X25519' }, false, ['deriveBits'])) as CryptoKeyPair;
      publicKey = toBase64(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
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
      worker.terminate();
    },
  };
}

export type RoomEncryption = ReturnType<typeof createRoomEncryption>;
