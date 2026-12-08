import { isKlipyGif, isTextChannelType, hasPermission, JOIN_MESSAGE_VARIANTS, Permission, type Channel, type DmChannel, type MessageResponse, type ReactionSummary } from '@sisoda/shared';
import { KlipyGif } from './gifs';
import { useMutation } from '@tanstack/react-query';
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useLocation, useNavigate, useOutletContext, useParams } from 'react-router';
import { api, useCurrentUser } from '../api';
import {
  deliver,
  flattenPages,
  decodeMentions,
  encodeMentions,
  isStored,
  patchMessage,
  plainSnippet,
  removeMessage,
  speak,
  upsertMessage,
  useMessages,
  usePins,
  type ChatMessage,
} from '../chat';
import { EmojiPopover, quickReactions, rememberEmoji } from '../emoji';
import { formatDateTime, formatDay, formatFullDateTime, formatRemaining, formatTime, useNow } from '../format';
import { useAppearance } from '../appearance';
import { useKeybind } from '../keybinds';
import { friendName, useRelationships } from '../social';
import { gradientText, memberColors, memberLooks, memberNames, useMembers, useServer, useServerEmojis } from '../servers';
import { isHeldUnread, isUnread, markRead, markUnread, noteOwnMessage, releaseUnread, useUnread } from '../unread';
import { useSavedIds, useToggleSaved } from '../saved';
import { useCanAddToWiki } from '../wiki';
import { createReminder, presetTime } from '../reminders';
import { noticeReminderSet, reminderMenuItems, TimeDialog } from './reminders';
import { ReactionFace, ReactionsDialog, reactionKey } from './reactionList';
import { playBurst, SparkleIcon } from './superReactions';
import { Avatar, BotBadge, RoleIcon, ServerTagBadge, ConfirmDialog, ErrorState, FormError, Menu, MessageSkeleton, secondaryButton, keepsNativeMenu, useContextMenu, type MenuItem } from '../ui';
import { BookmarkIcon, CloseIcon, ChannelTypeIcon, MoreIcon, PencilIcon, SmileIcon, ArrowUpRightIcon, ClockIcon, CopyIcon, EyeIcon, FlagIcon, ForwardIcon, IdIcon, ImageIcon, LinkIcon, ListIcon, MegaphoneIcon, PlugIcon } from '../icons';
import { ActionSheet, useNarrowScreen } from './actionSheet';
import { Composer } from './composer';
import { ForwardDialog, ForwardedMessage } from './forward';
import { AddToWikiDialog } from '../pages/wiki';
import { CrosspostLabel, PublishDialog, useCanPublish } from './announcements';
import { MessageStickerView } from '../pages/stickers';
import { ReportDialog } from './moderation';
import type { ServerOutletContext } from '../pages/server';
import {
  AltTextDialog,
  Attachments,
  BookIcon,
  ChatContext,
  Embeds,
  InlineMarkdown,
  MessageMarkdown,
  mentionableRoles,
  RichEmbeds,
  nameOf,
  useChat,
  type ChatContextValue,
} from './messageContent';
import { InviteCards } from './inviteCard';
import { MessageComponents } from './messageComponents';
import { PollCard } from './polls';
import { VoiceMessageButton } from './voiceMessage';
import { isWide, RightPanel, useRightPanel } from './rightPanel';
import { DownloadIcon, HeadphonesIcon, PhoneIcon, TrashIcon, VolumeIcon } from '../voice/icons';
import { CakeIcon, SuggestQuestionDialog } from '../pages/rituals';
import { useAppMenuItems } from './slashCommands';
import { openCreateThread, ThreadIcon, ThreadSummaryLink } from './threads';
import { UserCard } from './userCard';
import { UserContextMenu } from './userMenu';
import { OnboardingNotice } from '../pages/onboarding';
import { VerificationNotice } from '../pages/safety';

const groupWindowMs = 7 * 60 * 1000;
const nearBottomPx = 48;
const loadOlderPx = 300;
const maxJumpPages = 40;

function ReplyIcon() {
  return (
    <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M9 17 4 12l5-5" />
      <path d="M20 18v-2a4 4 0 0 0-4-4H4" />
    </svg>
  );
}

export function PinIcon() {
  return (
    <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 17v5" />
      <path d="M9 10.76V6h6v4.76a2 2 0 0 0 1.11 1.79l1.78.9A2 2 0 0 1 19 15.24V17H5v-1.76a2 2 0 0 1 1.11-1.79l1.78-.9A2 2 0 0 0 9 10.76Z" />
      <path d="M8 6h8V2H8z" />
    </svg>
  );
}

// Who a message is shown as: its author, or the webhook (each webhook name posts as its own sender).
const senderOf = (message: ChatMessage) =>
  message.webhook ? `webhook:${message.webhook.id ?? ''}:${message.webhook.name}:${message.webhook.avatarUrl ?? ''}` : message.author?.id;

