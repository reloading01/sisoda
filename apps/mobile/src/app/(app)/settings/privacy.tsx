import { friendRequestPrivacySchema, profileVisibilitySchema, displayNameOf, type UpdateProfileInput, type UserPreferences } from '@sisoda/shared';
import { useTranslation } from 'react-i18next';
import { Pressable, Text, View } from 'react-native';
import { Alert } from '../../../dialog';
import { errorText, useCurrentUser } from '../../../api';
import { Option, Section, SettingsScreen, useSettingsStyles } from '../../../components/SettingsList';
import { Avatar, ToggleRow } from '../../../components/ui';
import { updatePreferences } from '../../../organize';
import { useUpdateProfile } from '../../../profile';
import { unblockUser, useRelationships } from '../../../social';
import { space } from '../../../theme';

function BlockedUsers() {
  const { t } = useTranslation();
  const settingsStyles = useSettingsStyles();
  const blocked = (useRelationships().data ?? []).filter((r) => r.type === 'BLOCKED');
  return (
    <Section title={t('security.privacy.blocked')} hint={t('security.privacy.blockedHint')}>
      {blocked.length === 0 && (
        <View style={settingsStyles.row}>
          <Text style={settingsStyles.rowSub}>{t('security.privacy.blockedNone')}</Text>
        </View>
      )}
      {blocked.map(({ user }) => (
        <View key={user.id} style={settingsStyles.row}>
          <Avatar user={user} size={32} />
          <Text style={[settingsStyles.rowText, { flex: 1, marginLeft: space.sm }]} numberOfLines={1}>
            {displayNameOf(user)}
          </Text>
          <Pressable
            accessibilityRole="button"
            hitSlop={space.sm}
            onPress={() => unblockUser(user.id).catch((err: unknown) => Alert.alert(t('security.privacy.blocked'), errorText(err)))}
          >
            <Text style={settingsStyles.rowText}>{t('security.privacy.unblock')}</Text>
          </Pressable>
        </View>
      ))}
    </Section>
  );
}

export default function PrivacySettings() {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const update = useUpdateProfile();
  const fail = (err: unknown) => Alert.alert(t('security.nav.privacy'), t('security.privacy.failed', { reason: errorText(err) }));
  const save = (input: UpdateProfileInput) => update.mutate(input, { onError: fail });
  const toggle = (field: keyof Pick<UserPreferences, 'allowGroupDms' | 'allowCalls' | 'allowServerInvites' | 'showVoiceStatus' | 'sendTyping'>) => (
    <ToggleRow
      label={t(`security.privacy.${field}`)}
      hint={t(`security.privacy.${field}Hint`)}
      value={me.preferences[field]}
      onChange={(value) => updatePreferences({ [field]: value }).catch(fail)}
    />
  );

  return (
    <SettingsScreen title={t('security.nav.privacy')}>
      <Section title={t('security.privacy.friendRequests')} radio>
        {friendRequestPrivacySchema.options.map((option) => (
          <Option
            key={option}
            label={t(`security.privacy.friendRequestOptions.${option}`)}
            selected={me.friendRequestPrivacy === option}
            onPress={() => save({ friendRequestPrivacy: option })}
          />
        ))}
      </Section>
      <View style={{ gap: space.sm }}>
        {toggle('allowGroupDms')}
        {toggle('allowCalls')}
        {toggle('allowServerInvites')}
      </View>
      <Section title={t('security.privacy.profile')} hint={t('security.privacy.profileHint')} radio>
        {profileVisibilitySchema.options.map((option) => (
          <Option
            key={option}
            label={t(`security.privacy.profileOptions.${option}`)}
            selected={me.profileVisibility === option}
            onPress={() => save({ profileVisibility: option })}
          />
        ))}
      </Section>
      <View style={{ gap: space.sm }}>
        {toggle('showVoiceStatus')}
        {toggle('sendTyping')}
        <ToggleRow
          label={t('voiceExtras.clips.allow')}
          hint={t('voiceExtras.clips.allowHint')}
          value={me.allowClips}
          onChange={(allowClips) => save({ allowClips })}
        />
      </View>
      <BlockedUsers />
    </SettingsScreen>
  );
}
