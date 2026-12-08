import {
  displayNameOf,
  effectiveNotification,
  type Channel,
  type PublicUser,
  type StageState,
  type StageStatesResponse,
} from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import i18next from 'i18next';
import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import { api, queryClient, useCurrentUser } from '../api';
import { currentNotificationSettings, notificationsEnabled, showNotification } from '../notifications';
import { onReconnect, socket } from '../socket';
import { isIn, useVoice } from './connection';

const stageKey = (serverId: string) => ['stage', serverId];

function useStageStates(serverId: string, enabled = true) {
  return useQuery({
    queryKey: stageKey(serverId),
    queryFn: async () => (await api<StageStatesResponse>(`/api/servers/${serverId}/stages`)).stages,
    enabled,
  });
}

export function useStage(serverId: string, channelId: string) {
  return useStageStates(serverId).data?.find((s) => s.channelId === channelId);
}

// The local user is connected to this stage without a speaker seat: LiveKit lets them listen only.
export function useListening(serverId: string | null, channel: Channel | undefined) {
  const voice = useVoice();
  const me = useCurrentUser();
  const stage = channel?.type === 'STAGE' && serverId !== null;
  const state = useStageStates(serverId ?? '', stage).data?.find((s) => s.channelId === channel?.id);
  return stage && isIn(voice, channel.id) && !state?.speakerIds.includes(me.id);
}

// Every stage action answers 204; changes arrive for everyone as stage:state.
export const stageAction = (path: string, method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', body?: unknown) =>
  api<void>(`/api/stages/${path}`, { method, body });

socket.on('stage:state', ({ serverId, ...state }) => {
  queryClient.setQueryData<StageState[]>(
    stageKey(serverId),
    (stages) => stages && [...stages.filter((s) => s.channelId !== state.channelId), state],
  );
});

onReconnect(() => void queryClient.invalidateQueries({ queryKey: ['stage'] }));

// "A stage started" as a system notification, for viewers whose settings let channel activity through.
export function StageNotifications() {
  const me = useCurrentUser();
  const navigate = useNavigate();
  const dnd = useRef(false);
  dnd.current = me.status === 'DND';
  const meId = me.id;

  useEffect(() => {
    const onStarted = ({ serverId, channelId, topic, startedBy }: { serverId: string; channelId: string; topic: string; startedBy: PublicUser }) => {
      if (startedBy.id === meId || dnd.current || !notificationsEnabled()) return;
      const { level, muted } = effectiveNotification(currentNotificationSettings(), serverId, channelId);
      if (level === 'NONE' || muted) return;
      const body = i18next.t('voice:stageChannel.startedNotice', { name: displayNameOf(startedBy), topic });
      showNotification(i18next.t('common:common.appName'), body, `stage:${channelId}`, () => navigate(`/app/servers/${serverId}/${channelId}`));
    };
    socket.on('stage:started', onStarted);
    return () => {
      socket.off('stage:started', onStarted);
    };
  }, [meId, navigate]);
  return null;
}