function useWindowFocused() {
  const [focused, setFocused] = useState(() => document.hasFocus() && !document.hidden);
  useEffect(() => {
    const update = () => setFocused(document.hasFocus() && !document.hidden);
    window.addEventListener('focus', update);
    window.addEventListener('blur', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.removeEventListener('focus', update);
      window.removeEventListener('blur', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);
  return focused;
}

const coarsePointer = () => window.matchMedia('(pointer: coarse)').matches;

function useMyTimeout(serverId: string) {
  const me = useCurrentUser();
  const until = useMembers(serverId).data?.find((m) => m.user.id === me.id)?.timeoutUntil;
  const end = until ? Date.parse(until) : 0;
  const now = useNow(end > Date.now());
  return end > now ? end - now : 0;
}

// Without a channel (server-wide views such as the rules) nothing is allowed.
export function useServerChatContext(serverId: string, channel?: Channel): ChatContextValue {
  const me = useCurrentUser();
  const server = useServer(serverId).data;
  const roles = server?.roles;
  // Thread views pass the thread as a channel that isn't in the server's channel list.
  const inThread = !!channel && !!server && !server.channels.some((c) => c.id === channel.id);
  const members = useMembers(serverId).data;
  const emojis = useServerEmojis(serverId).data;
  const timedOut = useMyTimeout(serverId) > 0;
  const permissions = channel?.permissions ?? '0';
  const textChannel = isTextChannelType(channel?.type);
  const mediaFilter = server?.mediaFilter ?? 'OFF';
  // Threads carry their parent's flag in the channel object they are shown with.
  const nsfw = !!channel?.nsfw;
  const archived = !!channel?.archived;
  const { roleColors } = useAppearance();
  return useMemo(() => {
    const can = (bit: bigint) => hasPermission(permissions, bit);
    return {
      meId: me.id,
      serverId,
      users: new Map(members?.map((m) => [m.user.id, m.avatarUrl ? { ...m.user, avatarUrl: m.avatarUrl } : m.user])),
      names: memberNames(members),
      emojis: emojis ?? [],
      colors: memberColors(members, roles ?? []),
      looks: memberLooks(members, roles ?? []),
      roles: roles ?? [],
      myRoleIds: members?.find((m) => m.user.id === me.id)?.roleIds ?? [],
      blurMedia: (authorId: string | null) => {
        if (mediaFilter === 'OFF') return false;
        if (mediaFilter === 'ALL' || nsfw) return true;
        return !members?.find((m) => m.user.id === authorId)?.roleIds.length;
      },
      canModerate: can(Permission.MANAGE_MESSAGES),
      canPin: can(Permission.MANAGE_MESSAGES) && !archived,
      canReact: can(Permission.ADD_REACTIONS) && !timedOut && !archived,
      canAttach: can(Permission.ATTACH_FILES),
      canMentionEveryone: can(Permission.MENTION_EVERYONE),
      canCreateThreads:
        textChannel && can(Permission.CREATE_THREADS) && can(Permission.SEND_MESSAGES) && !timedOut && !inThread && !archived,
      archived,
      permissions,
    };
    // roleColors is read inside memberColors and memberLooks.
  }, [me.id, serverId, members, emojis, roles, permissions, textChannel, timedOut, inThread, mediaFilter, nsfw, archived, roleColors]);
}

export function useDmChatContext(channel: DmChannel): ChatContextValue {
  const me = useCurrentUser();
  // Friend nicknames come from the relationship list.
  const relationships = useRelationships().data;
  return useMemo(
    () => ({
      meId: me.id,
      serverId: null,
      users: new Map(channel.recipients.map((u) => [u.id, u])),
      names: new Map(channel.recipients.map((u) => [u.id, friendName(u)])),
      emojis: [],
      colors: new Map(),
      looks: new Map(),
      roles: [],
      myRoleIds: [],
      // Images from people who aren't friends start blurred, like a stranger's message request.
      blurMedia: (authorId: string | null) =>
        authorId !== me.id && !relationships?.some((r) => r.type === 'FRIEND' && r.user.id === authorId),
      canModerate: false,
      canPin: true,
      canReact: true,
      canAttach: true,
      canMentionEveryone: false,
      canCreateThreads: false,
      archived: false,
      permissions: '0',
    }),
    [me.id, channel.recipients, relationships],
  );
}

function ComposerNotice({ children }: { children: ReactNode }) {
  return (
    <div className="mx-4 mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface px-3 py-2.5 text-sm">
      {children}
    </div>
  );
}

// Server text and voice channels; the voice view embeds this one. Threads pass their own `start`;
// `closed` replaces the composer when nothing else does (a locked forum post).
export function MessagePane({
  serverId,
  channel,
  start,
  closed,
}: {
  serverId: string;
  channel: Channel;
  start?: ReactNode;
  closed?: ReactNode;
}) {
  const { t } = useTranslation();
  const server = useServer(serverId).data;
  const { t: tAdmin } = useTranslation('serverAdmin');
  const { showRules, showOnboarding } = useOutletContext<ServerOutletContext>();
  const context = useServerChatContext(serverId, channel);
  const timeoutLeft = useMyTimeout(serverId);
  const inThread = !!server && !server.channels.some((c) => c.id === channel.id);
  const prefix = isTextChannelType(channel.type) && !inThread ? '#' : '';
  const can = (bit: bigint) => hasPermission(channel.permissions, bit);

  let notice: ReactNode = null;
  if (channel.archived) {
    notice = (
      <ComposerNotice>
        <p className="text-muted">{tAdmin('archive.bar')}</p>
      </ComposerNotice>
    );
  } else if (server?.rulesText && !server.rulesAccepted) {
    notice = (
      <ComposerNotice>
        <p className="min-w-0 flex-1 text-muted">{t('rules.composer')}</p>
        <button type="button" className={secondaryButton} onClick={showRules}>
          {t('rules.read')}
        </button>
      </ComposerNotice>
    );
  } else if (server?.onboarding.pending) {
    notice = (
      <ComposerNotice>
        <OnboardingNotice onOpen={showOnboarding} />
      </ComposerNotice>
    );
  } else if (!can(Permission.SEND_MESSAGES)) {
    notice = (
      <ComposerNotice>
        <p className="text-muted">{t('chat.noSendPermission')}</p>
      </ComposerNotice>
    );
  } else if (server?.verificationGate) {
    notice = (
      <ComposerNotice>
        <VerificationNotice server={server} />
      </ComposerNotice>
    );
  } else if (timeoutLeft > 0) {
    notice = (
      <ComposerNotice>
        <p className="text-muted">{t('chat.timedOut', { time: formatRemaining(timeoutLeft) })}</p>
      </ComposerNotice>
    );
  } else if (closed) {
    notice = <ComposerNotice>{closed}</ComposerNotice>;
  }

  return (
    <ChatPane
      context={context}
      channelId={channel.id}
      composerNotice={notice ?? undefined}
      slowModeSeconds={can(Permission.MANAGE_MESSAGES) ? 0 : channel.slowModeSeconds}
      voiceButton={<VoiceMessageButton channel={channel} />}
      placeholder={t(
        inThread ? 'chat.placeholderThread' : isTextChannelType(channel.type) ? 'chat.placeholder' : 'chat.placeholderVoice',
        { name: channel.name },
      )}
      start={
        start ?? (
          <ChannelStart
            icon={<ChannelTypeIcon type={channel.type} />}
            title={prefix + channel.name}
            text={t('chat.channelStart', { name: prefix + channel.name })}
            topic={channel.topic}
          />
        )
      }
    />
  );
}

export function ChatPane({
  context,
  channelId,
  placeholder,
  start,
  composerNotice,
  voiceButton,
  slowModeSeconds = 0,
}: {
  context: ChatContextValue;
  channelId: string;
  placeholder: string;
  start: ReactNode;
  // Shown instead of the composer when this user can't write here.
  composerNotice?: ReactNode;
  voiceButton?: ReactNode;
  slowModeSeconds?: number;
}) {
  const { t } = useTranslation();
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [sent, setSent] = useState(0);
  const [editingId, setEditingId] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const messages = flattenPages(useMessages(channelId).data);

  useKeybind('focusComposer', () => {
    if (!textareaRef.current) return false;
    textareaRef.current.focus();
  });

  function editLast() {
    const last = messages.findLast((m) => isStored(m) && m.author?.id === context.meId && m.content);
    if (last) setEditingId(last.id);
    return !!last;
  }

  return (
    <ChatContext value={context}>
      <div className="flex min-h-0 flex-1 flex-col">
        <MessageList
          channelId={channelId}
          start={start}
          stickSignal={sent}
          editingId={editingId}
          onEdit={(id) => {
            setEditingId(id);
            if (!id) textareaRef.current?.focus();
          }}
          onReply={(message) => {
            setReplyTo(message);
            textareaRef.current?.focus();
          }}
          onError={setActionError}
        />
        {actionError && (
          <div role="alert" className="mx-4 mb-1 flex items-center gap-2 rounded-md border border-danger px-3 py-1.5 text-sm text-danger">
            <span className="min-w-0 flex-1">{actionError}</span>
            <button
              type="button"
              aria-label={t('actions.close')}
              onClick={() => setActionError(null)}
              className="flex size-6 items-center justify-center rounded-sm hover:bg-hover"
            >
              <CloseIcon />
            </button>
          </div>
        )}
        {composerNotice ?? (
          <Composer
            channelId={channelId}
            placeholder={placeholder}
            replyTo={replyTo}
            onCancelReply={() => setReplyTo(null)}
            onSent={() => setSent((n) => n + 1)}
            onEditLast={editLast}
            textareaRef={textareaRef}
            slowModeSeconds={slowModeSeconds}
            voiceButton={voiceButton}
          />
        )}
      </div>
    </ChatContext>
  );
}

function sameDay(a: string, b: string) {
  return new Date(a).toDateString() === new Date(b).toDateString();
}

// Shown under the previous message without its own name and avatar.
function continuesGroup(previous: ChatMessage | undefined, message: ChatMessage) {
  return (
    !!previous &&
    sameDay(previous.createdAt, message.createdAt) &&
    !message.replyTo &&
    !message.interaction &&
    !message.localNotice &&
    !message.system &&
    !previous.system &&
    senderOf(previous) === senderOf(message) &&
    Date.parse(message.createdAt) - Date.parse(previous.createdAt) < groupWindowMs
  );
}

function MessageList({
  channelId,
  start,
  stickSignal,
  editingId,
  onEdit,
  onReply,
  onError,
}: {
  channelId: string;
  start: ReactNode;
  stickSignal: number;
  editingId: string | null;
  onEdit: (id: string | null) => void;
  onReply: (message: ChatMessage) => void;
  onError: (message: string) => void;
}) {
  const { t } = useTranslation();
  const query = useMessages(channelId);
  const unreadState = useUnread().data?.find((s) => s.channelId === channelId);
  const focused = useWindowFocused();
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  const [dividerAbove, setDividerAbove] = useState(false);
  const [seekingUnread, setSeekingUnread] = useState(false);
  const [unreadBarClosed, setUnreadBarClosed] = useState(false);
  const restore = useRef<{ height: number; top: number } | null>(null);
  const initialScrollDone = useRef(false);
  // Fixed when the channel opens so the divider doesn't move while reading.
  const divider = useRef<{ after: string | null } | null | undefined>(undefined);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const location = useLocation();
  const navigate = useNavigate();
  // From search and the inbox (state), or a copied message link (?message=). With a thread open
  // beside its channel, the jump is the thread's unless it names the channel.
  const { threadId } = useParams();
  const jumpState = location.state as { jumpTo?: string; jumpChannelId?: string } | null;
  const jumpIsMine = jumpState?.jumpChannelId ? jumpState.jumpChannelId === channelId : !threadId || threadId === channelId;
  const jumpTo = jumpIsMine ? (jumpState?.jumpTo ?? new URLSearchParams(location.search).get('message')) : null;

  const messages = flattenPages(query.data);
  const oldestId = messages[0]?.id;
  const newest = messages.at(-1);
  const newestReal = messages.findLast(isStored);
  const tabbableId = messages.some((m) => m.id === focusId) ? focusId : newest?.id;

  // Screen readers hear only messages others post while the channel is open, not pages of history.
  const chat = useChat();
  const [announcement, setAnnouncement] = useState('');
  const announcedId = useRef<string | null>(null);
  useEffect(() => {
    if (!newestReal) return;
    const previous = announcedId.current;
    announcedId.current = newestReal.id;
    if (previous === null || previous === newestReal.id || newestReal.author?.id === chat.meId) return;
    const name = newestReal.webhook?.name ?? (newestReal.author ? nameOf(chat, newestReal.author) : t('chat.deletedUser'));
    setAnnouncement(`${name}: ${plainSnippet(newestReal.content, chat.users, t('chat.unknownUser')) || t('chat.attachmentOnly')}`);
  }, [newestReal, chat, t]);

  if (divider.current === undefined && query.data) {
    divider.current = isUnread(unreadState) ? { after: unreadState?.lastReadMessageId ?? null } : null;
  }
  // "Mark unread" moves the divider to the new marker.
  if (isHeldUnread(channelId) && isUnread(unreadState) && divider.current?.after !== unreadState?.lastReadMessageId) {
    divider.current = { after: unreadState?.lastReadMessageId ?? null };
  }
  let dividerBeforeId: string | null = null;
  // Whether the first unread message is loaded; when not, the divider waits above the oldest one.
  let unreadLoaded = true;
  let unreadMessages: ChatMessage[] = [];
  if (divider.current) {
    const index = divider.current.after ? messages.findIndex((m) => m.id === divider.current?.after) : -1;
    dividerBeforeId = (index === -1 ? messages[0] : messages[index + 1])?.id ?? null;
    unreadLoaded = index !== -1 || !query.hasNextPage;
    unreadMessages = messages.slice(index + 1).filter(isStored);
  }
  const firstUnread = unreadMessages[0];
  // Like Discord, it outlives the read marker (opening the channel already moves that) until dismissed.
  const showUnreadBar = !unreadBarClosed && !atBottom && !!firstUnread && (dividerAbove || !unreadLoaded);

  function onScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < nearBottomPx;
    atBottomRef.current = bottom;
    setAtBottom(bottom);
    const marker = el.querySelector<HTMLElement>('[data-unread-divider]');
    setDividerAbove(!!marker && marker.offsetTop + marker.offsetHeight <= el.scrollTop);
    if (el.scrollTop < loadOlderPx && query.hasNextPage && !query.isFetchingNextPage) {
      restore.current = { height: el.scrollHeight, top: el.scrollTop };
      void query.fetchNextPage();
    }
  }

  function scrollToBottom() {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    atBottomRef.current = true;
    setAtBottom(true);
  }

  // Older pages are prepended: keep the reader's position.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !restore.current) return;
    el.scrollTop = restore.current.top + (el.scrollHeight - restore.current.height);
    restore.current = null;
  }, [oldestId]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !query.data) return;
    if (!initialScrollDone.current) {
      initialScrollDone.current = true;
      el.scrollTop = el.scrollHeight;
      const marker = el.querySelector<HTMLElement>('[data-unread-divider]');
      if (marker && marker.offsetTop < el.scrollTop) el.scrollTop = marker.offsetTop - 8;
      onScroll();
      return;
    }
    if (atBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [query.data, newest?.id]);

  useLayoutEffect(() => {
    if (stickSignal > 0) scrollToBottom();
  }, [stickSignal]);

  // Images, embeds and reactions change heights after render; stay pinned to the bottom.
  useEffect(() => {
    const el = scrollRef.current;
    const content = contentRef.current;
    if (!el || !content) return;
    const observer = new ResizeObserver(() => {
      if (atBottomRef.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  // A search result: page back through history until the message is loaded, then show it.
  // The API has no "messages around" cursor, so very old messages take a few pages.
  useEffect(() => {
    if (!jumpTo || !query.data || query.isFetchingNextPage) return;
    const target = scrollRef.current?.querySelector<HTMLElement>(`[data-message-id="${jumpTo}"]`);
    if (target) {
      target.scrollIntoView({ block: 'center' });
      target.focus({ preventScroll: true });
      target.animate([{ backgroundColor: 'var(--sis-accent-soft)' }, { backgroundColor: 'transparent' }], {
        duration: 2500,
        easing: 'ease-out',
      });
    } else if (query.hasNextPage && query.data.pages.length < maxJumpPages) {
      void query.fetchNextPage();
      return;
    } else {
      onError(t('search.jumpFailed'));
    }
    navigate(location.pathname, { replace: true, state: null });
  }, [jumpTo, query, location.pathname, navigate, onError, t]);

  // Short histories don't scroll, so older pages would never load by scrolling.
  useEffect(() => {
    const el = scrollRef.current;
    if (el && el.scrollHeight <= el.clientHeight && query.hasNextPage && !query.isFetchingNextPage) {
      void query.fetchNextPage();
    }
  }, [query, oldestId]);

  useEffect(() => {
    if (!atBottom || !focused || !newestReal || isHeldUnread(channelId)) return;
    if (unreadState && unreadState.lastReadMessageId === newestReal.id) return;
    void markRead(channelId, newestReal.id);
  }, [atBottom, focused, newestReal?.id, unreadState?.lastReadMessageId, channelId]);

  useEffect(() => () => void releaseUnread(channelId), [channelId]);

  // "X new messages" bar: page back until the first unread message is loaded, then show it.
  useEffect(() => {
    if (!seekingUnread || !query.data || query.isFetchingNextPage) return;
    if (!unreadLoaded && query.data.pages.length < maxJumpPages) {
      void query.fetchNextPage();
      return;
    }
    const el = scrollRef.current;
    const marker = el?.querySelector<HTMLElement>('[data-unread-divider]');
    if (el && marker) el.scrollTop = marker.offsetTop - 8;
    setSeekingUnread(false);
  }, [seekingUnread, unreadLoaded, query]);

  function markChannelRead() {
    setUnreadBarClosed(true);
    if (!isUnread(unreadState) || !unreadState?.lastMessageId) return;
    releaseUnread(channelId);
    void markRead(channelId, unreadState.lastMessageId);
  }

  useKeybind('markChannelRead', () => {
    if (!isUnread(unreadState)) return false;
    markChannelRead();
  });
  useKeybind('jumpToUnread', () => {
    if (!divider.current || !firstUnread) return false;
    setSeekingUnread(true);
  });

  // One message is in the tab order; arrow keys move between messages (roving tabindex).
  function moveFocus(e: KeyboardEvent<HTMLDivElement>) {
    if (!(e.target instanceof HTMLElement) || !e.target.matches('article[data-message-id]')) return;
    const articles = [...e.currentTarget.querySelectorAll<HTMLElement>('article[data-message-id]')];
    const index = articles.indexOf(e.target);
    const next = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: articles.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    articles[Math.max(0, Math.min(next, articles.length - 1))]?.focus();
  }

  function selectOnTouch(e: MouseEvent<HTMLElement>, id: string) {
    if (!coarsePointer()) return;
    if ((e.target as HTMLElement).closest('a, button, textarea, input, video, audio')) return;
    setSelectedId((current) => (current === id ? null : id));
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <p role="status" className="sr-only">
        {announcement}
      </p>
      {showUnreadBar && (
        <div className="absolute inset-x-2 top-0 z-10 flex h-7 items-center overflow-hidden rounded-b-md bg-accent text-sm text-accent-fg shadow-pop">
          <button
            type="button"
            onClick={() => setSeekingUnread(true)}
            className="flex h-full min-w-0 flex-1 items-center px-3 text-left font-medium hover:bg-accent-hover"
          >
            <span className="truncate">
              {t(unreadLoaded ? 'chat.unreadBar' : 'chat.unreadBarMore', {
                count: unreadMessages.length,
                since: sameDay(firstUnread.createdAt, new Date().toISOString())
                  ? formatTime(firstUnread.createdAt)
                  : formatDateTime(firstUnread.createdAt),
              })}
            </span>
          </button>
          <button
            type="button"
            onClick={markChannelRead}
            className="flex h-full shrink-0 items-center px-3 font-semibold hover:bg-accent-hover"
          >
            {t('contextMenu.markRead')}
          </button>
        </div>
      )}
      <div
        ref={scrollRef}
        role="log"
        aria-live="off"
        aria-label={t('chat.messages')}
        onScroll={onScroll}
        className="min-h-0 flex-1 overflow-y-auto [overflow-anchor:none]"
      >
        <div ref={contentRef} onKeyDown={moveFocus} className="flex min-h-full flex-col justify-end pb-6">
          {query.isPending && <MessageSkeleton />}
          {query.isError &&
            (query.data ? (
              <div className="flex items-center gap-3 px-4 py-3">
                <FormError message={query.error.message} />
                <button type="button" className="text-sm text-text underline underline-offset-2" onClick={() => void query.refetch()}>
                  {t('actions.retry')}
                </button>
              </div>
            ) : (
              <ErrorState message={query.error.message} pending={query.isFetching} onRetry={() => void query.refetch()} />
            ))}
          {query.isFetchingNextPage && <p className="px-4 py-2 text-center text-xs text-faint">{t('common.loading')}</p>}
          {query.data && !query.hasNextPage && start}
          {messages.map((message, index) => {
            const previous = messages[index - 1];
            const newDay = !previous || !sameDay(previous.createdAt, message.createdAt);
            const unreadStart = message.id === dividerBeforeId;
            const grouped = !unreadStart && continuesGroup(previous, message);
            return (
              <Fragment key={message.id}>
                {newDay && <DaySeparator date={message.createdAt} />}
                {unreadStart && (
                  <div data-unread-divider role="separator" aria-label={t('chat.newMessages')} className="relative mx-4 my-2 flex h-px items-center bg-accent">
                    <span className="absolute right-0 rounded-sm bg-accent px-1.5 text-[11px] leading-4 font-semibold text-accent-fg">
                      {t('chat.newMessages')}
                    </span>
                  </div>
                )}
                {message.system?.type === 'CALL' ? (
                  <CallMessageItem message={message} />
                ) : message.system?.type === 'VOICE_RECAP' ? (
                  <VoiceRecapItem message={message} />
                ) : message.system?.type === 'DAILY_QUESTION' ? (
                  <DailyQuestionItem message={message} onReply={() => onReply(message)} />
                ) : message.system?.type === 'BIRTHDAY' ? (
                  <BirthdayItem message={message} />
                ) : isBoardLine(message) ? (
                  <BoardLineItem message={message} />
                ) : message.system ? (
                  <SystemMessageItem message={message} onError={onError} />
                ) : (
                <MessageItem
                  message={message}
                  grouped={grouped}
                  editing={editingId === message.id}
                  selected={selectedId === message.id}
                  tabbable={message.id === tabbableId}
                  onFocus={() => setFocusId(message.id)}
                  onSelect={(e) => selectOnTouch(e, message.id)}
                  onEdit={(editing) => onEdit(editing ? message.id : null)}
                  onReply={() => onReply(message)}
                  onError={onError}
                />
                )}
              </Fragment>
            );
          })}
        </div>
      </div>
      {/* While a message is being edited the bubble would sit on top of its edit box. */}
      {!atBottom && !editingId && (
        <button
          type="button"
          onClick={scrollToBottom}
          className="sis-pop-in absolute right-4 bottom-2 flex h-8 items-center rounded-full border border-border bg-raised px-3.5 text-sm font-medium text-text shadow-pop transition-colors duration-(--sis-duration-fast) ease-sis hover:bg-hover"
        >
          {t('chat.jumpToPresent')}
        </button>
      )}
    </div>
  );
}

export function ChannelStart({
  icon,
  title,
  text,
  topic,
}: {
  icon: ReactNode;
  title: string;
  text: string;
  topic?: string | null;
}) {
  return (
    <div className="flex flex-col gap-1 px-4 pt-10 pb-4">
      <span className="mb-2 flex size-16 items-center justify-center rounded-full bg-raised text-muted [&_svg]:size-8">{icon}</span>
      <h2 className="text-2xl font-bold break-words">{title}</h2>
      <p className="text-muted">{text}</p>
      {topic && <p className="text-muted">{topic}</p>}
    </div>
  );
}

function DaySeparator({ date }: { date: string }) {
  const label = formatDay(date);
  return (
    <div role="separator" aria-label={label} className="mx-4 mt-4 mb-1 flex items-center gap-2">
      <span className="h-px flex-1 bg-border" />
      <span className="text-xs font-semibold text-faint">{label}</span>
      <span className="h-px flex-1 bg-border" />
    </div>
  );
}

// Shift held while choosing "Delete" skips the confirmation, as on Discord.
let shiftHeld = false;
window.addEventListener('keydown', (e) => (shiftHeld = e.shiftKey));
window.addEventListener('keyup', (e) => (shiftHeld = e.shiftKey));
window.addEventListener('blur', () => (shiftHeld = false));

const toolbarButton =
  'flex size-8 items-center justify-center rounded-md text-muted transition-colors duration-(--sis-duration-fast) ease-sis hover:bg-hover hover:text-text aria-expanded:bg-hover aria-expanded:text-text pointer-coarse:size-10';

// One reaction per person and emoji: a super one replaces the own normal one (an upgrade), anything
// else already given is taken off. The server sends the final counts either way.
function useReactionToggle(message: ChatMessage, onError: (message: string) => void) {
  const { meId } = useChat();
  return (emoji: string, burst = false) => {
    const previous = message.reactions;
    const own = previous.find((r) => r.emoji === emoji && r.userIds.includes(meId));
    const removing = !!own && !(burst && !own.burst);
    const without = previous
      .map((r) => (r === own ? { ...r, count: r.count - 1, userIds: r.userIds.filter((id) => id !== meId) } : r))
      .filter((r) => r.count > 0);
    const existing = without.find((r) => r.emoji === emoji && r.burst === burst);
    const next: ReactionSummary[] = removing
      ? without
      : existing
        ? without.map((r) => (r === existing ? { ...r, count: r.count + 1, userIds: [...r.userIds, meId] } : r))
        : [...without, { emoji, burst, count: 1, userIds: [meId] }];
    patchMessage(message.channelId, message.id, { reactions: next });
    if (!removing && burst) requestAnimationFrame(() => playBurst(message.id, emoji));
    const query = !removing && burst ? '?burst=true' : '';
    api<unknown>(`/api/channels/${message.channelId}/messages/${message.id}/reactions/${encodeURIComponent(emoji)}${query}`, {
      method: removing ? 'DELETE' : 'PUT',
    }).catch((err: unknown) => {
      patchMessage(message.channelId, message.id, { reactions: previous });
      onError(err instanceof Error ? err.message : String(err));
    });
  };
}

function Reactions({
  message,
  onToggle,
  onAdd,
}: {
  message: ChatMessage;
  onToggle: (emoji: string, burst: boolean) => void;
  // Null without the permission to react.
  onAdd: ((anchor: HTMLElement) => void) | null;
}) {
  const { t } = useTranslation();
  const { t: tRead } = useTranslation('reading');
  const chat = useChat();
  const { meId, users } = chat;
  // Chips already there when the message rendered don't pop in; ones added while watching do.
  const initial = useRef(new Set(message.reactions.map(reactionKey)));
  const imported = message.imported?.reactions ?? [];
  if (message.reactions.length === 0 && imported.length === 0) return null;
  return (
    <div className="group/reactions mt-1 flex flex-wrap items-center gap-1">
      {imported.map((reaction) => (
        <span
          key={`imported:${reaction.emoji}`}
          role="img"
          aria-label={tRead('reactions.importedChip', { emoji: reaction.emoji, count: reaction.count })}
          title={tRead('reactions.importedTitle')}
          className="flex h-6 items-center gap-1 rounded-lg border border-dashed border-border px-1.5 text-sm text-muted pointer-coarse:h-8"
        >
          <ReactionFace emoji={reaction.emoji} small />
          <span className="text-xs">{reaction.count}</span>
        </span>
      ))}
      {message.reactions.map((reaction) => {
        const mine = reaction.userIds.includes(meId);
        const names = reaction.userIds.map((id) => {
          const user = users.get(id);
          return user ? nameOf(chat, user) : t('chat.unknownUser');
        });
        return (
          <button
            key={reactionKey(reaction)}
            type="button"
            data-reaction={reaction.emoji}
            data-burst={reaction.burst || undefined}
            aria-pressed={mine}
            aria-label={tRead(reaction.burst ? 'reactions.chipSuper' : 'reactions.chip', {
              emoji: reaction.emoji,
              count: reaction.count,
              names: names.join(', '),
            })}
            title={names.join(', ')}
            disabled={!onAdd && !mine}
            onClick={() => onToggle(reaction.emoji, reaction.burst)}
            className={`relative flex h-6 items-center gap-1 rounded-lg border px-1.5 text-sm transition-colors duration-(--sis-duration-fast) ease-sis motion:active:scale-[0.97] pointer-coarse:h-8 ${
              initial.current.has(reactionKey(reaction)) ? '' : 'sis-badge-in'
            } ${
              reaction.burst
                ? `border-accent/60 ${mine ? 'bg-accent-soft text-text' : 'bg-text/7 text-accent hover:border-accent'}`
                : mine
                  ? 'border-accent/70 bg-accent-soft text-text'
                  : 'border-transparent bg-text/7 text-muted hover:border-field-border/60 hover:bg-text/12'
            }`}
          >
            <span data-reaction-face className="flex items-center">
              <ReactionFace emoji={reaction.emoji} small />
            </span>
            {reaction.burst && (
              <span className="text-accent">
                <SparkleIcon />
              </span>
            )}
            <span className={`text-xs font-semibold tabular-nums ${mine ? 'text-accent' : ''}`}>{reaction.count}</span>
          </button>
        );
      })}
      {onAdd && (
        <button
          type="button"
          aria-label={t('chat.addReaction')}
          title={t('chat.addReaction')}
          onClick={(e) => onAdd(e.currentTarget)}
          className="flex h-6 items-center rounded-lg border border-transparent bg-text/7 px-1.5 text-muted opacity-0 transition-[opacity,color,background-color] duration-(--sis-duration-fast) ease-sis group-hover:opacity-100 group-focus-within/reactions:opacity-100 group-data-selected:opacity-100 hover:bg-text/12 hover:text-text focus-visible:opacity-100 aria-expanded:opacity-100 pointer-coarse:h-8 pointer-coarse:opacity-100"
        >
          <SmileIcon />
        </button>
      )}
    </div>
  );
}

function EditBox({ message, onDone, onError }: { message: ChatMessage; onDone: () => void; onError: (message: string) => void }) {
  const { t } = useTranslation();
  const chat = useChat();
  const { users } = chat;
  const [text, setText] = useState(() => decodeMentions(message.content, users));
  const ref = useRef<HTMLTextAreaElement>(null);
  const save = useMutation({
    mutationFn: (content: string) =>
      api<MessageResponse>(`/api/channels/${message.channelId}/messages/${message.id}`, { method: 'PATCH', body: { content } }),
    onSuccess: ({ message: saved }) => {
      upsertMessage(saved);
      onDone();
    },
    onError: (err) => onError(err.message),
  });

  useLayoutEffect(() => {
    const textarea = ref.current;
    if (!textarea) return;
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(textarea.scrollHeight, window.innerHeight * 0.4)}px`;
  }, [text]);

  useEffect(() => {
    const textarea = ref.current;
    textarea?.focus();
    textarea?.setSelectionRange(textarea.value.length, textarea.value.length);
  }, []);

  function submit() {
    const content = encodeMentions(text.trim(), users.values(), mentionableRoles(chat));
    if (content === message.content) return onDone();
    if (!content) return onError(t('chat.emptyEdit'));
    save.mutate(content);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onDone();
    } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  }

  return (
    <div className="mt-1 flex flex-col gap-1">
      <textarea
        ref={ref}
        value={text}
        aria-label={t('chat.editMessage')}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        disabled={save.isPending}
        className="max-h-[40vh] w-full resize-none rounded-lg border border-transparent bg-raised px-3 py-2 text-base text-text focus:outline-1 focus:outline-focus"
      />
      <p className="text-xs text-faint">{t('chat.editHint')}</p>
    </div>
  );
}

// The clipboard takes images as PNG only, so other formats are redrawn first.
async function copyImage(src: string) {
  let blob = await (await fetch(src)).blob();
  if (blob.type !== 'image/png') {
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
    blob = await canvas.convertToBlob({ type: 'image/png' });
  }
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
}

function saveFile(src: string, name: string) {
  const link = document.createElement('a');
  link.href = src;
  link.download = name || new URL(src, location.href).pathname.split('/').pop() || 'image';
  link.click();
}

// "X katıldı" with one of the friendly texts and a wave button that answers with 👋.
function SystemMessageItem({ message, onError }: { message: ChatMessage; onError: (message: string) => void }) {
  const { t } = useTranslation('serverAdmin');
  const { t: tCommon } = useTranslation();
  const chat = useChat();
  const author = message.author;
  const look = author ? chat.looks.get(author.id) : undefined;
  const wave = useMutation({
    mutationFn: () =>
      api<MessageResponse>(`/api/channels/${message.channelId}/messages`, {
        method: 'POST',
        body: { content: '👋', replyToId: message.id, attachmentIds: [] },
      }),
    onSuccess: ({ message: saved }) => {
      upsertMessage(saved);
      noteOwnMessage(saved.channelId, saved.id);
    },
    onError: (err) => onError(err.message),
  });
  const [confirmDelete, setConfirmDelete] = useState(false);
  const remove = useMutation({
    mutationFn: () => api<void>(`/api/channels/${message.channelId}/messages/${message.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      removeMessage(message.channelId, message.id);
      setConfirmDelete(false);
    },
  });
  const canDelete = chat.canModerate || (author?.id === chat.meId && !chat.archived);
  const contextMenu = useContextMenu(tCommon('chat.messageMenu'), () =>
    canDelete
      ? [
          {
            label: tCommon('actions.delete'),
            icon: <TrashIcon />,
            danger: true,
            onSelect: () => {
              remove.reset();
              if (shiftHeld) remove.mutate();
              else setConfirmDelete(true);
            },
          },
        ]
      : [],
  );
  if (message.system?.type !== 'MEMBER_JOIN' || !author) return null;
  const name = nameOf(chat, author);
  const canWave = author.id !== chat.meId && hasPermission(chat.permissions, Permission.SEND_MESSAGES);
  return (
    <div
      data-message-id={message.id}
      {...contextMenu.handlers}
      className="group mt-3 flex items-center gap-4 px-4 py-1 hover:bg-hover/40 compact:mt-1 compact:gap-2"
    >
      <span aria-hidden className="flex w-10 shrink-0 justify-center text-success compact:w-11">
        <ArrowRightIcon />
      </span>
      <p className="min-w-0 flex-1 text-sm text-muted">
        <Trans
          t={t}
          i18nKey={`join.variants.${message.system.variant % JOIN_MESSAGE_VARIANTS}` as 'join.variants.0'}
          values={{ name }}
          components={{
            name: (
              <span
                className="font-semibold text-text"
                style={look?.gradient ? gradientText(look.gradient) : { color: chat.colors.get(author.id) }}
              />
            ),
          }}
        />{' '}
        <time dateTime={message.createdAt} title={formatFullDateTime(message.createdAt)} className="text-xs text-faint">
          {formatTime(message.createdAt)}
        </time>
      </p>
      {canWave && !wave.isSuccess && (
        <button type="button" className={secondaryButton} disabled={wave.isPending} onClick={() => wave.mutate()}>
          <span aria-hidden className="mr-1.5">👋</span>
          {t('join.wave')}
        </button>
      )}
      {contextMenu.menu}
      {confirmDelete && (
        <ConfirmDialog
          title={tCommon('chat.deleteTitle')}
          message={tCommon('chat.deleteMessage')}
          confirmLabel={tCommon('actions.delete')}
          pending={remove.isPending}
          error={remove.error?.message}
          onConfirm={() => remove.mutate()}
          onClose={() => setConfirmDelete(false)}
        />
      )}
    </div>
  );
}

// A DM call, like Discord's call cards: missed for whoever never joined it, else how long it lasted.
function CallMessageItem({ message }: { message: ChatMessage }) {
  const { t } = useTranslation('voice');
  const chat = useChat();
  if (message.system?.type !== 'CALL') return null;
  const { participantIds, endedAt } = message.system;
  const missed = !participantIds.includes(chat.meId) && endedAt !== null;
  const seconds = endedAt ? (Date.parse(endedAt) - Date.parse(message.createdAt)) / 1000 : 0;
  const title = missed ? t('call.log.missed') : endedAt ? t('call.log.ended') : t('call.log.ongoing');
  const detail = endedAt ? (seconds < 60 ? t('call.log.fewSeconds') : formatRemaining(seconds * 1000)) : null;
  return (
    <div data-message-id={message.id} className="mt-3 flex items-center gap-4 px-4 py-1 hover:bg-hover/40 compact:mt-1 compact:gap-2">
      <span aria-hidden className={`flex w-10 shrink-0 justify-center compact:w-11 ${missed ? 'text-danger' : endedAt ? 'text-muted' : 'text-success'}`}>
        <PhoneIcon />
      </span>
      <p className="min-w-0 flex-1 text-sm">
        <span className={`font-semibold ${missed ? 'text-danger' : 'text-text'}`}>{title}</span>
        <span className="text-muted">
          {detail && ` · ${detail}`}{' '}
        </span>
        <time dateTime={message.createdAt} title={formatFullDateTime(message.createdAt)} className="text-xs text-faint">
          {formatTime(message.createdAt)}
        </time>
      </p>
    </div>
  );
}

// A server voice session that ended: who was there, for how long, what was shared.
function VoiceRecapItem({ message }: { message: ChatMessage }) {
  const { t } = useTranslation('rituals');
  const chat = useChat();
  if (message.system?.type !== 'VOICE_RECAP') return null;
  const { participantIds, startedAt, endedAt, screenShares, peak } = message.system;
  const minutes = Math.max(1, Math.round((Date.parse(endedAt) - Date.parse(startedAt)) / 60_000));
  const duration =
    minutes < 60 ? t('recap.minutes', { count: minutes }) : t('recap.hoursMinutes', { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
  const people = participantIds.map((id) => chat.users.get(id));
  const names = people.map((user) => (user ? nameOf(chat, user) : t('recap.formerMember')));
  const shownNames = names.length > 3 ? t('recap.more', { names: names.slice(0, 2).join(', '), count: names.length - 2 }) : names.join(', ');
  const details = [t('recap.peak', { count: peak }), ...(screenShares > 0 ? [t('recap.screenShares', { count: screenShares })] : [])];
  return (
    <div data-message-id={message.id} data-voice-recap className="flex items-start gap-4 px-4 py-1 hover:bg-hover/40 compact:gap-2">
      <span aria-hidden className="flex h-5 w-10 shrink-0 items-center justify-center text-muted compact:w-11">
        <HeadphonesIcon size={16} />
      </span>
      <div className="min-w-0 flex-1 text-sm">
        <p>
          <span className="font-semibold text-text">{t('recap.title')}</span>
          <span className="text-muted"> · {duration} </span>
          <time dateTime={message.createdAt} title={formatFullDateTime(message.createdAt)} className="text-xs text-faint">
            {formatTime(message.createdAt)}
          </time>
        </p>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="flex -space-x-1" aria-hidden>
            {people.slice(0, 6).map((user, index) => (
              <Avatar key={participantIds[index]} user={user ?? { username: '?', avatarUrl: null }} size="sm" />
            ))}
          </span>
          <span className="min-w-0 text-muted" title={names.join(', ')}>
            <span className="sr-only">{t('recap.participants')}: </span>
            <span className="text-text">{shownNames}</span> · {details.join(' · ')}
          </span>
        </div>
      </div>
    </div>
  );
}

// The question in content; members answer with ordinary messages (a reply to it). Without onReply
// (lists away from the chat) it shows no actions.
function DailyQuestionItem({ message, onReply }: { message: ChatMessage; onReply?: () => void }) {
  const { t } = useTranslation('rituals');
  const chat = useChat();
  const [suggesting, setSuggesting] = useState(false);
  const author = message.author;
  const live = !!onReply && !chat.archived;
  const canReply = live && hasPermission(chat.permissions, Permission.SEND_MESSAGES);
  return (
    <div data-message-id={message.id} data-daily-question className="flex items-start gap-4 px-4 py-1.5 hover:bg-hover/40 compact:gap-2">
      <span aria-hidden className="flex h-5 w-10 shrink-0 items-center justify-center text-accent compact:w-11">
        <QuestionIcon />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted">
          <span className="font-semibold text-accent">{t('question.title')}</span>
          {author && ` · ${t('question.suggestedBy', { name: nameOf(chat, author) })}`}{' '}
          <time dateTime={message.createdAt} title={formatFullDateTime(message.createdAt)} className="text-faint">
            {formatTime(message.createdAt)}
          </time>
        </p>
        <p className="mt-0.5 font-semibold break-words text-text">{message.content}</p>
        {live && (
        <div className="mt-1 flex flex-wrap gap-2">
          {canReply && (
            <button type="button" className={secondaryButton} onClick={onReply}>
              {t('question.answer')}
            </button>
          )}
          {chat.serverId && (
            <button type="button" className={secondaryButton} onClick={() => setSuggesting(true)}>
              {t('question.suggest')}
            </button>
          )}
        </div>
        )}
      </div>
      {suggesting && chat.serverId && <SuggestQuestionDialog serverId={chat.serverId} onClose={() => setSuggesting(false)} />}
    </div>
  );
}

function BirthdayItem({ message }: { message: ChatMessage }) {
  const { t } = useTranslation('rituals');
  const chat = useChat();
  const names = message.mentionIds.flatMap((id) => {
    const user = chat.users.get(id);
    return user ? [`@${nameOf(chat, user)}`] : [];
  });
  if (names.length === 0) return null;
  const mine = message.mentionIds.includes(chat.meId);
  return (
    <div
      data-message-id={message.id}
      data-birthday
      className={`flex items-center gap-4 px-4 py-1.5 compact:gap-2 ${mine ? 'border-l-2 border-accent bg-accent-soft pl-[14px]' : 'hover:bg-hover/40'}`}
    >
      <span aria-hidden className="flex w-10 shrink-0 justify-center text-accent compact:w-11">
        <CakeIcon />
      </span>
      <p className="min-w-0 flex-1 text-sm text-muted">
        <Trans
          t={t}
          i18nKey={names.length === 1 ? 'birthday.one' : 'birthday.many'}
          values={{ names: names.join(', ') }}
          components={{ name: <span className="font-semibold text-text" /> }}
        />{' '}
        <time dateTime={message.createdAt} title={formatFullDateTime(message.createdAt)} className="text-xs text-faint">
          {formatTime(message.createdAt)}
        </time>
      </p>
    </div>
  );
}

function QuestionIcon() {
  return (
    <svg viewBox="0 0 20 20" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="10" cy="10" r="7.5" />
      <path d="M7.8 7.6a2.3 2.3 0 0 1 4.4.9c0 1.5-2.2 1.9-2.2 3.2M10 14.2v.1" />
    </svg>
  );
}

const isBoardLine = (message: ChatMessage) => message.system?.type === 'BOARD_ASSIGN' || message.system?.type === 'BOARD_DONE';

// The quiet lines a board posts in a card's thread: who assigned whom, who finished the card.
function BoardLineItem({ message }: { message: ChatMessage }) {
  const { t } = useTranslation('boards');
  const chat = useChat();
  const author = message.author;
  const names = message.mentionIds.map((id) => {
    const user = chat.users.get(id);
    return user ? nameOf(chat, user) : t('panel.formerMember');
  });
  return (
    <div data-message-id={message.id} className="flex items-center gap-4 px-4 py-1 hover:bg-hover/40 compact:gap-2">
      <span aria-hidden className="flex w-10 shrink-0 justify-center text-faint compact:w-11">
        <ArrowRightIcon />
      </span>
      <p className="min-w-0 flex-1 text-sm text-muted">
        <Trans
          t={t}
          i18nKey={message.system?.type === 'BOARD_DONE' ? 'system.done' : 'system.assigned'}
          values={{ author: author ? nameOf(chat, author) : t('panel.formerMember'), names: names.join(', ') }}
          components={{ name: <span className="font-semibold text-text" /> }}
        />{' '}
        <time dateTime={message.createdAt} title={formatFullDateTime(message.createdAt)} className="text-xs text-faint">
          {formatTime(message.createdAt)}
        </time>
      </p>
    </div>
  );
}

function ArrowRightIcon() {
  return (
    <svg viewBox="0 0 20 20" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 10h11M11 5l5 5-5 5" />
    </svg>
  );
}

const ignore = () => {};

// A channel's messages without the message actions, for lists away from the chat (Okunmamışlar).
export function ReadOnlyMessages({ messages, onError }: { messages: ChatMessage[]; onError: (message: string) => void }) {
  return messages.map((message, index) =>
    message.system?.type === 'CALL' ? (
      <CallMessageItem key={message.id} message={message} />
    ) : message.system?.type === 'VOICE_RECAP' ? (
      <VoiceRecapItem key={message.id} message={message} />
    ) : message.system?.type === 'DAILY_QUESTION' ? (
      <DailyQuestionItem key={message.id} message={message} />
    ) : message.system?.type === 'BIRTHDAY' ? (
      <BirthdayItem key={message.id} message={message} />
    ) : isBoardLine(message) ? (
      <BoardLineItem key={message.id} message={message} />
    ) : message.system ? (
      <SystemMessageItem key={message.id} message={message} onError={onError} />
    ) : (
      <MessageItem
        key={message.id}
        message={message}
        grouped={continuesGroup(messages[index - 1], message)}
        editing={false}
        selected={false}
        tabbable={false}
        readOnly
        onFocus={ignore}
        onSelect={ignore}
        onEdit={ignore}
        onReply={ignore}
        onError={onError}
      />
    ),
  );
}

function MessageItem({
  message,
  grouped,
  editing,
  selected,
  tabbable,
  readOnly = false,
  onFocus,
  onSelect,
  onEdit,
  onReply,
  onError,
}: {
  message: ChatMessage;
  grouped: boolean;
  editing: boolean;
  selected: boolean;
  tabbable: boolean;
  // No toolbar, menu or shortcuts, and reactions can't be toggled.
  readOnly?: boolean;
  onFocus: () => void;
  onSelect: (e: MouseEvent<HTMLElement>) => void;
  onEdit: (editing: boolean) => void;
  onReply: () => void;
  onError: (message: string) => void;
}) {
  const { t } = useTranslation();
  const chat = useChat();
  const { meId, serverId, canModerate, canPin, canReact, users, colors, looks } = chat;
  const [pickerAnchor, setPickerAnchor] = useState<HTMLElement | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [forwarding, setForwarding] = useState(false);
  const [addingToWiki, setAddingToWiki] = useState(false);
  const canAddToWiki = useCanAddToWiki(serverId);
  const { t: tWiki } = useTranslation('wiki');
  const [publishing, setPublishing] = useState(false);
  const [editingAlt, setEditingAlt] = useState(false);
  const images = message.attachments.filter((a) => a.contentType.startsWith('image/'));
  const canPublish = useCanPublish(message);
  const { t: tAnnounce } = useTranslation('announcements');
  const [sheet, setSheet] = useState<{ items: MenuItem[]; reactions: boolean } | null>(null);
  const [superPicking, setSuperPicking] = useState(false);
  // '' opens the first tab; otherwise the reactionKey of the chip it was opened from.
  const [viewingReactions, setViewingReactions] = useState<string | null>(null);
  const [remindingCustom, setRemindingCustom] = useState(false);
  const { t: tRead } = useTranslation('reading');
  const narrow = useNarrowScreen();
  const toggleReaction = useReactionToggle(message, onError);
  const { t: tView } = useTranslation('messageView');
  const { t: tDev } = useTranslation('developers');
  const saved = !!useSavedIds().data?.has(message.id);
  const toggleSaved = useToggleSaved();
  const own = message.author?.id === meId;
  const canEdit = own && !chat.archived;
  const canDelete = canModerate || (own && !chat.archived);
  const { highlightMentions, showReactions } = useAppearance();
  const mentionsMe =
    message.mentionIds.includes(meId) ||
    (!own && (message.everyoneMention !== null || message.mentionRoleIds.some((id) => chat.myRoleIds.includes(id))));
  const { webhook } = message;
  // In a server the member's entry carries their server avatar.
  const author = message.author && (chat.users.get(message.author.id) ?? message.author);
  const name = webhook ? webhook.name : author ? nameOf(chat, author) : t('chat.deletedUser');
  const authorLook = author ? looks.get(author.id) : undefined;
  // The profile card opened from the author's name or avatar.
  const [cardAnchor, setCardAnchor] = useState<HTMLElement | null>(null);
  const local = !isStored(message);
  const saveLabel = saved ? tView('unsave') : tView('save');
  const save = () =>
    toggleSaved.mutate({ messageId: message.id, saved: !saved }, { onError: (err) => onError(err.message) });

  const remove = useMutation({
    mutationFn: () => api<void>(`/api/channels/${message.channelId}/messages/${message.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      removeMessage(message.channelId, message.id);
      setConfirmDelete(false);
    },
  });
  const pin = useMutation({
    mutationFn: () =>
      api<unknown>(`/api/channels/${message.channelId}/messages/${message.id}/pin`, {
        method: message.pinnedAt ? 'DELETE' : 'PUT',
      }),
    onError: (err) => onError(err.message),
  });

  const copy = (text: string) =>
    navigator.clipboard.writeText(text).catch((err: unknown) => onError(t('errors.clipboard', { text: String(err) })));
  const plainText = decodeMentions(message.content || (message.forward?.content ?? ''), users);
  const fail = (err: unknown) => onError(err instanceof Error ? err.message : String(err));
  // The link, image or custom emoji under the pointer adds its own items ahead of the message's.
  function mediaItems(target: HTMLElement | null): MenuItem[] {
    const chip = target?.closest<HTMLElement>('[data-reaction]');
    const reaction = chip?.dataset.reaction;
    if (chip && reaction) {
      const burst = chip.dataset.burst !== undefined;
      const mine = message.reactions.some((r) => r.emoji === reaction && r.userIds.includes(meId));
      return [
        ...(mine || canReact
          ? [{ label: t(mine ? 'contextMenu.removeReaction' : 'contextMenu.addThisReaction'), icon: <SmileIcon />, onSelect: () => toggleReaction(reaction, burst) }]
          : []),
        { label: tRead('reactions.view'), icon: <ListIcon />, onSelect: () => setViewingReactions(reactionKey({ emoji: reaction, burst })) },
        { label: t('contextMenu.copyEmoji'), icon: <CopyIcon />, onSelect: () => void copy(reaction) },
      ];
    }
    const emoji = target?.closest<HTMLImageElement>('img[data-emoji]');
    if (emoji) {
      return [
        { label: t('contextMenu.copyEmoji'), icon: <CopyIcon />, onSelect: () => void copy(emoji.dataset.emoji ?? '') },
        { label: t('contextMenu.openImage'), icon: <ArrowUpRightIcon />, onSelect: () => window.open(emoji.src, '_blank', 'noopener') },
      ];
    }
    const image = target?.closest('img');
    if (image) {
      const src = image.currentSrc || image.src;
      return [
        { label: t('contextMenu.copyImage'), icon: <CopyIcon />, onSelect: () => void copyImage(src).catch(fail) },
        { label: t('contextMenu.saveImage'), icon: <DownloadIcon />, onSelect: () => saveFile(src, image.alt) },
        { label: t('contextMenu.copyLink'), icon: <LinkIcon />, separatorBefore: true, onSelect: () => void copy(src) },
        { label: t('contextMenu.openImage'), icon: <ArrowUpRightIcon />, onSelect: () => window.open(src, '_blank', 'noopener') },
      ];
    }
    const link = target?.closest<HTMLAnchorElement>('a[href]');
    if (link) {
      return [
        { label: t('contextMenu.copyLink'), icon: <LinkIcon />, onSelect: () => void copy(link.href) },
        { label: t('contextMenu.openLink'), icon: <ArrowUpRightIcon />, onSelect: () => window.open(link.href, '_blank', 'noopener,noreferrer') },
      ];
    }
    return [];
  }
  const remind = (at: Date) => {
    createReminder(message.channelId, message.id, at).then(noticeReminderSet, fail);
  };
  // Report and delete close the menu, apart from the rest, as on Discord.
  const moreItems: MenuItem[] = [
    { label: tView('forward.action'), icon: <ForwardIcon />, onSelect: () => setForwarding(true) },
    { label: tRead('reminders.action'), icon: <ClockIcon />, submenu: reminderMenuItems(remind, () => setRemindingCustom(true)) },
    ...(message.reactions.length > 0 ? [{ label: tRead('reactions.view'), icon: <ListIcon />, onSelect: () => setViewingReactions('') }] : []),
    ...(chat.canCreateThreads && !message.thread
      ? [{ label: t('chat.startThread'), icon: <ThreadIcon />, onSelect: () => openCreateThread(message.channelId, message) }]
      : []),
    { label: t('chat.copyText'), icon: <CopyIcon />, separatorBefore: true, onSelect: () => void copy(plainText) },
    ...(canPin
      ? [{ label: message.pinnedAt ? t('chat.unpin') : t('chat.pin'), icon: <PinIcon />, onSelect: () => pin.mutate() }]
      : []),
    { label: saveLabel, icon: <BookmarkIcon filled={saved} />, onSelect: save },
    ...(canAddToWiki ? [{ label: tWiki('addTo.action'), icon: <BookIcon />, onSelect: () => setAddingToWiki(true) }] : []),
    {
      label: t('chat.markUnread'),
      icon: <EyeIcon />,
      onSelect: () => void markUnread(message.channelId, message.id).catch(fail),
    },
    {
      label: t('chat.copyLink'),
      icon: <LinkIcon />,
      onSelect: () => void copy(`${location.origin}${location.pathname}?message=${message.id}`),
    },
    ...('speechSynthesis' in window && plainText
      ? [{ label: t('chat.speak'), icon: <VolumeIcon />, onSelect: () => speak(`${name}: ${plainSnippet(message.content, users, t('chat.unknownUser'))}`) }]
      : []),
    ...(canEdit && images.length > 0 ? [{ label: tView('alt.menu'), icon: <ImageIcon />, onSelect: () => setEditingAlt(true) }] : []),
    ...(canPublish ? [{ label: tAnnounce('publish.action'), icon: <MegaphoneIcon />, onSelect: () => setPublishing(true) }] : []),
    { label: t('chat.copyId'), icon: <IdIcon />, onSelect: () => void copy(message.id) },
    ...(!own && message.author ? [{ label: t('moderation.report'), icon: <FlagIcon />, danger: true, separatorBefore: true, onSelect: () => setReporting(true) }] : []),
    ...(canDelete
      ? [
          {
            label: t('actions.delete'),
            icon: <TrashIcon />,
            danger: true,
            separatorBefore: own || !message.author,
            onSelect: () => {
              remove.reset();
              if (shiftHeld) remove.mutate();
              else setConfirmDelete(true);
            },
          },
        ]
      : []),
  ];
  const appItems = useAppMenuItems('message', serverId, message.channelId, message.id, onError);
  const article = useRef<HTMLElement>(null);
  // What was right-clicked inside the message: a link or an image adds its own items on top.
  // The phone sheet has its own reaction row instead of "Add reaction".
  const menuTarget = useRef<HTMLElement | null>(null);
  const allItems = (sheet = false): MenuItem[] =>
    local || editing
      ? []
      : [
          ...mediaItems(menuTarget.current),
          ...[
            ...(canReact && !sheet ? [{ label: t('chat.addReaction'), icon: <SmileIcon />, onSelect: () => setPickerAnchor(article.current) }] : []),
            ...(canReact
              ? [
                  {
                    label: tRead('reactions.addSuper'),
                    icon: <SparkleIcon />,
                    onSelect: () => {
                      setSuperPicking(true);
                      setPickerAnchor(article.current);
                    },
                  },
                ]
              : []),
            ...(canEdit ? [{ label: t('chat.edit'), icon: <PencilIcon />, onSelect: () => onEdit(true) }] : []),
            ...(chat.archived ? [] : [{ label: t('chat.reply'), icon: <ReplyIcon />, onSelect: onReply }]),
          ].map((item, i) => (i === 0 ? { ...item, separatorBefore: true } : item)),
          ...appItems.map((item) => ({ icon: <PlugIcon />, ...item })),
          // A reaction chip already offers "View reactions" on its own tab.
          ...(menuTarget.current?.closest('[data-reaction]') ? moreItems.filter((item) => item.label !== tRead('reactions.view')) : moreItems),
        ];
  const contextMenu = useContextMenu(
    t('chat.messageMenu'),
    () => allItems(),
    () =>
      canReact
        ? {
            label: t('chat.quickReactions'),
            items: quickReactions(4).map((emoji) => {
              const mine = !!message.reactions.find((r) => r.emoji === emoji)?.userIds.includes(meId);
              return {
                label: t('chat.reactWith', { emoji }),
                content: emoji,
                pressed: mine,
                onSelect: () => {
                  if (!mine) rememberEmoji(emoji);
                  toggleReaction(emoji);
                },
              };
            }),
          }
        : undefined,
  );

  const replyAuthor = message.replyTo?.author && (users.get(message.replyTo.author.id) ?? message.replyTo.author);

  function jumpToReply() {
    const target = document.querySelector<HTMLElement>(`[data-message-id="${message.replyTo?.id}"]`);
    if (!target) return;
    target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    target.focus({ preventScroll: true });
  }

  return (
    <article
      ref={article}
      aria-label={t('chat.messageLabel', { name })}
      data-message-id={message.id}
      onContextMenu={(e) => {
        // A name or mention inside opened its person's menu; selected text keeps the browser's.
        if (e.defaultPrevented || keepsNativeMenu(e.target) || readOnly) return;
        menuTarget.current = e.target as HTMLElement;
        const items = narrow ? allItems(true) : [];
        if (items.length === 0) return contextMenu.handlers.onContextMenu(e);
        e.preventDefault();
        setSheet({ items, reactions: canReact });
      }}
      onKeyDown={(e) => {
        if (readOnly) return;
        menuTarget.current = e.target as HTMLElement;
        contextMenu.handlers.onKeyDown(e);
        if (e.defaultPrevented || e.target !== e.currentTarget || local || editing || e.ctrlKey || e.metaKey || e.altKey) return;
        // Discord's shortcuts on a focused message: E edit, R reply, P pin, + react, Delete/Backspace delete.
        const shortcuts: Record<string, (() => void) | false> = {
          e: canEdit && (() => onEdit(true)),
          r: !chat.archived && onReply,
          p: canPin && (() => pin.mutate()),
          '+': canReact && (() => setPickerAnchor(article.current)),
          delete: canDelete && (() => {
            remove.reset();
            setConfirmDelete(true);
          }),
        };
        const run = shortcuts[e.key === 'Backspace' ? 'delete' : e.key.toLowerCase()];
        if (!run) return;
        e.preventDefault();
        run();
      }}
      data-selected={selected || undefined}
      tabIndex={tabbable ? 0 : -1}
      onFocus={onFocus}
      onClick={onSelect}
      className={`group relative px-4 transition-colors duration-(--sis-duration-fast) ease-sis ${
        grouped ? 'py-0.5 compact:py-0' : 'mt-(--sis-message-gap) pt-1 pb-0.5 compact:mt-(--sis-message-gap-compact) compact:py-0'
      } ${
        mentionsMe && highlightMentions
          ? 'border-l-2 border-accent bg-accent-soft pl-[14px] hover:bg-accent/20 focus-visible:bg-accent/20 data-selected:bg-accent/20'
          : 'hover:bg-hover/45 focus-visible:bg-hover/45 data-selected:bg-hover/45'
      }`}
    >
      {message.replyTo && (
        <button
          type="button"
          onClick={jumpToReply}
          className="relative mb-0.5 ml-14 flex max-w-full min-w-0 items-center gap-1.5 text-left text-sm text-muted hover:text-text compact:ml-13"
        >
          <span
            aria-hidden
            className="absolute top-1/2 -bottom-1 left-[-37px] w-[31px] rounded-tl-md border-t-2 border-l-2 border-field-border/50 compact:hidden"
          />
          {replyAuthor ? (
            <Avatar user={replyAuthor} size="sm" />
          ) : (
            <span aria-hidden className="flex size-5 shrink-0 items-center justify-center rounded-full bg-raised text-faint">
              <ReplyIcon />
            </span>
          )}
          <span
            className="shrink-0 font-medium"
            style={replyAuthor && !message.replyTo.dailyQuestion ? { color: colors.get(replyAuthor.id) } : undefined}
          >
            {message.replyTo.dailyQuestion
              ? t('question.title', { ns: 'rituals' })
              : replyAuthor
                ? `@${nameOf(chat, replyAuthor)}`
                : (message.replyTo.webhookName ?? t('chat.deletedUser'))}
          </span>
          <span className="truncate">
            <InlineMarkdown content={message.replyTo.content} />
          </span>
        </button>
      )}
      {message.interaction && (
        <p className="ml-14 flex min-w-0 items-center gap-1 text-sm text-muted compact:ml-13">
          <span aria-hidden className="font-mono text-faint">
            /
          </span>
          <span className="truncate">
            {tDev('interaction.used', {
              name: message.interaction.user ? nameOf(chat, message.interaction.user) : t('chat.deletedUser'),
              command: message.interaction.commandName,
            })}
          </span>
        </p>
      )}
      <div className="flex gap-4 compact:gap-2">
        <div className="w-10 shrink-0 compact:w-11">
          {grouped ? (
            <time
              dateTime={message.createdAt}
              title={formatFullDateTime(message.createdAt)}
              className="block pt-0.5 text-right text-[11px] text-faint opacity-0 group-hover:opacity-100"
            >
              {formatTime(message.createdAt)}
            </time>
          ) : (
            <>
              <span className="compact:hidden">
                {webhook ? (
                  <Avatar
                    user={{ username: message.crosspost?.serverName ?? webhook.name, avatarUrl: message.crosspost?.serverIconUrl ?? webhook.avatarUrl }}
                    size="chat"
                  />
                ) : author ? (
                  <UserContextMenu user={author} serverId={serverId ?? undefined}>
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-hidden
                      className="block rounded-full"
                      onClick={(e) => {
                        e.stopPropagation();
                        setCardAnchor(cardAnchor ? null : e.currentTarget);
                      }}
                    >
                      <Avatar user={author} size="chat" />
                    </button>
                  </UserContextMenu>
                ) : (
                  <Avatar user={{ username: name, avatarUrl: null }} size="chat" />
                )}
              </span>
              <time
                dateTime={message.createdAt}
                title={formatFullDateTime(message.createdAt)}
                className="hidden pt-0.5 text-right text-[11px] text-faint compact:block"
              >
                {formatTime(message.createdAt)}
              </time>
            </>
          )}
        </div>
        <div className={`min-w-0 flex-1 ${message.localState === 'sending' ? 'opacity-60' : ''}`}>
          <div className="compact:flex compact:items-baseline compact:gap-2">
            {!grouped && (
              <header className="flex items-baseline gap-2 compact:max-w-[40%] compact:shrink-0">
                {author ? (
                  <UserContextMenu user={author} serverId={serverId ?? undefined}>
                    <button
                      type="button"
                      aria-expanded={!!cardAnchor}
                      className="truncate font-medium hover:underline"
                      style={authorLook?.gradient ? gradientText(authorLook.gradient) : { color: colors.get(author.id) }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setCardAnchor(cardAnchor ? null : e.currentTarget);
                      }}
                    >
                      {name}
                    </button>
                  </UserContextMenu>
                ) : (
                  <span className={`truncate font-medium ${webhook ? '' : 'text-muted'}`}>{name}</span>
                )}
                <RoleIcon icon={authorLook?.icon} />
                {(webhook || author?.bot) && !message.crosspost && <BotBadge webhook={!!webhook} imported={!!message.imported} />}
                {author && <ServerTagBadge tag={author.tag} />}
                <time
                  dateTime={message.createdAt}
                  title={formatFullDateTime(message.createdAt)}
                  className="shrink-0 text-xs text-faint compact:hidden"
                >
                  {formatTime(message.createdAt)}
                </time>
                {message.pinnedAt && <span className="text-xs text-faint">{t('chat.pinnedBadge')}</span>}
                {message.publishedAt && <span className="text-xs text-faint">{tAnnounce('publish.badge')}</span>}
              </header>
            )}
            {message.localNotice ? (
              <p className={`min-w-0 flex-1 ${message.localNotice === 'failed' ? 'text-danger' : 'text-muted italic'}`}>
                {message.localNotice === 'failed' ? tDev('interaction.failed') : tDev('interaction.thinking', { name })}
              </p>
            ) : editing ? (
              <div className="min-w-0 flex-1">
                <EditBox message={message} onDone={() => onEdit(false)} onError={onError} />
              </div>
            ) : (
              // A poll's message text is its question, which the poll card already shows.
              message.content &&
              message.content !== message.poll?.question &&
              (isKlipyGif(message.content) ? (
                <div className="min-w-0 flex-1">
                  <KlipyGif url={message.content.trim()} />
                </div>
              ) : (
                <div className="min-w-0 flex-1">
                  <MessageMarkdown
                    content={message.content}
                    everyone={message.everyoneMention !== null}
                    suffix={
                      (message.editedAt || (grouped && (message.pinnedAt || message.publishedAt))) && (
                        <span>
                          {message.editedAt && (
                            <span className="text-xs text-faint" title={formatFullDateTime(message.editedAt)}>
                              {' '}
                              {t('chat.edited')}
                            </span>
                          )}
                          {/* A grouped message has no header to carry these. */}
                          {grouped && message.pinnedAt && <span className="text-xs text-faint"> {t('chat.pinnedBadge')}</span>}
                          {grouped && message.publishedAt && <span className="text-xs text-faint"> {tAnnounce('publish.badge')}</span>}
                        </span>
                      )
                    }
                  />
                </div>
              ))
            )}
          </div>
          {message.forward && <ForwardedMessage forward={message.forward} />}
          {message.crosspost && <CrosspostLabel crosspost={message.crosspost} />}
          {message.sticker && <MessageStickerView sticker={message.sticker} />}
          <Attachments attachments={message.attachments} blur={chat.blurMedia(author?.id ?? null)} />
          <InviteCards content={message.content} />
          <Embeds embeds={message.embeds} />
          <RichEmbeds embeds={message.richEmbeds} />
          <MessageComponents message={message} onError={onError} />
          {message.ephemeral && (
            <p className="mt-1 text-xs text-faint">
              {tDev('ephemeral.onlyYou')} ·{' '}
              <button
                type="button"
                className="text-muted underline underline-offset-2 hover:text-text"
                onClick={() => removeMessage(message.channelId, message.id)}
              >
                {tDev('ephemeral.dismiss')}
              </button>
            </p>
          )}
          {message.poll && <PollCard message={message} />}
          {message.thread && message.thread.id !== message.channelId && <ThreadSummaryLink message={message} />}
          {!local && showReactions && <Reactions message={message} onToggle={readOnly ? ignore : toggleReaction} onAdd={canReact && !readOnly ? setPickerAnchor : null} />}
          {message.localState === 'failed' && (
            <div className="mt-1 flex flex-wrap items-center gap-2 text-sm">
              <span className="text-danger">{t('chat.sendFailed', { reason: message.localError ?? '' })}</span>
              <button type="button" className="text-text underline underline-offset-2" onClick={() => void deliver(message)}>
                {t('actions.retry')}
              </button>
              <button
                type="button"
                className="text-muted underline underline-offset-2"
                onClick={() => removeMessage(message.channelId, message.id)}
              >
                {t('chat.discard')}
              </button>
            </div>
          )}
        </div>
      </div>
      {cardAnchor && author && <UserCard user={author} anchor={cardAnchor} side="right" onClose={() => setCardAnchor(null)} />}
      {!local && !editing && !readOnly && (
        <div
          role="toolbar"
          aria-label={t('chat.actions')}
          className="sis-pop-in absolute -top-7 right-3 z-10 hidden items-center gap-px rounded-lg border border-border bg-raised p-0.5 shadow-pop pointer-fine:group-focus-within:flex pointer-fine:group-hover:flex group-data-selected:flex pointer-coarse:static pointer-coarse:mt-1 pointer-coarse:ml-14 pointer-coarse:w-fit compact:pointer-coarse:ml-13 pointer-coarse:shadow-none"
        >
          {canReact && !narrow && (
            <>
              {quickReactions(3).map((emoji) => {
                const mine = !!message.reactions.find((r) => r.emoji === emoji)?.userIds.includes(meId);
                return (
                  <button
                    key={emoji}
                    type="button"
                    className={`${toolbarButton} text-lg leading-none pointer-coarse:hidden`}
                    aria-label={t('chat.reactWith', { emoji })}
                    title={t('chat.reactWith', { emoji })}
                    aria-pressed={mine}
                    onClick={() => {
                      if (!mine) rememberEmoji(emoji);
                      toggleReaction(emoji);
                    }}
                  >
                    {emoji}
                  </button>
                );
              })}
              <span aria-hidden className="mx-1 h-5 w-px bg-field-border/40 pointer-coarse:hidden" />
            </>
          )}
          {canReact && (
            <button
              type="button"
              className={toolbarButton}
              aria-label={t('chat.addReaction')}
              title={t('chat.addReaction')}
              onClick={(e) => setPickerAnchor(e.currentTarget)}
            >
              <SmileIcon />
            </button>
          )}
          {!chat.archived && (
            <button type="button" className={toolbarButton} aria-label={t('chat.reply')} title={t('chat.reply')} onClick={onReply}>
              <ReplyIcon />
            </button>
          )}
          <button
            type="button"
            className={toolbarButton}
            aria-label={saveLabel}
            title={saveLabel}
            disabled={toggleSaved.isPending}
            onClick={save}
          >
            <BookmarkIcon filled={saved} />
          </button>
          {canEdit && (
            <button type="button" className={toolbarButton} aria-label={t('chat.edit')} title={t('chat.edit')} onClick={() => onEdit(true)}>
              <PencilIcon />
            </button>
          )}
          {narrow ? (
            <button
              type="button"
              className={toolbarButton}
              aria-label={t('chat.more')}
              title={t('chat.more')}
              aria-haspopup="dialog"
              aria-expanded={!!sheet}
              onClick={() => setSheet({ items: moreItems, reactions: false })}
            >
              <MoreIcon />
            </button>
          ) : (
            <Menu label={t('chat.more')} items={moreItems} buttonClassName={toolbarButton}>
              <MoreIcon />
            </Menu>
          )}
        </div>
      )}
      {pickerAnchor && (
        <EmojiPopover
          anchor={pickerAnchor}
          serverEmojis={chat.emojis}
          title={superPicking ? tRead('reactions.addSuper') : undefined}
          onClose={() => {
            setPickerAnchor(null);
            setSuperPicking(false);
          }}
          onSelect={(emoji) => {
            const own = message.reactions.find((r) => r.emoji === emoji && r.userIds.includes(meId));
            // An emoji already given stays as it is, unless a normal one is turned into a super one.
            if (!own || (superPicking && !own.burst)) toggleReaction(emoji, superPicking);
          }}
        />
      )}
      {viewingReactions !== null && message.reactions.length > 0 && (
        <ReactionsDialog message={message} initial={viewingReactions || undefined} onClose={() => setViewingReactions(null)} />
      )}
      {remindingCustom && (
        <TimeDialog
          title={tRead('reminders.customTitle')}
          submitLabel={tRead('reminders.set')}
          initial={presetTime('1h')}
          onSubmit={async (at) => noticeReminderSet(await createReminder(message.channelId, message.id, at))}
          onClose={() => setRemindingCustom(false)}
        />
      )}
      {contextMenu.menu}
      {sheet && (
        <ActionSheet
          label={t('chat.messageMenu')}
          items={sheet.items}
          header={
            sheet.reactions && (
              <div role="group" aria-label={t('chat.quickReactions')} className="flex justify-between gap-2 px-2 pt-1 pb-3">
                {quickReactions().map((emoji) => {
                  const mine = !!message.reactions.find((r) => r.emoji === emoji)?.userIds.includes(meId);
                  return (
                    <button
                      key={emoji}
                      type="button"
                      aria-label={emoji}
                      aria-pressed={mine}
                      onClick={() => {
                        if (!mine) rememberEmoji(emoji);
                        toggleReaction(emoji);
                        setSheet(null);
                      }}
                      className="flex size-11 items-center justify-center rounded-full border border-transparent bg-raised text-2xl aria-pressed:border-accent aria-pressed:bg-accent-soft"
                    >
                      {emoji}
                    </button>
                  );
                })}
                <button
                  type="button"
                  aria-label={t('chat.moreReactions')}
                  onClick={() => {
                    setSheet(null);
                    setPickerAnchor(article.current);
                  }}
                  className="flex size-11 items-center justify-center rounded-full bg-raised text-muted"
                >
                  <SmileIcon />
                </button>
              </div>
            )
          }
          onClose={() => setSheet(null)}
        />
      )}
      {forwarding && <ForwardDialog message={message} onClose={() => setForwarding(false)} />}
      {addingToWiki && serverId && (
        <AddToWikiDialog
          serverId={serverId}
          channelId={message.channelId}
          messageId={message.id}
          link={`${location.origin}${location.pathname}?message=${message.id}`}
          onClose={() => setAddingToWiki(false)}
        />
      )}
      {publishing && <PublishDialog message={message} onClose={() => setPublishing(false)} />}
      {editingAlt && <AltTextDialog channelId={message.channelId} attachments={images} onClose={() => setEditingAlt(false)} />}
      {reporting && author && (
        <ReportDialog
          target={{
            messageId: message.id,
            author,
            name,
            excerpt: plainSnippet(message.content, users, t('chat.unknownUser')),
          }}
          serverId={serverId}
          onClose={() => setReporting(false)}
        />
      )}
      {confirmDelete && (
        <ConfirmDialog
          title={t('chat.deleteTitle')}
          message={t('chat.deleteMessage')}
          confirmLabel={t('actions.delete')}
          pending={remove.isPending}
          error={remove.error?.message}
          onConfirm={() => remove.mutate()}
          onClose={() => setConfirmDelete(false)}
        >
          <div className="flex gap-3 rounded-md border border-border bg-canvas px-3 py-2.5">
            {author && <Avatar user={author} size="md" />}
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">{name}</p>
              <div className="line-clamp-3 text-sm break-words">
                {message.content ? <InlineMarkdown content={message.content} /> : <span className="text-muted">{t('chat.attachmentOnly')}</span>}
              </div>
            </div>
          </div>
          <p className="text-xs text-faint pointer-coarse:hidden">{t('chat.deleteShiftHint')}</p>
        </ConfirmDialog>
      )}
    </article>
  );
}

// Pinned messages in the right panel.
export function PinsButton({ channelId, context }: { channelId: string; context: ChatContextValue }) {
  const { t } = useTranslation();
  const panel = useRightPanel('pins');
  const pins = usePins(channelId, panel.isOpen);
  useKeybind('togglePins', panel.toggle);
  const unpin = useMutation({
    mutationFn: (messageId: string) =>
      api<void>(`/api/channels/${channelId}/messages/${messageId}/pin`, { method: 'DELETE' }),
    onSuccess: () => pins.refetch(),
  });

  function jumpTo(messageId: string) {
    const target = document.querySelector<HTMLElement>(`[data-message-id="${messageId}"]`);
    if (!target) return;
    // On a phone the sheet covers the channel.
    if (!isWide()) panel.close();
    target.scrollIntoView({ block: 'center' });
    target.focus({ preventScroll: true });
  }

  return (
    <>
      <button
        type="button"
        aria-label={t('chat.pins')}
        title={t('chat.pins')}
        aria-expanded={panel.isOpen}
        onClick={panel.toggle}
        className={`flex size-8 items-center justify-center rounded-md transition-colors duration-(--sis-duration-fast) ease-sis hover:bg-hover hover:text-text ${panel.isOpen ? 'text-text' : 'text-muted'}`}
      >
        <PinIcon />
      </button>
      {panel.isOpen && (
        <RightPanel
          id="pins"
          label={t('chat.pins')}
          title={
            <>
              <span className="shrink-0 text-faint">
                <PinIcon />
              </span>
              <span className="truncate">{t('chat.pins')}</span>
            </>
          }
        >
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            <ChatContext value={context}>
              {pins.isPending && <p className="p-2 text-sm text-muted">{t('common.loading')}</p>}
              {pins.isError && <FormError message={pins.error.message} />}
              {pins.data?.length === 0 && <p className="p-2 text-sm text-muted">{t('chat.noPins')}</p>}
              <FormError message={unpin.error?.message} />
              <ul className="flex flex-col gap-2">
                {pins.data?.map((message) => (
                  <li key={message.id} className="rounded-lg bg-raised px-3 py-2.5">
                    <div className="flex items-baseline gap-2 text-sm">
                      <span className="truncate font-semibold">
                        {message.webhook
                          ? message.webhook.name
                          : message.author
                            ? nameOf(context, message.author)
                            : t('chat.deletedUser')}
                      </span>
                      <time dateTime={message.createdAt} className="text-xs text-faint">
                        {formatFullDateTime(message.createdAt)}
                      </time>
                    </div>
                    {message.content && <MessageMarkdown content={message.content} />}
                    {message.sticker && <MessageStickerView sticker={message.sticker} />}
                    <Attachments attachments={message.attachments} blur={context.blurMedia(message.author?.id ?? null)} />
                    <div className="mt-1 flex gap-3 text-xs">
                      <button type="button" className="text-muted underline underline-offset-2 hover:text-text" onClick={() => jumpTo(message.id)}>
                        {t('chat.jumpToMessage')}
                      </button>
                      {context.canPin && (
                        <button
                          type="button"
                          className="text-muted underline underline-offset-2 hover:text-danger"
                          disabled={unpin.isPending}
                          onClick={() => unpin.mutate(message.id)}
                        >
                          {t('chat.unpin')}
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </ChatContext>
          </div>
        </RightPanel>
      )}
    </>
  );
}
