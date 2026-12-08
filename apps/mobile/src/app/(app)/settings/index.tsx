import { feedbackSchema, userStatusSchema, type UserStatus } from '@sisoda/shared';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Alert } from '../../../dialog';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, errorText, useCurrentUser } from '../../../api';
import { useAppearance } from '../../../appearance';
import { absoluteUrl, playBuild } from '../../../config';
import { ScreenHeader } from '../../../components/ScreenHeader';
import { InfoRow, LinkRow, Option, Section, useSettingsStyles } from '../../../components/SettingsList';
import { Avatar, Button, ErrorText, Field, Icon, Sheet, SheetGroup, SheetHeader, SheetItem, sheetScroll } from '../../../components/ui';
import { issuesByField, requestErrors, type FieldErrors } from '../../../forms';
import { currentLanguage, languageNames, languages, saveLanguage } from '../../../i18n';
import { activeCustomStatus, presenceOf, useLogout, useUpdateProfile } from '../../../profile';
import { font, fonts, makeStyles, presenceColor, radius, space, tintOf, useColors } from '../../../theme';
import { installedVersion } from '../../../updates';
import { useVoicePrefs } from '../../../voice/prefs';

// The sideloaded APK has no store page to rate on.
const reviewUrl = Platform.OS === 'ios' ? 'itms-apps://apps.apple.com/app/id6835062689?action=write-review' : playBuild ? 'market://details?id=app.sisoda' : null;

function FeedbackSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [message, setMessage] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const close = () => {
    setMessage('');
    setErrors({});
    onClose();
  };

  const submit = async () => {
    const parsed = feedbackSchema.safeParse({ message, page: 'mobile/settings' });
    if (!parsed.success) return setErrors(issuesByField(parsed.error));
    setBusy(true);
    setErrors({});
    try {
      await api<void>('/api/feedback', { method: 'POST', body: parsed.data });
      Alert.alert(t('account.feedback'), t('account.feedbackSent'));
      close();
    } catch (err) {
      setErrors(requestErrors(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet visible={visible} onClose={close}>
      <ScrollView showsVerticalScrollIndicator={false} style={sheetScroll} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.form}>
        <Text style={styles.formTitle}>{t('account.forms.feedback')}</Text>
        <Field label={t('account.feedbackLabel')} value={message} onChangeText={setMessage} multiline style={styles.multiline} error={errors.message} />
        {errors[''] && <ErrorText>{errors['']}</ErrorText>}
        <Button title={t('account.send')} busy={busy} onPress={() => void submit()} />
      </ScrollView>
    </Sheet>
  );
}

export default function Settings() {
  const colors = useColors();
  const settingsStyles = useSettingsStyles();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const me = useCurrentUser();
  const update = useUpdateProfile();
  const logout = useLogout();
  const voice = useVoicePrefs();
  const appearance = useAppearance();
  const language = currentLanguage();
  const custom = activeCustomStatus(me.customStatus);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);

  const setStatus = (status: UserStatus) =>
    update.mutate({ status }, { onError: (err) => Alert.alert(t('status.title'), t('settings.statusFailed', { reason: errorText(err) })) });

  return (
    <View style={[settingsStyles.root, { paddingTop: insets.top }]}>
      <ScreenHeader title={t('settings.title')} close />
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={[settingsStyles.content, { paddingBottom: insets.bottom + space.xl }]}>
        <Pressable accessibilityRole="button" accessibilityLabel={t('profile.edit')} onPress={() => router.push('/profile')} style={styles.card}>
          <View style={[styles.banner, me.bannerUrl && { opacity: 1 }, { backgroundColor: me.bannerColor ?? tintOf(me.username) }]}>
            {me.bannerUrl && <Image source={{ uri: absoluteUrl(me.bannerUrl) }} style={StyleSheet.absoluteFill} contentFit="cover" />}
          </View>
          <View style={styles.cardBody}>
            <View style={styles.cardAvatar}>
              <Avatar user={me} size={80} presence={presenceOf(me.status)} ring={colors.raised} />
            </View>
            <View style={styles.cardRow}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={styles.name}>{me.displayName ?? me.username}</Text>
                <Text numberOfLines={1} style={styles.handle}>@{me.username}</Text>
                {custom && <Text style={styles.custom}>{custom.text}</Text>}
              </View>
              <View style={styles.editChip}>
                <Icon name="pencil" size={14} color={colors.text} />
                <Text style={styles.editText}>{t('settings.edit')}</Text>
              </View>
            </View>
          </View>
        </Pressable>

        <Section>
          <LinkRow
            leading={<View style={[styles.dot, { backgroundColor: presenceColor(colors, presenceOf(me.status)) }]} />}
            label={t('status.title')}
            value={t(`status.${me.status}`)}
            onPress={() => setStatusOpen(true)}
          />
        </Section>

        <Section title={t('userSettings.groups.user')}>
          <LinkRow icon="key" label={t('userSettings.nav.account')} onPress={() => router.push('/settings/account')} />
          <LinkRow icon="shield" label={t('security.nav.privacy')} onPress={() => router.push('/settings/privacy')} />
          <LinkRow icon="screen" label={t('security.nav.devices')} onPress={() => router.push('/settings/devices')} />
          <LinkRow icon="bell" label={t('userSettings.nav.notifications')} onPress={() => router.push('/settings/notifications')} />
          <LinkRow icon="ban" label={t('serverAdmin.nav.bans')} onPress={() => router.push('/settings/bans')} />
          <LinkRow icon="link" label={t('looks.nav.connections')} onPress={() => router.push('/settings/connections')} />
          <LinkRow icon="music" label={t('looks.nav.activity')} onPress={() => router.push('/settings/activity')} />
        </Section>

        <Section title={t('userSettings.groups.app')}>
          <LinkRow
            icon="palette"
            label={t('userSettings.nav.appearance')}
            value={t(`userSettings.appearance.densities.${appearance.density}`)}
            onPress={() => router.push('/settings/appearance')}
          />
          <LinkRow
            icon="mic"
            label={t('userSettings.nav.voice')}
            value={voice.mode === 'ptt' ? t('settings.inputPtt') : t('settings.inputOpen')}
            onPress={() => router.push('/settings/voice')}
          />
          <LinkRow
            icon="code"
            label={t('userSettings.nav.developer')}
            hint={t('userSettings.developerHint')}
            onPress={() => router.push('/developers')}
          />
        </Section>

        <Section title={t('settings.language')} radio>
          {languages.map((code) => (
            <Option
              key={code}
              label={languageNames[code]}
              selected={language === code}
              onPress={() => saveLanguage(code).catch((err: unknown) => console.error('Saving the language failed', err))}
            />
          ))}
        </Section>

        {me.isAdmin && (
          <Section title={t('userSettings.groups.admin')}>
            <LinkRow icon="shield" label={t('userSettings.nav.admin')} hint={t('userSettings.adminHint')} onPress={() => router.push('/admin')} />
          </Section>
        )}

        <Section title={t('settings.about')}>
          <LinkRow icon="file" label={t('legal.privacy')} onPress={() => router.push('/legal/privacy')} />
          <LinkRow icon="file" label={t('legal.terms')} onPress={() => router.push('/legal/terms')} />
          <LinkRow icon="file" label={t('legal.guidelines')} onPress={() => router.push('/legal/guidelines')} />
          <LinkRow icon="chat" label={t('account.feedback')} onPress={() => setFeedbackOpen(true)} />
          <LinkRow icon="mail" label={t('settings.support')} onPress={() => router.push('/legal/support')} />
          {reviewUrl && (
            <LinkRow
              icon="star"
              label={t('settings.rate')}
              onPress={() => Linking.openURL(reviewUrl).catch((err: unknown) => Alert.alert(t('settings.rate'), errorText(err)))}
            />
          )}
          <InfoRow label={t('settings.versionLabel')} value={`${installedVersion.name} (${installedVersion.code})`} />
        </Section>

        <Button
          title={t('actions.logout')}
          variant="danger"
          busy={logout.isPending}
          onPress={() =>
            Alert.alert(t('actions.logout'), t('settings.logoutConfirm'), [
              { text: t('actions.cancel'), style: 'cancel' },
              {
                text: t('actions.logout'),
                style: 'destructive',
                onPress: () =>
                  logout.mutate(undefined, {
                    onError: (err) => Alert.alert(t('actions.logout'), t('settings.logoutFailed', { reason: errorText(err) })),
                  }),
              },
            ])
          }
        />
      </ScrollView>
      <FeedbackSheet visible={feedbackOpen} onClose={() => setFeedbackOpen(false)} />
      <Sheet visible={statusOpen} onClose={() => setStatusOpen(false)}>
        <SheetHeader title={t('status.title')} />
        <SheetGroup>
          {userStatusSchema.options.map((status) => (
            <SheetItem
              key={status}
              leading={<View style={[styles.statusDot, { backgroundColor: presenceColor(colors, presenceOf(status)) }]} />}
              label={t(`status.${status}`)}
              selected={me.status === status}
              onPress={() => {
                setStatusOpen(false);
                setStatus(status);
              }}
            />
          ))}
        </SheetGroup>
      </Sheet>
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  card: { backgroundColor: colors.raised, borderRadius: radius.card, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  banner: { height: 88, opacity: 0.85 },
  cardBody: { paddingHorizontal: space.lg, paddingBottom: space.lg },
  cardAvatar: { marginTop: -40, marginBottom: space.sm, alignSelf: 'flex-start', borderRadius: 46, borderWidth: 5, borderColor: colors.raised },
  cardRow: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md },
  editChip: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: colors.base, borderRadius: radius.pill, paddingHorizontal: space.md, minHeight: 36 },
  editText: { color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold },
  name: { color: colors.text, fontSize: font.xl, fontFamily: fonts.bold },
  handle: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular },
  custom: { color: colors.text, fontSize: font.sm, fontFamily: fonts.regular, marginTop: space.sm },
  dot: { width: 10, height: 10, borderRadius: 5 },
  statusDot: { width: 14, height: 14, borderRadius: 7, marginHorizontal: 3 },
  form: { paddingHorizontal: space.lg, paddingBottom: space.md, gap: space.md },
  formTitle: { color: colors.text, fontSize: font.lg, fontFamily: fonts.bold },
  multiline: {
    minHeight: 120,
    textAlignVertical: 'top',
    paddingTop: space.md,
    backgroundColor: colors.field,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.lg,
    paddingHorizontal: space.md,
    color: colors.text,
    fontSize: font.base,
    fontFamily: fonts.regular,
  },
}));
