import {
  createThreadSchema,
  hasPermission,
  MENTION_PATTERN,
  Permission,
  type Channel,
  type Message,
  type MessagesResponse,
  type PublicUser,
  type ThreadSummary,
} from '@sisoda/shared';
import { useMutation, useQuery, type InfiniteData } from '@tanstack/react-query';
import { useId, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router';
import { api, ApiError, queryClient, useCurrentUser } from '../api';
import { flattenPages, messagesKey, patchMessage, useMessages } from '../chat';
import { formatDateTime, formatRemaining, useNow } from '../format';
import { gradientText, useDisplayName, useServer } from '../servers';
import { threadListQuery } from '../threadLookup';
import { isUnread, markRead, useChannelUnread } from '../unread';
import { onReconnect, socket } from '../socket';
import { useCanAddToWiki } from '../wiki';
import { Avatar, ConfirmDialog, Dialog, DialogActions, ErrorDialog, Field, FormError, Menu, primaryButton, secondaryButton, tabListKeyDown, useContextMenu, useCopy, type MenuItem } from '../ui';
import { ArchiveIcon, IdIcon, LinkIcon, LockIcon, LogoutIcon, MoreIcon, PencilIcon, PlusIcon } from '../icons';
import { CheckIcon, TrashIcon } from '../voice/icons';
import { useNotificationMenu } from './dialogs';
import { setThreadJoined, useJoinedThreads } from '../favorites';
import { BookIcon, ChatContext, MessageMarkdown, useChat, type ChatContextValue } from './messageContent';
import { ChannelStart, MessagePane, PinIcon, useServerChatContext } from './messages';
import { isWide, RightPanel, useRightPanel } from './rightPanel';
import { AddToWikiDialog } from '../pages/wiki';
import { issueMessage } from '../i18n';

const threadsKey = (channelId: string) => threadListQuery(channelId).queryKey;

const threadPath = (serverId: string, channelId: string, threadId: string) =>
  `/app/servers/${serverId}/${channelId}/threads/${threadId}`;

function useThreads(channelId: string, enabled = true) {
  return useQuery({ ...threadListQuery(channelId), enabled });
}

function upsertThread(thread: ThreadSummary) {
  queryClient.setQueryData<ThreadSummary[]>(
    threadsKey(thread.parentId),
    (threads) => threads && [thread, ...threads.filter((t) => t.id !== thread.id)],
  );
  if (thread.starterMessageId) patchMessage(thread.parentId, thread.starterMessageId, { thread });
}

function forgetThread(parentId: string, threadId: string) {
  queryClient.setQueryData<ThreadSummary[]>(threadsKey(parentId), (threads) =>
    threads?.filter((t) => t.id !== threadId),
  );
  const pages = queryClient.getQueryData<InfiniteData<MessagesResponse>>(messagesKey(parentId));
  const starter = pages?.pages.flatMap((page) => page.messages).find((m) => m.thread?.id === threadId);
  if (starter) patchMessage(parentId, starter.id, { thread: null });
}

socket.on('thread:upserted', ({ thread }) => upsertThread(thread));
socket.on('thread:deleted', ({ parentId, threadId }) => forgetThread(parentId, threadId));
onReconnect(() => void queryClient.invalidateQueries({ queryKey: ['threads'] }));

// Renaming, archiving and locking anyone's thread or forum post; their starter may archive and lock their own.
export const managesThreads = (permissions: string) =>
  hasPermission(permissions, Permission.MANAGE_MESSAGES) || hasPermission(permissions, Permission.MANAGE_CHANNELS);

// A thread's or forum post's right-click menu wherever it is listed: open, mark read, mute and
// notifications, its link, archive, lock and (forum posts) pin for those allowed, and its id.
function useThreadMenu(serverId: string, thread: ThreadSummary & { pinned?: boolean }) {
  const { t } = useTranslation(['community', 'common', 'forums']);
  const navigate = useNavigate();
  const me = useCurrentUser();
  const clipboard = useCopy();
  const parent = useServer(serverId).data?.channels.find((c) => c.id === thread.parentId);
  const state = useChannelUnread(thread.id);
  const notifications = useNotificationMenu(thread.id, true);
  const membership = useThreadMembership(thread.id);
  const update = useMutation({
    mutationFn: (body: { archived?: boolean; locked?: boolean; pinned?: boolean }) =>
      api<unknown>(`/api/threads/${thread.id}`, { method: 'PATCH', body }),
  });
  const path = threadPath(serverId, thread.parentId, thread.id);

  function items(): MenuItem[] {
    const moderator = !!parent && managesThreads(parent.permissions);
    const owner = thread.ownerId === me.id;
    return [
      { label: t('threads.open'), icon: <ThreadIcon />, onSelect: () => navigate(path) },
      ...(isUnread(state) && state?.lastMessageId
        ? [{ label: t('common:contextMenu.markRead'), icon: <CheckIcon />, onSelect: () => void markRead(thread.id, state.lastMessageId!) }]
        : []),
      membership.item,
      { ...notifications.muteItem(t('threads.mute'), t('threads.unmute')), separatorBefore: true },
      notifications.levelItem(),
      {
        label: t('common:contextMenu.copyLink'),
        icon: <LinkIcon />,
        separatorBefore: true,
        onSelect: () => void clipboard.copy('link', `${window.location.origin}${path}`),
      },
      ...(moderator || owner
        ? [
            {
              label: t(thread.archived ? 'threads.unarchive' : 'threads.archive'),
              icon: <ArchiveIcon />,
              separatorBefore: true,
              onSelect: () => update.mutate({ archived: !thread.archived }),
            },
          ]
        : []),
      ...(moderator || (owner && !thread.locked)
        ? [{ label: t(thread.locked ? 'forums:post.unlock' : 'threads.lock'), icon: <LockIcon />, onSelect: () => update.mutate({ locked: !thread.locked }) }]
        : []),
      ...(moderator && thread.pinned !== undefined
        ? [{ label: t(thread.pinned ? 'forums:post.unpin' : 'forums:post.pin'), icon: <PinIcon />, onSelect: () => update.mutate({ pinned: !thread.pinned }) }]
        : []),
      { label: t('threads.copyId'), icon: <IdIcon />, separatorBefore: true, onSelect: () => void clipboard.copy('id', thread.id) },
    ];
  }

  const error = update.error?.message ?? notifications.error ?? clipboard.error ?? membership.error;
  const dialogs = error && (
    <ErrorDialog
      message={error}
      onClose={() => {
        update.reset();
        notifications.reset();
        clipboard.reset();
        membership.reset();
      }}
    />
  );
  return { items, dialogs };
}

// Joining lists the thread under its channel and lets "all messages" notify; posting joins too.
function useThreadMembership(threadId: string) {
  const { t } = useTranslation('reading');
  const joined = !!useJoinedThreads().data?.some((th) => th.id === threadId);
  const toggle = useMutation({ mutationFn: () => setThreadJoined(threadId, !joined) });
  const item: MenuItem = {
    label: joined ? t('threadMembership.leave') : t('threadMembership.join'),
    icon: joined ? <LogoutIcon /> : <PlusIcon />,
    separatorBefore: true,
    onSelect: () => toggle.mutate(),
  };
  return { joined, item, toggle, error: toggle.error?.message, reset: toggle.reset };
}

// Spreads a thread's menu over a link to it.
export function ThreadMenuArea({ serverId, thread, children }: { serverId: string; thread: ThreadSummary & { pinned?: boolean }; children: ReactNode }) {
  const { t } = useTranslation('community');
  const menu = useThreadMenu(serverId, thread);
  const contextMenu = useContextMenu(t('threads.menu'), menu.items);
  return (
    <div className="contents" {...contextMenu.handlers}>
      {children}
      {contextMenu.menu}
      {menu.dialogs}
    </div>
  );
}

const lastActivity = (thread: ThreadSummary) => (thread.lastMessageAt ? Date.parse(thread.lastMessageAt) : 0);

export function ThreadIcon() {
  return (
    <svg
      width={18}
      height={18}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M7 4v9a4 4 0 0 0 4 4h9" />
      <path d="m16 13 4 4-4 4" />
    </svg>
  );
}

function ThreadMeta({ thread, showArchived = true }: { thread: ThreadSummary; showArchived?: boolean }) {
  const { t } = useTranslation('community');
  const now = useNow(false);
  const parts = [
    thread.messageCount === 0 || !thread.lastMessageAt
      ? t('threads.noMessages')
      : t('threads.summary', {
          count: thread.messageCount,
          time: formatRemaining(now - Date.parse(thread.lastMessageAt)),
        }),
  ];
  if (showArchived && thread.archived) parts.push(t('threads.archivedTag'));
  return <span className="min-w-0 shrink-[3] truncate text-muted">{parts.join(' · ')}</span>;
}

function useThreadUnread(threadId: string) {
  const state = useChannelUnread(threadId);
  return { unread: isUnread(state), mentions: state?.mentionCount ?? 0 };
}

function UnreadMark({ unread, mentions }: { unread: boolean; mentions: number }) {
  const { t } = useTranslation(['community', 'common']);
  if (mentions > 0) {
    return (
      <span
        role="img"
        aria-label={t('common:channels.mentions', { count: mentions })}
        className="flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold text-accent-fg"
      >
        {mentions}
      </span>
    );
  }
  if (!unread) return null;
  return <span role="img" aria-label={t('threads.unread')} className="size-2 shrink-0 rounded-full bg-text" />;
}

export function ThreadSummaryLink({ message }: { message: Message }) {
  const { serverId } = useChat();
  const { thread } = message;
  const { unread, mentions } = useThreadUnread(thread?.id ?? '');
  if (!thread || !serverId) return null;
  return (
    <ThreadMenuArea serverId={serverId} thread={thread}>
    <Link
      to={threadPath(serverId, message.channelId, thread.id)}
      className="mt-1 flex w-fit max-w-full items-center gap-2 rounded-lg bg-text/7 px-2.5 py-1.5 text-sm transition-colors duration-(--sis-duration-fast) ease-sis hover:bg-text/12 pointer-coarse:py-2"
    >
      <span className="shrink-0 text-faint">
        <ThreadIcon />
      </span>
      <span className={`min-w-0 truncate ${unread || mentions > 0 ? 'font-semibold text-text' : 'font-medium'}`}>
        {thread.name}
      </span>
      <ThreadMeta thread={thread} />
      <UnreadMark unread={unread} mentions={mentions} />
    </Link>
    </ThreadMenuArea>
  );
}

let pendingThread: { channelId: string; message: Message | null; serverId: string } | null = null;
const createListeners = new Set<() => void>();

function setPendingThread(next: typeof pendingThread) {
  pendingThread = next;
  for (const listener of createListeners) listener();
}

// Without a message the thread starts empty, from the composer's menu.
export function openCreateThread(channelId: string, message: Message | null = null) {
  const serverId = /^\/app\/servers\/([^/]+)/.exec(window.location.pathname)?.[1];
  if (!serverId) throw new Error('openCreateThread needs a server channel route');
  setPendingThread({ channelId, message, serverId });
}

// A plain-text guess at a name; the user edits it before creating.
function suggestedName(content: string) {
  return content
    .replace(MENTION_PATTERN, '')
    .replace(/[*_~`|>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
}

function fieldError(err: Error | null, field: string) {
  return err instanceof ApiError ? err.fields?.[field] : undefined;
}

export function CreateThreadDialogHost() {
  const pending = useSyncExternalStore(
    (listener) => {
      createListeners.add(listener);
      return () => createListeners.delete(listener);
    },
    () => pendingThread,
  );
  if (!pending) return null;
  return (
    <CreateThreadDialog
      key={pending.message?.id ?? pending.channelId}
      channelId={pending.channelId}
      message={pending.message}
      serverId={pending.serverId}
      onClose={() => setPendingThread(null)}
    />
  );
}

function CreateThreadDialog({
  channelId,
  message,
  serverId,
  onClose,
}: {
  channelId: string;
  message: Message | null;
  serverId: string;
  onClose: () => void;
}) {
  const { t } = useTranslation('community');
  const navigate = useNavigate();
  const [error, setError] = useState<string | undefined>();
  const create = useMutation({
    mutationFn: (name: string) =>
      api<{ thread: ThreadSummary }>(`/api/channels/${channelId}${message ? `/messages/${message.id}` : ''}/threads`, {
        method: 'POST',
        body: { name },
      }),
    onSuccess: ({ thread }) => {
      upsertThread(thread);
      onClose();
      navigate(threadPath(serverId, thread.parentId, thread.id));
    },
  });
  const serverError = fieldError(create.error, 'name');

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    create.reset();
    const parsed = createThreadSchema.safeParse({ name: new FormData(e.currentTarget).get('name') });
    setError(parsed.success ? undefined : issueMessage(parsed.error.issues[0]?.message));
    if (parsed.success) create.mutate(parsed.data.name);
  }

  return (
    <Dialog onClose={onClose} title={t('threads.create')}>
      <form noValidate onSubmit={submit} className="flex flex-col gap-3">
        <Field
          label={t('threads.name')}
          name="name"
          autoComplete="off"
          autoFocus
          maxLength={100}
          defaultValue={message ? suggestedName(message.content) : ''}
          error={error ?? serverError}
        />
        <FormError message={serverError ? null : create.error?.message} />
        <DialogActions>
          <button type="submit" className={primaryButton} disabled={create.isPending}>
            {t('threads.submit')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function ThreadRow({ thread, serverId }: { thread: ThreadSummary; serverId: string }) {
  const { unread, mentions } = useThreadUnread(thread.id);
  const { t } = useTranslation('community');
  const menu = useThreadMenu(serverId, thread);
  const contextMenu = useContextMenu(t('threads.menu'), menu.items);
  return (
    <li {...contextMenu.handlers}>
      {contextMenu.menu}
      {menu.dialogs}
      <Link
        to={threadPath(serverId, thread.parentId, thread.id)}
        className="flex items-center gap-2 rounded-md px-2 py-2 transition-colors duration-(--sis-duration-fast) ease-sis hover:bg-hover"
      >
        <span className="flex min-w-0 flex-1 flex-col">
          <span className={`truncate ${unread || mentions > 0 ? 'font-semibold' : 'font-medium'}`}>{thread.name}</span>
          <span className="flex text-xs">
            <ThreadMeta thread={thread} showArchived={false} />
          </span>
        </span>
        <UnreadMark unread={unread} mentions={mentions} />
      </Link>
    </li>
  );
}

const threadTabs = ['active', 'archived'] as const;

// The channel's threads, in the right panel.
export function ThreadsButton({ channel, canCreate }: { channel: Channel; canCreate: boolean }) {
  const { t } = useTranslation(['community', 'common']);
  const { serverId = '' } = useParams();
  const panel = useRightPanel('threads');
  const [tab, setTab] = useState<(typeof threadTabs)[number]>('active');
  const tabsId = useId();
  const threads = useThreads(channel.id, panel.isOpen);

  // Archived ones come newest-archived first from the API.
  const shown =
    tab === 'active'
      ? (threads.data ?? []).filter((thread) => !thread.archived).sort((a, b) => lastActivity(b) - lastActivity(a))
      : (threads.data ?? []).filter((thread) => thread.archived);

  return (
    <>
      <button
        type="button"
        aria-label={t('threads.title')}
        title={t('threads.title')}
        aria-expanded={panel.isOpen}
        onClick={panel.toggle}
        className={`flex size-8 items-center justify-center rounded-md transition-colors duration-(--sis-duration-fast) ease-sis hover:bg-hover hover:text-text ${panel.isOpen ? 'text-text' : 'text-muted'}`}
      >
        <ThreadIcon />
      </button>
      {panel.isOpen && (
        <RightPanel
          id="threads"
          label={t('threads.title')}
          title={
            <>
              <span className="shrink-0 text-faint">
                <ThreadIcon />
              </span>
              <span className="truncate">{t('threads.title')}</span>
            </>
          }
          actions={
            canCreate && (
              <button
                type="button"
                onClick={() => openCreateThread(channel.id)}
                className={`${primaryButton} mr-1 h-7! px-2.5! text-xs!`}
              >
                {t('threads.new')}
              </button>
            )
          }
        >
          <div role="tablist" aria-label={t('threads.title')} className="flex shrink-0 gap-1 border-b border-border px-3 py-2">
            {threadTabs.map((value) => (
              <button
                key={value}
                id={`${tabsId}-${value}`}
                type="button"
                role="tab"
                aria-selected={tab === value}
                tabIndex={tab === value ? 0 : -1}
                onClick={() => setTab(value)}
                onKeyDown={(e) => tabListKeyDown(e, threadTabs, tab, setTab, (v) => `${tabsId}-${v}`)}
                className={`flex h-7 items-center rounded-md px-2.5 text-sm font-medium transition-colors duration-(--sis-duration-fast) ease-sis ${
                  tab === value ? 'bg-accent-soft text-text' : 'text-muted hover:bg-hover hover:text-text'
                }`}
              >
                {t(`threads.tabs.${value}`)}
              </button>
            ))}
          </div>
          <div role="tabpanel" aria-labelledby={`${tabsId}-${tab}`} className="min-h-0 flex-1 overflow-y-auto p-2">
            {threads.isPending && <p className="p-2 text-sm text-muted">{t('common:common.loading')}</p>}
            {threads.isError && <FormError message={threads.error.message} />}
            {threads.data && shown.length === 0 && (
              <p className="p-2 text-sm text-muted">{t(tab === 'active' ? 'threads.emptyActive' : 'threads.emptyArchived')}</p>
            )}
            <ul className="flex flex-col">
              {shown.map((thread) => (
                <ThreadRow key={thread.id} thread={thread} serverId={serverId} />
              ))}
            </ul>
          </div>
        </RightPanel>
      )}
    </>
  );
}

type ThreadDialog = 'rename' | 'delete' | null;

const panelButton =
  'flex size-8 shrink-0 items-center justify-center rounded-md text-muted transition-colors duration-(--sis-duration-fast) ease-sis hover:bg-hover hover:text-text aria-expanded:bg-hover aria-expanded:text-text';

// A thread in the right panel beside its channel (the route's thread).
export function ThreadPanel({ serverId, parent, threadId }: { serverId: string; parent: Channel; threadId: string }) {
  const me = useCurrentUser();
  const { t } = useTranslation(['community', 'common']);
  const navigate = useNavigate();
  const threads = useThreads(parent.id);
  const [dialog, setDialog] = useState<ThreadDialog>(null);
  const membership = useThreadMembership(threadId);
  const notifications = useNotificationMenu(threadId, true);
  const { t: tRead } = useTranslation('reading');
  const { t: tWiki } = useTranslation('wiki');
  const canAddToWiki = useCanAddToWiki(serverId);
  const [addingToWiki, setAddingToWiki] = useState(false);
  const channelPath = `/app/servers/${serverId}/${parent.id}`;
  const update = useMutation({
    mutationFn: (body: { name?: string; archived?: boolean }) =>
      api<unknown>(`/api/threads/${threadId}`, { method: 'PATCH', body }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: threadsKey(parent.id) });
      setDialog(null);
    },
  });
  const remove = useMutation({
    mutationFn: () => api<void>(`/api/threads/${threadId}`, { method: 'DELETE' }),
    onSuccess: () => {
      setDialog(null);
      navigate(channelPath, { replace: true });
      forgetThread(parent.id, threadId);
    },
  });

  const thread = threads.data?.find((th) => th.id === threadId);
  if (threads.isPending) {
    return (
      <RightPanel id="thread" label={t('threads.title')} title={<span className="truncate">{t('threads.title')}</span>}>
        <p className="px-4 py-3 text-sm text-muted">{t('common:common.loading')}</p>
      </RightPanel>
    );
  }
  if (threads.isError) {
    return (
      <RightPanel id="thread" label={t('threads.title')} title={<span className="truncate">{t('threads.title')}</span>}>
        <div className="flex flex-col items-start gap-3 px-4 py-4">
          <FormError message={threads.error.message} />
          <button type="button" className={secondaryButton} onClick={() => threads.refetch()}>
            {t('common:actions.retry')}
          </button>
        </div>
      </RightPanel>
    );
  }
  if (!thread) return <Navigate to={channelPath} replace state={{ notice: t('threads.gone') }} />;

  const can = (bit: bigint) => hasPermission(parent.permissions, bit);
  const canDelete = can(Permission.MANAGE_MESSAGES) || can(Permission.MANAGE_CHANNELS);
  const canModerate = canDelete || thread.ownerId === me.id;
  const channel: Channel = { ...parent, id: thread.id, name: thread.name, topic: null };
  const menuItems: MenuItem[] = [
    { ...notifications.levelItem(), label: tRead('threadMembership.notifications') },
    ...(canAddToWiki && thread.starterMessageId ? [{ label: tWiki('addTo.action'), icon: <BookIcon />, onSelect: () => setAddingToWiki(true) }] : []),
    ...(canModerate
      ? [
          {
            label: t('threads.rename'),
            icon: <PencilIcon />,
            separatorBefore: true,
            onSelect: () => {
              update.reset();
              setDialog('rename');
            },
          },
          {
            label: thread.archived ? t('threads.unarchive') : t('threads.archive'),
            icon: <ArchiveIcon />,
            onSelect: () => update.mutate({ archived: !thread.archived }),
          },
        ]
      : []),
    ...(canDelete
      ? [
          {
            label: t('threads.delete'),
            icon: <TrashIcon />,
            danger: true,
            onSelect: () => {
              remove.reset();
              setDialog('delete');
            },
          },
        ]
      : []),
  ];

  return (
    <RightPanel
      id="thread"
      label={thread.name}
      expandable
      focus="composer"
      title={
        <>
          <span className="shrink-0 text-faint">
            <ThreadIcon />
          </span>
          <span className="min-w-0 truncate">{thread.name}</span>
        </>
      }
      actions={
        <>
          <button
            type="button"
            aria-pressed={membership.joined}
            disabled={membership.toggle.isPending}
            onClick={() => membership.toggle.mutate()}
            className="flex h-8 shrink-0 items-center rounded-full bg-text/7 px-3 text-sm font-medium text-muted transition-colors duration-(--sis-duration-fast) ease-sis hover:bg-text/12 hover:text-text aria-pressed:text-text disabled:opacity-60"
          >
            {membership.joined ? tRead('threadMembership.leave') : tRead('threadMembership.join')}
          </button>
          <Menu label={t('threads.options')} items={menuItems} buttonClassName={panelButton}>
            <MoreIcon />
          </Menu>
        </>
      }
    >
      <p className="truncate px-4 pt-2 text-xs text-muted">
        <Link to={channelPath} className="hover:text-text hover:underline">
          {t('threads.inChannel', { name: parent.name })}
        </Link>
      </p>
      {thread.archived && (
        <p
          role="status"
          className="mx-4 mt-2 flex flex-wrap items-center gap-3 rounded-lg bg-raised px-3 py-2 text-sm"
        >
          <span className="min-w-0 flex-1 text-muted">{t('threads.archivedNotice')}</span>
          {canModerate && (
            <button
              type="button"
              className={secondaryButton}
              disabled={update.isPending}
              onClick={() => update.mutate({ archived: false })}
            >
              {t('threads.unarchive')}
            </button>
          )}
        </p>
      )}
      {!dialog && (
        <div className="px-4">
          <FormError message={update.error?.message ?? membership.error ?? notifications.error} />
        </div>
      )}
      <MessagePane
        key={thread.id}
        serverId={serverId}
        channel={channel}
        start={
          <>
            <ChannelStart
              icon={<ThreadIcon />}
              title={thread.name}
              text={t('common:chat.threadStart', { name: thread.name })}
            />
            {thread.starterMessageId && (
              <StarterMessage serverId={serverId} parent={parent} messageId={thread.starterMessageId} />
            )}
          </>
        }
      />
      {addingToWiki && thread.starterMessageId && (
        <AddToWikiDialog
          serverId={serverId}
          channelId={parent.id}
          messageId={thread.starterMessageId}
          link={`${location.origin}/app/servers/${serverId}/${parent.id}?message=${thread.starterMessageId}`}
          onClose={() => setAddingToWiki(false)}
        />
      )}
      {dialog === 'rename' && (
        <RenameThreadDialog
          name={thread.name}
          pending={update.isPending}
          error={update.error}
          onSubmit={(name) => update.mutate({ name })}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'delete' && (
        <ConfirmDialog
          title={t('threads.delete')}
          message={t('threads.deleteMessage', { name: thread.name })}
          confirmLabel={t('threads.deleteConfirm')}
          pending={remove.isPending}
          error={remove.error?.message}
          onConfirm={() => remove.mutate()}
          onClose={() => setDialog(null)}
        />
      )}
    </RightPanel>
  );
}

function StarterMessage({ serverId, parent, messageId }: { serverId: string; parent: Channel; messageId: string }) {
  const { t } = useTranslation(['community', 'common']);
  const context = useServerChatContext(serverId, parent);
  const message = flattenPages(useMessages(parent.id).data).find((m) => m.id === messageId);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  // Beside the channel the thread stays open; on a phone the sheet would hide the message.
  const jump = (
    <button
      type="button"
      onClick={() =>
        isWide()
          ? navigate(pathname, { state: { jumpTo: messageId, jumpChannelId: parent.id } })
          : navigate(`/app/servers/${serverId}/${parent.id}`, { state: { jumpTo: messageId } })
      }
      className="w-fit shrink-0 text-xs text-muted underline underline-offset-2 hover:text-text"
    >
      {t('threads.jumpToStarter')}
    </button>
  );
  if (!message) return <div className="px-4 pb-2">{jump}</div>;
  // Laid out like a chat message, since it is the message the thread answers.
  return (
    <figure aria-label={t('threads.starter')} className="flex gap-4 px-4 pt-1 pb-3 compact:gap-2">
      <div className="w-10 shrink-0 compact:w-11">
        {message.author && <Avatar user={message.author} size="chat" />}
      </div>
      <div className="min-w-0 flex-1">
        <figcaption className="flex min-w-0 items-baseline gap-2">
          {message.author ? (
            <StarterAuthor serverId={serverId} user={message.author} context={context} />
          ) : (
            <span className="font-semibold">{t('common:chat.deletedUser')}</span>
          )}
          <time dateTime={message.createdAt} className="shrink-0 text-xs text-faint">
            {formatDateTime(message.createdAt)}
          </time>
          <span className="ml-auto">{jump}</span>
        </figcaption>
        <div className="min-w-0">
          {message.content ? (
            <ChatContext value={context}>
              <MessageMarkdown content={message.content} />
            </ChatContext>
          ) : (
            <span className="text-muted">{t('common:chat.attachmentOnly')}</span>
          )}
        </div>
      </div>
    </figure>
  );
}

// Colored like the author's name on the thread's other messages.
function StarterAuthor({ serverId, user, context }: { serverId: string; user: PublicUser; context: ChatContextValue }) {
  const look = context.looks.get(user.id);
  return (
    <span
      className="min-w-0 truncate font-semibold"
      style={look?.gradient ? gradientText(look.gradient) : { color: context.colors.get(user.id) }}
    >
      {useDisplayName(serverId, user)}
    </span>
  );
}

function RenameThreadDialog({
  name,
  pending,
  error,
  onSubmit,
  onClose,
}: {
  name: string;
  pending: boolean;
  error: Error | null;
  onSubmit: (name: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation(['community', 'common']);
  const [invalid, setInvalid] = useState<string | undefined>();
  const serverError = fieldError(error, 'name');

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const parsed = createThreadSchema.safeParse({ name: new FormData(e.currentTarget).get('name') });
    setInvalid(parsed.success ? undefined : issueMessage(parsed.error.issues[0]?.message));
    if (parsed.success) onSubmit(parsed.data.name);
  }

  return (
    <Dialog onClose={onClose} title={t('threads.rename')}>
      <form noValidate onSubmit={submit} className="flex flex-col gap-3">
        <Field
          label={t('threads.name')}
          name="name"
          autoComplete="off"
          autoFocus
          maxLength={100}
          defaultValue={name}
          error={invalid ?? serverError}
        />
        <FormError message={serverError ? null : error?.message} />
        <DialogActions>
          <button type="submit" className={primaryButton} disabled={pending}>
            {t('common:actions.save')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
