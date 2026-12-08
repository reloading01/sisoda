import { useTranslation } from 'react-i18next';
import { Alert } from '../../../dialog';
import { errorText, useCurrentUser } from '../../../api';
import { Section, SettingsScreen } from '../../../components/SettingsList';
import { ToggleRow } from '../../../components/ui';
import { updatePreferences } from '../../../organize';

// The phone app shows other people's games and songs; it doesn't detect games itself.
export default function ActivitySettings() {
  const { t } = useTranslation();
  const me = useCurrentUser();
  return (
    <SettingsScreen title={t('looks.nav.activity')}>
      <Section>
        <ToggleRow
          label={t('looks.activity.share')}
          hint={t('looks.activity.shareHint')}
          value={me.preferences.shareActivity}
          onChange={(shareActivity) =>
            updatePreferences({ shareActivity }).catch((err: unknown) => Alert.alert(t('looks.nav.activity'), errorText(err)))
          }
        />
      </Section>
    </SettingsScreen>
  );
}
