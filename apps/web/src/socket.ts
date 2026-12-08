import type {
  ClientToServerEvents,
  DesktopListening,
  DmChannel,
  DrawOp,
  DrawStroke,
  InboxResponse,
  Me,
  Message,
  PublicUser,
  ServerDetail,
  ServerSummary,
  ServerToClientEvents,
  ThreadSummary,
  UnreadState,
  VoiceActivity,
  GamePrivate,
} from '@sisoda/shared';
import { displayNameOf, effectiveNotification, notifies } from '@sisoda/shared';
import type { InfiniteData } from '@tanstack/react-query';
import i18next from 'i18next';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { io, type Socket } from 'socket.io-client';
import { meKey, queryClient, retryWithRefresh } from './api';
import { currentAppearance } from './appearance';
import { desktop } from './desktop';

import {
  pinsKey,
  removeMessage,
  retryOfflineMessages,
  showInteractionModal,
  resolveInteraction,
  showInteractionNotice,
  patchMessage,
  plainSnippet,
  speak,
  startTyping,
  stopTyping,
  updateAuthorEverywhere,
  upsertMessage,
} from './chat';
import {
  currentNotificationSettings,
  messageSoundEnabled,
  notificationsEnabled,
  renewPush,
  showNotification,
  upsertNotificationSetting,
} from './notifications';
import {
  applyPresence,
  applyUser,
  displayName,
  forgetServer,
  membersQuery,
  myRoleIds,
  serverKeys,
  setLayout,
  setServerRail,
  upsertMember,
  upsertServer,
  type Member,
} from './servers';
import {
  applyRelationshipPresence,
  applySocialUser,
  dmName,
  dmsKey,
  noteDmMessage,
  removeDm,
  removeRelationship,
  upsertDm,
  upsertRelationship,
} from './social';
import { applySaved } from './saved';
import { applyRemotePreferences, forgetJoinedThread, joinedThreadIds, setFavorites, updateJoinedThread, upsertJoinedThread } from './favorites';
import { forgetReminder, forgetScheduled, upsertReminder, upsertScheduled } from './reminders';
import { playBurst } from './components/superReactions';
import { findThread } from './threadLookup';
import { playMessageSound } from './voice/cues';
import { mentionsUser, noteDeleted, noteMessage, noteRead, unreadKey } from './unread';

// Query keys owned by the inbox list and the focus room timer.
export const inboxKey = ['inbox'] as const;
export const focusKey = (channelId: string) => ['focus', channelId] as const;
export const activityKey = (channelId: string) => ['activity', channelId] as const;

export type ActivityChatLine = { id: number; userId: string } & ({ text: string } | { correct: true });
export interface ActivityData {
  activity: VoiceActivity | null;
  // This browser's clock time of the watch activity's updatedAt, so playback never depends on clock skew.
  at: number;
  // The API's clock minus this browser's, from the last GET; phase deadlines are in the API's time.
  skew: number;
  strokes: DrawStroke[];
  secret: { choices: string[] | null; word: string | null } | null;
  // The viewer's own cards in a card game they sit in.
  private: GamePrivate | null;
  chat: ActivityChatLine[];
  // Scores when the current drawing turn began, for what the reveal shows gained; null when unknown.
  turnScores: Record<string, number> | null;
}

// The canvas belongs to one turn and the game chat to one game.
function nextActivity(old: ActivityData | undefined, activity: VoiceActivity | null): ActivityData {
  const before = old?.activity?.kind === 'draw' ? old.activity : null;
  const draw = activity?.kind === 'draw' ? activity : null;
  const kept = old && before && draw ? old : null;
  const newTurn = draw?.phase === 'drawing' && (before?.phase !== 'drawing' || before.drawer !== draw.drawer);
  return {
    activity,
    at: Date.now(),
    skew: old?.skew ?? 0,
    strokes: kept && draw!.phase !== 'lobby' && draw!.phase !== 'choosing' ? kept.strokes : [],
    secret: kept?.secret ?? null,
    private: old?.activity?.kind === activity?.kind ? (old?.private ?? null) : null,
    chat: kept && draw!.phase !== 'lobby' ? kept.chat : [],
    turnScores: newTurn ? draw.scores : (kept?.turnScores ?? null),
  };
}

