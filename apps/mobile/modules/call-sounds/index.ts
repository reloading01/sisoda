import { requireOptionalNativeModule, type EventSubscription } from 'expo';

interface CallSoundsModule {
  // `uri` must be a file:// URL.
  play(uri: string, volume: number): Promise<void>;
  release(): Promise<void>;
  // Shut, the voice gate sends silence while capture and its level meter keep running.
  setMicGate(open: boolean): void;
  // Sis Perdesi (DeepFilterNet3) on the sent audio; only while in a room.
  setDenoise(on: boolean): void;
  // The phone could not keep up with DeepFilterNet3, which has turned itself off.
  addListener(event: 'onDenoiseOverload', listener: () => void): EventSubscription;
}

// iOS only: null on Android, where expo-audio leaves the call alone.
export default requireOptionalNativeModule<CallSoundsModule>('SisodaCallSounds');
