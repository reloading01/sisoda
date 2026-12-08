import {
  DISCORD_IMPORT_MAX_BYTES,
  type DiscordGuildChannelsResponse,
  type DiscordImport,
  type DiscordImportResponse,
  type DiscordImportsResponse,
  type DiscordLinkResponse,
  type ServerDetail,
} from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import * as DocumentPicker from 'expo-document-picker';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import { Alert } from '../../../dialog';
import { api, errorText, queryClient, upload } from '../../../api';
import { LinkRow, Option, Section, SettingsScreen, useSettingsStyles } from '../../../components/SettingsList';
import { Button, ErrorText, ListSkeleton, openWeb, ServerIcon, Sheet, SheetHeader, SheetScroll } from '../../../components/ui';
import { messagesKey } from '../../../chat';
import { apiUrl } from '../../../config';
import { formatBytes, formatDateTime } from '../../../format';
import { SettingsGate } from '../../../serverSettings';
import { Hint } from '../../../serverTools';
import { font, fonts, makeStyles, radius, space, useColors } from '../../../theme';

const active = (row: DiscordImport) => row.status === 'PENDING' || row.status === 'RUNNING';
const importChannels = (server: ServerDetail) => server.channels.filter((c) => (c.type === 'TEXT' || c.type === 'ANNOUNCEMENT') && !c.archived);
const importsKey = (serverId: string) => ['discordImports', serverId];
const linkKey = (serverId: string) => ['discordLink', serverId];
const maxMb = DISCORD_IMPORT_MAX_BYTES / 1024 / 1024;
const addRows = (serverId: string, added: DiscordImport[]) =>
  queryClient.setQueryData<DiscordImport[]>(importsKey(serverId), (rows) => [...added, ...(rows ?? [])]);

function PickSheet({
  title,
  visible,
  options,
  value,
  onPick,
  onClose,
}: {
  title: string;
  visible: boolean;
  options: { value: string; label: string }[];
  value: string;
  onPick: (value: string) => void;
  onClose: () => void;
}) {
  return (
    <Sheet visible={visible} onClose={onClose}>
      <SheetHeader title={title} />
      <SheetScroll>
        {options.map((option) => (
          <Option
            key={option.value}
            label={option.label}
            selected={option.value === value}
            onPress={() => {
              onPick(option.value);
              onClose();
            }}
          />
        ))}
      </SheetScroll>
    </Sheet>
  );
}

function GuildChannels({ server, activeChannelIds }: { server: ServerDetail; activeChannelIds: string[] }) {
  const { t } = useTranslation();
  const channels = useQuery({
    queryKey: [...linkKey(server.id), 'channels'],
    queryFn: async () => (await api<DiscordGuildChannelsResponse>(`/api/servers/${server.id}/discord-link/channels`)).channels,
  });
  // Discord channel id -> "new", "skip" or a Sisoda channel id; unset means "new".
  const [targets, setTargets] = useState<Record<string, string>>({});
  const [picking, setPicking] = useState<string | null>(null);
  const start = useMutation({
    mutationFn: (picked: { discordChannelId: string; target: string }[]) =>
      api<DiscordImportsResponse>(`/api/servers/${server.id}/discord-link/imports`, { method: 'POST', body: { channels: picked } }),
    onSuccess: ({ imports }) => {
      addRows(server.id, imports);
      setTargets({});
    },
  });
  const existing = importChannels(server);
  const list = channels.data ?? [];
  const picked = list.map((c) => ({ discordChannelId: c.id, target: targets[c.id] ?? 'new' })).filter((p) => p.target !== 'skip');
  const busy = picked.some((p) => activeChannelIds.includes(p.target));
  const pickingChannel = list.find((c) => c.id === picking);
  const targetLabel = (discordName: string, target: string) =>
    target === 'new'
      ? t('serverAdmin.discordImport.bot.newChannel', { name: discordName })
      : target === 'skip'
        ? t('serverAdmin.discordImport.bot.skip')
        : `#${existing.find((c) => c.id === target)?.name ?? ''}`;

  if (channels.isPending) return <ListSkeleton rows={3} />;
  if (channels.isError) return <ErrorText>{errorText(channels.error)}</ErrorText>;
  return (
    <Section title={t('serverAdmin.discordImport.bot.channelsLabel')} hint={t('serverAdmin.discordImport.bot.channelsHint')}>
      {list.length === 0 && <Hint>{t('serverAdmin.discordImport.bot.noChannels')}</Hint>}
      {list.map((c) => (
        <LinkRow
          key={c.id}
          icon="hash"
          label={`#${c.name}${c.category ? ` · ${c.category}` : ''}`}
          hint={targetLabel(c.name, targets[c.id] ?? 'new')}
          onPress={() => setPicking(c.id)}
        />
      ))}
      {list.length > 0 && (
        <View style={{ padding: space.lg, gap: space.sm }}>
          {busy && <Hint>{t('serverAdmin.discordImport.history.busy')}</Hint>}
          <Button
            title={t('serverAdmin.discordImport.bot.importAll')}
            busy={start.isPending}
            disabled={picked.length === 0 || busy}
            onPress={() => start.mutate(picked)}
          />
          {start.error && <ErrorText>{errorText(start.error)}</ErrorText>}
        </View>
      )}
      <PickSheet
        title={pickingChannel ? t('serverAdmin.discordImport.bot.targetLabel', { name: pickingChannel.name }) : ''}
        visible={pickingChannel !== undefined}
        value={pickingChannel ? (targets[pickingChannel.id] ?? 'new') : 'new'}
        options={
          pickingChannel
            ? [
                { value: 'new', label: t('serverAdmin.discordImport.bot.newChannel', { name: pickingChannel.name }) },
                ...existing.map((s) => ({ value: s.id, label: `#${s.name}` })),
                { value: 'skip', label: t('serverAdmin.discordImport.bot.skip') },
              ]
            : []
        }
        onPick={(value) => pickingChannel && setTargets((all) => ({ ...all, [pickingChannel.id]: value }))}
        onClose={() => setPicking(null)}
      />
    </Section>
  );
}

