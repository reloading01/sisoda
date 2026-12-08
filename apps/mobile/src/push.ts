import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import * as Notifications from 'expo-notifications';
import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import SisodaPush, { type NotificationOpen } from '../modules/push-notifications';
import { api, ApiError, queryClient } from './api';
import i18next, { currentLanguage } from './i18n';
import { Alert, toast } from './dialog';
import { locationFromPath, openLocation } from './navigation';
import { dmsKey } from './social';

// iOS goes through APNs; Android needs the FCM module and an app built with google-services.json (see README.md).
export const pushEnabled = Platform.OS === 'ios' || (SisodaPush !== null && Constants.expoConfig?.extra?.pushEnabled === true);

const tokenKey = 'sisoda-push-token';
const callScreenAskedKey = 'sisoda-call-screen-asked';

// Conversations and calls are drawn natively from FCM data (modules/push-notifications); this handler
// covers what expo-notifications shows. While the app is open the socket already shows everything, so
// nothing pops up on top of it. A downloaded app update still goes to the list, to wait there.
Notifications.setNotificationHandler({
  handleNotification: async ({ request }) => ({
    shouldShowBanner: false,
    shouldShowList: request.content.data?.kind === 'update',
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
});


async function register(token: string) {
  try {
    await api<void>('/api/push/devices', { method: 'PUT', body: { platform: Platform.OS === 'ios' ? 'ios' : 'android', token, language: currentLanguage() } });
    await AsyncStorage.setItem(tokenKey, token);
  } catch (err) {
    // 404: the server has no FCM key; push stays off without bothering the user.
    if (err instanceof ApiError && err.status === 404) console.warn('Push is turned off on this server');
    else console.error('Registering for push failed', err);
  }
}

// Called while the session is still valid, so the server stops pushing to this phone.
export async function unregisterPush() {
  SisodaPush?.clearConversations();
  const token = await AsyncStorage.getItem(tokenKey);
  if (!token) return;
  await AsyncStorage.removeItem(tokenKey);
  try {
    await api<void>('/api/push/devices', { method: 'DELETE', body: { token } });
  } catch (err) {
    console.error('Removing the push device failed', err);
  }
}

function openUrl(url: string) {
  // Highlights digests and failed scheduled messages open the inbox on that tab.
  const tab = /^\/app\?inbox=(\w+)$/.exec(url)?.[1];
  if (tab) return router.push({ pathname: '/inbox', params: { tab } });
  const location = locationFromPath(url);
  if (!location) return;
  // A DM that started while the app was away may be missing from the cached list, which closes it as gone.
  if (location.serverId === null) {
    void queryClient
      .refetchQueries({ queryKey: dmsKey })
      .catch((err: unknown) => console.error('Refreshing DMs failed', err))
      .finally(() => openLocation(location));
  } else openLocation(location);
}

function openFromNotification(response: Notifications.NotificationResponse | null) {
  if (!response) return;
  const { content, trigger } = response.notification.request;
  // FCM data messages carry their fields in the remote message; local notifications in content.data.
  const remote = trigger && 'remoteMessage' in trigger ? trigger.remoteMessage?.data : undefined;
  const url = remote?.url ?? content.data?.url;
  if (typeof url === 'string') openUrl(url);
}

// Android silences a microphone opened before the app is in front, so an answered call waits for it.
const whenActive = () =>
  new Promise<void>((resolve) => {
    if (AppState.currentState === 'active') return resolve();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      subscription.remove();
      resolve();
    });
  });

async function openNative(open: NotificationOpen) {
  if (open.acceptCall) {
    try {
      await whenActive();
      // Loaded on use: voice/calls imports the socket, which imports this file.
      const { acceptRinging } = await import('./voice/calls');
      if (await acceptRinging(open.acceptCall)) return void router.push('/voice');
    } catch (err) {
      console.error('Answering the call failed', err);
    }
  }
  openUrl(open.url);
}

// Taps on notifications open their conversation (or answered call), also when the tap started the app.
export function useNotificationTaps() {
  useEffect(() => {
    openFromNotification(Notifications.getLastNotificationResponse());
    const initial = SisodaPush?.takeInitialOpen();
    if (initial) void openNative(initial);
    const responses = Notifications.addNotificationResponseReceivedListener(openFromNotification);
    const opens = SisodaPush?.addListener('onOpen', (open) => void openNative(open));
    return () => {
      responses.remove();
      opens?.remove();
    };
  }, []);
}

// Asks for permission once signed in, then keeps the server's copy of this phone's FCM or APNs token current.
export function usePushRegistration(userId: string) {
  useEffect(() => {
    const push = SisodaPush;
    if (!pushEnabled) return;
    let cancelled = false;
    const tokenSubscription = Notifications.addPushTokenListener(({ data }) => void register(String(data)));
    const onLanguage = () => {
      push?.ensureChannels(currentLanguage());
      void AsyncStorage.getItem(tokenKey).then((token) => {
        if (token) void register(token);
      });
    };
    i18next.on('languageChanged', onLanguage);
    (async () => {
      push?.ensureChannels(currentLanguage());
      const { granted } = await Notifications.requestPermissionsAsync();
      if (!granted || cancelled) return;
      const { data } = await Notifications.getDevicePushTokenAsync();
      if (cancelled) return;
      await register(String(data));
      // After registering, so a failure here never costs the phone its notifications.
      // Where the iOS notification extension finds the sender's avatar (apps/api/src/apns.ts sends these).
      if (Platform.OS === 'ios') {
        // Loaded on use: the package's native module exists only on iOS and its import throws elsewhere.
        const extension: typeof import('@pierrecapo/expo-notification-service-extension') = require('@pierrecapo/expo-notification-service-extension');
        extension.configureNotificationExtension({
          senderIdKey: 'sender.id',
          avatarUrlKey: 'sender.avatar',
          conversationIdKey: 'group.id',
          groupNameKey: 'group.name',
          groupAvatarUrlKey: 'group.avatar',
        });
      }
      await askForCallScreen();
    })().catch((err: unknown) => console.error('Setting up push failed', err));
    return () => {
      cancelled = true;
      tokenSubscription.remove();
      i18next.off('languageChanged', onLanguage);
    };
  }, [userId]);
}

// Android 14+ grants full-screen calls only from a settings page, so ask once and take the user there.
async function askForCallScreen() {
  if (!SisodaPush || SisodaPush.canUseFullScreenIntent() || (await AsyncStorage.getItem(callScreenAskedKey))) return;
  await AsyncStorage.setItem(callScreenAskedKey, '1');
  Alert.alert(i18next.t('userSettings.notifications.callScreenAsk'), i18next.t('userSettings.notifications.callScreenAskBody'), [
    { text: i18next.t('userSettings.notifications.notNow'), style: 'cancel' },
    { text: i18next.t('userSettings.notifications.openSettings'), onPress: () => SisodaPush?.openFullScreenIntentSettings() },
  ]);
}

// Reminders, failed scheduled messages and friends coming online arrive over the socket: a toast
// while the app is on screen, a system notification while it's in the background (FCM covers it once
// the socket is gone).
export function notifyLocally(title: string, body: string, url: string) {
  if (AppState.currentState === 'active') {
    toast(body ? `${title}: ${body}` : title, true);
    return;
  }
  Notifications.scheduleNotificationAsync({
    content: { title, body, data: { url } },
    trigger: Platform.OS === 'android' ? { channelId: 'messages_v2' } : null,
  }).catch((err: unknown) => console.error('Showing a notification failed', err));
}
