import {
  addBotSchema,
  createWebhookSchema,
  displayNameOf,
  hasPermission,
  Permission,
  WEBHOOKS_PER_CHANNEL,
  type Channel,
  type ServerDetail,
  type WebhookInfo,
  type WebhookResponse,
  type WebhookSecretResponse,
  type WebhooksResponse,
} from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useParams } from 'react-router';
import { api, ApiError, queryClient } from '../api';
import { formatDateTime } from '../format';
import { canAny, canManageIntegrations, displayName, serverKeys, useMembers, useServer, webhookChannels } from '../servers';
import {
  Avatar,
  BotBadge,
  ConfirmDialog,
  dangerGhostButton,
  Dialog,
  DialogActions,
  Field,
  FormError,
  ghostButton,
  issuesToFields,
  primaryButton,
  secondaryButton,
  SelectField,
} from '../ui';
import { SecretDialog, useBots } from './developer';
import { Section } from './settings';

const webhookKeys = {
  server: (serverId: string) => ['webhooks', serverId],
  list: (serverId: string, channelId: string | undefined) => ['webhooks', serverId, channelId ?? 'all'],
};

function WebhookDialog({
  server,
  webhook,
  channelId,
  onClose,
  onCreated,
}: {
  server: ServerDetail;
  webhook?: WebhookInfo;
  // Fixed channel (channel settings); otherwise the dialog lets you pick one.
  channelId?: string;
  onClose: () => void;
  onCreated: (url: string) => void;
}) {
  const { t } = useTranslation(['integrations', 'common']);
  const [error, setError] = useState<string | undefined>();
  const channels = webhookChannels(server);
  const save = useMutation({
    mutationFn: async ({ name, channel }: { name: string; channel: string }): Promise<WebhookResponse | WebhookSecretResponse> => {
      if (webhook) {
        return api<WebhookResponse>(`/api/webhooks/${webhook.id}`, {
          method: 'PATCH',
          body: { name, ...(channel !== webhook.channelId && { channelId: channel }) },
        });
      }
      return api<WebhookSecretResponse>(`/api/channels/${channel}/webhooks`, { method: 'POST', body: { name } });
    },
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: webhookKeys.server(server.id) });
      if ('url' in result) onCreated(result.url);
      else onClose();
    },
    onError: (err) => setError(err instanceof ApiError ? err.fields?.name : undefined),
  });

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    save.reset();
    const data = new FormData(e.currentTarget);
    const parsed = createWebhookSchema.safeParse({ name: data.get('name') });
    setError(parsed.success ? undefined : issuesToFields(parsed.error.issues).name);
    const channel = channelId ?? String(data.get('channel') ?? '');
    if (parsed.success && channel) save.mutate({ name: parsed.data.name, channel });
  }

  return (
    <Dialog onClose={onClose} title={webhook ? t('webhooks.edit') : t('webhooks.create')}>
      <form noValidate onSubmit={submit} className="flex flex-col gap-3">
        <Field label={t('webhooks.name')} name="name" autoComplete="off" autoFocus maxLength={80} defaultValue={webhook?.name} error={error} />
        {!channelId && (
          <SelectField label={t('webhooks.channel')} name="channel" defaultValue={webhook?.channelId ?? channels[0]?.id}>
            {channels.map((c) => (
              <option key={c.id} value={c.id}>
                #{c.name}
              </option>
            ))}
          </SelectField>
        )}
        <FormError message={save.error && !error ? save.error.message : null} />
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t('common:actions.cancel')}
          </button>
          <button type="submit" className={primaryButton} disabled={save.isPending}>
            {webhook ? t('common:actions.save') : t('common:actions.create')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

type Pending = { kind: 'edit' | 'renew' | 'delete'; webhook: WebhookInfo };

function WebhookRow({ webhook, onAction }: { webhook: WebhookInfo; onAction: (action: Pending) => void }) {
  const { t } = useTranslation(['integrations', 'common']);
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border py-2.5 last:border-b-0">
      <Avatar user={{ username: webhook.name, avatarUrl: null }} />
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2">
          <span className="truncate font-medium">{webhook.name}</span>
          <BotBadge webhook />
        </p>
        <p className="truncate text-xs text-faint">
          {webhook.createdBy
            ? t('webhooks.createdBy', { name: displayNameOf(webhook.createdBy), date: formatDateTime(webhook.createdAt) })
            : formatDateTime(webhook.createdAt)}
        </p>
      </div>
      <div className="flex flex-wrap gap-1">
        <button type="button" className={ghostButton} onClick={() => onAction({ kind: 'edit', webhook })}>
          {t('common:actions.edit')}
        </button>
        <button type="button" className={ghostButton} onClick={() => onAction({ kind: 'renew', webhook })}>
          {t('webhooks.renew')}
        </button>
        <button type="button" className={dangerGhostButton} onClick={() => onAction({ kind: 'delete', webhook })}>
          {t('common:actions.delete')}
        </button>
      </div>
    </li>
  );
}