// Linking needs Discord's sign-in page to come back to a browser signed in to Sisoda, so it happens on the web;
// this screen notices the new link by asking again every few seconds.
function BotImport({ server, link, activeChannelIds }: { server: ServerDetail; link: DiscordLinkResponse; activeChannelIds: string[] }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [waiting, setWaiting] = useState(false);
  useQuery({
    queryKey: linkKey(server.id),
    queryFn: () => api<DiscordLinkResponse>(`/api/servers/${server.id}/discord-link`),
    enabled: waiting && !link.link,
    refetchInterval: 3000,
  });
  const unlink = () =>
    Alert.alert(t('serverAdmin.discordImport.bot.unlinkTitle'), t('serverAdmin.discordImport.bot.unlinkMessage', { name: link.link?.guildName ?? '' }), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('serverAdmin.discordImport.bot.unlink'),
        style: 'destructive',
        onPress: () =>
          api<void>(`/api/servers/${server.id}/discord-link`, { method: 'DELETE' }).then(
            () => {
              queryClient.setQueryData<DiscordLinkResponse>(linkKey(server.id), { enabled: true, link: null });
              void queryClient.invalidateQueries({ queryKey: importsKey(server.id) });
              setWaiting(false);
            },
            (err: unknown) => Alert.alert(t('serverAdmin.discordImport.bot.unlink'), errorText(err)),
          ),
      },
    ]);

  if (!link.link) {
    return (
      <Section title={t('serverAdmin.discordImport.bot.title')} hint={t('serverAdmin.discordImport.bot.permissions')}>
        <View style={styles.block}>
          <Hint>{t('serverAdmin.discordImport.bot.description')}</Hint>
          <Button
            title={t('serverAdmin.discordImport.bot.connectOnWeb')}
            onPress={() => {
              setWaiting(true);
              void openWeb(`${apiUrl}/app/servers/${server.id}/settings/discord-import`);
            }}
          />
          {waiting && <Hint>{t('serverAdmin.discordImport.bot.waitingWeb')}</Hint>}
        </View>
      </Section>
    );
  }
  const guild = link.link;
  return (
    <>
      <Section title={t('serverAdmin.discordImport.bot.linkedTitle')}>
        <View style={styles.guild}>
          <ServerIcon server={{ name: guild.guildName, iconUrl: guild.iconUrl }} size={36} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={styles.guildName}>
              {guild.guildName}
            </Text>
            <Text style={styles.meta}>{t('serverAdmin.discordImport.bot.linkedAt', { date: formatDateTime(guild.linkedAt) })}</Text>
          </View>
        </View>
        <LinkRow icon="close" label={t('serverAdmin.discordImport.bot.unlink')} danger onPress={unlink} />
      </Section>
      <GuildChannels server={server} activeChannelIds={activeChannelIds} />
    </>
  );
}

