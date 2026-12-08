import {
  DISCORD_IMPORT_MAX_BYTES,
  type DiscordAuthorizeResponse,
  normalizeTextChannelName,
  type DiscordGuildChannel,
  type DiscordGuildChannelsResponse,
  type DiscordImport,
  type DiscordImportResponse,
  type DiscordImportsResponse,
  type DiscordLinkResponse,
  type ServerDetail,
} from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams, useSearchParams } from 'react-router';
import { api, queryClient, upload } from '../api';
import { messagesKey } from '../chat';
import { formatBytes, formatDateTime } from '../format';
import { serverKeys, useServer } from '../servers';
import { ConfirmDialog, dangerOutlineButton, FormError, inputClass, primaryButton, secondaryButton, SelectField, ServerIcon } from '../ui';
import { Section } from './settings';

const active = (row: DiscordImport) => row.status === 'PENDING' || row.status === 'RUNNING';
const importChannels = (server: ServerDetail) => server.channels.filter((c) => (c.type === 'TEXT' || c.type === 'ANNOUNCEMENT') && !c.archived);
const sameName = (a: string, b: string) => a.trim().toLocaleLowerCase('tr-TR') === b.trim().toLocaleLowerCase('tr-TR');

// The Sisoda channel a Discord channel most likely is (a server made from its template has them all):
// same name, preferably in the category named like the Discord one.
function matchingChannel(source: DiscordGuildChannel, server: ServerDetail) {
  const name = normalizeTextChannelName(source.name);
  const candidates = importChannels(server).filter((c) => c.name === name);
  const categoryName = (id: string | null) => server.categories.find((c) => c.id === id)?.name;
  return candidates.find((c) => source.category && sameName(categoryName(c.categoryId) ?? '', source.category)) ?? candidates[0] ?? null;
}

const addRows = (serverId: string, added: DiscordImport[]) =>
  queryClient.setQueryData<DiscordImport[]>(serverKeys.discordImports(serverId), (rows) => [...added, ...(rows ?? [])]);

export function ServerDiscordImportSettings() {
  const { serverId = '' } = useParams();
  const server = useServer(serverId).data;
  if (!server) return null;
  return <ImportSettings server={server} />;
}

function ImportSettings({ server }: { server: ServerDetail }) {
  const { t } = useTranslation('discovery');
  const imports = useQuery({
    queryKey: serverKeys.discordImports(server.id),
    queryFn: async () => (await api<DiscordImportsResponse>(`/api/servers/${server.id}/discord-imports`)).imports,
    refetchInterval: (query) => (query.state.data?.some(active) ? 1500 : false),
  });
  const link = useQuery({
    queryKey: serverKeys.discordLink(server.id),
    queryFn: () => api<DiscordLinkResponse>(`/api/servers/${server.id}/discord-link`),
  });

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
  const bot = link.data?.enabled;
  return (
    <Section title={t('history.title')} description={t('history.description')}>
      <p className="-mt-2 text-xs text-faint">{t('history.note')}</p>
      {bot && <BotImport server={server} link={link.data!} activeChannelIds={rows.filter(active).flatMap((r) => r.channelId ?? [])} />}
      <FileImport server={server} sub={!!bot} activeChannelIds={rows.filter(active).flatMap((r) => r.channelId ?? [])} />
      {rows.length > 0 && (
        <section aria-label={t('history.listLabel')} className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold tracking-wide text-faint uppercase">{t('history.listLabel')}</h3>
          <ul className="flex flex-col divide-y divide-border rounded-lg border border-border bg-surface">
            {rows.map((row) => (
              <ImportRow key={row.id} row={row} channelName={server.channels.find((c) => c.id === row.channelId)?.name ?? null} />
            ))}
          </ul>
        </section>
      )}
      <FormError message={imports.error?.message ?? link.error?.message} />
    </Section>
  );
}

