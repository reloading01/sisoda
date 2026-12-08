import {
  ALL_PERMISSIONS,
  AVATAR_MAX_BYTES,
  OAUTH_REDIRECT_URIS_MAX,
  Permission,
  privilegedIntents,
  type BotClientSecretResponse,
  type BotCommandsResponse,
  type BotInfo,
  type BotResponse,
  type BotSecretResponse,
  type BotServersResponse,
  type PrivilegedIntent,
} from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { Alert } from '../../../dialog';
import { api, errorText, fileForm, queryClient, upload } from '../../../api';
import { LinkRow, Section, SettingsScreen, useSettingsStyles } from '../../../components/SettingsList';
import { Avatar, Button, copyText, EmptyState, ErrorText, Field, ListSkeleton, ServerIcon, shareText, ToggleRow } from '../../../components/ui';
import { apiUrl } from '../../../config';
import { botsKey, SecretSheet, setBot, useBots } from '../../../developers';
import { formatDay } from '../../../format';
import { requestErrors, type FieldErrors } from '../../../forms';
import { permissionGroups } from '../../../permissions';
import { space } from '../../../theme';
import { cropField, pickAndCrop } from '../../../components/ImageCrop';

const block = { padding: space.lg, gap: space.md };

function Note({ text }: { text: string }) {
  const settingsStyles = useSettingsStyles();
  return (
    <View style={settingsStyles.row}>
      <Text style={settingsStyles.rowSub}>{text}</Text>
    </View>
  );
}

// A row that only shows something: a label with an optional second line, and a value on the right.
function Line({ leading, label, hint, value }: { leading?: ReactNode; label: string; hint?: string; value?: string }) {
  const settingsStyles = useSettingsStyles();
  return (
    <View style={settingsStyles.row}>
      {leading}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={1} style={settingsStyles.rowText}>
          {label}
        </Text>
        {hint ? <Text style={settingsStyles.rowSub}>{hint}</Text> : null}
      </View>
      {value && <Text style={settingsStyles.rowSub}>{value}</Text>}
    </View>
  );
}

function General({ bot }: { bot: BotInfo }) {
  const { t } = useTranslation();
  const [values, setValues] = useState({
    username: bot.user.username,
    about: bot.about ?? '',
    termsUrl: bot.termsUrl ?? '',
    privacyUrl: bot.privacyUrl ?? '',
  });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [saved, setSaved] = useState(false);
  const save = useMutation({
    mutationFn: (body: object) => api<BotResponse>(`/api/bots/${bot.user.id}`, { method: 'PATCH', body }),
    onSuccess: ({ bot: updated }) => {
      setBot(updated);
      setErrors({});
      setSaved(true);
    },
    onError: (err) => setErrors(requestErrors(err)),
  });
  const edit = (key: keyof typeof values) => (value: string) => {
    setSaved(false);
    setValues((current) => ({ ...current, [key]: value }));
  };
  const avatarDone = ({ bot: updated }: BotResponse) => setBot(updated);
  const pickAvatar = async () => {
    const picked = await pickAndCrop('circle');
    if (!picked) return;
    const { asset } = picked;
    if (asset.fileSize && asset.fileSize > AVATAR_MAX_BYTES) return Alert.alert(t('developers.general.uploadAvatar'), t('developers.mobile.tooLarge'));
    const form = fileForm('avatar', { uri: asset.uri, name: asset.fileName ?? 'avatar.png', type: asset.mimeType ?? 'image/png' });
    form.append('crop', cropField(picked.crop));
    avatarDone(await upload<BotResponse>(`/api/bots/${bot.user.id}/avatar`, form, 'PUT'));
  };
  const avatarFailed = (err: unknown) => Alert.alert(t('developers.general.uploadAvatar'), errorText(err));

  return (
    <Section title={t('developers.tabs.general')} hint={t('developers.general.description')}>
      <View style={[block, { flexDirection: 'row', alignItems: 'center' }]}>
        <Avatar user={bot.user} size={56} />
        <View style={{ flex: 1, gap: space.sm }}>
          <Button title={t('developers.general.uploadAvatar')} variant="secondary" onPress={() => void pickAvatar().catch(avatarFailed)} />
          {bot.user.avatarUrl && (
            <Button
              title={t('developers.general.removeAvatar')}
              variant="secondary"
              onPress={() => api<BotResponse>(`/api/bots/${bot.user.id}/avatar`, { method: 'DELETE' }).then(avatarDone, avatarFailed)}
            />
          )}
        </View>
      </View>
      <View style={block}>
        <Field label={t('developers.apps.name')} value={values.username} onChangeText={edit('username')} autoCapitalize="none" autoCorrect={false} maxLength={32} error={errors.username} />
        <Field label={t('developers.general.about')} placeholder={t('developers.general.aboutHint')} value={values.about} onChangeText={edit('about')} multiline maxLength={400} error={errors.about} />
        <Field label={t('developers.general.termsUrl')} value={values.termsUrl} onChangeText={edit('termsUrl')} autoCapitalize="none" keyboardType="url" error={errors.termsUrl} />
        <Field label={t('developers.general.privacyUrl')} value={values.privacyUrl} onChangeText={edit('privacyUrl')} autoCapitalize="none" keyboardType="url" error={errors.privacyUrl} />
        <Button
          title={saved ? t('developers.mobile.saved') : t('developers.mobile.save')}
          busy={save.isPending}
          onPress={() =>
            save.mutate({
              username: values.username.trim(),
              about: values.about.trim(),
              termsUrl: values.termsUrl.trim() || null,
              privacyUrl: values.privacyUrl.trim() || null,
            })
          }
        />
        {save.error && !Object.keys(errors).length && <ErrorText>{errorText(save.error)}</ErrorText>}
      </View>
      <ToggleRow
        label={t('developers.general.public')}
        hint={t('developers.general.publicHint')}
        value={bot.public}
        onChange={(value) => save.mutate({ public: value })}
      />
      <LinkRow icon="copy" label={t('developers.general.appId')} hint={bot.user.id} onPress={() => void copyText(bot.user.id)} />
      <Note text={t('developers.general.created', { date: formatDay(bot.createdAt) })} />
    </Section>
  );
}

