import {
  displayNameOf,
  type InboxResponse,
  type Message,
  type MessageLocation,
  type PublicUser,
  type SavedResponse,
  type ScheduledMessage,
} from '@sisoda/shared';
import { useInfiniteQuery, useMutation } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useMatch, useNavigate, useSearchParams } from 'react-router';
import { api, queryClient, useCurrentUser } from '../api';
import { decodeMentions, plainSnippet } from '../chat';
import { setThreadJoined, useJoinedThreads } from '../favorites';
import { formatDateTime } from '../format';
import { savedKeys, useToggleSaved } from '../saved';
import { cancelScheduled, deleteReminder, editScheduled, setReminderDone, useReminders, useScheduledMessages } from '../reminders';
import { messagePath, ScheduledEntry, TimeDialog } from './reminders';
import { RightPanel, useRightPanel } from './rightPanel';
import { displayName, serverKeys, useServers, type Member } from '../servers';
import { inboxKey } from '../socket';
import { isUnread, useEffectiveUnread, useUnreadsCount } from '../unread';
import { Avatar, ErrorDialog, FormError, ghostButton, roundIconButton, secondaryButton, tabListKeyDown, useContextMenu, useCopy } from '../ui';
import { ArrowUpRightIcon, BookmarkIcon, CloseIcon, CopyIcon, IdIcon, LinkIcon } from '../icons';
import { CheckIcon } from '../voice/icons';

export function AtIcon() {
  return (
    <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" aria-hidden>
      <circle cx="12" cy="12" r="4" />
      <path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8" />
    </svg>
  );
}

const tabs = ['unread', 'all', 'following', 'reminders', 'scheduled', 'highlights', 'saved'] as const;
type Tab = (typeof tabs)[number];
const isTab = (value: string | null): value is Tab => tabs.includes(value as Tab);

const inboxQuery = (filter: 'unread' | 'all' | 'highlights') => ({
  queryKey: [...inboxKey, filter],
  queryFn: ({ pageParam }: { pageParam: string | undefined }) => {
    const params = new URLSearchParams();
    if (filter === 'unread') params.set('unread', 'true');
    if (filter === 'highlights') params.set('kind', 'highlights');
    if (pageParam) params.set('before', pageParam);
    return api<InboxResponse>(`/api/inbox?${params}`);
  },
  initialPageParam: undefined as string | undefined,
  getNextPageParam: (page: InboxResponse) => (page.hasMore ? page.items.at(-1)?.message.id : undefined),
});