function BotImport({ server, link, activeChannelIds }: { server: ServerDetail; link: DiscordLinkResponse; activeChannelIds: string[] }) {
  const { t } = useTranslation('discovery');
  const [searchParams, setSearchParams] = useSearchParams();
  const [waiting, setWaiting] = useState(false);
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const linkKey = serverKeys.discordLink(server.id);

  // While Discord is open in another tab, the link shows up here once that tab finishes it.
  useQuery({
    queryKey: linkKey,
    queryFn: () => api<DiscordLinkResponse>(`/api/servers/${server.id}/discord-link`),
    enabled: waiting && !link.link,
    refetchInterval: 2000,
  });

  const connect = useMutation({
    mutationFn: async () => {
      // Opened before the request so the browser treats it as the click's own window, not a popup.
      const tab = window.open('', '_blank');
      if (tab) tab.opener = null;
      try {
        const { url } = await api<DiscordAuthorizeResponse>(`/api/servers/${server.id}/discord-link/authorize`, { method: 'POST' });
        if (tab) tab.location.href = url;
        else window.location.assign(url);
        setWaiting(true);
      } catch (err) {
        tab?.close();
        throw err;
      }
    },
  });

  // Discord sends the browser back here with code and state; this page finishes the link as the signed-in manager.
  const finish = useMutation({
    mutationFn: (body: { code: string; state: string }) => api<DiscordLinkResponse>(`/api/servers/${server.id}/discord-link`, { method: 'POST', body }),
    onSuccess: (data) => queryClient.setQueryData(linkKey, data),
  });
  const code = searchParams.get('code');
  const state = searchParams.get('state');
  const cancelled = searchParams.get('discordLink') === 'cancelled';
  const finishing = useRef(false);
  useEffect(() => {
    if (!code || !state || finishing.current) return;
    finishing.current = true;
    finish.mutate({ code, state });
    setSearchParams({}, { replace: true });
  }, [code, state, finish, setSearchParams]);

  const unlink = useMutation({
    mutationFn: () => api<void>(`/api/servers/${server.id}/discord-link`, { method: 'DELETE' }),
    onSuccess: () => {
      queryClient.setQueryData<DiscordLinkResponse>(linkKey, { enabled: true, link: null });
      void queryClient.invalidateQueries({ queryKey: serverKeys.discordImports(server.id) });
      setConfirmUnlink(false);
      setWaiting(false);
    },
  });

  if (!link.link) {
    return (
      <Section sub title={t('bot.title')} description={t('bot.description')}>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className={primaryButton} disabled={connect.isPending || finish.isPending} onClick={() => connect.mutate()}>
            {finish.isPending ? t('bot.finishing') : t('bot.connect')}
          </button>
          {waiting && <p className="text-xs text-faint">{t('bot.waiting')}</p>}
        </div>
        <p className="-mt-2 text-xs text-faint">{t('bot.permissions')}</p>
        {cancelled && !waiting && <p className="text-sm text-muted">{t('bot.cancelled')}</p>}
        <FormError message={connect.error?.message ?? finish.error?.message} />
      </Section>
    );
  }

  const guild = link.link;
  return (
    <Section sub title={t('bot.linkedTitle')}>
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface px-3 py-2.5">
        <ServerIcon server={{ name: guild.guildName, iconUrl: guild.iconUrl }} small />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">{guild.guildName}</p>
          <p className="text-xs text-faint">{t('bot.linkedAt', { date: formatDateTime(guild.linkedAt) })}</p>
        </div>
        <button type="button" className={dangerOutlineButton} onClick={() => setConfirmUnlink(true)}>
          {t('bot.unlink')}
        </button>
      </div>
      <GuildChannels server={server} activeChannelIds={activeChannelIds} />
      {confirmUnlink && (
        <ConfirmDialog
          title={t('bot.unlinkTitle')}
          message={t('bot.unlinkMessage', { name: guild.guildName })}
          confirmLabel={t('bot.unlink')}
          pending={unlink.isPending}
          error={unlink.error?.message}
          onConfirm={() => unlink.mutate()}
          onClose={() => setConfirmUnlink(false)}
        />
      )}
    </Section>
  );
}

