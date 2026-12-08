import type { NotificationSetting, PushKeyResponse } from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { api, queryClient } from './api';
import { currentLanguage } from './i18n';
import { streamerMode } from './streamer';

const storageKey = 'sisoda-notifications';
const listeners = new Set<() => void>();

export function notificationsSupported() {
  return 'Notification' in window;
}

const soundKey = 'sisoda-message-sound';

// On unless turned off; plays for the same DMs and mentions that notifications are for.
export function messageSoundEnabled() {
  return localStorage.getItem(soundKey) !== 'off';
}

export function setMessageSoundEnabled(on: boolean) {
  localStorage.setItem(soundKey, on ? 'on' : 'off');
  changed();
}

export function useMessageSound() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    messageSoundEnabled,
  );
}

export function notificationsEnabled() {
  return notificationsSupported() && localStorage.getItem(storageKey) === 'on' && Notification.permission === 'granted';
}

function changed() {
  for (const listener of listeners) listener();
}

// Snapshot: 'unsupported' | 'denied' | 'on' | 'off'.
function snapshot() {
  if (!notificationsSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  return notificationsEnabled() ? 'on' : 'off';
}

export function useNotificationSetting() {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, snapshot);
}

export async function setNotificationsEnabled(enabled: boolean) {
  localStorage.setItem(storageKey, enabled ? 'on' : 'off');
  if (enabled && Notification.permission === 'default') await Notification.requestPermission();
  changed();
}

// silent: the caller plays Sisoda's own sound instead of the system's.
export function showNotification(title: string, body: string, tag: string, onClick: () => void, silent = false) {
  if (streamerMode().active && streamerMode().muteNotifications) return;
  const notification = new Notification(title, { body, tag, icon: '/favicon.png', silent });
  notification.onclick = () => {
    window.focus();
    onClick();
    notification.close();
  };
}

const notificationSettingsKey = ['notification-settings'];

export function useNotificationSettings() {
  return useQuery({
    queryKey: notificationSettingsKey,
    queryFn: async () => (await api<{ settings: NotificationSetting[] }>('/api/notification-settings')).settings,
    staleTime: Infinity,
  });
}

export function upsertNotificationSetting(setting: NotificationSetting) {
  queryClient.setQueryData<NotificationSetting[]>(notificationSettingsKey, (settings) =>
    settings && [...settings.filter((s) => s.scopeId !== setting.scopeId), setting],
  );
}

export function currentNotificationSettings() {
  return queryClient.getQueryData<NotificationSetting[]>(notificationSettingsKey);
}

// Web Push reaches this device while no Sisoda tab is open. The browser subscription outlives a
// logout, so it is only renewed for the account that turned it on here.
const pushOwnerKey = 'sisoda-push-user';

type PushState = 'unsupported' | 'install' | 'denied' | 'on' | 'off';

// iOS offers push only to a site added to the home screen and opened from there.
const needsHomeScreen = () =>
  (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) &&
  !window.matchMedia('(display-mode: standalone)').matches;

async function pushRegistration() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !notificationsSupported()) return null;
  return (await navigator.serviceWorker.getRegistration()) ?? null;
}

export function usePushKey() {
  return useQuery({
    queryKey: ['push-key'],
    queryFn: async () => (await api<PushKeyResponse>('/api/push/key')).publicKey,
    staleTime: Infinity,
  });
}

const pushStateKey = ['push-state'];

export function usePushState(meId: string) {
  return useQuery({
    queryKey: [...pushStateKey, meId],
    queryFn: async (): Promise<PushState> => {
      const registration = await pushRegistration();
      if (!registration) return needsHomeScreen() ? 'install' : 'unsupported';
      if (Notification.permission === 'denied') return 'denied';
      const subscription = await registration.pushManager.getSubscription();
      return subscription && localStorage.getItem(pushOwnerKey) === meId ? 'on' : 'off';
    },
  });
}

const saveSubscription = (subscription: PushSubscription) =>
  api('/api/push/subscriptions', { method: 'POST', body: { ...subscription.toJSON(), language: currentLanguage() } });

function keyBytes(base64url: string) {
  const base64 = base64url.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=')), (c) => c.charCodeAt(0));
}

// Call from a click: browsers only ask for permission in response to one.
export async function enablePush(meId: string, publicKey: string) {
  try {
    if ((await Notification.requestPermission()) !== 'granted') return;
    const registration = await pushRegistration();
    if (!registration) return;
    // A subscription made with an older server key can't be reused.
    await (await registration.pushManager.getSubscription())?.unsubscribe();
    const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
    try {
      await saveSubscription(subscription);
    } catch (err) {
      await subscription.unsubscribe();
      throw err;
    }
    localStorage.setItem(pushOwnerKey, meId);
  } finally {
    await queryClient.invalidateQueries({ queryKey: pushStateKey });
  }
}

export async function disablePush() {
  try {
    const subscription = await (await pushRegistration())?.pushManager.getSubscription();
    if (subscription) {
      await api('/api/push/subscriptions', { method: 'DELETE', body: { endpoint: subscription.endpoint } });
      await subscription.unsubscribe();
    }
    localStorage.removeItem(pushOwnerKey);
  } finally {
    await queryClient.invalidateQueries({ queryKey: pushStateKey });
  }
}

// The server drops subscriptions with their session and when a push service rejects them;
// sending it again on start and on a language change keeps it current.
export async function renewPush(meId: string) {
  if (localStorage.getItem(pushOwnerKey) !== meId || !notificationsSupported() || Notification.permission !== 'granted') return;
  const subscription = await (await pushRegistration())?.pushManager.getSubscription();
  if (subscription) await saveSubscription(subscription);
}
