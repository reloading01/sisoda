import {
  displayNameOf,
  FOLLOWS_PER_CHANNEL,
  hasPermission,
  Permission,
  type Channel,
  type ChannelFollowInfo,
  type ChannelFollowResponse,
  type ChannelFollowsResponse,
  type FollowerCountResponse,
  type MessageCrosspost,
  type MessageResponse,
  type ServerDetail,
} from '@sisoda/shared';
import { useMutation, useQueries, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { api, queryClient } from '../api';
import { isStored, plainSnippet, upsertMessage, type ChatMessage } from '../chat';
import { formatDateTime } from '../format';
import { serverDetailQuery, useServer, useServers } from '../servers';
import { ConfirmDialog, dangerGhostButton, Dialog, DialogActions, FormError, primaryButton, secondaryButton, SelectField, ServerIcon } from '../ui';
import { HashIcon, MegaphoneIcon } from '../icons';
import { useSourcePath } from './forward';
import { useChat } from './messageContent';
import { Section } from '../pages/settings';

const followKeys = {
  follows: (channelId: string) => ['channel-follows', channelId],
  followers: (channelId: string) => ['channel-followers', channelId],
};

// Publishing: an announcement that hasn't gone out, by a moderator or by its author while they may write.
export function useCanPublish(message: ChatMessage) {
  const chat = useChat();
  const channel = useServer(chat.serverId ?? '', !!chat.serverId).data?.channels.find((c) => c.id === message.channelId);
  if (channel?.type !== 'ANNOUNCEMENT' || !isStored(message) || message.publishedAt || message.poll || message.forward) return false;
  const own = !!message.author && message.author.id === chat.meId;
  return chat.canModerate || (own && hasPermission(chat.permissions, Permission.SEND_MESSAGES));
}

export function PublishDialog({ message, onClose }: { message: ChatMessage; onClose: () => void }) {
  const { t } = useTranslation('announcements');
  const { t: tCommon } = useTranslation();
  const { users } = useChat();
  const publish = useMutation({
    mutationFn: () => api<MessageResponse>(`/api/channels/${message.channelId}/messages/${message.id}/crosspost`, { method: 'POST' }),
    onSuccess: ({ message: published }) => {
      upsertMessage(published);
      onClose();
    },
  });
  const preview = plainSnippet(message.content, users, tCommon('chat.unknownUser')) || message.attachments.map((a) => a.filename).join(', ');
  return (
    <Dialog onClose={onClose} title={t('publish.title')}>
      <div className="flex flex-col gap-3">
        {preview && (
          <p className="line-clamp-3 border-l-2 border-border pl-3 text-sm break-words whitespace-pre-wrap text-muted">{preview}</p>
        )}
        <p className="text-sm text-muted">{t('publish.message')}</p>
        <FormError message={publish.error?.message} />
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {tCommon('actions.cancel')}
          </button>
          <button type="button" className={primaryButton} disabled={publish.isPending} onClick={() => publish.mutate()}>
            {t('publish.action')}
          </button>
        </DialogActions>
      </div>
    </Dialog>
  );
}

// Above a copy's text: where it was published, linked when the viewer can open that channel.
export function CrosspostLabel({ crosspost }: { crosspost: MessageCrosspost }) {
  const { t } = useTranslation('announcements');
  const path = useSourcePath({ serverId: crosspost.serverId, channelId: crosspost.channelId, parentId: null, messageId: crosspost.messageId });
  const source = t('crosspost.source', { channel: crosspost.channelName, server: crosspost.serverName });
  return (
    <p className="mt-0.5 flex min-w-0 items-center gap-1 text-xs text-faint">
      <span className="shrink-0">
        <MegaphoneIcon />
      </span>
      <span className="shrink-0">{t('crosspost.label')} ·</span>
      {path ? (
        <Link to={path} state={{ jumpTo: crosspost.messageId }} className="truncate hover:text-text hover:underline">
          {source}
        </Link>
      ) : (
        <span className="truncate">{source}</span>
      )}
    </p>
  );
}

// Text channels the viewer may add a follow to, server by server.
function useFollowTargets() {
  const servers = useServers().data ?? [];
  const details = useQueries({ queries: servers.map((s) => serverDetailQuery(s.id)) });
  return details.flatMap(({ data: server }) => {
    if (!server) return [];
    const channels = server.channels.filter((c) => c.type === 'TEXT' && hasPermission(c.permissions, Permission.MANAGE_WEBHOOKS));
    return channels.length > 0 ? [{ server, channels }] : [];
  });
}

export function FollowDialog({ channel, sourceServer, onClose }: { channel: Channel; sourceServer: ServerDetail; onClose: () => void }) {
  const { t } = useTranslation('announcements');
  const { t: tCommon } = useTranslation();
  const targets = useFollowTargets();
  // Other servers first: following into the same server is possible but rarely the point.
  const sorted = [...targets].sort((a, b) => Number(a.server.id === sourceServer.id) - Number(b.server.id === sourceServer.id));
  const [serverId, setServerId] = useState<string | null>(null);
  const picked = sorted.find((target) => target.server.id === serverId) ?? sorted[0];
  const [channelId, setChannelId] = useState<string | null>(null);
  const targetChannel = picked?.channels.find((c) => c.id === channelId) ?? picked?.channels[0];
  const follow = useMutation({
    mutationFn: (targetId: string) =>
      api<ChannelFollowResponse>(`/api/channels/${channel.id}/followers`, { method: 'POST', body: { channelId: targetId } }),
    onSuccess: async ({ follow: created }) => {
      await queryClient.invalidateQueries({ queryKey: followKeys.follows(created.channelId) });
    },
  });

  return (
    <Dialog onClose={onClose} title={t('follow.title', { name: channel.name })}>
      {follow.isSuccess ? (
        <div className="flex flex-col gap-3">
          <p role="status">{t('follow.done', { channel: targetChannel?.name ?? '' })}</p>
          <DialogActions>
            <button type="button" className={primaryButton} onClick={onClose}>
              {tCommon('actions.close')}
            </button>
          </DialogActions>
        </div>
      ) : (
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (targetChannel) follow.mutate(targetChannel.id);
          }}
        >
          <p className="text-sm text-muted">{t('follow.description')}</p>
          {!picked ? (
            <p className="rounded-md border border-border bg-surface px-3 py-2.5 text-sm text-muted">{t('follow.noServers')}</p>
          ) : (
            <>
              <div className="flex items-end gap-3">
                <span className="pb-1.5">
                  <ServerIcon server={picked.server} small />
                </span>
                <div className="min-w-0 flex-1">
                  <SelectField
                    label={t('follow.server')}
                    value={picked.server.id}
                    onChange={(e) => {
                      setServerId(e.target.value);
                      setChannelId(null);
                      follow.reset();
                    }}
                  >
                    {sorted.map(({ server }) => (
                      <option key={server.id} value={server.id}>
                        {server.name}
                      </option>
                    ))}
                  </SelectField>
                </div>
              </div>
              <fieldset className="flex flex-col">
                <legend className="pb-1.5 text-sm font-medium text-muted">{t('follow.channel')}</legend>
                <ul className="-mx-2 flex max-h-56 flex-col overflow-y-auto">
                  {picked.channels.map((c) => (
                    <li key={c.id}>
                      <label className="flex h-10 cursor-pointer items-center gap-2 rounded-md px-2 text-sm hover:bg-hover has-checked:bg-accent-soft has-checked:text-text">
                        <input
                          type="radio"
                          name="target"
                          className="size-4 shrink-0 accent-accent"
                          checked={targetChannel?.id === c.id}
                          onChange={() => {
                            setChannelId(c.id);
                            follow.reset();
                          }}
                        />
                        <span className="shrink-0 text-faint">
                          <HashIcon />
                        </span>
                        <span className="min-w-0 truncate">{c.name}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              </fieldset>
            </>
          )}
          <FormError message={follow.error?.message} />
          <DialogActions>
            <button type="button" className={secondaryButton} onClick={onClose}>
              {tCommon('actions.cancel')}
            </button>
            <button type="submit" className={primaryButton} disabled={!targetChannel || follow.isPending}>
              {t('follow.submit')}
            </button>
          </DialogActions>
        </form>
      )}
    </Dialog>
  );
}

// A feed icon: the channel title already carries the megaphone.
export function FollowIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4 11a9 9 0 0 1 9 9" />
      <path d="M4 4a16 16 0 0 1 16 16" />
      <circle cx="5" cy="19" r="1" />
    </svg>
  );
}