function Interactions({ bot }: { bot: BotInfo }) {
  const { t } = useTranslation();
  const [url, setUrl] = useState(bot.interactions?.url ?? '');
  const [error, setError] = useState<string | undefined>();
  const save = useMutation({
    mutationFn: (interactionsUrl: string | null) => api<BotResponse>(`/api/bots/${bot.user.id}`, { method: 'PATCH', body: { interactionsUrl } }),
    onSuccess: ({ bot: updated }) => {
      setBot(updated);
      setUrl(updated.interactions?.url ?? '');
      setError(undefined);
    },
    onError: (err) => setError(requestErrors(err).interactionsUrl ?? errorText(err)),
  });
  return (
    <Section title={t('developers.interactions.title')} hint={t('developers.interactions.description')}>
      <View style={block}>
        <Field label={t('developers.interactions.url')} placeholder={t('developers.interactions.urlHint')} value={url} onChangeText={setUrl} autoCapitalize="none" keyboardType="url" error={error} />
        <Button title={t('developers.mobile.save')} busy={save.isPending} disabled={!url.trim()} onPress={() => save.mutate(url.trim())} />
        {bot.interactions?.url && <Button title={t('developers.interactions.remove')} variant="secondary" onPress={() => save.mutate(null)} />}
      </View>
      {bot.interactions && (
        <LinkRow icon="key" label={t('developers.interactions.publicKey')} hint={bot.interactions.publicKey} onPress={() => void copyText(bot.interactions!.publicKey)} />
      )}
    </Section>
  );
}

function BotToken({ bot }: { bot: BotInfo }) {
  const { t } = useTranslation();
  const [token, setToken] = useState<string | null>(null);
  const intents = useMutation({
    mutationFn: (list: PrivilegedIntent[]) => api<BotResponse>(`/api/bots/${bot.user.id}`, { method: 'PATCH', body: { privilegedIntents: list } }),
    onSuccess: ({ bot: updated }) => setBot(updated),
    onError: (err) => Alert.alert(t('developers.intents.title'), errorText(err)),
  });
  const renew = () =>
    Alert.alert(t('developers.bot.renewTitle'), t('developers.bot.renewMessage', { name: bot.user.username }), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('developers.bot.renew'),
        style: 'destructive',
        onPress: () =>
          api<BotSecretResponse>(`/api/bots/${bot.user.id}/token`, { method: 'POST' }).then(
            (res) => {
              setBot(res.bot);
              setToken(res.token);
            },
            (err: unknown) => Alert.alert(t('developers.bot.renew'), errorText(err)),
          ),
      },
    ]);
  return (
    <>
      <Section title={t('developers.bot.title')} hint={t('developers.bot.description')}>
        <LinkRow icon="key" label={t('developers.bot.renew')} hint={t('developers.bot.headerExample')} danger onPress={renew} />
      </Section>
      <Section title={t('developers.intents.title')} hint={t('developers.intents.description')}>
        {privilegedIntents.map((name) => (
          <ToggleRow
            key={name}
            label={t(`developers.intents.${name}.label`)}
            hint={t(`developers.intents.${name}.hint`)}
            value={bot.privilegedIntents.includes(name)}
            onChange={(on) => intents.mutate(on ? [...bot.privilegedIntents, name] : bot.privilegedIntents.filter((n) => n !== name))}
          />
        ))}
      </Section>
      <SecretSheet title={t('developers.bot.tokenTitle')} label={t('developers.bot.tokenLabel')} warning={t('developers.bot.tokenWarning')} secret={token} onClose={() => setToken(null)} />
    </>
  );
}