// An undo naming who drew takes back that person's last stroke (the whiteboard); otherwise the last one.
export function applyDrawOp(op: DrawOp | ({ channelId: string; op: 'undo'; by?: string })) {
  const without = (strokes: DrawStroke[], by: string | undefined) => {
    const at = by === undefined ? strokes.length - 1 : strokes.findLastIndex((s) => s.by === by);
    return at === -1 ? strokes : strokes.filter((_, i) => i !== at);
  };
  queryClient.setQueryData<ActivityData>(
    activityKey(op.channelId),
    (old) =>
      old && { ...old, strokes: op.op === 'stroke' ? [...old.strokes, op.stroke] : op.op === 'undo' ? without(old.strokes, 'by' in op ? op.by : undefined) : [] },
  );
}

let chatLineId = 0;

function shouldNotify(serverId: string | null, message: Message, meId: string, parentId: string | undefined) {
  const categoryId = queryClient.getQueryData<UnreadState[]>(unreadKey)?.find((s) => s.channelId === message.channelId)?.categoryId;
  const joined = parentId ? joinedThreadIds().has(message.channelId) : undefined;
  const serverDefault = queryClient.getQueryData<ServerSummary[]>(serverKeys.list)?.find((s) => s.id === serverId)?.defaultNotificationLevel;
  const setting = effectiveNotification(currentNotificationSettings(), serverId, message.channelId, parentId, categoryId, joined, serverDefault);
  return notifies(setting, serverId === null, mentionsUser(message, meId, serverId));
}

// Connected by useRealtime while a user is logged in; other modules may subscribe and emit.
export const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io({
  path: '/socket.io',
  withCredentials: true,
  autoConnect: false,
  // WebSocket first saves the polling round trips before the upgrade; blocked networks fall back.
  transports: ['websocket', 'polling'],
  tryAllTransports: true,
});

let connects = 0;
socket.on('connect', () => {
  connects += 1;
});

// For refetching what events missed while disconnected; the first connect follows a fresh load.
export function onReconnect(handler: () => void) {
  socket.on('connect', () => {
    if (connects > 1) handler();
  });
}

// True once the connection has been down for a few seconds, so a blip or the first load shows nothing.
export function useConnectionLost() {
  const [lost, setLost] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onDisconnect = () => {
      clearTimeout(timer);
      timer = setTimeout(() => setLost(true), 3000);
    };
    const onConnect = () => {
      clearTimeout(timer);
      setLost(false);
    };
    // The socket only notices a dead network at its next ping; the browser knows at once.
    const onOffline = () => setLost(true);
    const onOnline = () => setLost(!socket.connected);
    socket.on('disconnect', onDisconnect);
    socket.on('connect', onConnect);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      clearTimeout(timer);
      socket.off('disconnect', onDisconnect);
      socket.off('connect', onConnect);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, []);
  return lost;
}

const reconnectDelayMs = 5000;
const idleAfterMs = 10 * 60 * 1000;
const attentionAfterMs = 2 * 60 * 1000;