function GuildChannels({ server, activeChannelIds }: { server: ServerDetail; activeChannelIds: string[] }) {
  const { t } = useTranslation('discovery');
  const channels = useQuery({
    queryKey: [...serverKeys.discordLink(server.id), 'channels'],
    queryFn: async () => (await api<DiscordGuildChannelsResponse>(`/api/servers/${server.id}/discord-link/channels`)).channels,
  });
  // Discord channel id -> "new", "skip" or a Sisoda channel id; unset means the matching channel, else "new".
  const [targets, setTargets] = useState<Record<string, string>>({});
  const categoryName = (id: string | null) => server.categories.find((c) => c.id === id)?.name ?? null;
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
  const matches = new Map(list.map((c) => [c.id, matchingChannel(c, server)]));
  const targetOf = (c: DiscordGuildChannel) => targets[c.id] ?? matches.get(c.id)?.id ?? 'new';
  const picked = list.map((c) => ({ discordChannelId: c.id, target: targetOf(c) })).filter((p) => p.target !== 'skip');
  const busy = picked.some((p) => activeChannelIds.includes(p.target));

  if (channels.isPending) return <p className="text-sm text-muted">{t('bot.loadingChannels')}</p>;
  return (
    <div className="flex flex-col gap-3">
      {list.length === 0 ? (
        <p className="text-sm text-muted">{channels.error ? null : t('bot.noChannels')}</p>
      ) : (
        <>
          <p className="text-sm text-muted">{t('bot.channelsHint')}</p>
          <ul aria-label={t('bot.channelsLabel')} className="flex flex-col divide-y divide-border rounded-lg border border-border">
            {list.map((c) => {
              const match = matches.get(c.id);
              const target = targetOf(c);
              const place = (category: string | null, name: string) => (category ? `${category} / #${name}` : `#${name}`);
              return (
                <li key={c.id} className="flex flex-col gap-2 px-3 py-2 sm:flex-row sm:items-center sm:gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">#{c.name}</p>
                    {c.category && <p className="truncate text-xs text-faint">{c.category}</p>}
                    {match && target === match.id && (
                      <p className="truncate text-xs text-muted">{t('bot.matched', { place: place(categoryName(match.categoryId), match.name) })}</p>
                    )}
                  </div>
                  <select
                    aria-label={t('bot.targetLabel', { name: c.name })}
                    className={`${inputClass} sm:w-72`}
                    value={target}
                    onChange={(e) => setTargets((all) => ({ ...all, [c.id]: e.target.value }))}
                  >
                    <option value="new">{t('bot.newChannel', { place: place(c.category, normalizeTextChannelName(c.name)) })}</option>
                    {existing.map((s) => (
                      <option key={s.id} value={s.id}>
                        {place(categoryName(s.categoryId), s.name)}
                      </option>
                    ))}
                    <option value="skip">{t('bot.skip')}</option>
                  </select>
                </li>
              );
            })}
          </ul>
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className={primaryButton} disabled={picked.length === 0 || busy || start.isPending} onClick={() => start.mutate(picked)}>
              {t('bot.importAll')}
            </button>
            {busy && <p className="text-xs text-faint">{t('history.busy')}</p>}
          </div>
        </>
      )}
      <FormError message={channels.error?.message ?? start.error?.message} />
    </div>
  );
}