function Entry({
  location,
  message,
  note,
  unread,
  onOpen,
  onMarkRead,
  onRemove,
  actions,
}: {
  location: MessageLocation;
  message: Message;
  note?: string | undefined;
  unread?: boolean;
  onOpen: () => void;
  onMarkRead?: () => void;
  onRemove?: (() => void) | undefined;
  // Buttons at the entry's end, like a reminder's "Tamamlandı".
  actions?: ReactNode;
}) {
  const { t } = useTranslation(['reading', 'common', 'boards', 'rituals']);
  const me = useCurrentUser();
  // Only already loaded member lists are used: one fetch per server in the list would be too many.
  const members = location.serverId ? queryClient.getQueryData<Member[]>(serverKeys.members(location.serverId)) : undefined;
  const users = new Map<string, PublicUser>(members?.map((m) => [m.user.id, m.user]));
  users.set(me.id, me);
  if (message.author) users.set(message.author.id, message.author);
  const author = message.author;
  const authorMember = author && members?.find((m) => m.user.id === author.id);
  const name =
    message.system?.type === 'BIRTHDAY'
      ? t('common:common.appName')
      : authorMember
        ? displayName(authorMember)
        : author
          ? displayNameOf(author)
          : (message.webhook?.name ?? t('common:chat.deletedUser'));
  const place = location.serverId
    ? `${location.serverName ?? ''} · ${location.threadParentId ? location.channelName : `#${location.channelName}`}`
    : location.channelName;
  const text =
    message.system?.type === 'BOARD_ASSIGN'
      ? t('boards:system.assignedNotice')
      : message.system?.type === 'BIRTHDAY'
        ? t(message.mentionIds.includes(me.id) ? 'rituals:birthday.notice' : 'rituals:birthday.someone')
        : plainSnippet(message.content || (message.forward?.content ?? ''), users, t('common:chat.unknownUser'));
  const files = message.forward?.attachments ?? message.attachments;
  const clipboard = useCopy();
  const contextMenu = useContextMenu(t('common:chat.messageMenu'), () => [
    { label: t('common:chat.jumpToMessage'), icon: <ArrowUpRightIcon />, onSelect: onOpen },
    ...(unread && onMarkRead ? [{ label: t('common:contextMenu.markRead'), icon: <CheckIcon />, onSelect: onMarkRead }] : []),
    ...(onRemove ? [{ label: t('saved.remove'), icon: <BookmarkIcon filled />, onSelect: onRemove }] : []),
    {
      label: t('common:chat.copyText'),
      icon: <CopyIcon />,
      separatorBefore: true,
      onSelect: () => void clipboard.copy('text', decodeMentions(message.content || (message.forward?.content ?? ''), users)),
    },
    {
      label: t('common:chat.copyLink'),
      icon: <LinkIcon />,
      onSelect: () => void clipboard.copy('link', `${window.location.origin}${messagePath(location)}?message=${message.id}`),
    },
    { label: t('common:chat.copyId'), icon: <IdIcon />, separatorBefore: true, onSelect: () => void clipboard.copy('id', message.id) },
  ]);
  return (
    <li className="flex rounded-lg transition-colors duration-(--sis-duration-fast) hover:bg-hover" {...contextMenu.handlers}>
      {contextMenu.menu}
      {clipboard.error && <ErrorDialog message={clipboard.error} onClose={clipboard.reset} />}
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 gap-3 px-2.5 py-2.5 text-left">
        <Avatar user={author ?? { username: name, avatarUrl: null }} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs font-medium text-muted">{place}</span>
          <span className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-sm font-semibold text-text">{name}</span>
            {note && <span className="text-xs text-muted">{note}</span>}
            <time dateTime={message.createdAt} className="text-xs text-faint">
              {formatDateTime(message.createdAt)}
            </time>
          </span>
          {text && <span className="line-clamp-3 text-sm break-words whitespace-pre-wrap">{text.slice(0, 300)}</span>}
          {files.length > 0 && (
            <span className="block truncate text-xs text-faint">{files.map((a) => a.filename).join(', ')}</span>
          )}
        </span>
        {unread && (
          <span role="img" aria-label={t('inbox.unreadDot')} className="sis-badge-in mt-1.5 size-2 shrink-0 rounded-full bg-accent" />
        )}
      </button>
      {actions && <div className="flex shrink-0 flex-col items-end gap-1 py-2 pr-2">{actions}</div>}
      {onRemove && (
        <button
          type="button"
          aria-label={t('saved.remove')}
          title={t('saved.remove')}
          onClick={onRemove}
          className={`${roundIconButton} mt-2 mr-2`}
        >
          <CloseIcon />
        </button>
      )}
    </li>
  );
}
// A list with an unread dot: the Okunmamışlar page (the tray stays the inbox's own icon).
export function UnreadsIcon() {
  return (
    <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" aria-hidden>
      <path d="M3 6h11" />
      <path d="M3 12h11" />
      <path d="M3 18h18" />
      <circle cx="19" cy="7.5" r="2.5" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function CountBadge({ count, corner = false }: { count: number; corner?: boolean }) {
  return (
    <span
      aria-hidden={corner}
      className={`flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold text-accent-fg ${
        corner ? 'absolute -top-0.5 -right-0.5' : ''
      }`}
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}

// Header buttons: the Okunmamışlar page, then the mentions inbox and saved messages, which open the
// inbox in the right panel on their own tab. Below sm saved messages are only the inbox's last tab.
export function InboxButtons() {
  const { t } = useTranslation(['reading', 'common']);
  const navigate = useNavigate();
  const panel = useRightPanel('inbox');
  const [searchParams, setSearchParams] = useSearchParams();
  const [tab, setTab] = useState<Tab>('unread');
  // Pushes open the inbox on a tab with ?inbox=<tab>.
  const linked = searchParams.get('inbox');
  const { openOther } = panel;
  useEffect(() => {
    if (!linked) return;
    if (isTab(linked)) openOther('inbox', { detail: linked });
    setSearchParams((params) => {
      params.delete('inbox');
      return params;
    }, { replace: true });
  }, [linked, setSearchParams, openOther]);
  // Opened from elsewhere (an info sheet, the shortcut) on a given tab.
  const requested = panel.detail;
  useEffect(() => {
    if (isTab(requested ?? null)) setTab(requested as Tab);
  }, [requested]);
  const isOpen = panel.isOpen;
  const tabsId = useId();
  const unread = useInfiniteQuery(inboxQuery('unread'));
  const all = useInfiniteQuery({ ...inboxQuery('all'), enabled: isOpen && tab === 'all' });
  const highlights = useInfiniteQuery({ ...inboxQuery('highlights'), enabled: isOpen && tab === 'highlights' });
  const reminders = useReminders(isOpen && tab === 'reminders');
  const scheduled = useScheduledMessages(isOpen && tab === 'scheduled');
  const following = useJoinedThreads();
  const unreadStates = useEffectiveUnread();
  const servers = useServers().data;
  const dueReminders = useReminders().data?.filter((r) => r.firedAt && !r.doneAt).length ?? 0;
  const saved = useInfiniteQuery({
    queryKey: savedKeys.list,
    queryFn: ({ pageParam }) => api<SavedResponse>(`/api/saved${pageParam ? `?before=${pageParam}` : ''}`),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => (page.hasMore ? page.items.at(-1)?.message.id : undefined),
    enabled: isOpen && tab === 'saved',
  });
  const markRead = useMutation({
    mutationFn: (messageIds?: string[]) => api<void>('/api/inbox/read', { method: 'POST', body: messageIds ? { messageIds } : {} }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: inboxKey }),
  });
  const unsave = useToggleSaved();
  const unreadCount = unread.data?.pages[0]?.unreadCount ?? 0;
  const unreadChannels = useUnreadsCount();
  const onUnreads = !!useMatch('/app/unreads');
  // The mention icon wiggles once whenever something new arrives, not when items are read.
  const pending = unreadCount + dueReminders;
  const lastPending = useRef<number | null>(null);
  const [arrivals, setArrivals] = useState(0);
  const loaded = unread.data !== undefined;
  useEffect(() => {
    if (!loaded) return;
    if (lastPending.current !== null && pending > lastPending.current) setArrivals((n) => n + 1);
    lastPending.current = pending;
  }, [pending, loaded]);

  // Like Discord's inbox, going to an item closes it.
  function leave(path: string, state?: unknown) {
    panel.close();
    navigate(path, { state });
  }
  function open(location: MessageLocation, message: Message) {
    leave(messagePath(location), { jumpTo: message.id });
  }
  function show(next: Tab) {
    setTab(next);
    if (!isOpen) panel.open();
  }

  const pages = tab === 'saved' ? saved : tab === 'all' ? all : tab === 'highlights' ? highlights : unread;
  const list = tab === 'reminders' ? reminders : tab === 'scheduled' ? scheduled : tab === 'following' ? following : pages;
  const followed = [...(following.data ?? [])].sort((a, b) => (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? ''));
  const inboxItems = (tab === 'all' ? all : tab === 'highlights' ? highlights : unread).data?.pages.flatMap((p) => p.items) ?? [];
  const savedItems = saved.data?.pages.flatMap((p) => p.items) ?? [];
  const empty =
    tab === 'saved'
      ? savedItems.length === 0
      : tab === 'reminders'
        ? reminders.data?.length === 0
        : tab === 'scheduled'
          ? scheduled.data?.length === 0
          : tab === 'following'
            ? followed.length === 0
            : inboxItems.length === 0;
  const emptyText = {
    unread: t('inbox.emptyUnread'),
    all: t('inbox.emptyAll'),
    saved: t('saved.empty'),
    reminders: t('reminders.empty'),
    scheduled: t('scheduled.empty'),
    highlights: t('highlights.empty'),
    following: t('threadMembership.empty'),
  };
  const [editing, setEditing] = useState<ScheduledMessage | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const act = (work: Promise<unknown>) => {
    setActionError(null);
    work.catch((err: unknown) => setActionError(err instanceof Error ? err.message : String(err)));
  };
  const smallAction = `${ghostButton} h-6 px-1.5 text-xs`;
  const button = (active: boolean) =>
    `relative flex size-8 items-center justify-center rounded-md transition-colors duration-(--sis-duration-fast) hover:bg-text/7 hover:text-text ${active ? 'text-text' : 'text-muted'}`;
  const mentionsShown = isOpen && tab !== 'saved';
  const savedShown = isOpen && tab === 'saved';

  return (
    <div className="flex items-center gap-1">
      <Link
        to="/app/unreads"
        aria-label={unreadChannels > 0 ? t('unreads.openCount', { count: unreadChannels }) : t('unreads.title')}
        aria-current={onUnreads ? 'page' : undefined}
        title={t('unreads.title')}
        className={button(onUnreads)}
      >
        <UnreadsIcon />
        {unreadChannels > 0 && <CountBadge count={unreadChannels} corner />}
      </Link>
      <button
        type="button"
        aria-label={unreadCount > 0 ? t('inbox.openUnread', { count: unreadCount }) : t('inbox.open')}
        title={t('inbox.open')}
        aria-expanded={mentionsShown}
        onClick={() => (mentionsShown ? panel.close() : show('unread'))}
        className={button(mentionsShown)}
      >
        <span key={arrivals} className={arrivals > 0 ? 'sis-wiggle flex' : 'flex'}>
          <AtIcon />
        </span>
        {pending > 0 && <CountBadge count={pending} corner />}
      </button>
      <button
        type="button"
        aria-label={t('saved.open')}
        title={t('saved.open')}
        aria-expanded={savedShown}
        onClick={() => (savedShown ? panel.close() : show('saved'))}
        className={`${button(savedShown)} max-sm:hidden`}
      >
        <BookmarkIcon />
      </button>
      {isOpen && (
        <RightPanel
          id="inbox"
          label={t('inbox.title')}
          title={t('inbox.title')}
          actions={
            (tab === 'unread' || tab === 'all') &&
            unreadCount > 0 && (
              <button
                type="button"
                className={`${ghostButton} shrink-0 text-xs`}
                disabled={markRead.isPending}
                onClick={() => markRead.mutate(undefined)}
              >
                {t('inbox.markAllRead')}
              </button>
            )
          }
        >
          {/* Wraps instead of scrolling sideways, so every tab stays in sight. */}
          <div role="tablist" aria-label={t('inbox.title')} className="flex shrink-0 flex-wrap gap-1 border-b border-border px-3 py-2.5">
            {tabs.map((value) => (
              <button
                key={value}
                id={`${tabsId}-${value}`}
                type="button"
                role="tab"
                aria-selected={tab === value}
                tabIndex={tab === value ? 0 : -1}
                onClick={() => setTab(value)}
                onKeyDown={(e) => tabListKeyDown(e, tabs, tab, setTab, (v) => `${tabsId}-${v}`)}
                className={`flex h-7 shrink-0 items-center rounded-lg px-2.5 text-sm font-medium transition-colors duration-(--sis-duration-fast) ${
                  tab === value ? 'bg-text/12 text-text' : 'text-muted hover:bg-hover hover:text-text'
                }`}
              >
                {t(`inbox.tabs.${value}`)}
              </button>
            ))}
          </div>
          <div role="tabpanel" aria-labelledby={`${tabsId}-${tab}`} className="min-h-0 flex-1 overflow-y-auto pb-[env(safe-area-inset-bottom)]">
            {list.isPending && <p className="px-4 py-2 text-sm text-muted">{t('common:common.loading')}</p>}
            <div className="px-4">
              <FormError message={list.error?.message ?? markRead.error?.message ?? unsave.error?.message ?? actionError} />
            </div>
            {list.data && empty && <p className="px-4 py-3 text-sm text-muted">{emptyText[tab]}</p>}
            <ul className="flex flex-col gap-0.5 p-2">
              {tab === 'reminders' &&
                reminders.data?.map((reminder) => (
                  <Entry
                    key={reminder.id}
                    location={reminder}
                    message={reminder.message}
                    note={reminder.doneAt ? t('reminders.doneSection') : reminder.firedAt ? t('reminders.overdue') : formatDateTime(reminder.remindAt)}
                    unread={!!reminder.firedAt && !reminder.doneAt}
                    onOpen={() => open(reminder, reminder.message)}
                    actions={
                      <>
                        <button type="button" className={smallAction} onClick={() => act(setReminderDone(reminder.id, !reminder.doneAt))}>
                          {reminder.doneAt ? t('reminders.markUndone') : t('reminders.markDone')}
                        </button>
                        <button type="button" className={smallAction} onClick={() => act(deleteReminder(reminder.id))}>
                          {t('reminders.delete')}
                        </button>
                      </>
                    }
                  />
                ))}
              {tab === 'scheduled' &&
                scheduled.data?.map((item) => (
                  <ScheduledEntry
                    key={item.id}
                    item={item}
                    onOpen={() => leave(messagePath(item))}
                    onEdit={() => setEditing(item)}
                    onCancel={() => act(cancelScheduled(item.id))}
                  />
                ))}
              {tab === 'following' &&
                followed.map((thread) => (
                  <li key={thread.id} className="flex items-center rounded-lg transition-colors duration-(--sis-duration-fast) hover:bg-hover">
                    <button
                      type="button"
                      onClick={() => leave(`/app/servers/${thread.serverId}/${thread.parentId}/threads/${thread.id}`)}
                      className="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-2.5 text-left"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold">{thread.name}</span>
                        <span className="block truncate text-xs text-muted">
                          {t('threadMembership.place', { server: servers?.find((s) => s.id === thread.serverId)?.name ?? '', channel: thread.parentName })}
                        </span>
                      </span>
                      {thread.lastMessageAt && (
                        <time dateTime={thread.lastMessageAt} className="shrink-0 text-xs text-faint">
                          {formatDateTime(thread.lastMessageAt)}
                        </time>
                      )}
                      {isUnread(unreadStates?.find((s) => s.channelId === thread.id)) && (
                        <span role="img" aria-label={t('inbox.unreadDot')} className="size-2 shrink-0 rounded-full bg-accent" />
                      )}
                    </button>
                    <button type="button" className={`${smallAction} mr-2 shrink-0`} onClick={() => act(setThreadJoined(thread.id, false))}>
                      {t('threadMembership.leave')}
                    </button>
                  </li>
                ))}
              {tab === 'reminders' || tab === 'scheduled' || tab === 'following' ? null : tab === 'saved'
                ? savedItems.map((item) => (
                    <Entry
                      key={item.message.id}
                      location={item}
                      message={item.message}
                      onOpen={() => open(item, item.message)}
                      onRemove={() => unsave.mutate({ messageId: item.message.id, saved: false })}
                    />
                  ))
                : inboxItems.map((item) => (
                    <Entry
                      key={item.message.id}
                      location={item}
                      message={item.message}
                      note={t(`inbox.reasons.${item.reason}`)}
                      unread={!item.readAt}
                      onMarkRead={() => markRead.mutate([item.message.id])}
                      onOpen={() => {
                        if (!item.readAt) markRead.mutate([item.message.id]);
                        open(item, item.message);
                      }}
                    />
                  ))}
            </ul>
            {tab !== 'reminders' && tab !== 'scheduled' && tab !== 'following' && pages.hasNextPage && (
              <div className="px-4 py-2">
                <button type="button" className={secondaryButton} disabled={pages.isFetchingNextPage} onClick={() => pages.fetchNextPage()}>
                  {pages.isFetchingNextPage ? t('common:common.loading') : t('inbox.more')}
                </button>
              </div>
            )}
          </div>
        </RightPanel>
      )}
      {editing && (
        <TimeDialog
          title={t('scheduled.editTitle')}
          submitLabel={t('scheduled.save')}
          initial={new Date(Math.max(Date.parse(editing.sendAt), Date.now() + 60_000))}
          content={editing.content}
          onSubmit={(at, content) => editScheduled(editing.id, { sendAt: at, ...(content !== undefined && { content }) })}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
