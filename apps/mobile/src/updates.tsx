import * as Application from 'expo-application';
import { File, Paths } from 'expo-file-system';
import { startActivityAsync } from 'expo-intent-launcher';
import * as Notifications from 'expo-notifications';
import { getVoice, subscribe } from './voice/connection';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { AppState, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Alert } from './dialog';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { z } from 'zod';
import { Icon, IconButton } from './components/ui';
import { apiUrl, playBuild } from './config';
import i18next from './i18n';
import { sheetStore } from './sheets';
import { font, fonts, makeStyles, radius, space, useColors } from './theme';

// Until the app is on Google Play, releases are published next to the desktop builds.
const manifestUrl = `${apiUrl}/desktop/android.json`;
const checkEvery = 6 * 60 * 60 * 1000;
const FLAG_GRANT_READ_URI_PERMISSION = 1;
const notificationId = 'sisoda-update';
const channelId = 'updates';

// Play builds update through Google Play only; the APK from sisoda.app updates itself.
const selfUpdating = Platform.OS === 'android' && !playBuild;

export const installedVersion = { code: Number(Application.nativeBuildVersion ?? 0), name: Application.nativeApplicationVersion ?? '' };

const manifestSchema = z.object({
  versionCode: z.int().positive(),
  versionName: z.string().trim().min(1).max(50),
  // Only from Sisoda itself; the APK must also carry the installed app's signature or Android refuses it.
  url: z.url({ protocol: /^https$/ }).refine((url) => url.startsWith(`${apiUrl}/`)),
  sha256: z.string().regex(/^[0-9a-f]{64}$/i).transform((hash) => hash.toLowerCase()),
  notes: z.string().max(2000).default(''),
});
type AppUpdate = z.infer<typeof manifestSchema>;

type ReadyUpdate = { update: AppUpdate; file: File };

// A verified download waiting to be installed.
const ready = sheetStore<ReadyUpdate>();
// The version whose in-app banner shows; closing it hides it until the next download finishes.
const banner = sheetStore<number>();
let lastCheck = 0;
let running: Promise<void> | null = null;