function OAuth({ bot }: { bot: BotInfo }) {
  const { t } = useTranslation();
  const [secret, setSecret] = useState<string | null>(null);
  const [adding, setAdding] = useState('');
  const [error, setError] = useState<string | undefined>();
  const uris = bot.oauth?.redirectUris ?? [];
  const saveUris = useMutation({
    mutationFn: (list: string[]) => api<BotResponse>(`/api/bots/${bot.user.id}`, { method: 'PATCH', body: { redirectUris: list } }),
    onSuccess: ({ bot: updated }) => {
      setBot(updated);
      setAdding('');
      setError(undefined);
    },
    onError: (err) => setError(Object.values(requestErrors(err))[0] ?? errorText(err)),
  });
  const reset = () => {
    const run = () =>
      api<BotClientSecretResponse>(`/api/bots/${bot.user.id}/client-secret`, { method: 'POST' }).then(
        ({ clientSecret }) => {
          setSecret(clientSecret);
          void queryClient.invalidateQueries({ queryKey: botsKey });
        },
        (err: unknown) => Alert.alert(t('developers.oauth.resetSecret'), errorText(err)),
      );
    if (!bot.oauth?.hasClientSecret) return void run();
    Alert.alert(t('developers.oauth.resetTitle'), t('developers.oauth.resetMessage', { name: bot.user.username }), [
      { text: t('actions.cancel'), style: 'cancel' },
      { text: t('developers.oauth.resetSecret'), style: 'destructive', onPress: () => void run() },
    ]);
  };
  return (
    <Section title={t('developers.oauth.title')} hint={t('developers.oauth.description')}>
      <LinkRow icon="copy" label={t('developers.oauth.clientId')} hint={bot.user.id} onPress={() => void copyText(bot.user.id)} />
      <LinkRow
        icon="key"
        label={t(bot.oauth?.hasClientSecret ? 'developers.oauth.resetSecret' : 'developers.oauth.createSecret')}
        hint={t(bot.oauth?.hasClientSecret ? 'developers.oauth.secretSet' : 'developers.oauth.secretNone')}
        onPress={reset}
      />
      {uris.map((uri) => (
        <LinkRow key={uri} icon="link" label={uri} value={t('developers.mobile.remove')} onPress={() => saveUris.mutate(uris.filter((u) => u !== uri))} />
      ))}
      {uris.length < OAUTH_REDIRECT_URIS_MAX && (
        <View style={block}>
          <Field label={t('developers.oauth.addRedirect')} placeholder={t('developers.oauth.redirectsHint')} value={adding} onChangeText={setAdding} autoCapitalize="none" keyboardType="url" error={error} />
          <Button title={t('developers.oauth.add')} variant="secondary" busy={saveUris.isPending} disabled={!adding.trim()} onPress={() => saveUris.mutate([...uris, adding.trim()])} />
        </View>
      )}
      <SecretSheet title={t('developers.oauth.secretTitle')} label={t('developers.oauth.secretLabel')} warning={t('developers.oauth.secretWarning')} secret={secret} onClose={() => setSecret(null)} />
    </Section>
  );
}

function Install({ bot }: { bot: BotInfo }) {
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const [permissions, setPermissions] = useState(Permission.VIEW_CHANNEL | Permission.SEND_MESSAGES);
  const path = `/oauth2/authorize?client_id=${bot.user.id}&permissions=${permissions}`;
  const url = `${apiUrl}${path}`;
  const toggle = (bit: bigint, on: boolean) => setPermissions((current) => (on ? current | bit : current & ~bit & ALL_PERMISSIONS));
  return (
    <>
      <Section title={t('developers.install.title')} hint={bot.public ? t('developers.install.description') : t('developers.install.privateNote')}>
        <LinkRow icon="copy" label={t('developers.install.link')} hint={url} onPress={() => void copyText(url)} />
        <LinkRow icon="share" label={t('developers.mobile.share')} onPress={() => void shareText(url)} />
        <LinkRow
          icon="external"
          label={t('developers.install.open')}
          onPress={() => router.push({ pathname: '/oauth2/authorize', params: { client_id: bot.user.id, permissions: String(permissions) } })}
        />
      </Section>
      {permissionGroups.map((group) => (
        <Section key={group.key} title={`${t('developers.install.permissions')} · ${t(`permissions.groups.${group.key}`)}`}>
          {group.names.map((name) => (
            <ToggleRow key={name} label={t(`permissions.${name}.label`)} value={(permissions & Permission[name]) !== 0n} onChange={(on) => toggle(Permission[name], on)} />
          ))}
        </Section>
      ))}
      <Text style={settingsStyles.sectionHint}>{path}</Text>
    </>
  );
}

