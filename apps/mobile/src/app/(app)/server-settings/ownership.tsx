import { transferOwnershipSchema, type ServerDetail } from '@sisoda/shared';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text } from 'react-native';
import { Alert } from '../../../dialog';
import { api, queryClient, useCurrentUser } from '../../../api';
import { Option, Section, SettingsScreen } from '../../../components/SettingsList';
import { Avatar, Button, EmptyState, ErrorText, Field, ListSkeleton } from '../../../components/ui';
import { issuesByField, requestErrors, type FieldErrors } from '../../../forms';
import { currentLanguage } from '../../../i18n';
import { SettingsGate } from '../../../serverSettings';
import { displayName, serverKeys, useMembers } from '../../../servers';
import { font, fonts, makeStyles, space, useColors } from '../../../theme';

function Ownership({ server }: { server: ServerDetail }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const members = useMembers(server.id);
  const [query, setQuery] = useState('');
  const [userId, setUserId] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const locale = currentLanguage() === 'en' ? 'en' : 'tr-TR';
  const needle = query.trim().toLocaleLowerCase(locale);
  const candidates = (members.data ?? [])
    .filter((m) => m.user.id !== me.id)
    .sort((a, b) => a.user.username.localeCompare(b.user.username, locale));
  const shown = candidates.filter((m) => m.user.username.includes(needle) || displayName(m).toLocaleLowerCase(locale).includes(needle));
  const target = candidates.find((m) => m.user.id === userId);

  const transfer = async (body: { userId: string; password: string }) => {
    setBusy(true);
    try {
      await api<void>(`/api/servers/${server.id}/owner`, { method: 'PUT', body });
      await queryClient.invalidateQueries({ queryKey: serverKeys.detail(server.id) });
      router.dismissTo('/');
      Alert.alert(t('serverSettings.ownership'), t('serverSettings.ownershipDone', { name: target?.user.username ?? '' }));
    } catch (err) {
      setErrors(requestErrors(err));
    } finally {
      setBusy(false);
    }
  };

  const submit = () => {
    const parsed = transferOwnershipSchema.safeParse({ userId, password });
    if (!parsed.success) {
      const fields = issuesByField(parsed.error);
      return setErrors(fields.userId ? { ...fields, userId: t('serverSettings.transfer.choose') } : fields);
    }
    setErrors({});
    Alert.alert(t('serverSettings.transfer.submit'), t('serverSettings.transfer.confirm', { name: target?.user.username ?? '' }), [
      { text: t('actions.cancel'), style: 'cancel' },
      { text: t('serverSettings.transfer.submit'), style: 'destructive', onPress: () => void transfer(parsed.data) },
    ]);
  };

  return (
    <SettingsScreen title={t('serverSettings.ownership')} subtitle={server.name}>
      <Text style={styles.description}>{t('serverSettings.transfer.description')}</Text>
      {members.isPending ? (
        <ListSkeleton avatar rows={4} />
      ) : members.isError ? (
        <ErrorText>{members.error.message}</ErrorText>
      ) : candidates.length === 0 ? (
        <EmptyState title={t('serverSettings.transfer.noMembers')} />
      ) : (
        <>
          {candidates.length > 6 && <Field label={t('serverSettings.member.search')} value={query} onChangeText={setQuery} autoCapitalize="none" autoCorrect={false} />}
          <Section title={t('serverSettings.transfer.newOwner')} radio>
            {shown.map((m) => (
              <Option
                key={m.user.id}
                leading={<Avatar user={m.user} size={32} ring={colors.surface} />}
                label={displayName(m)}
                hint={`@${m.user.username}`}
                selected={userId === m.user.id}
                onPress={() => setUserId(m.user.id)}
              />
            ))}
          </Section>
          {errors.userId && <ErrorText>{errors.userId}</ErrorText>}
          <Field
            label={t('serverSettings.transfer.password')}
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            autoComplete="current-password"
            error={errors.password}
          />
          {errors[''] && <ErrorText>{errors['']}</ErrorText>}
          <Button title={t('serverSettings.transfer.submit')} variant="danger" busy={busy} onPress={submit} />
        </>
      )}
    </SettingsScreen>
  );
}

export default function ServerOwnership() {
  const { t } = useTranslation();
  return (
    <SettingsGate section="ownership" title={t('serverSettings.ownership')}>
      {(server) => <Ownership server={server} />}
    </SettingsGate>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  description: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19, paddingHorizontal: space.xs },
}));
