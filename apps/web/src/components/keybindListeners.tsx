import { hasPermission, Permission } from '@sisoda/shared';
import { useState } from 'react';
import { matchPath, useNavigate } from 'react-router';
import { useServer } from '../servers';
import { isUnread, markRead, useEffectiveUnread } from '../unread';
import { useKeybind, walkTarget } from '../keybinds';
import { acceptCall, declineCall, useIncomingCall } from '../voice/calls';
import { leave, screenShareSupported, setScreenShare, toggleCamera, useVoice } from '../voice/connection';
import { getPrefs } from '../voice/audio';
import { useListening } from '../voice/stage';
import { CreateGroupDialog } from '../pages/friends';
import { useOpenSettings } from '../pages/settings';

const channelIdOf = (href: string) => /^\/app\/(?:dm|servers\/[^/]+(?:\/[^/]+\/threads)?)\/([^/]+)$/.exec(href)?.[1];

// Carries out the shortcuts that need app state; mounted once in the shell.
export function KeybindListeners({ channelColumn }: { channelColumn: () => HTMLElement | null }) {
  const navigate = useNavigate();
  const openSettings = useOpenSettings();
  const unread = useEffectiveUnread();
  const incoming = useIncomingCall();
  const voice = useVoice();
  const [grouping, setGrouping] = useState(false);

  const channel = useServer(voice.serverId ?? '', !!voice.serverId).data?.channels.find((c) => c.id === voice.channelId);
  const listening = useListening(voice.serverId, channel);
  const mediaAllowed = voice.status === 'connected' && !listening && (!channel || hasPermission(channel.permissions, Permission.VIDEO));

  function walkUnread(step: 1 | -1, mentionsOnly: boolean) {
    const hrefs = [...(channelColumn()?.querySelectorAll<HTMLAnchorElement>('a[data-nav-item]') ?? [])].map((link) => link.getAttribute('href') ?? '');
    const target = walkTarget(hrefs, window.location.pathname, step, (href) => {
      const state = unread?.find((s) => s.channelId === channelIdOf(href));
      return mentionsOnly ? !!state?.mentionCount : isUnread(state);
    });
    if (!target) return false;
    navigate(target);
  }

  useKeybind('previousUnreadChannel', () => walkUnread(-1, false));
  useKeybind('nextUnreadChannel', () => walkUnread(1, false));
  useKeybind('previousMentionChannel', () => walkUnread(-1, true));
  useKeybind('nextMentionChannel', () => walkUnread(1, true));
  useKeybind('historyBack', () => void navigate(-1));
  useKeybind('historyForward', () => void navigate(1));
  useKeybind('openHome', () => void navigate('/app'));
  useKeybind('openFriends', () => void navigate('/app/friends'));
  useKeybind('openUnreads', () => void navigate('/app/unreads'));
  useKeybind('openSaved', () => void navigate({ search: '?inbox=saved' }));
  useKeybind('openSettings', () => void openSettings('profile'));
  useKeybind('newGroupDm', () => setGrouping(true));

  useKeybind('markServerRead', () => {
    const serverId = matchPath('/app/servers/:serverId/*', window.location.pathname)?.params.serverId;
    const states = unread?.filter((s) => s.serverId === serverId && isUnread(s)) ?? [];
    if (!serverId || states.length === 0) return false;
    for (const state of states) void markRead(state.channelId, state.lastMessageId!);
  });

  useKeybind('answerCall', () => {
    if (!incoming) return false;
    navigate(`/app/dm/${incoming.channelId}`);
    acceptCall(incoming);
  });
  useKeybind('declineCall', () => {
    if (!incoming) return false;
    declineCall(incoming.channelId).catch((err: unknown) => console.error('Declining the call failed', err));
  });
  useKeybind('leaveVoice', () => {
    if (voice.status === 'idle') return false;
    leave();
  });
  useKeybind('toggleCamera', () => {
    if (!mediaAllowed) return false;
    toggleCamera();
  });
  useKeybind('toggleScreenShare', () => {
    if (!mediaAllowed || !screenShareSupported) return false;
    void setScreenShare(voice.screen ? null : getPrefs().screenQuality);
  });

  return grouping ? <CreateGroupDialog onClose={() => setGrouping(false)} /> : null;
}
