import type { ServerDetail, ServerExportResponse } from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Navigate, useParams } from 'react-router';
import { api, queryClient, useCurrentUser } from '../api';
import { formatBytes, formatDateTime } from '../format';
import { serverKeys, useServer } from '../servers';
import { FormError, primaryButton, secondaryButton, Switch } from '../ui';
import { useServerPatch } from './safety';
import { Section } from './settings';

export function ServerExportSettings() {
  const { serverId = '' } = useParams();
  const server = useServer(serverId).data;
  const me = useCurrentUser();
  if (!server) return null;
  if (server.ownerId !== me.id) return <Navigate to={`/app/servers/${serverId}/settings`} replace />;
  return (
    <div className="flex flex-col gap-8">
      <ExportSection serverId={server.id} />
      <PublicArchiveSection server={server} />
    </div>
  );
}

function ExportSection({ serverId }: { serverId: string }) {
  const { t } = useTranslation('serverAdmin');
  const me = useCurrentUser();
  const state = useQuery({
    queryKey: serverKeys.export(serverId),
    queryFn: () => api<ServerExportResponse>(`/api/servers/${serverId}/exports`),
  });
  const request = useMutation({
    mutationFn: () => api<ServerExportResponse>(`/api/servers/${serverId}/exports`, { method: 'POST' }),
    onSuccess: (data) => queryClient.setQueryData(serverKeys.export(serverId), data),
  });
  // The download is a plain navigation; the request before it renews an expired session cookie.
  const download = useMutation({
    mutationFn: async (exportId: string) => {
      await api<ServerExportResponse>(`/api/servers/${serverId}/exports`);
      window.location.assign(`/api/servers/${serverId}/exports/${exportId}/download`);
    },
  });
  const current = state.data?.export ?? null;
  const mine = current?.requestedById === me.id;
  const busy = current?.status === 'PENDING' || current?.status === 'RUNNING';
  const nextAllowedAt = state.data?.nextAllowedAt ?? null;

  return (
    <Section title={t('archive.exportTitle')} description={t('archive.exportDescription')}>
      <p className="-mt-3 text-xs text-faint">{t('archive.exportNote')}</p>
      {current && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface px-3 py-2.5 text-sm" aria-live="polite">
          <div className="min-w-0 flex-1">
            <p className="font-medium">{t(`archive.status.${current.status}`)}</p>
            {current.status === 'READY' && current.size !== null && current.expiresAt ? (
              <>
                <p className="text-muted">
                  {t('archive.ready', { date: formatDateTime(current.finishedAt ?? current.createdAt), size: formatBytes(current.size), count: current.includedFiles })}
                </p>
                <p className="text-xs text-faint">{t('archive.expires', { date: formatDateTime(current.expiresAt) })}</p>
                {current.skippedFiles > 0 && <p className="text-xs text-faint">{t('archive.skipped', { count: current.skippedFiles })}</p>}
                {!mine && <p className="text-xs text-faint">{t('archive.notMine')}</p>}
              </>
            ) : current.status === 'FAILED' ? (
              <p className="text-muted">{t('archive.failed')}</p>
            ) : (
              <p className="text-muted">{t('archive.requested', { date: formatDateTime(current.createdAt) })}</p>
            )}
          </div>
          {current.status === 'READY' && mine && (
            <button type="button" className={primaryButton} disabled={download.isPending} onClick={() => download.mutate(current.id)}>
              {t('archive.download')}
            </button>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className={current?.status === 'READY' ? secondaryButton : primaryButton}
          disabled={!state.data || busy || !!nextAllowedAt || request.isPending}
          onClick={() => request.mutate()}
        >
          {t('archive.request')}
        </button>
        {nextAllowedAt && !busy && <p className="text-xs text-faint">{t('archive.next', { date: formatDateTime(nextAllowedAt) })}</p>}
      </div>
      <FormError message={state.error?.message ?? request.error?.message ?? download.error?.message} />
    </Section>
  );
}

function PublicArchiveSection({ server }: { server: ServerDetail }) {
  const { t } = useTranslation('serverAdmin');
  const patch = useServerPatch(server.id);
  const archived = server.channels.filter((c) => c.archived && !c.private && !c.nsfw);
  const address = `${window.location.origin}/archive/${server.id}`;
  return (
    <Section title={t('archive.publicTitle')} description={t('archive.publicDescription')}>
      <Switch
        label={t('archive.publicSwitch')}
        checked={server.publicArchive}
        disabled={patch.isPending}
        onChange={(e) => patch.mutate({ publicArchive: e.target.checked })}
      />
      <FormError message={patch.error?.message} />
      {archived.length === 0 ? (
        <p className="text-sm text-muted">{t('archive.publicNone')}</p>
      ) : (
        server.publicArchive && (
          <div className="flex flex-col gap-1 text-sm">
            <span className="text-xs font-semibold text-faint">{t('archive.publicLink')}</span>
            <a href={address} target="_blank" rel="noreferrer" className="break-all text-accent hover:underline">
              {address}
            </a>
          </div>
        )
      )}
    </Section>
  );
}