// The server rejects the handshake with 'UNAUTHORIZED' once the 15-minute access cookie expires,
// so the shared locked refresh runs before reconnecting.
export function useRealtime(me: Me) {
  const navigate = useNavigate();
  const meId = me.id;
  const dnd = useRef(false);
  dnd.current = me.status === 'DND';

  useEffect(() => {
    const cleanups: (() => void)[] = [];
    // Only this hook's handlers are removed on logout; other modules keep their subscriptions.
    function on<E extends keyof ServerToClientEvents>(event: E, handler: ServerToClientEvents[E]) {
      socket.on(event, handler as never);
      cleanups.push(() => socket.off(event, handler as never));
    }
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    const reconnect = () => {
      if (!disposed) socket.connect();
    };

    function leaveIfViewing(serverId: string, notice: string) {
      const base = `/app/servers/${serverId}`;
      const { pathname } = window.location;
      if (pathname === base || pathname.startsWith(`${base}/`)) navigate('/app', { replace: true, state: { notice } });
      forgetServer(serverId);
    }

    // Messages in threads arrive with the thread as channel; the parent decides settings and title.
    // Channel, thread and DM pages all carry the conversation's id as a path segment.
    const viewing = (channelId: string) => window.location.pathname.split('/').includes(channelId);

    // A sound plays unless the message lands in the conversation on screen; the system notification
    // only while the tab is in the background.
    async function notify(serverId: string | null, message: Message) {
      if (dnd.current) return;
      const showPopup = document.hidden && notificationsEnabled();
      const playSound = messageSoundEnabled() && (document.hidden || !viewing(message.channelId));
      if (!showPopup && !playSound) return;
      const server = serverId ? queryClient.getQueryData<ServerDetail>(serverKeys.detail(serverId)) : undefined;
      let thread: ThreadSummary | undefined;
      if (server && !server.channels.some((c) => c.id === message.channelId)) {
        try {
          thread = await findThread(server, message.channelId);
        } catch (err) {
          console.error('Loading the thread for a notification failed', err);
        }
      }
      if (serverId && message.mentionRoleIds.length > 0) {
        try {
          await queryClient.ensureQueryData(membersQuery(serverId));
        } catch (err) {
          console.error('Loading the members for a role mention failed', err);
        }
      }
      if (!shouldNotify(serverId, message, meId, thread?.parentId)) return;
      if (playSound) playMessageSound();
      if (!showPopup) return;
      let title = i18next.t('common.appName');
      let users = new Map<string, PublicUser>();
      let authorMember: Member | undefined;
      let path = `/app/dm/${message.channelId}`;
      if (serverId) {
        const channel = server?.channels.find((c) => c.id === (thread?.parentId ?? message.channelId));
        if (server && channel) title = `${server.name} / #${channel.name}${thread ? ` / ${thread.name}` : ''}`;
        path = thread
          ? `/app/servers/${serverId}/${thread.parentId}/threads/${thread.id}`
          : `/app/servers/${serverId}/${message.channelId}`;
        const members = queryClient.getQueryData<Member[]>(serverKeys.members(serverId));
        // Previews show server nicknames.
        users = new Map(members?.map((m) => [m.user.id, { ...m.user, username: displayName(m) }]));
        authorMember = members?.find((m) => m.user.id === message.author?.id);
      } else {
        const dm = queryClient.getQueryData<DmChannel[]>(dmsKey)?.find((c) => c.id === message.channelId);
        if (dm) title = dmName(dm, meId);
        users = new Map(dm?.recipients.map((u) => [u.id, u]));
      }
      const author = authorMember
        ? displayName(authorMember)
        : message.author
          ? displayNameOf(message.author)
          : message.system?.type === 'BIRTHDAY'
            ? i18next.t('common.appName')
            : (message.webhook?.name ?? i18next.t('chat.unknownUser'));
      const text =
        message.system?.type === 'BOARD_ASSIGN'
          ? i18next.t('boards:system.assignedNotice')
          : message.system?.type === 'BOARD_DONE'
            ? i18next.t('boards:system.doneNotice')
            : message.system?.type === 'BIRTHDAY'
              ? i18next.t(message.mentionIds.includes(meId) ? 'rituals:birthday.notice' : 'rituals:birthday.someone')
              : plainSnippet(message.content || (message.forward?.content ?? ''), users, i18next.t('chat.unknownUser')) || i18next.t('chat.attachmentOnly');
      showNotification(title, `${author}: ${text}`, message.channelId, () => navigate(path), playSound);
    }

    // /tts messages are read aloud in the conversation on screen, for people who turned it on.
    function readAloud(serverId: string | null, message: Message) {
      if (!message.tts || !currentAppearance().tts || document.hidden || !viewing(message.channelId)) return;
      const members = serverId ? queryClient.getQueryData<Member[]>(serverKeys.members(serverId)) : undefined;
      const recipients = serverId ? [] : (queryClient.getQueryData<DmChannel[]>(dmsKey)?.find((c) => c.id === message.channelId)?.recipients ?? []);
      const users = new Map<string, PublicUser>([
        ...(members ?? []).map((m) => [m.user.id, { ...m.user, username: displayName(m) }] as const),
        ...recipients.map((u) => [u.id, { ...u, username: displayNameOf(u) }] as const),
      ]);
      const author = message.author ? (users.get(message.author.id)?.username ?? displayNameOf(message.author)) : (message.webhook?.name ?? '');
      speak(`${author}: ${plainSnippet(message.content, users, i18next.t('chat.unknownUser'))}`, true);
    }

    function leaveDmIfViewing(channelId: string) {
      if (window.location.pathname === `/app/dm/${channelId}`) {
        navigate('/app/friends', { replace: true, state: { notice: i18next.t('notices.dmClosed') } });
      }
      removeDm(channelId);
    }

    // Events sent while disconnected are lost, so refetch what they would have changed. On the
    // first connect that is only data loaded before this login, plus unread state and messages:
    // anything sent between their first load and the socket joining its rooms is missing there.
    const startedAt = Date.now();
    let connectedBefore = false;
    const onConnect = () => {
      const first = !connectedBefore;
      connectedBefore = true;
      if (!first) retryOfflineMessages();
      void queryClient.invalidateQueries({
        predicate: ({ queryKey, state }) =>
          (!first || ['unread', 'messages'].includes(String(queryKey[0])) || (state.dataUpdatedAt > 0 && state.dataUpdatedAt < startedAt)) &&
          ['servers', 'server', 'members', 'messages', 'pins', 'unread', 'relationships', 'dms', 'emojis', 'stickers', 'sounds', 'notification-settings', 'favorites', 'threads-joined', 'reminders', 'scheduled-messages', 'expressions', 'activity', 'focus'].includes(
            String(queryKey[0]),
          ),
      });
    };
    socket.on('connect', onConnect);
    cleanups.push(() => socket.off('connect', onConnect));
    window.addEventListener('online', retryOfflineMessages);
    cleanups.push(() => window.removeEventListener('online', retryOfflineMessages));

    const renew = () => renewPush(meId).catch((err: unknown) => console.error('Renewing the push subscription failed', err));
    void renew();
    i18next.on('languageChanged', renew);
    cleanups.push(() => i18next.off('languageChanged', renew));

    const onConnectError = async (err: Error) => {
      if (socket.active) return;
      if (err.message === 'EMAIL_NOT_VERIFIED' || err.message === 'TERMS_NOT_ACCEPTED') {
        // The account gates take over once `me` shows what is missing.
        void queryClient.invalidateQueries({ queryKey: meKey });
        return;
      }
      if (err.message !== 'UNAUTHORIZED') {
        console.error('Realtime connection rejected', err);
        retryTimer = setTimeout(reconnect, reconnectDelayMs);
        return;
      }
      try {
        const res = await retryWithRefresh('/api/users/me');
        // A 401 here means the session is gone: `me` is now null and logout unmounts this hook.
        if (res.ok) reconnect();
        else if (res.status !== 401) retryTimer = setTimeout(reconnect, reconnectDelayMs);
      } catch (refreshErr) {
        console.error('Session refresh for realtime failed', refreshErr);
        retryTimer = setTimeout(reconnect, reconnectDelayMs);
      }
    };
    socket.on('connect_error', onConnectError);
    cleanups.push(() => socket.off('connect_error', onConnectError));

    // Socket.IO does not reconnect by itself after the server closed the connection on purpose
    // (an API restart, or a revoked session); the next handshake decides which one it was.
    const onDisconnect = (reason: Socket.DisconnectReason) => {
      if (reason === 'io server disconnect') retryTimer = setTimeout(reconnect, 1000);
    };
    socket.on('disconnect', onDisconnect);
    cleanups.push(() => socket.off('disconnect', onDisconnect));

    on('server:joined', ({ server }) => {
      upsertServer(server);
      void queryClient.invalidateQueries({ queryKey: ['invite'] });
    });
    on('serverRail:updated', ({ entries }) => setServerRail(entries));
    on('server:updated', ({ server }) => upsertServer(server));
    on('server:left', ({ serverId }) => leaveIfViewing(serverId, i18next.t('notices.leftServer')));
    on('server:deleted', ({ serverId }) => leaveIfViewing(serverId, i18next.t('notices.serverDeleted')));
    on('server:layout', ({ serverId, categories, channels }) => setLayout(serverId, { categories, channels }));
    on('member:joined', ({ serverId, member }) => {
      queryClient.setQueryData<Member[]>(serverKeys.members(serverId), (members) =>
        members && !members.some((m) => m.user.id === member.user.id) ? [...members, member] : members,
      );
    });
    on('member:left', ({ serverId, userId }) => {
      if (userId === meId) return leaveIfViewing(serverId, i18next.t('notices.removedFromServer'));
      queryClient.setQueryData<Member[]>(serverKeys.members(serverId), (members) =>
        members?.filter((m) => m.user.id !== userId),
      );
    });

    on('server:roles', ({ serverId, roles }) =>
      queryClient.setQueryData<ServerDetail>(serverKeys.detail(serverId), (detail) => detail && { ...detail, roles }),
    );
    on('server:permissions', async ({ serverId }) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: serverKeys.detail(serverId) }),
        queryClient.invalidateQueries({ queryKey: serverKeys.members(serverId) }),
        queryClient.invalidateQueries({ queryKey: ['overwrites'] }),
        queryClient.invalidateQueries({ queryKey: ['onboarding', serverId] }),
      ]);
      const channelId = new RegExp(`^/app/servers/${serverId}/([^/]+)$`).exec(window.location.pathname)?.[1];
      const server = queryClient.getQueryData<ServerDetail>(serverKeys.detail(serverId));
      const pages = ['settings', 'events', 'guide', 'channels-roles'];
      if (channelId && !pages.includes(channelId) && server && !server.channels.some((c) => c.id === channelId)) {
        navigate(`/app/servers/${serverId}`, { replace: true, state: { notice: i18next.t('notices.channelHidden') } });
      }
    });
    on('member:updated', ({ serverId, member }) => upsertMember(serverId, member));
    on('server:raid', ({ serverId }) => void queryClient.invalidateQueries({ queryKey: serverKeys.detail(serverId) }));
    on('serverExport:updated', ({ serverId }) => void queryClient.invalidateQueries({ queryKey: serverKeys.export(serverId) }));
    on('appeal:updated', () => void queryClient.invalidateQueries({ queryKey: ['myBans'] }));
    on('emojis:updated', ({ serverId, emojis }) => queryClient.setQueryData(serverKeys.emojis(serverId), emojis));
    on('stickers:updated', ({ serverId, stickers }) => queryClient.setQueryData(serverKeys.stickers(serverId), stickers));
    on('soundboard:updated', ({ serverId, sounds }) => queryClient.setQueryData(serverKeys.sounds(serverId), sounds));
    on('notifications:updated', ({ setting }) => upsertNotificationSetting(setting));
    // Added in place: an @everyone would otherwise send every recipient back for the whole list at once.
    on('inbox:new', ({ item }) => {
      for (const filter of ['unread', 'all']) {
        queryClient.setQueryData<InfiniteData<InboxResponse>>([...inboxKey, filter], (data) =>
          data
            ? {
                ...data,
                pages: data.pages.map((page, index) => ({
                  ...page,
                  unreadCount: page.unreadCount + 1,
                  items: index === 0 ? [item, ...page.items.filter((i) => i.message.id !== item.message.id)] : page.items,
                })),
              }
            : data,
        );
      }
    });
    on('inbox:read', () => void queryClient.invalidateQueries({ queryKey: inboxKey }));
    on('saved:updated', ({ messageId, saved }) => applySaved(messageId, saved));
    on('reminder:upserted', ({ reminder }) => upsertReminder(reminder));
    on('reminder:due', ({ reminder }) => upsertReminder(reminder));
    on('reminder:deleted', ({ id }) => forgetReminder(id));
    on('scheduled:upserted', ({ scheduled }) => upsertScheduled(scheduled));
    on('scheduled:failed', ({ scheduled }) => upsertScheduled(scheduled));
    on('scheduled:deleted', ({ id }) => forgetScheduled(id));
    on('favorites:updated', (favorites) => setFavorites(favorites));
    on('preferences:updated', ({ preferences }) => applyRemotePreferences(preferences));
    on('thread:joined', ({ thread }) => upsertJoinedThread(thread));
    on('thread:left', ({ threadId }) => forgetJoinedThread(threadId));
    // Joined threads leave the sidebar when archived or deleted, and keep their name current.
    on('thread:upserted', ({ thread }) => {
      if (thread.archived) forgetJoinedThread(thread.id);
      else updateJoinedThread(thread);
    });
    on('thread:deleted', ({ threadId }) => forgetJoinedThread(threadId));
    on('focus:state', ({ channelId, focus }) => queryClient.setQueryData(focusKey(channelId), focus));
    on('activity:state', ({ channelId, activity }) =>
      queryClient.setQueryData<ActivityData>(activityKey(channelId), (old) => nextActivity(old, activity)),
    );
    on('activity:draw', (op) => {
      const activity = queryClient.getQueryData<ActivityData>(activityKey(op.channelId))?.activity;
      // The drawer has already drawn its own strokes; a clear still comes from the API when a turn starts.
      if (op.op !== 'stroke' || activity?.kind !== 'draw' || activity.drawer !== meId) applyDrawOp(op);
    });
    on('activity:chat', ({ channelId, ...line }) =>
      queryClient.setQueryData<ActivityData>(
        activityKey(channelId),
        (old) => old && { ...old, chat: [...old.chat.slice(-99), { ...line, id: ++chatLineId }] },
      ),
    );
    on('activity:private', ({ channelId, private: own }) =>
      queryClient.setQueryData<ActivityData>(activityKey(channelId), (old) => old && { ...old, private: own }),
    );
    on('activity:secret', ({ channelId, choices, word }) =>
      queryClient.setQueryData<ActivityData>(activityKey(channelId), (old) => old && { ...old, secret: { choices, word } }),
    );

    on('message:created', ({ serverId, message }) => {
      upsertMessage(message);
      if (message.author) stopTyping(message.channelId, message.author.id);
      noteMessage(serverId, message, meId);
      // Without the server's members the viewer's roles are unknown; the API counts the role mention.
      if (serverId && message.mentionRoleIds.length > 0 && !myRoleIds(serverId, meId)) void queryClient.invalidateQueries({ queryKey: unreadKey });
      if (serverId === null) noteDmMessage(message.channelId, message.id);
      if (message.author?.id !== meId) {
        void notify(serverId, message);
        readAloud(serverId, message);
      }
    });
    on('message:updated', ({ message }) => {
      upsertMessage(message);
      void queryClient.invalidateQueries({ queryKey: pinsKey(message.channelId) });
    });
    on('message:deleted', ({ channelId, messageId }) => {
      removeMessage(channelId, messageId);
      noteDeleted(channelId, messageId);
      void queryClient.invalidateQueries({ queryKey: pinsKey(channelId) });
    });
    on('message:ephemeral', ({ message }) => upsertMessage(message));
    on('message:ephemeralUpdated', ({ channelId, messageId, ...patch }) => patchMessage(channelId, messageId, patch));
    on('interaction:modal', showInteractionModal);
    on('interaction:deferred', ({ id, channelId, bot, ephemeral }) => showInteractionNotice(id, channelId, bot, 'thinking', ephemeral));
    on('interaction:resolved', ({ id, channelId }) => resolveInteraction(id, channelId));
    on('interaction:failed', ({ id, channelId, bot }) => showInteractionNotice(id, channelId, bot, 'failed', true));
    on('reaction:updated', ({ channelId, messageId, reactions, burst }) => {
      patchMessage(channelId, messageId, { reactions });
      if (burst) playBurst(messageId, burst.emoji);
    });
    on('typing:started', ({ channelId, userId }) => startTyping(channelId, userId));
    on('read:updated', ({ channelId, lastReadMessageId }) => noteRead(channelId, lastReadMessageId));
    on('user:updated', ({ user }) => {
      applyUser(user);
      applySocialUser(user);
      updateAuthorEverywhere(user);
      void queryClient.invalidateQueries({ queryKey: ['profile', user.id] });
      if (user.id === meId) queryClient.setQueryData<Me | null>(meKey, (current) => current && { ...current, ...user });
    });
    on('presence:updated', ({ userId, ...info }) => {
      applyPresence(userId, info);
      applyRelationshipPresence(userId, info);
      // The DND schedule changes the status from the server side.
      if (userId === meId) void queryClient.invalidateQueries({ queryKey: meKey });
    });
    on('relationship:upserted', ({ relationship }) => upsertRelationship(relationship));
    on('relationship:removed', ({ userId }) => removeRelationship(userId));
    on('dm:upserted', ({ channel }) => {
      if (channel.recipients.some((u) => u.id === meId)) upsertDm(channel);
      else leaveDmIfViewing(channel.id);
    });
    on('dm:removed', ({ channelId }) => leaveDmIfViewing(channelId));

    socket.connect();

    return () => {
      disposed = true;
      clearTimeout(retryTimer);
      for (const cleanup of cleanups) cleanup();
      socket.disconnect();
    };
  }, [meId, navigate]);

  // Without activity sharing the desktop app is not asked to watch games or Spotify at all.
  const shareActivity = me.preferences.shareActivity;
  useEffect(() => {
    if (!shareActivity) return;
    const cleanups: (() => void)[] = [];

    // The desktop app reports the game it sees; the API forgets it a couple of minutes after the last report.
    if (desktop?.onGame) {
      let game: string | null = null;
      const report = () => socket.emit('activity:set', game ? { name: game } : null);
      cleanups.push(
        desktop.onGame((name) => {
          game = name;
          report();
        }),
      );
      desktop.getGameState?.().then(
        (state) => {
          game = state.current;
          if (game) report();
        },
        (err: unknown) => console.error('Reading the running game failed', err),
      );
      const timer = setInterval(() => game && report(), 60_000);
      cleanups.push(() => clearInterval(timer));
      socket.on('connect', report);
      cleanups.push(() => socket.off('connect', report));
    }

    // Same for the Spotify app; repeats move the position on by the time since it was read.
    if (desktop?.onSpotify) {
      let playing: { track: DesktopListening; readAt: number } | null = null;
      const report = () => {
        if (!playing) return socket.emit('activity:listening', null);
        const { track, readAt } = playing;
        const positionMs = track.positionMs === null ? null : Math.min(track.positionMs + Date.now() - readAt, track.durationMs ?? Infinity);
        socket.emit('activity:listening', { ...track, positionMs });
      };
      const take = (track: DesktopListening | null) => {
        playing = track && { track, readAt: Date.now() };
      };
      cleanups.push(
        desktop.onSpotify((track) => {
          take(track);
          report();
        }),
      );
      desktop.getSpotifyState?.().then(
        (state) => {
          take(state.current);
          if (playing) report();
        },
        (err: unknown) => console.error('Reading what Spotify plays failed', err),
      );
      const timer = setInterval(() => playing && report(), 60_000);
      cleanups.push(() => clearInterval(timer));
      socket.on('connect', report);
      cleanups.push(() => socket.off('connect', report));
    }

    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  }, [shareActivity]);
}

