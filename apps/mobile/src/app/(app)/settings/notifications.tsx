import type { AuthStatusResponse, UserPreferences } from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import Constants from 'expo-constants';
import { getCalendars } from 'expo-localization';
import * as Notifications from 'expo-notifications';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AppState, Linking, Platform, Switch, Text, View } from 'react-native';
import SisodaPush from '../../../../modules/push-notifications';
import { Alert } from '../../../dialog';
import { api, errorText, useCurrentUser } from '../../../api';
import { LinkRow, Section, SettingsScreen, useSettingsStyles } from '../../../components/SettingsList';
import { Button, ErrorText, Field, ToggleRow } from '../../../components/ui';
import { requestErrors, type FieldErrors } from '../../../forms';
import { updatePreferences } from '../../../organize';
import { currentLanguage, upper } from '../../../i18n';
import { useUpdateProfile } from '../../../profile';
import { pushEnabled } from '../../../push';
import { space, useColors } from '../../../theme';
import type { IconName } from '../../../components/ui';

const appPackage = Constants.expoConfig?.android?.package;

// Ids of the channels modules/push-notifications creates.
const channelIcons: Record<string, IconName> = {
  dm: 'chat',
  mentions: 'at',
  server: 'hash',
  calls_v2: 'phone',
  missed_calls: 'phone',
  messages_v2: 'bell',
};

// Android 14+ may keep the incoming call screen off the lock screen; calls then only show as a notification.
function useFullScreenCalls() {
  const [allowed, setAllowed] = useState(() => SisodaPush?.canUseFullScreenIntent() ?? true);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') setAllowed(SisodaPush?.canUseFullScreenIntent() ?? true);
    });
    return () => subscription.remove();
  }, []);
  return allowed;
}

function usePermission() {
  const [permission, setPermission] = useState<Notifications.NotificationPermissionsStatus | null>(null);
  useEffect(() => {
    const refresh = () =>
      Notifications.getPermissionsAsync().then(setPermission, (err: unknown) => console.error('Reading the notification permission failed', err));
    void refresh();
    // The user may change it in the phone's settings and come back.
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    });
    return () => subscription.remove();
  }, []);
  return [permission, setPermission] as const;
}

const toTime = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const timePattern = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const deviceZone = () => getCalendars()[0]?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

function DndSchedule() {
  const colors = useColors();
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const update = useUpdateProfile();
  const schedule = me.dndSchedule;
  const [enabled, setEnabled] = useState(schedule !== null);
  const [start, setStart] = useState(toTime(schedule?.start ?? 23 * 60));
  const [end, setEnd] = useState(toTime(schedule?.end ?? 8 * 60));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [saved, setSaved] = useState(false);

  const save = () => {
    setSaved(false);
    if (!enabled) {
      setErrors({});
      return update.mutate({ dndSchedule: null }, { onSuccess: () => setSaved(true), onError: (err) => setErrors(requestErrors(err)) });
    }
    const from = timePattern.exec(start.trim());
    const to = timePattern.exec(end.trim());
    const invalid = t('security.dnd.invalidTime');
    if (!from || !to) return setErrors({ start: from ? '' : invalid, end: to ? '' : invalid });
    setErrors({});
    update.mutate(
      { dndSchedule: { start: Number(from[1]) * 60 + Number(from[2]), end: Number(to[1]) * 60 + Number(to[2]), timeZone: deviceZone() } },
      { onSuccess: () => setSaved(true), onError: (err) => setErrors(requestErrors(err)) },
    );
  };

  return (
    <Section title={t('security.dnd.title')} hint={t('security.dnd.hint', { zone: schedule?.timeZone ?? deviceZone() })}>
      <View style={settingsStyles.row}>
        <Text style={[settingsStyles.rowText, { flex: 1 }]}>{t('security.dnd.toggle')}</Text>
        <Switch
          accessibilityLabel={t('security.dnd.toggle')}
          value={enabled}
          onValueChange={(value) => {
            setEnabled(value);
            setSaved(false);
          }}
          trackColor={{ true: colors.accent, false: colors.raised }}
          thumbColor={colors.text}
        />
      </View>
      <View style={{ padding: space.lg, gap: space.md }}>
        {enabled && (
          <View style={{ flexDirection: 'row', gap: space.md }}>
            <View style={{ flex: 1 }}>
              <Field label={t('security.dnd.from')} value={start} onChangeText={setStart} keyboardType="numbers-and-punctuation" maxLength={5} error={errors.start || undefined} />
            </View>
            <View style={{ flex: 1 }}>
              <Field label={t('security.dnd.to')} value={end} onChangeText={setEnd} keyboardType="numbers-and-punctuation" maxLength={5} error={errors.end || undefined} />
            </View>
          </View>
        )}
        {(errors[''] || errors.dndSchedule) && <ErrorText>{errors[''] || errors.dndSchedule}</ErrorText>}
        {saved && <Text style={settingsStyles.rowSub}>{t('security.dnd.saved')}</Text>}
        <Button title={t('security.dnd.save')} busy={update.isPending} onPress={save} />
      </View>
    </Section>
  );
}