function FileImport({ server, sub, activeChannelIds }: { server: ServerDetail; sub: boolean; activeChannelIds: string[] }) {
  const { t } = useTranslation('discovery');
  const channels = importChannels(server);
  const [channelId, setChannelId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [tooBig, setTooBig] = useState(false);
  const [uploaded, setUploaded] = useState<number | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const send = useMutation({
    mutationFn: (body: FormData) =>
      upload<DiscordImportResponse>(`/api/servers/${server.id}/discord-imports`, body, { onProgress: (fraction) => setUploaded(fraction) }),
    onSuccess: ({ import: row }) => {
      addRows(server.id, [row]);
      setFile(null);
      if (fileInput.current) fileInput.current.value = '';
    },
    onSettled: () => setUploaded(null),
  });
  const target = channelId || channels[0]?.id || '';
  const busy = activeChannelIds.includes(target);

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!file || !target) return;
    const body = new FormData();
    body.append('channelId', target);
    body.append('file', file);
    send.mutate(body);
  }

  const content =
    channels.length === 0 ? (
      <p className="text-sm text-muted">{t('history.noChannels')}</p>
    ) : (
      <form noValidate onSubmit={submit} className="flex flex-col gap-4">
        <SelectField label={t('history.channel')} value={target} onChange={(e) => setChannelId(e.target.value)}>
          {channels.map((c) => (
            <option key={c.id} value={c.id}>
              #{c.name}
            </option>
          ))}
        </SelectField>
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium text-muted">{t('history.file')}</span>
          <div className="flex flex-wrap items-center gap-3">
            <label className={`${secondaryButton} cursor-pointer`}>
              {t('history.pick')}
              <input
                ref={fileInput}
                type="file"
                accept=".json,application/json"
                className="sr-only"
                aria-label={t('history.file')}
                onChange={(e) => {
                  const picked = e.target.files?.[0] ?? null;
                  setTooBig(!!picked && picked.size > DISCORD_IMPORT_MAX_BYTES);
                  setFile(picked && picked.size <= DISCORD_IMPORT_MAX_BYTES ? picked : null);
                  send.reset();
                }}
              />
            </label>
            <span className="min-w-0 truncate text-sm text-muted">
              {file ? `${file.name} · ${formatBytes(file.size)}` : t('history.noFile', { mb: DISCORD_IMPORT_MAX_BYTES / 1024 / 1024 })}
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" className={sub ? secondaryButton : primaryButton} disabled={!file || busy || send.isPending}>
            {send.isPending ? t('history.uploading', { percent: Math.round((uploaded ?? 0) * 100) }) : t('history.start')}
          </button>
          {busy && <p className="text-xs text-faint">{t('history.busy')}</p>}
        </div>
        <FormError message={tooBig ? t('history.tooBig', { mb: DISCORD_IMPORT_MAX_BYTES / 1024 / 1024 }) : send.error?.message} />
      </form>
    );
  return (
    <Section sub title={sub ? t('history.fileTitle') : undefined} description={t('history.howTo')}>
      {content}
    </Section>
  );
}

function ImportRow({ row, channelName }: { row: DiscordImport; channelName: string | null }) {
  const { t } = useTranslation('discovery');
  const counts = [
    row.duplicates > 0 && t('history.duplicates', { count: row.duplicates }),
    row.skipped > 0 && t('history.skipped', { count: row.skipped }),
    row.limitReached && t('history.limit'),
  ].filter((text): text is string => !!text);
  return (
    <li className="flex flex-col gap-1.5 px-3 py-2.5 text-sm" aria-live="polite">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <p className="min-w-0 truncate font-medium">
          {row.fileName}
          <span className="font-normal text-muted"> → {channelName ? `#${channelName}` : t('history.channelGone')}</span>
        </p>
        <time dateTime={row.createdAt} className="shrink-0 text-xs text-faint">
          {formatDateTime(row.createdAt)}
        </time>
      </div>
      {active(row) ? (
        <>
          <div
            role="progressbar"
            aria-label={t('history.progressLabel', { file: row.fileName })}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={row.progress}
            className="h-1.5 overflow-hidden rounded-full bg-raised"
          >
            <div className="h-full bg-accent transition-[width]" style={{ width: `${row.progress}%` }} />
          </div>
          <p className="text-xs text-muted">
            {row.status === 'PENDING' ? t('history.status.PENDING') : t('history.running', { percent: row.progress, count: row.imported })}
          </p>
        </>
      ) : row.status === 'DONE' ? (
        <>
          <p className="text-muted">
            {t('history.done', { count: row.imported })}
            {row.sourceChannel && <span className="text-faint"> · {t('history.source', { name: row.sourceChannel })}</span>}
          </p>
          {counts.length > 0 && <p className="text-xs text-faint">{counts.join(' · ')}</p>}
        </>
      ) : (
        <p className="text-danger">{t(`history.error.${row.error ?? 'INTERNAL'}`)}</p>
      )}
    </li>
  );
}