function FileImport({ server, advanced, activeChannelIds }: { server: ServerDetail; advanced: boolean; activeChannelIds: string[] }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const channels = importChannels(server);
  const [channelId, setChannelId] = useState('');
  const [file, setFile] = useState<{ uri: string; name: string; size: number } | null>(null);
  const [tooBig, setTooBig] = useState(false);
  const [picking, setPicking] = useState(false);
  const send = useMutation({
    mutationFn: ({ target, picked }: { target: string; picked: { uri: string; name: string } }) => {
      const body = new FormData();
      body.append('channelId', target);
      body.append('file', { uri: picked.uri, name: picked.name, type: 'application/json' } as unknown as Blob);
      return upload<DiscordImportResponse>(`/api/servers/${server.id}/discord-imports`, body);
    },
    onSuccess: ({ import: row }) => {
      addRows(server.id, [row]);
      setFile(null);
    },
  });
  const target = channelId || channels[0]?.id || '';
  const busy = activeChannelIds.includes(target);
  const pick = async () => {
    const result = await DocumentPicker.getDocumentAsync({ type: ['application/json', 'text/plain', '*/*'], copyToCacheDirectory: true });
    if (result.canceled) return;
    const asset = result.assets[0]!;
    const big = (asset.size ?? 0) > DISCORD_IMPORT_MAX_BYTES;
    setTooBig(big);
    setFile(big ? null : { uri: asset.uri, name: asset.name, size: asset.size ?? 0 });
    send.reset();
  };

  return (
    <Section title={advanced ? t('serverAdmin.discordImport.history.fileTitle') : undefined} hint={t('serverAdmin.discordImport.history.howTo')}>
      {channels.length === 0 ? (
        <View style={styles.block}>
          <Hint>{t('serverAdmin.discordImport.history.noChannels')}</Hint>
        </View>
      ) : (
        <>
          <LinkRow
            icon="hash"
            label={t('serverAdmin.discordImport.history.channel')}
            value={`#${channels.find((c) => c.id === target)?.name ?? ''}`}
            onPress={() => setPicking(true)}
          />
          <LinkRow
            icon="file"
            label={t('serverAdmin.discordImport.history.pick')}
            hint={file ? `${file.name} · ${formatBytes(file.size)}` : t('serverAdmin.discordImport.history.noFile', { mb: maxMb })}
            onPress={() => void pick().catch((err: unknown) => Alert.alert(t('serverAdmin.discordImport.history.pick'), errorText(err)))}
          />
          <View style={styles.block}>
            {busy && <Hint>{t('serverAdmin.discordImport.history.busy')}</Hint>}
            <Button
              title={t('serverAdmin.discordImport.history.start')}
              variant={advanced ? 'secondary' : 'primary'}
              busy={send.isPending}
              disabled={!file || busy}
              onPress={() => file && send.mutate({ target, picked: file })}
            />
            {tooBig && <ErrorText>{t('serverAdmin.discordImport.history.tooBig', { mb: maxMb })}</ErrorText>}
            {send.error && <ErrorText>{errorText(send.error)}</ErrorText>}
          </View>
          <PickSheet
            title={t('serverAdmin.discordImport.history.channel')}
            visible={picking}
            value={target}
            options={channels.map((c) => ({ value: c.id, label: `#${c.name}` }))}
            onPick={setChannelId}
            onClose={() => setPicking(false)}
          />
        </>
      )}
    </Section>
  );
}

