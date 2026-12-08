import { requireOptionalNativeModule, type EventSubscription } from 'expo';
import type { CallEndReason } from '@sisoda/shared';

// What a tapped notification asks for: the app path to open, and the DM whose call was answered.
export interface NotificationOpen {
  url: string;
  acceptCall: string | null;
}

interface PushModule {
  takeInitialOpen(): NotificationOpen | null;
  // Creates or renames the notification channels; returns them for the settings screen.
  ensureChannels(language: string): { id: string; name: string }[];
  // null: the whole conversation.
  dismissConversation(channelId: string, lastReadMessageId: string | null): void;
  clearConversations(): void;
  removeMessage(channelId: string, messageId: string): void;
  // null: the app took the call over (its own screen, answered or declined), so nothing is missed.
  endCall(channelId: string, reason: CallEndReason | null): void;
  canUseFullScreenIntent(): boolean;
  openFullScreenIntentSettings(): void;
  addListener(event: 'onOpen', listener: (open: NotificationOpen) => void): EventSubscription;
}

// Android only: null on iOS.
export default requireOptionalNativeModule<PushModule>('SisodaPush');
