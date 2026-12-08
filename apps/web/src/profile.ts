import type {
  CustomStatus,
  Me,
  MeResponse,
  Presence,
  UpdateProfileInput,
  UserProfile,
  UserStatus,
} from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api, meKey, queryClient } from './api';
import { updateAuthorEverywhere } from './chat';
import { applyUser } from './servers';

export function presenceOf(status: UserStatus): Presence {
  return status === 'INVISIBLE' ? 'OFFLINE' : status;
}

// Expired statuses linger until the next fetch, so hide them client-side.
export function activeCustomStatus(status: CustomStatus | null | undefined) {
  if (!status) return null;
  return status.expiresAt && Date.parse(status.expiresAt) <= Date.now() ? null : status;
}

export function setMe(user: Me) {
  queryClient.setQueryData(meKey, user);
  const publicUser = { id: user.id, username: user.username, displayName: user.displayName, avatarUrl: user.avatarUrl, bot: user.bot, tag: user.tag };
  applyUser(publicUser);
  updateAuthorEverywhere(publicUser);
}

export function useUpdateProfile() {
  return useMutation({
    mutationFn: (input: UpdateProfileInput) => api<MeResponse>('/api/users/me', { method: 'PATCH', body: input }),
    onSuccess: ({ user }) => setMe(user),
  });
}

export function useProfile(userId: string, serverId: string | undefined) {
  return useQuery({
    queryKey: ['profile', userId, serverId ?? null],
    queryFn: () => api<UserProfile>(`/api/users/${userId}/profile${serverId ? `?serverId=${serverId}` : ''}`),
  });
}