function ImportRow({ row, channelName }: { row: DiscordImport; channelName: string | null }) {
  const styles = useStyles();
  const colors = useColors();
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const counts = [
    row.duplicates > 0 && t('serverAdmin.discordImport.history.duplicates', { count: row.duplicates }),
    row.skipped > 0 && t('serverAdmin.discordImport.history.skipped', { count: row.skipped }),
    row.limitReached && t('serverAdmin.discordImport.history.limit'),
  ].filter((text): text is string => !!text);
  return (
    <View style={[settingsStyles.row, styles.importRow]}>
      <Text numberOfLines={1} style={settingsStyles.rowText}>
        {row.fileName}
        <Text style={styles.meta}> → {channelName ? `#${channelName}` : t('serverAdmin.discordImport.history.channelGone')}</Text>
      </Text>
      <Text style={styles.meta}>
        {formatDateTime(row.createdAt)}
        {row.sourceChannel ? ` · ${t('serverAdmin.discordImport.history.source', { name: row.sourceChannel })}` : ''}
      </Text>
      {active(row) ? (
        <>
          <View
            style={styles.bar}
            accessibilityRole="progressbar"
            accessibilityLabel={t('serverAdmin.discordImport.history.progressLabel', { file: row.fileName })}
            accessibilityValue={{ min: 0, max: 100, now: row.progress }}
          >
            <View style={[styles.barFill, { width: `${row.progress}%` }]} />
          </View>
          <Text style={styles.meta}>
            {row.status === 'PENDING'
              ? t('serverAdmin.discordImport.history.status.PENDING')
              : t('serverAdmin.discordImport.history.running', { percent: row.progress, count: row.imported })}
          </Text>
        </>
      ) : row.status === 'DONE' ? (
        <Text style={[styles.meta, { color: colors.success }]}>
          {[t('serverAdmin.discordImport.history.done', { count: row.imported }), ...counts].join(' · ')}
        </Text>
      ) : (
        <Text style={[styles.meta, { color: colors.danger }]}>{t(`serverAdmin.discordImport.history.error.${row.error ?? 'INTERNAL'}`)}</Text>
      )}
    </View>
  );
}

function ImportSettings({ server }: { server: ServerDetail }) {
  const { t } = useTranslation();
  const imports = useQuery({
    queryKey: importsKey(server.id),
    queryFn: async () => (await api<DiscordImportsResponse>(`/api/servers/${server.id}/discord-imports`)).imports,
    refetchInterval: (query) => (query.state.data?.some(active) ? 1500 : false),
  });
  const link = useQuery({ queryKey: linkKey(server.id), queryFn: () => api<DiscordLinkResponse>(`/api/servers/${server.id}/discord-link`) });

  // A finished import changes the channel's history under any pages loaded before it.
  const seenActive = useRef(new Set<string>());
  useEffect(() => {
    for (const row of imports.data ?? []) {
      if (active(row)) seenActive.current.add(row.id);
      else if (seenActive.current.delete(row.id) && row.status === 'DONE' && row.channelId) {
        void queryClient.invalidateQueries({ queryKey: messagesKey(row.channelId) });
      }
    }
  }, [imports.data]);

  const rows = imports.data ?? [];
  const activeChannelIds = rows.filter(active).flatMap((r) => r.channelId ?? []);
  const bot = link.data?.enabled;
  return (
    <SettingsScreen title={t('serverAdmin.discordImport.history.title')} subtitle={t('serverAdmin.discordImport.history.description')}>
      <Hint>{t('serverAdmin.discordImport.history.note')}</Hint>
      {link.isPending && <ListSkeleton rows={2} />}
      {bot && link.data && <BotImport server={server} link={link.data} activeChannelIds={activeChannelIds} />}
      {!link.isPending && <FileImport server={server} advanced={!!bot} activeChannelIds={activeChannelIds} />}
      {rows.length > 0 && (
        <Section title={t('serverAdmin.discordImport.history.listLabel')}>
          {rows.map((row) => (
            <ImportRow key={row.id} row={row} channelName={server.channels.find((c) => c.id === row.channelId)?.name ?? null} />
          ))}
        </Section>
      )}
      {(imports.error ?? link.error) && <ErrorText>{errorText(imports.error ?? link.error)}</ErrorText>}
    </SettingsScreen>
  );
}

export default function DiscordImportSettings() {
  const { t } = useTranslation();
  return (
    <SettingsGate section="discord-import" title={t('serverAdmin.discordImport.history.title')}>
      {(server) => <ImportSettings server={server} />}
    </SettingsGate>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  block: { padding: space.lg, gap: space.sm },
  guild: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.md },
  guildName: { color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
  meta: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular },
  importRow: { flexDirection: 'column', alignItems: 'stretch', gap: 3 },
  bar: { height: 4, borderRadius: radius.sm, backgroundColor: colors.sunken, overflow: 'hidden', marginTop: space.xs },
  barFill: { height: '100%', backgroundColor: colors.accent },
}));
