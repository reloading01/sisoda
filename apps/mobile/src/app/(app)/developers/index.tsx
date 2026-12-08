import { BOTS_PER_USER, createBotSchema, type BotSecretResponse } from '@sisoda/shared';
import { useMutation } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { api, errorText, queryClient } from '../../../api';
import { LinkRow, Section, SettingsScreen } from '../../../components/SettingsList';
import { Avatar, Button, ErrorText, Field, ListSkeleton, openWeb } from '../../../components/ui';
import { apiUrl } from '../../../config';
import { botsKey, SecretSheet, useBots } from '../../../developers';
import { issuesByField, requestErrors } from '../../../forms';
import { space } from '../../../theme';

export default function DeveloperApplications() {
  const { t } = useTranslation();
  const bots = useBots();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [created, setCreated] = useState<{ botId: string; token: string } | null>(null);
  const create = useMutation({
    mutationFn: (username: string) => api<BotSecretResponse>('/api/bots', { method: 'POST', body: { username } }),
    onSuccess: ({ bot, token }) => {
      void queryClient.invalidateQueries({ queryKey: botsKey });
      setName('');
      setCreated({ botId: bot.user.id, token });
    },
    onError: (err) => setError(requestErrors(err).username ?? errorText(err)),
  });
  const submit = () => {
    const parsed = createBotSchema.safeParse({ username: name.trim() });
    if (!parsed.success) return setError(issuesByField(parsed.error).username);
    setError(undefined);
    create.mutate(parsed.data.username);
  };

  return (
    <SettingsScreen title={t('developers.apps.title')} subtitle={t('developers.apps.description', { count: BOTS_PER_USER })}>
      <Section>
        <LinkRow icon="book" label={t('developers.mobile.webDocs')} onPress={() => void openWeb(`${apiUrl}/developers/docs`)} />
      </Section>
      <Section title={t('developers.apps.create')} hint={t('developers.apps.nameHint')}>
        <View style={{ padding: space.lg, gap: space.md }}>
          <Field label={t('developers.apps.name')} value={name} onChangeText={setName} autoCapitalize="none" autoCorrect={false} maxLength={32} error={error} />
          <Button title={t('developers.apps.create')} busy={create.isPending} disabled={!name.trim()} onPress={submit} />
        </View>
      </Section>
      <Section title={t('developers.apps.menu')}>
        {bots.isPending && <ListSkeleton avatar rows={2} />}
        {bots.isError && <ErrorText>{errorText(bots.error)}</ErrorText>}
        {bots.data?.length === 0 && <LinkRow icon="bot" label={t('developers.apps.empty')} hint={t('developers.apps.readDocs')} onPress={() => void openWeb(`${apiUrl}/developers/docs`)} />}
        {bots.data?.map((bot) => (
          <LinkRow
            key={bot.user.id}
            leading={<Avatar user={bot.user} size={32} />}
            label={bot.user.username}
            hint={bot.about ?? t('developers.apps.noAbout')}
            value={t(bot.public ? 'developers.general.publicShort' : 'developers.general.privateShort')}
            onPress={() => router.push({ pathname: '/developers/[botId]', params: { botId: bot.user.id } })}
          />
        ))}
      </Section>
      <SecretSheet
        title={t('developers.bot.tokenTitle')}
        label={t('developers.bot.tokenLabel')}
        warning={t('developers.bot.tokenWarning')}
        secret={created?.token ?? null}
        onClose={() => {
          const botId = created?.botId;
          setCreated(null);
          if (botId) router.push({ pathname: '/developers/[botId]', params: { botId } });
        }}
      />
    </SettingsScreen>
  );
}
