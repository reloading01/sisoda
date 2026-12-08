import { isForumType, type Channel, type DmChannel, type Message, type ServerDetail, type UnreadChannel, type UnreadGroup } from '@sisoda/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { queryClient, useCurrentUser } from '../api';
import { joinedThreadIds } from '../favorites';
import { serverKeys, useServer } from '../servers';
import { useDms } from '../social';
import { socket } from '../socket';
import { isUnread, markChannelsRead, readUpTo, unreadsQuery, useEffectiveUnread, useUnread } from '../unread';
import { ConfirmDialog, FormError, ghostButton, secondaryButton, ServerIcon } from '../ui';
import { ChannelTypeIcon, UsersIcon } from '../icons';
import { ChatContext, type ChatContextValue } from '../components/messageContent';
import { ReadOnlyMessages, useDmChatContext, useServerChatContext } from '../components/messages';
import { messagePath } from '../components/reminders';
import { MenuButton } from './shell';
import { ThreadIcon } from '../components/threads';
import { InboxButtons, UnreadsIcon } from '../components/inbox';

const MARK_ALL_CONFIRM_AT = 10;

const lastShown = (channel: UnreadChannel) => channel.messages.at(-1)?.id ?? channel.lastMessageId;

// Whether a message arriving now would show up here after a refresh: forum and media posts do, like
// the API lists them, other threads only once joined.
function listable(channelId: string, serverId: string | null, parentId: string | null) {
  if (serverId === null || joinedThreadIds().has(channelId)) return true;
  const channels = queryClient.getQueryData<ServerDetail>(serverKeys.detail(serverId))?.channels;
  const type = channels?.find((c) => c.id === (parentId ?? channelId))?.type;
  return parentId ? isForumType(type) : type === 'TEXT' || type === 'ANNOUNCEMENT';
}