function Servers({ bot }: { bot: BotInfo }) {
  const { t } = useTranslation();
  const serversKey = ['bots', bot.user.id, 'servers'];
  const servers = useQuery({ queryKey: serversKey, queryFn: async () => (await api<BotServersResponse>(`/api/bots/${bot.user.id}/servers`)).servers });
  const add = (serverId: string) =>
    api<void>(`/api/servers/${serverId}/bots`, { method: 'POST', body: { botId: bot.user.id } }).then(
      () => void queryClient.invalidateQueries({ queryKey: serversKey }),
      (err: unknown) => Alert.alert(t('developers.servers.add'), errorText(err)),
    );
  return (
    <Section title={t('developers.tabs.servers')} hint={t('developers.servers.description')}>
      {servers.isPending && <ListSkeleton rows={2} />}
      {servers.isError && <ErrorText>{errorText(servers.error)}</ErrorText>}
      {servers.data?.length === 0 && <Note text={t('developers.servers.empty')} />}
      {servers.data?.map(({ server, added }) =>
        added ? (
          <Line key={server.id} leading={<ServerIcon server={server} size={28} />} label={server.name} value={t('developers.servers.added')} />
        ) : (
          <LinkRow key={server.id} leading={<ServerIcon server={server} size={28} />} label={server.name} value={t('developers.servers.add')} onPress={() => void add(server.id)} />
        ),
      )}
    </Section>
  );
}

function Commands({ bot }: { bot: BotInfo }) {
  const { t } = useTranslation();
  const commands = useQuery({
    queryKey: ['bots', bot.user.id, 'commands'],
    queryFn: async () => (await api<BotCommandsResponse>(`/api/bots/${bot.user.id}/commands`)).commands,
  });
  return (
    <Section title={t('developers.commandList.title')} hint={t('developers.commandList.description')}>
      {commands.isPending && <ListSkeleton rows={2} />}
      {commands.isError && <ErrorText>{errorText(commands.error)}</ErrorText>}
      {commands.data?.length === 0 && <Note text={t('developers.commandList.empty')} />}
      {commands.data?.map((command) => (
        <Line
          key={command.id}
          label={command.type === 'chatInput' ? `/${command.name}` : command.name}
          hint={[command.description, command.serverId ? t('developers.commandList.serverOnly') : null].filter(Boolean).join(' · ')}
        />
      ))}
    </Section>
  );
}

export default function DeveloperApplication() {
  const { t } = useTranslation();
  const { botId } = useLocalSearchParams<{ botId: string }>();
  const bots = useBots();
  const bot = bots.data?.find((b) => b.user.id === botId);
  const remove = () =>
    bot &&
    Alert.alert(t('developers.general.deleteTitle'), t('developers.general.deleteMessage', { name: bot.user.username }), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('developers.general.delete'),
        style: 'destructive',
        onPress: () =>
          api<void>(`/api/bots/${bot.user.id}`, { method: 'DELETE' }).then(
            async () => {
              await queryClient.invalidateQueries({ queryKey: botsKey });
              router.back();
            },
            (err: unknown) => Alert.alert(t('developers.general.delete'), errorText(err)),
          ),
      },
    ]);

  if (bots.isPending) {
    return (
      <SettingsScreen title={t('developers.apps.title')}>
        <ListSkeleton avatar rows={3} />
      </SettingsScreen>
    );
  }
  if (!bot) {
    return (
      <SettingsScreen title={t('developers.apps.title')}>
        {bots.isError ? <ErrorText>{errorText(bots.error)}</ErrorText> : <EmptyState title={t('developers.apps.notFound')} />}
      </SettingsScreen>
    );
  }
  return (
    <SettingsScreen title={bot.user.username} subtitle={t(bot.public ? 'developers.general.publicShort' : 'developers.general.privateShort')}>
      <General key={`general-${bot.user.id}`} bot={bot} />
      <Interactions bot={bot} />
      <BotToken bot={bot} />
      <OAuth bot={bot} />
      <Install bot={bot} />
      <Servers bot={bot} />
      <Commands bot={bot} />
      <Section hint={t('developers.general.deleteHint')}>
        <LinkRow icon="trash" label={t('developers.general.delete')} danger onPress={remove} />
      </Section>
    </SettingsScreen>
  );
}
