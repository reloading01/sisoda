import { hasPermission, Permission, updateCategorySchema, type Category, type ServerDetail } from '@sisoda/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import { Alert } from '../../dialog';
import { api, errorText } from '../../api';
import { refreshServer, ScopeFallback } from '../../channelSettings';
import { LinkRow, Section, SettingsScreen } from '../../components/SettingsList';
import { Button, ErrorText, Field, Icon } from '../../components/ui';
import { issuesByField, requestErrors, type FieldErrors } from '../../forms';
import { useServer } from '../../servers';
import { font, fonts, makeStyles, space, useColors } from '../../theme';

export default function CategorySettings() {
  const { t } = useTranslation();
  const { serverId, categoryId } = useLocalSearchParams<{ serverId: string; categoryId: string }>();
  const server = useServer(serverId);
  const category = server.data?.categories.find((c) => c.id === categoryId);

  if (!server.data || !category || !hasPermission(server.data.permissions, Permission.MANAGE_CHANNELS)) {
    return <ScopeFallback title={t('channelSettings.categoryTitle')} server={server} gone={t('channelSettings.categoryGone')} />;
  }
  return <CategoryForm key={category.id} server={server.data} category={category} />;
}

function CategoryForm({ server, category }: { server: ServerDetail; category: Category }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [name, setName] = useState(category.name);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  const save = async () => {
    setSaved(false);
    const parsed = updateCategorySchema.safeParse({ name });
    if (!parsed.success) return setErrors(issuesByField(parsed.error));
    setErrors({});
    setBusy(true);
    try {
      await api<unknown>(`/api/servers/${server.id}/categories/${category.id}`, { method: 'PATCH', body: parsed.data });
      await refreshServer(server.id);
      setSaved(true);
    } catch (err) {
      setErrors(requestErrors(err));
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = () =>
    Alert.alert(t('channelSettings.deleteCategory'), t('channelSettings.deleteCategoryMessage', { name: category.name }), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('actions.delete'),
        style: 'destructive',
        onPress: () =>
          api<void>(`/api/servers/${server.id}/categories/${category.id}`, { method: 'DELETE' }).then(
            () => {
              router.back();
              void refreshServer(server.id);
            },
            (err: unknown) => Alert.alert(t('channelSettings.deleteCategory'), errorText(err)),
          ),
      },
    ]);

  return (
    <SettingsScreen title={t('channelSettings.categoryTitle')} subtitle={`${category.name} · ${server.name}`}>
      <Section title={t('channelSettings.general')}>
        <View style={styles.form}>
          <Field
            label={t('channelSettings.categoryName')}
            value={name}
            onChangeText={(value) => {
              setName(value);
              setSaved(false);
            }}
            maxLength={100}
            returnKeyType="done"
            onSubmitEditing={() => void save()}
            error={errors.name}
          />
        </View>
      </Section>
      {errors[''] && <ErrorText>{errors['']}</ErrorText>}
      <View style={{ gap: space.sm }}>
        <Button title={t('actions.save')} busy={busy} onPress={() => void save()} />
        {saved && (
          <View accessibilityLiveRegion="polite" style={styles.saved}>
            <Icon name="check" size={16} color={colors.success} />
            <Text style={styles.savedText}>{t('channelSettings.saved')}</Text>
          </View>
        )}
      </View>
      {hasPermission(server.permissions, Permission.MANAGE_ROLES) && (
        <Section>
          <LinkRow
            icon="shield"
            label={t('channelSettings.permissions')}
            hint={t('channelSettings.permissionsHint')}
            onPress={() => router.push({ pathname: '/channel-permissions', params: { serverId: server.id, categoryId: category.id } })}
          />
        </Section>
      )}
      <Section>
        <LinkRow icon="trash" label={t('channelSettings.deleteCategory')} danger onPress={confirmDelete} />
      </Section>
    </SettingsScreen>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  form: { padding: space.lg },
  saved: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.xs },
  savedText: { color: colors.success, fontSize: font.sm, fontFamily: fonts.medium },
}));