// The user shows as IDLE once this tab has had no input, or stayed hidden, for 10 minutes.
export function useIdleReporting() {
  useEffect(() => {
    let idle = false;
    let lastActive = Date.now();
    const setIdle = (next: boolean) => {
      if (next === idle) return;
      idle = next;
      socket.emit('presence:idle', { idle });
    };
    // Away from this tab for a couple of minutes, the user's phone gets push notifications instead.
    let attentive = true;
    const setAttentive = (next: boolean) => {
      if (next === attentive) return;
      attentive = next;
      socket.emit('presence:attention', { active: next });
    };
    const checkAttention = () => setAttentive(!document.hidden && Date.now() - lastActive < attentionAfterMs);
    const onActivity = () => {
      lastActive = Date.now();
      if (!document.hidden) setIdle(false);
      checkAttention();
    };
    const events = ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const;
    for (const event of events) window.addEventListener(event, onActivity, { passive: true });
    document.addEventListener('visibilitychange', onActivity);
    const timer = setInterval(() => {
      if (Date.now() - lastActive >= idleAfterMs) setIdle(true);
      checkAttention();
    }, 30_000);
    const onConnect = () => {
      attentive = !document.hidden && Date.now() - lastActive < attentionAfterMs;
      socket.emit('presence:attention', { active: attentive });
      if (idle) socket.emit('presence:idle', { idle: true });
    };
    socket.on('connect', onConnect);
    return () => {
      for (const event of events) window.removeEventListener(event, onActivity);
      document.removeEventListener('visibilitychange', onActivity);
      clearInterval(timer);
      socket.off('connect', onConnect);
    };
  }, []);
}
