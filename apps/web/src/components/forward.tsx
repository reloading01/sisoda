import {
  isTextChannelType,
  FORWARD_COMMENT_MAX_LENGTH,
  FORWARD_TARGETS_MAX,
  hasPermission,
  Permission,
  type ForwardResponse,
  type MessageForward,
} from '@sisoda/shared';
import { useMutation, useQueries } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { api, useCurrentUser } from '../api';
import { plainSnippet, type ChatMessage } from '../chat';
import { formatDateTime, formatFullDateTime } from '../format';
import { serverDetailQuery, useServer, useServers } from '../servers';
import { dmName, isOrphanDm, useDms } from '../social';
import { cachedThreads } from '../threadLookup';
import { Dialog, DialogActions, FormError, inputClass, primaryButton, secondaryButton, TextareaField } from '../ui';
import { HashIcon, UsersIcon } from '../icons';
import { Attachments, MessageMarkdown, nameOf, useChat } from './messageContent';

function ForwardIcon() {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="m15 6 6 6-6 6" />
      <path d="M21 12H9a6 6 0 0 0-6 6v1" />
    </svg>
  );
}

interface Destination {
  id: string;
  label: string;
  detail?: string | undefined;
  icon: ReactNode;
}

const maxListed = 50;

// Places the viewer can post in: their DMs, and text channels and loaded threads where they may write.
function useDestinations(withFiles: boolean): Destination[] {
  const me = useCurrentUser();
  const servers = useServers().data ?? [];
  const details = useQueries({ queries: servers.map((s) => serverDetailQuery(s.id)) });
  const dms = useDms().data ?? [];
  const canSend = (permissions: string) =>
    hasPermission(permissions, Permission.SEND_MESSAGES) && (!withFiles || hasPermission(permissions, Permission.ATTACH_FILES));
  const channels = details.flatMap(({ data: server }) =>
    (server?.channels ?? []).filter((c) => isTextChannelType(c.type)).map((channel) => ({ server, channel })),
  );
  return [
    ...dms
      .filter((dm) => !isOrphanDm(dm, me.id))
      .map((dm) => ({ id: dm.id, label: dmName(dm, me.id), icon: <UsersIcon /> })),
    ...channels
      .filter(({ channel }) => canSend(channel.permissions))
      .map(({ server, channel }) => ({ id: channel.id, label: channel.name, detail: server?.name, icon: <HashIcon /> })),
    ...cachedThreads()
      .filter((thread) => !thread.archived)
      .flatMap((thread) => {
        const parent = channels.find(({ channel }) => channel.id === thread.parentId);
        if (!parent || !canSend(parent.channel.permissions)) return [];
        return [{ id: thread.id, label: thread.name, detail: `${parent.server?.name ?? ''} / #${parent.channel.name}`, icon: <HashIcon /> }];
      }),
  ];
}

