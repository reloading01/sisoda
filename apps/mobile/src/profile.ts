import type { Activity, CustomStatus, MeResponse, Presence, UpdateProfileInput, UserStatus } from '@sisoda/shared';
import { useMutation } from '@tanstack/react-query';
import { api, meKey, queryClient } from './api';
import i18next from './i18n';
import { unregisterPush } from './push';

export function presenceOf(status: UserStatus): Presence {
  return status === 'INVISIBLE' ? 'OFFLINE' : status;
}

// Expired statuses linger until the next fetch, so hide them client-side.
export function activeCustomStatus(status: CustomStatus | null | undefined) {
  if (!status) return null;
  return status.expiresAt && Date.parse(status.expiresAt) <= Date.now() ? null : status;
}

// The one line a list shows for someone's activity; Spotify wins over a game like on Discord.
export function activityText(activities: Activity[] | undefined) {
  const activity = activities?.find((a) => a.type === 'LISTENING') ?? activities?.[0];
  if (!activity) return undefined;
  return activity.type === 'PLAYING'
    ? i18next.t('looks.activity.playingName', { name: activity.name })
    : i18next.t('looks.activity.listeningTrack', { track: activity.track });
}

export function useUpdateProfile() {
  return useMutation({
    mutationFn: (input: UpdateProfileInput) => api<MeResponse>('/api/users/me', { method: 'PATCH', body: input }),
    onSuccess: ({ user }) => queryClient.setQueryData(meKey, user),
  });
}

export function useLogout() {
  return useMutation({
    mutationFn: async () => {
      await unregisterPush();
      await api<void>('/api/auth/logout', { method: 'POST' });
    },
    onSuccess: () => {
      queryClient.setQueryData(meKey, null);
      queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== meKey[0] });
    },
  });
}
