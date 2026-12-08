import {
  displayNameOf,
  effectiveNotification,
  type ClientToServerEvents,
  type Me,
  type NotificationSetting,
  type ServerDetail,
  type ServerToClientEvents,
} from '@sisoda/shared';
import { useEffect, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { io, type Socket } from 'socket.io-client';
import { meKey, queryClient, retryWithRefresh } from './api';
import {
  patchMessage,
  removeMessage,
  showInteractionModal,
  resolveInteraction,
  showInteractionNotice,
  startTyping,
  stopTyping,
  updateAuthorEverywhere,
  upsertMessage,
} from './chat';
import { apiUrl } from './config';
import {
  applyNotificationSetting,
  applyPresence,
  applyUser,
  forgetServer,
  notificationKey,
  removeMember,
  serverKeys,
  setLayout,
  setRail,
  upsertMember,
  upsertServer,
} from './servers';
import {
  applyRelationshipPresence,
  applySocialUser,
  noteDmMessage,
  noteDmMessageDeleted,
  noteDmMessageEdited,
  removeDm,
  removeRelationship,
  upsertDm,
  upsertRelationship,
} from './social';
import { noteSaved, removeThread, stickersKey, upsertThread } from './community';
import { noteDeleted, noteMessage, noteRead } from './unread';
import i18next, { issueMessage } from './i18n';
import {
  applyPreferences,
  forgetJoinedThread,
  forgetReminder,
  forgetScheduled,
  pathOf,
  setFavorites,
  updateJoinedThread,
  upsertJoinedThread,
  upsertReminder,
  upsertScheduled,
} from './organize';
import { notifyLocally } from './push';
import SisodaPush from '../modules/push-notifications';
import { noteBurst } from './components/Burst';

// Websocket only: the native WebSocket sends the session cookie that the HTTP stack stored for apiUrl.
export const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io(apiUrl, {
  path: '/socket.io',
  transports: ['websocket'],
  withCredentials: true,
  autoConnect: false,
});

const reconnectDelayMs = 5000;
const idleAfterMs = 10 * 60 * 1000;

const connectionListeners = new Set<() => void>();
for (const event of ['connect', 'disconnect'] as const) {
  socket.on(event, () => {
    for (const listener of connectionListeners) listener();
  });
}

export function useConnected() {
  return useSyncExternalStore(
    (listener) => {
      connectionListeners.add(listener);
      return () => connectionListeners.delete(listener);
    },
    () => socket.connected,
  );
}

// The server rejects the handshake with 'UNAUTHORIZED' once the 15-minute access cookie expires,
// so a refresh runs before reconnecting.
export function useRealtime(me: Me) {
  const meId = me.id;

  useEffect(() => {
    const cleanups: (() => void)[] = [];
    function on<E extends keyof ServerToClientEvents>(event: E, handler: ServerToClientEvents[E]) {
      socket.on(event, handler as never);
      cleanups.push(() => socket.off(event, handler as never));
    }
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    const reconnect = () => {
      if (!disposed) socket.connect();
    };

    // Events sent while disconnected are lost, so refetch what they would have changed.
    const onConnect = () =>
      void queryClient.invalidateQueries({
        predicate: ({ queryKey }) =>
          ['servers', 'server', 'members', 'messages', 'unread', 'dms', 'relationships', 'server-rail', 'notification-settings', 'stickers', 'favorites', 'threads-joined', 'reminders', 'scheduled-messages', 'expressions', 'activity', 'focus'].includes(String(queryKey[0])),
      });
    socket.on('connect', onConnect);
    cleanups.push(() => socket.off('connect', onConnect));

    const onConnectError = async (err: Error) => {
      if (socket.active) return;
      if (err.message === 'EMAIL_NOT_VERIFIED' || err.message === 'TERMS_NOT_ACCEPTED') {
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

    // Socket.IO does not reconnect by itself after the server closed the connection on purpose.
    const onDisconnect = (reason: Socket.DisconnectReason) => {
      if (reason === 'io server disconnect') retryTimer = setTimeout(reconnect, 1000);
    };
    socket.on('disconnect', onDisconnect);
    cleanups.push(() => socket.off('disconnect', onDisconnect));

    on('server:joined', ({ server }) => {
      upsertServer(server);
      void queryClient.invalidateQueries({ queryKey: ['invite'] });
    });
    on('server:updated', ({ server }) => upsertServer(server));
    on('server:left', ({ serverId }) => forgetServer(serverId));
    on('server:deleted', ({ serverId }) => forgetServer(serverId));
    on('server:layout', ({ serverId, categories, channels }) => setLayout(serverId, { categories, channels }));
    on('serverRail:updated', ({ entries }) => setRail(entries));
    on('notifications:updated', ({ setting }) => applyNotificationSetting(setting));
    on('server:permissions', ({ serverId }) => {
      void queryClient.invalidateQueries({ queryKey: serverKeys.detail(serverId) });
      void queryClient.invalidateQueries({ queryKey: serverKeys.members(serverId) });
      void queryClient.invalidateQueries({ queryKey: ['onboarding', serverId] });
    });
    on('server:roles', ({ serverId, roles }) =>
      queryClient.setQueryData<ServerDetail>(serverKeys.detail(serverId), (detail) => detail && { ...detail, roles }),
    );
    on('stage:started', ({ serverId, channelId, topic, startedBy }) => {
      if (startedBy.id === meId || me.status === 'DND') return;
      const { level, muted } = effectiveNotification(queryClient.getQueryData<NotificationSetting[]>(notificationKey), serverId, channelId);
      if (level === 'NONE' || muted) return;
      notifyLocally(
        i18next.t('channelKinds.stage.startedNotice', { name: displayNameOf(startedBy), topic }),
        '',
        `/app/servers/${serverId}/${channelId}`,
      );
    });
    on('member:joined', ({ serverId, member }) => upsertMember(serverId, member));
    on('member:updated', ({ serverId, member }) => upsertMember(serverId, member));
    on('server:raid', ({ serverId }) => void queryClient.invalidateQueries({ queryKey: serverKeys.detail(serverId) }));
    on('serverExport:updated', ({ serverId }) => void queryClient.invalidateQueries({ queryKey: serverKeys.export(serverId) }));
    on('appeal:updated', () => void queryClient.invalidateQueries({ queryKey: ['myBans'] }));
    on('member:left', ({ serverId, userId }) => (userId === meId ? forgetServer(serverId) : removeMember(serverId, userId)));

    on('message:created', ({ serverId, message }) => {
      upsertMessage(message);
      if (message.author) stopTyping(message.channelId, message.author.id);
      noteMessage(serverId, message, meId);
      if (serverId === null) noteDmMessage(message);
    });
    on('message:updated', ({ serverId, message }) => {
      upsertMessage(message);
      if (serverId === null) noteDmMessageEdited(message);
    });
    on('message:deleted', ({ serverId, channelId, messageId }) => {
      removeMessage(channelId, messageId);
      SisodaPush?.removeMessage(channelId, messageId);
      noteDeleted(channelId, messageId);
      if (serverId === null) noteDmMessageDeleted(messageId);
    });
    on('reaction:updated', ({ channelId, messageId, reactions, burst }) => {
      patchMessage(channelId, messageId, { reactions });
      if (burst) noteBurst(messageId, burst.emoji);
    });
    on('message:ephemeral', ({ message }) => upsertMessage(message));
    on('message:ephemeralUpdated', ({ channelId, messageId, ...patch }) => patchMessage(channelId, messageId, patch));
    // Broadcasts carry no one's votes; keep our own from the cache.
    on('poll:updated', ({ channelId, messageId, poll }) =>
      patchMessage(channelId, messageId, (m) => ({ poll: { ...poll, myVotes: poll.myVotes.length > 0 ? poll.myVotes : (m.poll?.myVotes ?? []) } })),
    );
    on('thread:upserted', ({ thread }) => {
      upsertThread(thread);
      if (thread.archived) forgetJoinedThread(thread.id);
      else updateJoinedThread(thread);
      if (thread.starterMessageId) patchMessage(thread.parentId, thread.starterMessageId, { thread });
    });
    on('thread:deleted', ({ threadId, parentId }) => {
      removeThread(parentId, threadId);
      forgetJoinedThread(threadId);
    });
    on('emojis:updated', ({ serverId, emojis }) => queryClient.setQueryData(['emojis', serverId], emojis));
    on('stickers:updated', ({ serverId, stickers }) => queryClient.setQueryData(stickersKey(serverId), stickers));
    on('interaction:modal', showInteractionModal);
    on('interaction:deferred', ({ id, channelId, bot, ephemeral }) => showInteractionNotice(id, channelId, bot, 'thinking', ephemeral));
    on('interaction:resolved', ({ id, channelId }) => resolveInteraction(id, channelId));
    on('interaction:failed', ({ id, channelId, bot }) => showInteractionNotice(id, channelId, bot, 'failed', true));
    on('saved:updated', ({ messageId, saved }) => noteSaved(messageId, saved));
    on('reminder:upserted', ({ reminder }) => upsertReminder(reminder));
    on('reminder:due', ({ reminder }) => {
      upsertReminder(reminder);
      if (me.status === 'DND') return;
      const text = reminder.message.content.slice(0, 140) || reminder.channelName;
      notifyLocally(i18next.t('organize.reminders.due', { text }), '', pathOf(reminder));
    });
    on('reminder:deleted', ({ id }) => forgetReminder(id));
    on('scheduled:upserted', ({ scheduled }) => upsertScheduled(scheduled));
    on('scheduled:failed', ({ scheduled }) => {
      upsertScheduled(scheduled);
      notifyLocally(i18next.t('organize.scheduled.failedTitle'), issueMessage(scheduled.failureReason ?? ''), '/app?inbox=scheduled');
    });
    on('scheduled:deleted', ({ id }) => forgetScheduled(id));
    on('favorites:updated', (favorites) => setFavorites(favorites));
    on('preferences:updated', ({ preferences }) => applyPreferences(preferences));
    on('thread:joined', ({ thread }) => upsertJoinedThread(thread));
    on('thread:left', ({ threadId }) => forgetJoinedThread(threadId));
    on('friend:online', ({ user }) => {
      if (me.status !== 'DND') notifyLocally(i18next.t('organize.friendOnline', { name: displayNameOf(user) }), '', '/app/friends');
    });
    on('inbox:new', () => void queryClient.invalidateQueries({ queryKey: ['inbox'] }));
    on('inbox:read', () => void queryClient.invalidateQueries({ queryKey: ['inbox'] }));
    on('typing:started', ({ channelId, userId }) => startTyping(channelId, userId));
    on('read:updated', ({ channelId, lastReadMessageId }) => {
      noteRead(channelId, lastReadMessageId);
      // Read here or elsewhere: its notification goes. "Mark unread" (null) brings nothing back.
      if (lastReadMessageId) SisodaPush?.dismissConversation(channelId, lastReadMessageId);
    });
    on('user:updated', ({ user }) => {
      applyUser(user);
      applySocialUser(user);
      updateAuthorEverywhere(user);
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
    on('dm:upserted', ({ channel }) => (channel.recipients.some((u) => u.id === meId) ? upsertDm(channel) : removeDm(channel.id)));
    on('dm:removed', ({ channelId }) => removeDm(channelId));

    socket.connect();

    return () => {
      disposed = true;
      clearTimeout(retryTimer);
      for (const cleanup of cleanups) cleanup();
      socket.disconnect();
    };
  }, [meId]);
}

// The user shows as IDLE once the app has stayed in the background for 10 minutes, like a hidden web tab.
export function useIdleReporting() {
  useEffect(() => {
    let idle = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const setIdle = (next: boolean) => {
      if (next === idle) return;
      idle = next;
      socket.emit('presence:idle', { idle });
    };
    // Push notifications reach this phone as soon as the app leaves the screen.
    const reportAttention = () => socket.emit('presence:attention', { active: AppState.currentState === 'active' });
    const subscription = AppState.addEventListener('change', (state) => {
      clearTimeout(timer);
      reportAttention();
      if (state === 'active') setIdle(false);
      else timer = setTimeout(() => setIdle(true), idleAfterMs);
    });
    const onConnect = () => {
      reportAttention();
      if (idle) socket.emit('presence:idle', { idle: true });
    };
    socket.on('connect', onConnect);
    return () => {
      subscription.remove();
      clearTimeout(timer);
      socket.off('connect', onConnect);
    };
  }, []);
}
