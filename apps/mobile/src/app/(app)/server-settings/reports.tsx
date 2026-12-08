import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ReportsList } from '../../../components/ReportsList';
import { ScreenHeader } from '../../../components/ScreenHeader';
import { useSettingsStyles } from '../../../components/SettingsList';
import { SettingsGate } from '../../../serverSettings';

export default function ServerReports() {
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  return (
    <SettingsGate section="reports" title={t('serverSettings.reports')}>
      {(server) => (
        <View style={[settingsStyles.root, { paddingTop: insets.top }]}>
          <ScreenHeader title={t('serverSettings.reports')} subtitle={server.name} />
          <ReportsList serverId={server.id} />
        </View>
      )}
    </SettingsGate>
  );
}
