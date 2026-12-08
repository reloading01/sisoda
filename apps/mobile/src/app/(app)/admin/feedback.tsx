import type { FeedbackEntry, FeedbackListResponse } from '@sisoda/shared';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import { Alert } from '../../../dialog';
import { AdminList, useAdminStyles, NotAdmin, refreshAdmin } from '../../../admin';
import { formatDateTime } from '../../../format';
import { api, errorText, useCurrentUser } from '../../../api';
import { Avatar, IconButton } from '../../../components/ui';
import { font, fonts, makeStyles, useColors } from '../../../theme';

export default function AdminFeedback() {
  const colors = useColors();
  const adminStyles = useAdminStyles();
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  if (!me.isAdmin) return <NotAdmin />;
  const remove = (entry: FeedbackEntry) =>
    Alert.alert(t('admin.feedback.deleteTitle'), t('admin.feedback.deleteMessage'), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('admin.feedback.delete'),
        style: 'destructive',
        onPress: () =>
          api<void>(`/api/admin/feedback/${entry.id}`, { method: 'DELETE' })
            .then(refreshAdmin)
            .catch((err: unknown) => Alert.alert(t('admin.feedback.deleteTitle'), t('admin.failed', { reason: errorText(err) }))),
      },
    ]);
  return (
    <AdminList<FeedbackListResponse, FeedbackEntry>
      kind="feedback"
      title={t('admin.nav.feedback')}
      searchPlaceholder={t('admin.feedback.searchPlaceholder')}
      empty={t('admin.feedback.empty')}
      items={(response) => response.feedback}
      renderItem={(entry) => (
        <View style={adminStyles.row}>
          <Avatar user={entry.user} size={40} />
          <View style={adminStyles.body}>
            <View style={adminStyles.titleLine}>
              <Text numberOfLines={1} style={adminStyles.title}>
                {entry.user.username}
              </Text>
              <Text style={adminStyles.meta}>{formatDateTime(entry.createdAt)}</Text>
            </View>
            {entry.page && (
              <Text numberOfLines={1} style={styles.page}>
                {entry.page}
              </Text>
            )}
            <Text selectable style={styles.message}>
              {entry.message}
            </Text>
          </View>
          <IconButton icon="trash" label={t('admin.feedback.delete')} size={18} color={colors.faint} onPress={() => remove(entry)} />
        </View>
      )}
    />
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  page: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.mono },
  message: { color: colors.text, fontSize: font.base, fontFamily: fonts.regular, lineHeight: 21, marginTop: 2 },
}));
