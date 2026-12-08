import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { NotAdmin } from '../../../admin';
import { useCurrentUser } from '../../../api';
import { ReportsList } from '../../../components/ReportsList';
import { ScreenHeader } from '../../../components/ScreenHeader';
import { useSettingsStyles } from '../../../components/SettingsList';

export default function AdminReports() {
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const me = useCurrentUser();
  if (!me.isAdmin) return <NotAdmin />;
  return (
    <View style={[settingsStyles.root, { paddingTop: insets.top }]}>
      <ScreenHeader title={t('serverSettings.reports')} />
      <ReportsList />
    </View>
  );
}