// The server-wide list groups webhooks by channel; inside channel settings it shows just that channel.
export function WebhookSettings({ server, channel }: { server: ServerDetail; channel?: Channel }) {
  const { t } = useTranslation(['integrations', 'common']);
  const [creating, setCreating] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const webhooks = useQuery({
    queryKey: webhookKeys.list(server.id, channel?.id),
    queryFn: async () =>
      (await api<WebhooksResponse>(channel ? `/api/channels/${channel.id}/webhooks` : `/api/servers/${server.id}/webhooks`)).webhooks,
  });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: webhookKeys.server(server.id) });
  const renew = useMutation({
    mutationFn: (webhookId: string) => api<WebhookSecretResponse>(`/api/webhooks/${webhookId}/token`, { method: 'POST' }),
    onSuccess: (result) => {
      setPending(null);
      setUrl(result.url);
    },
  });
  const remove = useMutation({
    mutationFn: (webhookId: string) => api<void>(`/api/webhooks/${webhookId}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await invalidate();
      setPending(null);
    },
  });
  const channels = channel ? [channel] : webhookChannels(server);
  const groups = channels
    .map((c) => ({ channel: c, webhooks: (webhooks.data ?? []).filter((w) => w.channelId === c.id) }))
    .filter((group) => channel || group.webhooks.length > 0);
  const full = channel && (webhooks.data?.length ?? 0) >= WEBHOOKS_PER_CHANNEL;

  function open(action: Pending) {
    renew.reset();
    remove.reset();
    setPending(action);
  }

  return (
    <Section sub={!channel} title={t('webhooks.title')} description={t(channel ? 'webhooks.channelDescription' : 'webhooks.description')}>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={primaryButton} disabled={full} onClick={() => setCreating(true)}>
          {t('webhooks.create')}
        </button>
        <Link to={`/developers/docs#${t('webhooks.docsAnchor')}`} className="text-sm text-muted underline underline-offset-2 hover:text-text">
          {t('webhooks.howTo')}
        </Link>
      </div>
      {webhooks.isPending && <p className="text-sm text-muted">{t('common:common.loading')}</p>}
      {webhooks.isError && (
        <div className="flex items-center gap-3">
          <FormError message={webhooks.error.message} />
          <button type="button" className={secondaryButton} onClick={() => webhooks.refetch()}>
            {t('common:actions.retry')}
          </button>
        </div>
      )}
      {webhooks.data?.length === 0 && <p className="text-sm text-muted">{t('webhooks.empty')}</p>}
      {webhooks.data &&
        webhooks.data.length > 0 &&
        groups.map((group) => (
          <div key={group.channel.id} className="flex flex-col">
            {!channel && <h3 className="text-xs font-semibold text-faint">#{group.channel.name}</h3>}
            <ul className="flex flex-col">
              {group.webhooks.map((webhook) => (
                <WebhookRow key={webhook.id} webhook={webhook} onAction={open} />
              ))}
            </ul>
          </div>
        ))}
      {creating && (
        <WebhookDialog
          server={server}
          channelId={channel?.id}
          onClose={() => setCreating(false)}
          onCreated={(created) => {
            setCreating(false);
            setUrl(created);
          }}
        />
      )}
      {pending?.kind === 'edit' && (
        <WebhookDialog
          server={server}
          webhook={pending.webhook}
          channelId={channel?.id}
          onClose={() => setPending(null)}
          onCreated={() => setPending(null)}
        />
      )}
      {pending?.kind === 'renew' && (
        <ConfirmDialog
          title={t('webhooks.renewTitle')}
          message={t('webhooks.renewMessage', { name: pending.webhook.name })}
          confirmLabel={t('webhooks.renew')}
          pending={renew.isPending}
          error={renew.error?.message}
          onConfirm={() => renew.mutate(pending.webhook.id)}
          onClose={() => setPending(null)}
        />
      )}
      {pending?.kind === 'delete' && (
        <ConfirmDialog
          title={t('webhooks.deleteTitle')}
          message={t('webhooks.deleteMessage', { name: pending.webhook.name })}
          confirmLabel={t('common:actions.delete')}
          pending={remove.isPending}
          error={remove.error?.message}
          onConfirm={() => remove.mutate(pending.webhook.id)}
          onClose={() => setPending(null)}
        />
      )}
      {url && (
        <SecretDialog
          title={t('webhooks.urlTitle')}
          label={t('webhooks.urlLabel')}
          warning={t('webhooks.urlWarning')}
          secret={url}
          onClose={() => setUrl(null)}
        />
      )}
    </Section>
  );
}

function BotSettings({ server }: { server: ServerDetail }) {
  const { t } = useTranslation(['integrations', 'common']);
  const members = useMembers(server.id);
  const [error, setError] = useState<string | undefined>();
  const [added, setAdded] = useState(false);
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null);
  const canKick = canAny(server.permissions, Permission.KICK_MEMBERS);
  const bots = (members.data ?? []).filter((m) => m.user.bot);
  // The viewer's own applications can be added with one click; anyone else's bot by its id.
  const own = (useBots().data ?? []).filter((bot) => !bots.some((m) => m.user.id === bot.user.id));
  const add = useMutation({
    mutationFn: (botId: string) => api<void>(`/api/servers/${server.id}/bots`, { method: 'POST', body: { botId } }),
    onSuccess: () => setAdded(true),
    onError: (err) => setError(err instanceof ApiError ? err.fields?.botId : undefined),
  });
  const remove = useMutation({
    mutationFn: (userId: string) => api<void>(`/api/servers/${server.id}/members/${userId}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: serverKeys.members(server.id) });
      setRemoving(null);
    },
  });

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    add.reset();
    setAdded(false);
    const form = e.currentTarget;
    const parsed = addBotSchema.safeParse({ botId: String(new FormData(form).get('botId') ?? '').trim() });
    setError(parsed.success ? undefined : issuesToFields(parsed.error.issues).botId);
    if (parsed.success) add.mutate(parsed.data.botId, { onSuccess: () => form.reset() });
  }

  return (
    <Section sub title={t('bots.title')} description={t('bots.description')}>
      {own.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <h3 className="text-xs font-semibold text-faint">{t('bots.yours')}</h3>
          <ul className="flex flex-col rounded-md border border-border">
            {own.map((bot) => (
              <li key={bot.user.id} className="flex items-center gap-3 border-b border-border px-3 py-2 last:border-b-0">
                <Avatar user={bot.user} />
                <span className="min-w-0 flex-1 truncate font-medium">{bot.user.displayName ?? bot.user.username}</span>
                <button
                  type="button"
                  className={secondaryButton}
                  disabled={add.isPending}
                  onClick={() => {
                    add.reset();
                    setAdded(false);
                    add.mutate(bot.user.id, { onSuccess: () => void queryClient.invalidateQueries({ queryKey: serverKeys.members(server.id) }) });
                  }}
                >
                  {t('bots.add')}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <form noValidate onSubmit={submit} className="flex max-w-md items-end gap-2">
        <div className="min-w-0 flex-1">
          <Field label={t('bots.botId')} name="botId" autoComplete="off" className="font-mono text-sm" error={error} />
        </div>
        <button type="submit" className={secondaryButton} disabled={add.isPending}>
          {t('bots.add')}
        </button>
      </form>
      <p className="max-w-md text-xs text-muted">{t('bots.botIdHint')}</p>
      <FormError message={add.error && !error ? add.error.message : null} />
      {added && (
        <p role="status" className="text-sm text-success">
          {t('bots.added')}
        </p>
      )}
      {members.isPending && <p className="text-sm text-muted">{t('common:common.loading')}</p>}
      <FormError message={members.error?.message} />
      {members.data && bots.length === 0 && <p className="text-sm text-muted">{t('bots.empty')}</p>}
      <ul className="flex flex-col">
        {bots.map((member) => (
          <li key={member.user.id} className="flex items-center gap-3 border-b border-border py-2.5 last:border-b-0">
            <Avatar user={member.user} />
            <span className="flex min-w-0 flex-1 items-center gap-2">
              <span className="truncate font-medium">{displayName(member)}</span>
              <BotBadge />
            </span>
            {canKick && (
              <button
                type="button"
                className={dangerGhostButton}
                onClick={() => {
                  remove.reset();
                  setRemoving({ id: member.user.id, name: displayName(member) });
                }}
              >
                {t('bots.remove')}
              </button>
            )}
          </li>
        ))}
      </ul>
      {removing && (
        <ConfirmDialog
          title={t('bots.removeTitle')}
          message={t('bots.removeMessage', { name: removing.name })}
          confirmLabel={t('bots.remove')}
          pending={remove.isPending}
          error={remove.error?.message}
          onConfirm={() => remove.mutate(removing.id)}
          onClose={() => setRemoving(null)}
        />
      )}
    </Section>
  );
}

export function ServerIntegrationSettings() {
  const { t } = useTranslation('integrations');
  const { serverId = '' } = useParams();
  const server = useServer(serverId);
  if (!server.data) return null;
  if (!canManageIntegrations(server.data)) return <Navigate to={`/app/servers/${serverId}/settings`} replace />;
  return (
    <Section title={t('nav.integrations')} description={t('page.description')}>
      <div className="flex flex-col gap-6 pt-2">
        {webhookChannels(server.data).length > 0 && <WebhookSettings server={server.data} />}
        {hasPermission(server.data.permissions, Permission.MANAGE_SERVER) && <BotSettings server={server.data} />}
      </div>
    </Section>
  );
}
