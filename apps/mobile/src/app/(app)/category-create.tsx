import { createCategorySchema, hasPermission, Permission } from '@sisoda/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { refreshServer, ScopeFallback } from '../../channelSettings';
import { SettingsScreen } from '../../components/SettingsList';
import { Button, ErrorText, Field } from '../../components/ui';
import { issuesByField, requestErrors, type FieldErrors } from '../../forms';
import { useServer } from '../../servers';

export default function CategoryCreate() {
  const { t } = useTranslation();
  const { serverId } = useLocalSearchParams<{ serverId: string }>();
  const server = useServer(serverId);
  const [name, setName] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);

  if (!server.data || !hasPermission(server.data.permissions, Permission.MANAGE_CHANNELS)) {
    return <ScopeFallback title={t('channelSettings.createCategory')} server={server} gone={t('channelSettings.noAccess')} />;
  }

  const create = async () => {
    const parsed = createCategorySchema.safeParse({ name });
    if (!parsed.success) return setErrors(issuesByField(parsed.error));
    setErrors({});
    setBusy(true);
    try {
      await api<unknown>(`/api/servers/${serverId}/categories`, { method: 'POST', body: parsed.data });
      await refreshServer(serverId);
      router.back();
    } catch (err) {
      setErrors(requestErrors(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsScreen title={t('channelSettings.createCategory')} subtitle={server.data.name} close>
      <Field
        label={t('channelSettings.categoryName')}
        value={name}
        onChangeText={setName}
        placeholder={t('channelSettings.categoryPlaceholder')}
        autoFocus
        maxLength={100}
        returnKeyType="done"
        onSubmitEditing={() => void create()}
        error={errors.name}
      />
      {errors[''] && <ErrorText>{errors['']}</ErrorText>}
      <Button title={t('channelSettings.create')} busy={busy} onPress={() => void create()} />
    </SettingsScreen>
  );
}