export default function NotificationSettings() {
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const updateProfile = useUpdateProfile();
  const status = useQuery({ queryKey: ['auth-status'], queryFn: () => api<AuthStatusResponse>('/api/auth/status'), staleTime: Infinity });
  const save = (change: Partial<UserPreferences>) =>
    updatePreferences(change).catch((err: unknown) => Alert.alert(t('userSettings.nav.notifications'), errorText(err)));
  const [permission, setPermission] = usePermission();
  const granted = permission?.granted ?? false;
  const fullScreenCalls = useFullScreenCalls();
  const language = currentLanguage();
  const channels = useMemo(() => SisodaPush?.ensureChannels(language) ?? [], [language]);

  const failed = (err: unknown) => {
    console.error('Opening notification settings failed', err);
    Alert.alert(t('userSettings.nav.notifications'), t('userSettings.notifications.openFailed'));
  };
  const openAppSettings = () => Linking.openSettings().catch(failed);
  const onPermission = () => {
    if (!granted && permission?.canAskAgain) Notifications.requestPermissionsAsync().then(setPermission, failed);
    else void openAppSettings();
  };
  const openChannel = (packageName: string, channelId: string) =>
    Linking.sendIntent('android.settings.CHANNEL_NOTIFICATION_SETTINGS', [
      { key: 'android.provider.extra.APP_PACKAGE', value: packageName },
      { key: 'android.provider.extra.CHANNEL_ID', value: channelId },
    ]).catch(failed);

  const hint = !pushEnabled
    ? t(Platform.OS === 'ios' ? 'userSettings.notifications.pushOffIos' : 'userSettings.notifications.pushOff')
    : permission && !granted
      ? t('userSettings.notifications.denied')
      : t('userSettings.notifications.deviceHint');

  return (
    <SettingsScreen title={t('userSettings.nav.notifications')}>
      {me.status === 'DND' && (
        <Section title={t('userSettings.notifications.dndOn')} hint={t('userSettings.notifications.dndOnHint')}>
          <LinkRow
            icon="bell"
            label={t('userSettings.notifications.goOnline')}
            onPress={() =>
              updateProfile.mutate({ status: 'ONLINE' }, { onError: (err) => Alert.alert(t('userSettings.nav.notifications'), errorText(err)) })
            }
          />
        </Section>
      )}
      <Section title={t('userSettings.notifications.device')} hint={hint}>
        <LinkRow
          icon="bell"
          label={t('userSettings.notifications.permission')}
          value={
            permission === null
              ? undefined
              : granted
                ? t('userSettings.notifications.on')
                : permission.canAskAgain
                  ? t('userSettings.notifications.allow')
                  : t('userSettings.notifications.off')
          }
          onPress={onPermission}
        />
        {pushEnabled && granted && !fullScreenCalls && (
          <LinkRow
            icon="phone"
            label={t('userSettings.notifications.callScreen')}
            hint={t('userSettings.notifications.callScreenOff')}
            value={t('userSettings.notifications.allow')}
            onPress={() => {
              try {
                SisodaPush?.openFullScreenIntentSettings();
              } catch (err) {
                failed(err);
              }
            }}
          />
        )}
      </Section>

      {pushEnabled && granted && (
        <Section title={t('userSettings.notifications.kinds')} hint={t('userSettings.notifications.kindsHint')}>
          {Platform.OS === 'android' &&
            appPackage &&
            channels.map((channel) => (
              <LinkRow key={channel.id} icon={channelIcons[channel.id] ?? 'bell'} label={channel.name} onPress={() => void openChannel(appPackage, channel.id)} />
            ))}
          <LinkRow icon="gear" label={t('userSettings.notifications.systemSettings')} onPress={() => void openAppSettings()} />
        </Section>
      )}

      <DndSchedule />

      <Section>
        <ToggleRow
          label={t('userSettings.notifications.suppressEveryone')}
          hint={t('userSettings.notifications.suppressEveryoneHint')}
          value={me.preferences.suppressEveryone}
          onChange={(suppressEveryone) => save({ suppressEveryone })}
        />
        <ToggleRow
          label={t('userSettings.notifications.suppressRoles')}
          hint={t('userSettings.notifications.suppressRolesHint')}
          value={me.preferences.suppressRoles}
          onChange={(suppressRoles) => save({ suppressRoles })}
        />
        {status.data?.emailEnabled && (
          <ToggleRow
            label={t('userSettings.notifications.emailEvents')}
            hint={t('userSettings.notifications.emailEventsHint')}
            value={me.preferences.emailEventReminders}
            onChange={(emailEventReminders) => save({ emailEventReminders })}
          />
        )}
        <ToggleRow
          label={t('organize.notify.friendOnline')}
          hint={t('organize.notify.friendOnlineHint')}
          value={me.preferences.notifyFriendOnline}
          onChange={(notifyFriendOnline) => save({ notifyFriendOnline })}
        />
        <ToggleRow
          label={t('organize.notify.highlightDigest')}
          hint={t('organize.notify.highlightDigestHint')}
          value={me.preferences.highlightDigest}
          onChange={(highlightDigest) => save({ highlightDigest })}
        />
        <ToggleRow
          label={t('userSettings.notifications.preview')}
          hint={t('userSettings.notifications.previewHint')}
          value={me.preferences.notificationPreview}
          onChange={(notificationPreview) => save({ notificationPreview })}
        />
      </Section>

      <View style={{ gap: space.sm }}>
        <Text style={settingsStyles.section}>{upper(t('userSettings.notifications.servers'))}</Text>
        <Text style={settingsStyles.sectionHint}>{t('userSettings.notifications.serversHint')}</Text>
      </View>
    </SettingsScreen>
  );
}