export function ForwardDialog({ message, onClose }: { message: ChatMessage; onClose: () => void }) {
  const { t } = useTranslation('messageView');
  const { t: tCommon } = useTranslation();
  const { users } = useChat();
  const forwarded = message.forward;
  const files = forwarded ? forwarded.attachments : message.attachments;
  const destinations = useDestinations(files.length > 0);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [comment, setComment] = useState('');
  const send = useMutation({
    mutationFn: () =>
      api<ForwardResponse>(`/api/channels/${message.channelId}/messages/${message.id}/forward`, {
        method: 'POST',
        body: { channelIds: picked, ...(comment.trim() && { comment }) },
      }),
    onSuccess: onClose,
  });

  const needle = query.trim().toLocaleLowerCase('tr-TR');
  const matches = (d: Destination) => `${d.label} ${d.detail ?? ''}`.toLocaleLowerCase('tr-TR').includes(needle);
  // Picked places stay listed while searching, so they can be unpicked.
  const listed = destinations.filter((d) => picked.includes(d.id) || !needle || matches(d)).slice(0, maxListed);
  const full = picked.length >= FORWARD_TARGETS_MAX;
  const preview = plainSnippet(forwarded ? forwarded.content : message.poll ? message.poll.question : message.content, users, tCommon('chat.unknownUser'));

  return (
    <Dialog onClose={onClose} title={t('forward.title')}>
      <form
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (picked.length > 0) send.mutate();
        }}
      >
        <div className="border-l-2 border-border pl-3 text-sm text-muted">
          <p className="line-clamp-2 break-words whitespace-pre-wrap">{preview || files.map((f) => f.filename).join(', ')}</p>
        </div>
        <input
          type="search"
          aria-label={t('forward.search')}
          placeholder={t('forward.search')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          autoFocus
          className={inputClass}
        />
        <fieldset className="flex flex-col">
          <legend className="pb-1.5 text-sm font-medium text-muted">
            {t('forward.picked', { count: picked.length, max: FORWARD_TARGETS_MAX })}
          </legend>
          <ul className="-mx-2 flex max-h-64 flex-col overflow-y-auto">
            {listed.map((d) => {
              const checked = picked.includes(d.id);
              return (
                <li key={d.id}>
                  <label className="flex h-10 cursor-pointer items-center gap-2 rounded-md px-2 text-sm hover:bg-hover has-disabled:cursor-not-allowed has-disabled:opacity-60">
                    <input
                      type="checkbox"
                      className="size-4 shrink-0 accent-accent"
                      checked={checked}
                      disabled={!checked && full}
                      onChange={() => setPicked(checked ? picked.filter((id) => id !== d.id) : [...picked, d.id])}
                    />
                    <span className="flex size-5 shrink-0 items-center justify-center text-faint">{d.icon}</span>
                    <span className="min-w-0 truncate">{d.label}</span>
                    {d.detail && <span className="min-w-0 truncate text-xs text-faint">{d.detail}</span>}
                  </label>
                </li>
              );
            })}
          </ul>
          {listed.length === 0 && <p className="text-sm text-muted">{t('forward.empty')}</p>}
        </fieldset>
        <TextareaField
          label={t('forward.comment')}
          maxLength={FORWARD_COMMENT_MAX_LENGTH}
          rows={2}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
        />
        <FormError message={send.error?.message} />
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {tCommon('actions.cancel')}
          </button>
          <button type="submit" className={primaryButton} disabled={picked.length === 0 || send.isPending}>
            {t('forward.send')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

// Where the original lives, when this viewer can open it.
export function useSourcePath(source: MessageForward['source']) {
  const serverId = source?.serverId ?? null;
  const servers = useServers().data;
  const inServer = !!serverId && !!servers?.some((s) => s.id === serverId);
  const server = useServer(serverId ?? '', inServer).data;
  const dms = useDms(!!source && !serverId).data;
  if (!source) return null;
  if (!serverId) return dms?.some((dm) => dm.id === source.channelId) ? `/app/dm/${source.channelId}` : null;
  const channelId = source.parentId ?? source.channelId;
  if (!server?.channels.some((c) => c.id === channelId)) return null;
  return source.parentId
    ? `/app/servers/${serverId}/${source.parentId}/threads/${source.channelId}`
    : `/app/servers/${serverId}/${source.channelId}`;
}

export function ForwardedMessage({ forward }: { forward: MessageForward }) {
  const { t } = useTranslation('messageView');
  const { t: tCommon } = useTranslation();
  const chat = useChat();
  const path = useSourcePath(forward.source);
  const name = forward.author ? nameOf(chat, forward.author) : (forward.webhookName ?? tCommon('chat.deletedUser'));
  const place = forward.sourceServerName
    ? `#${forward.sourceChannelName ?? ''} · ${forward.sourceServerName}`
    : (forward.sourceChannelName ?? t('forward.directMessage'));
  return (
    <div className="mt-1 max-w-2xl border-l-2 border-field-border pl-3">
      <p className="flex items-center gap-1 text-xs text-faint">
        <ForwardIcon />
        {t('forward.label')}
      </p>
      <p className="flex min-w-0 items-baseline gap-2 text-sm">
        <span className="truncate font-semibold">{name}</span>
        <time dateTime={forward.createdAt} title={formatFullDateTime(forward.createdAt)} className="shrink-0 text-xs text-faint">
          {formatDateTime(forward.createdAt)}
        </time>
      </p>
      {forward.content && <MessageMarkdown content={forward.content} />}
      <Attachments attachments={forward.attachments} />
      <p className="mt-0.5 truncate text-xs text-faint">
        {path && forward.source ? (
          <Link to={path} state={{ jumpTo: forward.source.messageId }} className="hover:text-text hover:underline">
            {place}
          </Link>
        ) : (
          place
        )}
      </p>
    </div>
  );
}