export function FollowButton({ channel, server }: { channel: Channel; server: ServerDetail }) {
  const { t } = useTranslation('announcements');
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        title={t('follow.button')}
        onClick={() => setOpen(true)}
        className="flex h-8 items-center gap-1.5 rounded-md px-2 text-sm text-muted hover:bg-hover hover:text-text sm:border sm:border-border sm:h-7 sm:px-2.5"
      >
        <FollowIcon />
        <span className="sr-only sm:not-sr-only">{t('follow.button')}</span>
      </button>
      {open && <FollowDialog channel={channel} sourceServer={server} onClose={() => setOpen(false)} />}
    </>
  );
}

function FollowRow({ follow, onRemove }: { follow: ChannelFollowInfo; onRemove: () => void }) {
  const { t } = useTranslation('announcements');
  const { source } = follow;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border py-2.5 last:border-b-0">
      <ServerIcon server={{ name: source.serverName, iconUrl: source.serverIconUrl }} small />
      <div className="min-w-0 flex-1">
        <p className="flex min-w-0 items-baseline gap-1.5">
          <span className="truncate font-medium">{source.serverName}</span>
          <span className="shrink-0 text-sm text-muted">#{source.channelName}</span>
        </p>
        <p className="truncate text-xs text-faint">
          {follow.createdBy
            ? t('settings.addedBy', { name: displayNameOf(follow.createdBy), date: formatDateTime(follow.createdAt) })
            : formatDateTime(follow.createdAt)}
        </p>
      </div>
      <button type="button" className={dangerGhostButton} onClick={onRemove}>
        {t('settings.remove')}
      </button>
    </li>
  );
}

