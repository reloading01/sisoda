import { requireOptionalNativeModule, type EventSubscription } from 'expo';

export interface CallNotice {
  title: string;
  text: string;
  hangUp: string;
  // Name of the notification channel in Android's settings.
  channelName: string;
  camera: boolean;
  // Set while the screen is shared: the label of the notification's stop button.
  stopShare?: string;
  // Labels of the mute and deafen buttons, saying what a tap does now.
  mute: string;
  deafen: string;
}

interface CallServiceModule {
  start(notice: CallNotice): void;
  stop(): void;
  // Shut, the voice gate sends silence while capture and its level meter keep running.
  setMicGate(open: boolean): void;
  // Sis Perdesi (DeepFilterNet3) on the sent audio; only while in a room.
  setDenoise(on: boolean): void;
  // True when every Bluetooth call device connected is a wearable such as a smartwatch.
  bluetoothIsWearable(): boolean;
  // onDenoiseOverload: the phone could not keep up with DeepFilterNet3, which has turned itself off.
  addListener(event: 'onHangUp' | 'onStopShare' | 'onToggleMute' | 'onToggleDeafen' | 'onDenoiseOverload', listener: () => void): EventSubscription;
}

// Android only: null on iOS.
export default requireOptionalNativeModule<CallServiceModule>('SisodaCallService');