function UnreadBlock({
  channel,
  parent,
  context,
  onMarkRead,
}: {
  channel: UnreadChannel;
  // A thread's or post's channel, named in front of it.
  parent?: Channel | undefined;
  context: ChatContextValue;
  onMarkRead: () => void;
}) {
  const { t } = useTranslation(['reading', 'common']);
  const [error, setError] = useState<string | null>(null);
  const path = messagePath(channel);
  const dm = channel.serverId === null;
  const name = dm || channel.channelType === 'THREAD' ? channel.channelName : `#${channel.channelName}`;
  const remaining = channel.unreadCount - channel.messages.length;
  return (
    <section
      data-unread-block={channel.channelId}
      tabIndex={-1}
      aria-label={t('unreads.region', { name, count: channel.unreadCount })}
      className="border-t border-border py-2 first:border-t-0"
    >
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 px-4">
        <h3 className="flex min-w-0 items-center gap-1.5 font-semibold">
          <span aria-hidden className="shrink-0 text-faint">
            {dm ? (
              <UsersIcon />
            ) : parent && isForumType(parent.type) ? (
              <ChannelTypeIcon type={parent.type} />
            ) : channel.channelType === 'THREAD' ? (
              <ThreadIcon />
            ) : (
              <ChannelTypeIcon type={channel.channelType} />
            )}
          </span>
          {parent && channel.threadParentId && <span className="shrink-0 font-normal text-muted">{parent.name} ›</span>}
          <Link to={path} className="truncate hover:underline">
            {channel.channelName}
          </Link>
        </h3>
        <span className="text-xs text-muted">{t('unreads.count', { count: channel.unreadCount })}</span>
        {channel.mentionCount > 0 && (
          <span className="rounded-full bg-accent px-1.5 text-[11px] font-semibold text-accent-fg">
            {t('unreads.mentions', { count: channel.mentionCount })}
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <button type="button" className={ghostButton} onClick={onMarkRead}>
            {t('unreads.markRead')}
          </button>
          <Link to={path} className={ghostButton}>
            {t('unreads.goToChannel')}
          </Link>
        </div>
      </header>
      <div className="px-4">
        <FormError message={error} />
      </div>
      <ChatContext value={context}>
        <ReadOnlyMessages messages={channel.messages} onError={setError} />
      </ChatContext>
      {remaining > 0 && <p className="px-4 pt-1 text-xs text-faint">{t('unreads.more', { count: remaining })}</p>}
    </section>
  );
}

function ServerChannelBlock({ channel, onMarkRead }: { channel: UnreadChannel; onMarkRead: () => void }) {
  const serverId = channel.serverId ?? '';
  const server = useServer(serverId).data;
  const permissionsFrom = server?.channels.find((c) => c.id === (channel.threadParentId ?? channel.channelId));
  const context = useServerChatContext(serverId, permissionsFrom);
  return <UnreadBlock channel={channel} parent={channel.threadParentId ? permissionsFrom : undefined} context={context} onMarkRead={onMarkRead} />;
}

function DmChannelBlock({ channel, onMarkRead }: { channel: UnreadChannel; onMarkRead: () => void }) {
  const dm = useDms().data?.find((c) => c.id === channel.channelId);
  return dm ? <DmBlock dm={dm} channel={channel} onMarkRead={onMarkRead} /> : null;
}

function DmBlock({ dm, ...props }: { dm: DmChannel; channel: UnreadChannel; onMarkRead: () => void }) {
  return <UnreadBlock {...props} context={useDmChatContext(dm)} />;
}

function Group({ group, children }: { group: UnreadGroup; children: ReactNode }) {
  const { t } = useTranslation(['reading', 'common']);
  const name = group.serverName ?? t('unreads.directMessages');
  return (
    <section aria-label={name} className="border-b border-border">
      <h2 className="sticky top-0 z-[1] flex items-center gap-2 border-b border-border bg-canvas px-4 py-2 text-sm font-semibold">
        {group.serverId ? (
          <ServerIcon server={{ name, iconUrl: group.serverIconUrl }} small />
        ) : (
          <span aria-hidden className="text-muted">
            <UsersIcon />
          </span>
        )}
        <span className="truncate">{name}</span>
      </h2>
      {children}
    </section>
  );
}

export function UnreadsPage() {
  const { t } = useTranslation(['reading', 'common']);
  const me = useCurrentUser();
  const query = useInfiniteQuery(unreadsQuery);
  const states = useUnread().data;
  const effective = useEffectiveUnread();
  const listRef = useRef<HTMLDivElement>(null);
  const [focusNext, setFocusNext] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [arrivals, setArrivals] = useState<Map<string, string | null>>(new Map());

  const groups = (query.data?.pages.flatMap((p) => p.groups) ?? [])
    .map((group) => ({ ...group, channels: group.channels.filter((c) => !readUpTo(states, c.channelId, lastShown(c))) }))
    .filter((group) => group.channels.length > 0);
  const channels = groups.flatMap((g) => g.channels);
  const all = (query.data?.pages[0]?.all ?? []).filter((c) => !readUpTo(states, c.channelId, c.lastMessageId));

  useEffect(() => {
    function onCreated({ serverId, message }: { serverId: string | null; message: Message }) {
      if (message.author?.id === me.id) return;
      setArrivals((current) => (current.has(message.channelId) ? current : new Map(current).set(message.channelId, serverId)));
    }
    socket.on('message:created', onCreated);
    return () => void socket.off('message:created', onCreated);
  }, [me.id]);
  const listed = new Set(channels.map((c) => c.channelId));
  const fresh = [...arrivals].some(([channelId, serverId]) => {
    const state = effective?.find((s) => s.channelId === channelId);
    return !!state && (isUnread(state) || state.mentionCount > 0) && (listed.has(channelId) || listable(channelId, serverId, state.parentId));
  });

  function refresh() {
    setArrivals(new Map());
    void query.refetch();
  }

  async function markBlock(channel: UnreadChannel) {
    const ids = channels.map((c) => c.channelId);
    const at = ids.indexOf(channel.channelId);
    setFocusNext(ids[at + 1] ?? ids[at - 1] ?? null);
    setError(null);
    try {
      await markChannelsRead([{ channelId: channel.channelId, messageId: lastShown(channel) }]);
      // The rest of a long backlog comes in as the next block.
      if (channel.unreadCount > channel.messages.length) void query.refetch();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function markAll() {
    setPending(true);
    setError(null);
    try {
      await markChannelsRead(all.map((c) => ({ channelId: c.channelId, messageId: c.lastMessageId })));
      setConfirming(false);
      setArrivals(new Map());
      void query.refetch();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPending(false);
    }
  }

  useEffect(() => {
    if (!focusNext) return;
    listRef.current?.querySelector<HTMLElement>(`[data-unread-block="${focusNext}"]`)?.focus();
    setFocusNext(null);
  });

  // J/K walk the channel blocks, E marks the focused one read (as Gmail and Slack do).
  const markBlockRef = useRef(markBlock);
  markBlockRef.current = markBlock;
  const channelsRef = useRef(channels);
  channelsRef.current = channels;
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]')) return;
      if (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.closest('input, textarea, select'))) return;
      const key = e.key.toLowerCase();
      if (key !== 'j' && key !== 'k' && key !== 'e') return;
      const blocks = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-unread-block]') ?? [])];
      const current = blocks.findIndex((block) => block.contains(document.activeElement));
      if (key === 'e') {
        const channelId = blocks[current]?.dataset.unreadBlock;
        const channel = channelId && channelsRef.current.find((c) => c.channelId === channelId);
        if (!channel) return;
        e.preventDefault();
        void markBlockRef.current(channel);
        return;
      }
      const next = blocks[current === -1 ? 0 : Math.min(Math.max(current + (key === 'j' ? 1 : -1), 0), blocks.length - 1)];
      if (!next) return;
      e.preventDefault();
      next.focus();
      next.scrollIntoView({ block: 'nearest' });
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <>
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
        <MenuButton />
        <span aria-hidden className="text-muted">
          <UnreadsIcon />
        </span>
        <h1 className="min-w-0 truncate font-semibold">{t('unreads.title')}</h1>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {all.length > 0 && (
            <button
              type="button"
              className={ghostButton}
              disabled={pending}
              onClick={() => (all.length >= MARK_ALL_CONFIRM_AT ? setConfirming(true) : void markAll())}
            >
              {t('unreads.markAll')}
            </button>
          )}
          <InboxButtons />
        </div>
      </header>
      {fresh && (
        <div role="status" className="flex shrink-0 items-center gap-3 border-b border-border bg-surface px-4 py-1.5 text-sm">
          <span className="flex-1">{t('unreads.newMessages')}</span>
          <button type="button" className={ghostButton} onClick={refresh}>
            {t('unreads.refresh')}
          </button>
        </div>
      )}
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto">
        <p className="sr-only">{t('unreads.keys')}</p>
        <div className="px-4 pt-2">
          <FormError message={query.error?.message ?? error} />
        </div>
        {query.isPending && <p className="px-4 py-3 text-sm text-muted">{t('common:common.loading')}</p>}
        {query.isSuccess && channels.length === 0 && !query.hasNextPage && (
          <p className="px-4 py-6 text-sm text-muted">{t('unreads.empty')}</p>
        )}
        {groups.map((group) => (
          <Group key={group.serverId ?? 'dms'} group={group}>
            {group.channels.map((channel) =>
              channel.serverId ? (
                <ServerChannelBlock key={channel.channelId} channel={channel} onMarkRead={() => void markBlock(channel)} />
              ) : (
                <DmChannelBlock key={channel.channelId} channel={channel} onMarkRead={() => void markBlock(channel)} />
              ),
            )}
          </Group>
        ))}
        {query.hasNextPage && (
          <div className="px-4 py-3">
            <button type="button" className={secondaryButton} disabled={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>
              {query.isFetchingNextPage ? t('common:common.loading') : t('unreads.loadMore')}
            </button>
          </div>
        )}
      </div>
      {confirming && (
        <ConfirmDialog
          title={t('unreads.markAllTitle')}
          message={t('unreads.markAllMessage', { count: all.length })}
          confirmLabel={t('unreads.markAll')}
          pending={pending}
          error={error}
          onConfirm={() => void markAll()}
          onClose={() => setConfirming(false)}
        />
      )}
    </>
  );
}