// Channel settings of a text channel: the announcement channels it follows.
export function ChannelFollowSettings({ channel }: { channel: Channel }) {
  const { t } = useTranslation('announcements');
  const { t: tCommon } = useTranslation();
  const [removing, setRemoving] = useState<ChannelFollowInfo | null>(null);
  const follows = useQuery({
    queryKey: followKeys.follows(channel.id),
    queryFn: async () => (await api<ChannelFollowsResponse>(`/api/channels/${channel.id}/follows`)).follows,
  });
  const remove = useMutation({
    mutationFn: (followId: string) => api<void>(`/api/channel-follows/${followId}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: followKeys.follows(channel.id) });
      setRemoving(null);
    },
  });

  return (
    <Section title={t('settings.title')} description={t('settings.description')}>
      {follows.isPending && <p className="text-sm text-muted">{tCommon('common.loading')}</p>}
      {follows.isError && (
        <div className="flex items-center gap-3">
          <FormError message={follows.error.message} />
          <button type="button" className={secondaryButton} onClick={() => follows.refetch()}>
            {tCommon('actions.retry')}
          </button>
        </div>
      )}
      {follows.data?.length === 0 && <p className="max-w-xl text-sm text-muted">{t('settings.empty')}</p>}
      {follows.data && follows.data.length > 0 && (
        <div className="flex flex-col gap-1">
          <p className="text-xs text-faint">{t('settings.limit', { count: follows.data.length, max: FOLLOWS_PER_CHANNEL })}</p>
          <ul className="flex flex-col">
            {follows.data.map((follow) => (
              <FollowRow
                key={follow.id}
                follow={follow}
                onRemove={() => {
                  remove.reset();
                  setRemoving(follow);
                }}
              />
            ))}
          </ul>
        </div>
      )}
      {removing && (
        <ConfirmDialog
          title={t('settings.removeTitle')}
          message={t('settings.removeMessage', { name: `${removing.source.serverName} #${removing.source.channelName}` })}
          confirmLabel={t('settings.remove')}
          pending={remove.isPending}
          error={remove.error?.message}
          onConfirm={() => remove.mutate(removing.id)}
          onClose={() => setRemoving(null)}
        />
      )}
    </Section>
  );
}

// Channel settings of an announcement channel: how many servers follow it, never which.
export function FollowerCount({ channel }: { channel: Channel }) {
  const { t } = useTranslation('announcements');
  const followers = useQuery({
    queryKey: followKeys.followers(channel.id),
    queryFn: async () => (await api<FollowerCountResponse>(`/api/channels/${channel.id}/followers`)).servers,
  });
  return (
    <Section sub title={t('followers.title')} description={t('followers.private')}>
      {followers.isError ? (
        <FormError message={followers.error.message} />
      ) : (
        followers.data !== undefined && (
          <p className="flex items-center gap-2 text-sm">
            <span className="text-faint">
              <MegaphoneIcon />
            </span>
            {followers.data === 0 ? t('followers.none') : t('followers.count', { count: followers.data })}
          </p>
        )
      )}
    </Section>
  );
}
