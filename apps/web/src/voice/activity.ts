import { displayNameOf, type ActivityAction, type ActivityResponse, type PublicUser } from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, queryClient } from '../api';
import { displayName, useMembers } from '../servers';
import { activityKey, socket, type ActivityData } from '../socket';
import { useChannelParticipants } from './connection';
import { withAck } from './FocusTimer';

export function useActivity(channelId: string) {
  return useQuery({
    queryKey: activityKey(channelId),
    queryFn: async (): Promise<ActivityData> => {
      const { activity, now, strokes = [], secret = null, private: own = null } = await api<ActivityResponse>(`/api/voice/${channelId}/activity`);
      const age = activity?.kind === 'watch' ? Date.parse(now) - Date.parse(activity.updatedAt) : 0;
      const old = queryClient.getQueryData<ActivityData>(activityKey(channelId));
      const sameGame = old?.activity?.kind === 'draw' && activity?.kind === 'draw';
      return {
        activity,
        at: Date.now() - age,
        skew: Date.parse(now) - Date.now(),
        strokes,
        secret,
        private: own,
        chat: sameGame ? old.chat : [],
        turnScores: sameGame ? old.turnScores : null,
      };
    },
  });
}

export type Run = (send: Parameters<typeof withAck>[0]) => Promise<string | null>;

export function useActivityError() {
  const { t } = useTranslation('voice');
  const [error, setError] = useState<string | null>(null);
  const run: Run = async (send) => {
    setError(null);
    const code = await withAck(send);
    if (code) setError(t(`activity.errors.${code}`, { defaultValue: t('activity.errors.INTERNAL') }));
    return code;
  };
  return { error, run };
}

export function act(action: ActivityAction, run: Run) {
  return run((ack) => socket.timeout(5000).emit('activity:action', action, ack));
}

export interface Person {
  name: string;
  user: PublicUser;
}

// Someone in the channel or still a member, by id; null for nobody or someone gone.
export function usePeople(serverId: string, channelId: string) {
  const members = useMembers(serverId).data;
  const participants = useChannelParticipants(serverId, channelId);
  return (userId: string | null): Person | null => {
    if (!userId) return null;
    const member = members?.find((m) => m.user.id === userId);
    if (member) return { name: displayName(member), user: member.user };
    const participant = participants.find((p) => p.user.id === userId);
    return participant ? { name: displayNameOf(participant.user), user: participant.user } : null;
  };
}