// The newer release, or null when this one is current.
async function checkForUpdate(): Promise<AppUpdate | null> {
  const response = await fetch(manifestUrl, { cache: 'no-store' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const update = manifestSchema.parse(await response.json());
  return update.versionCode > installedVersion.code ? update : null;
}

const apkName = (versionCode: number) => `sisoda-${versionCode}.apk`;

// Releases other than `keep`, including ones already installed.
function removeOldApks(keep: number | null) {
  for (const entry of Paths.cache.list()) {
    if (entry instanceof File && /^sisoda-\d+\.apk$/.test(entry.name) && entry.name !== (keep && apkName(keep))) entry.delete();
  }
}

async function download(update: AppUpdate, file: File) {
  await File.downloadFileAsync(update.url, file, { idempotent: true });
  if ((await file.digest('SHA-256')) !== update.sha256) throw new Error('the download does not match the published checksum');
}

// Installing restarts the app, which drops a voice call, so the ready notice waits until the call ends.
async function notifyReady(versionCode: number) {
  if (getVoice().status !== 'idle') {
    const stop = subscribe(() => {
      if (getVoice().status !== 'idle') return;
      stop();
      void notifyReady(versionCode);
    });
    return;
  }
  if (AppState.currentState === 'active') banner.set(versionCode);
  try {
    let { granted } = await Notifications.getPermissionsAsync();
    // Android can only ask while an activity is in front.
    if (!granted && AppState.currentState === 'active') ({ granted } = await Notifications.requestPermissionsAsync());
    if (!granted) return;
    await Notifications.setNotificationChannelAsync(channelId, { name: i18next.t('updates.title'), importance: Notifications.AndroidImportance.LOW });
    await Notifications.scheduleNotificationAsync({
      identifier: notificationId,
      content: { title: i18next.t('updates.notificationTitle'), body: i18next.t('updates.notificationBody'), data: { kind: 'update' } },
      trigger: { channelId },
    });
  } catch (err) {
    console.error('Showing the update notification failed', err);
  }
}

// Checks the manifest and downloads a newer release in the background, once per version: a verified
// APK already in the cache is reused, and a failed or cut-off download starts over on the next check.
async function refresh() {
  lastCheck = Date.now();
  const previous = ready.get();
  let update: AppUpdate | null;
  try {
    update = await checkForUpdate();
  } catch (err) {
    console.warn('Checking for an app update failed', err);
    lastCheck = 0;
    return;
  }
  if (!update) {
    removeOldApks(null);
    Notifications.dismissNotificationAsync(notificationId).catch((err: unknown) => console.error('Clearing the update notification failed', err));
    ready.set(null);
    return;
  }
  if (previous && previous.update.sha256 === update.sha256 && previous.file.exists) return;
  const file = new File(Paths.cache, apkName(update.versionCode));
  try {
    removeOldApks(update.versionCode);
    const cached = file.exists && (await file.digest('SHA-256')) === update.sha256;
    if (!cached) await download(update, file);
    ready.set({ update, file });
    if (!cached) void notifyReady(update.versionCode);
  } catch (err) {
    console.error('Downloading the app update failed', err);
    if (file.exists) file.delete();
    lastCheck = 0;
    ready.set(null);
  }
}

function checkForUpdates() {
  running ??= refresh().finally(() => {
    running = null;
  });
  return running;
}

const openSettings = () =>
  startActivityAsync('android.settings.MANAGE_UNKNOWN_APP_SOURCES', { data: `package:${Application.applicationId}` }).catch((err: unknown) =>
    console.error('Opening the unknown apps setting failed', err),
  );

// Hands the verified APK to Android's package installer.
async function installUpdate(confirmedInCall = false) {
  const current = ready.get();
  if (!current) return;
  if (getVoice().status !== 'idle' && !confirmedInCall) {
    Alert.alert(i18next.t('updates.title'), i18next.t('updates.leavesCall'), [
      { text: i18next.t('updates.later'), style: 'cancel' },
      { text: i18next.t('updates.install'), onPress: () => void installUpdate(true) },
    ]);
    return;
  }
  banner.set(null);
  if (!current.file.exists) {
    ready.set(null);
    return void checkForUpdates();
  }
  try {
    // Resolves when the installer closes; a successful install replaces and restarts the app first.
    await startActivityAsync('android.intent.action.VIEW', {
      data: current.file.contentUri,
      type: 'application/vnd.android.package-archive',
      flags: FLAG_GRANT_READ_URI_PERMISSION,
    });
  } catch (err) {
    console.error('Opening the package installer failed', err);
    Alert.alert(i18next.t('updates.title'), i18next.t('updates.installerFailed'), [
      { text: i18next.t('actions.cancel'), style: 'cancel' },
      { text: i18next.t('updates.openSettings'), onPress: () => void openSettings() },
    ]);
  }
}

function onNotificationTap(response: Notifications.NotificationResponse | null) {
  if (response?.notification.request.content.data?.kind !== 'update') return;
  void Notifications.dismissNotificationAsync(notificationId);
  // Opened from a cold start: the download is found in the cache again first.
  void (ready.get() ? installUpdate() : checkForUpdates().then(() => installUpdate()));
}

// On launch, on returning to the app and while it stays open, at most every six hours.
// iOS and Play builds update through their stores, never from an APK.
export function useUpdateChecks() {
  useEffect(() => {
    if (!selfUpdating) return;
    const check = () => {
      if (Date.now() - lastCheck >= checkEvery) void checkForUpdates();
    };
    check();
    onNotificationTap(Notifications.getLastNotificationResponse());
    const tap = Notifications.addNotificationResponseReceivedListener(onNotificationTap);
    const timer = setInterval(check, checkEvery);
    const subscription = AppState.addEventListener('change', (state) => state === 'active' && check());
    return () => {
      clearInterval(timer);
      subscription.remove();
      tap.remove();
    };
  }, []);
}

// Mounted once in the root layout: shows when a download finishes while the app is open.
export function UpdateBanner() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const shown = banner.use();
  const current = ready.use();
  if (shown === null || !current || current.update.versionCode !== shown) return null;
  return (
    <View accessibilityRole="alert" style={[styles.banner, { top: insets.top + space.sm }]}>
      <Icon name="download" size={18} color={colors.muted} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={styles.title}>
          {t('updates.notificationTitle')}
        </Text>
        <Text numberOfLines={1} style={styles.version}>
          {t('updates.version', { name: current.update.versionName })}
        </Text>
      </View>
      <Pressable accessibilityRole="button" onPress={() => void installUpdate()} style={({ pressed }) => [styles.install, pressed && { backgroundColor: colors.accentPressed }]}>
        <Text style={styles.installText}>{t('updates.install')}</Text>
      </Pressable>
      <IconButton icon="close" label={t('actions.close')} size={18} color={colors.muted} onPress={() => banner.set(null)} />
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  banner: {
    position: 'absolute',
    left: space.md,
    right: space.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingLeft: space.md,
    paddingRight: space.xs,
    paddingVertical: space.xs,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.raised,
  },
  title: { color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold },
  version: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular },
  install: { minHeight: 32, justifyContent: 'center', paddingHorizontal: space.md, borderRadius: radius.md, backgroundColor: colors.accent },
  installText: { color: colors.accentFg, fontSize: font.sm, fontFamily: fonts.semibold },
}));
