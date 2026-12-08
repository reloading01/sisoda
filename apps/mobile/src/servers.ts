import {
  displayNameOf,
  isTextChannelType,
  normalizeServerRail,
  type CustomStatus,
  type NotificationLevel,
  type NotificationSetting,
  type ServerRailEntry,
  type ServerRailResponse,
  type MembersResponse,
  type PresenceInfo,
  type PublicUser,
  type Role,
  type ServerDetail,
  type ServerDetailResponse,
  type ServerLayout,
  type ServerMemberInfo,
  type ServerSummary,
  type ServersResponse,
  type ChannelType,
} from '@sisoda/shared';
import { useQueries, useQuery } from '@tanstack/react-query';
import { api, queryClient, refetchIfInFlight } from './api';
import type { IconName } from './components/ui';

// Same keys as the web client.
export const serverKeys = {
  list: ['servers'],
  detail: (id: string) => ['server', id],
  members: (id: string) => ['members', id],
  export: (id: string) => ['serverExport', id],
};

export function useServers() {
  return useQuery({
    queryKey: serverKeys.list,
    queryFn: async () => (await api<ServersResponse>('/api/servers')).servers,
  });
}

const serverQuery = (id: string) => ({
  queryKey: serverKeys.detail(id),
  queryFn: async () => (await api<ServerDetailResponse>(`/api/servers/${id}`)).server,
});

export function useServer(id: string | null) {
  return useQuery({ ...serverQuery(id ?? ''), enabled: id !== null });
}

export function useServerDetails(ids: string[]) {
  return useQueries({ queries: ids.map(serverQuery) });
}

// Custom statuses arrive with presence:updated; the members endpoint may not include them.
export type Member = ServerMemberInfo & { customStatus?: CustomStatus | null };

const membersQuery = (id: string) => ({
  queryKey: serverKeys.members(id),
  queryFn: async (): Promise<Member[]> => (await api<MembersResponse>(`/api/servers/${id}/members`)).members,
});

export function useMembers(id: string | null) {
  return useQuery({ ...membersQuery(id ?? ''), enabled: id !== null });
}

// Roles of every server loaded so far, for showing <@&id> as "@name" wherever it appears.
export function cachedRoles() {
  const roles = new Map<string, Role & { serverId: string }>();
  for (const [, server] of queryClient.getQueriesData<ServerDetail>({ queryKey: ['server'] })) {
    for (const role of server?.roles ?? []) roles.set(role.id, { ...role, serverId: server!.id });
  }
  return roles;
}

// The viewer's roles in a server, once its member list is loaded.
export const myRoleIds = (serverId: string, userId: string) =>
  queryClient.getQueryData<Member[]>(serverKeys.members(serverId))?.find((m) => m.user.id === userId)?.roleIds;

function updateMembersEverywhere(userId: string, update: (member: Member) => Member) {
  queryClient.setQueriesData<Member[]>({ queryKey: ['members'] }, (members) =>
    members?.map((m) => (m.user.id === userId ? update(m) : m)),
  );
}

export function applyPresence(userId: string, info: PresenceInfo) {
  updateMembersEverywhere(userId, (m) => ({ ...m, presence: info.presence, customStatus: info.customStatus, activities: info.activities }));
  refetchIfInFlight(['members']);
}

export function applyUser(user: PublicUser) {
  updateMembersEverywhere(user.id, (m) => ({ ...m, user }));
}

export function upsertMember(serverId: string, member: Member) {
  queryClient.setQueryData<Member[]>(serverKeys.members(serverId), (members) =>
    members && (members.some((m) => m.user.id === member.user.id)
      ? members.map((m) => (m.user.id === member.user.id ? member : m))
      : [...members, member]),
  );
}

export function removeMember(serverId: string, userId: string) {
  queryClient.setQueryData<Member[]>(serverKeys.members(serverId), (members) => members?.filter((m) => m.user.id !== userId));
}

export function upsertServer(server: ServerSummary) {
  const { id, name, iconUrl, bannerUrl, ownerId, description, defaultNotificationLevel, tag } = server;
  const summary: ServerSummary = { id, name, iconUrl, bannerUrl, ownerId, description, defaultNotificationLevel, tag };
  queryClient.setQueryData<ServerSummary[]>(serverKeys.list, (list) =>
    list && (list.some((s) => s.id === id) ? list.map((s) => (s.id === id ? summary : s)) : [...list, summary]),
  );
  queryClient.setQueryData<ServerDetail>(serverKeys.detail(id), (detail) => detail && { ...detail, ...summary });
}

export function forgetServer(id: string) {
  queryClient.setQueryData<ServerSummary[]>(serverKeys.list, (list) => list?.filter((s) => s.id !== id));
  queryClient.removeQueries({ queryKey: serverKeys.detail(id) });
  queryClient.removeQueries({ queryKey: serverKeys.members(id) });
  // Invite cards say whether I'm in their server.
  void queryClient.invalidateQueries({ queryKey: ['invite'] });
}

export function setLayout(id: string, layout: ServerLayout) {
  queryClient.setQueryData<ServerDetail>(
    serverKeys.detail(id),
    (detail) => detail && { ...detail, categories: layout.categories, channels: layout.channels },
  );
}

export const byPosition = (a: { position: number }, b: { position: number }) => a.position - b.position;

export const channelTypeIcons: Record<ChannelType, IconName> = {
  TEXT: 'hash',
  ANNOUNCEMENT: 'megaphone',
  VOICE: 'speaker',
  STAGE: 'stage',
  FORUM: 'forum',
  MEDIA: 'image',
  BOARD: 'list',
};

// Display order: uncategorized channels on top, then each category.
export function channelGroups(server: ServerLayout) {
  const ofCategory = (categoryId: string | null) => server.channels.filter((c) => c.categoryId === categoryId).sort(byPosition);
  return [
    { id: null, name: null, channels: ofCategory(null) },
    ...[...server.categories].sort(byPosition).map((category) => ({
      id: category.id,
      name: category.name,
      channels: ofCategory(category.id),
    })),
  ].filter((group) => group.channels.length > 0);
}

// Where a server opens when no channel of it was visited yet.
export function firstTextChannel(server: ServerLayout) {
  return channelGroups(server)
    .flatMap((group) => group.channels)
    .find((channel) => isTextChannelType(channel.type) && !channel.archived);
}

// Server nickname when set, otherwise the user's own display name or username.
export const displayName = (member: Pick<ServerMemberInfo, 'nickname' | 'user'>) => member.nickname ?? displayNameOf(member.user);

export const canAny = (permissions: string, bits: bigint) => (BigInt(permissions) & bits) !== 0n;

// The default role sits at position 0, so a member without roles ranks 0.
const topRole = (roleIds: string[], roles: Role[]) => roles.reduce((top, role) => (roleIds.includes(role.id) ? Math.max(top, role.position) : top), 0);

// What the viewer may do to other members and roles; the API enforces the same hierarchy (web: useHierarchy).
export function hierarchy(server: ServerDetail, members: Member[] | undefined, meId: string) {
  const isOwner = server.ownerId === meId;
  const myTop = isOwner ? Infinity : topRole(members?.find((m) => m.user.id === meId)?.roleIds ?? [], server.roles);
  return {
    outranksRole: (role: Role) => !role.isDefault && role.position < myTop,
    outranksMember: (member: Member) =>
      member.user.id !== meId && member.user.id !== server.ownerId && (isOwner || topRole(member.roleIds, server.roles) < myTop),
  };
}

const railKey = ['server-rail'];

// The user's order of servers and folders, kept in step with the servers they are in.
export function useServerRail() {
  const servers = useServers().data;
  const rail = useQuery({
    queryKey: railKey,
    queryFn: async () => (await api<ServerRailResponse>('/api/users/me/server-layout')).entries,
  });
  return servers && normalizeServerRail(rail.data ?? [], servers.map((s) => s.id));
}

export function setRail(entries: ServerRailEntry[]) {
  queryClient.setQueryData(railKey, entries);
}

export async function saveRail(entries: ServerRailEntry[]) {
  const previous = queryClient.getQueryData<ServerRailEntry[]>(railKey);
  setRail(entries);
  try {
    setRail((await api<ServerRailResponse>('/api/users/me/server-layout', { method: 'PUT', body: { entries } })).entries);
  } catch (err) {
    if (previous) setRail(previous);
    throw err;
  }
}

export const notificationKey = ['notification-settings'];

export function useNotificationSettings() {
  return useQuery({
    queryKey: notificationKey,
    queryFn: async () => (await api<{ settings: NotificationSetting[] }>('/api/notification-settings')).settings,
  });
}

export function applyNotificationSetting(setting: NotificationSetting) {
  queryClient.setQueryData<NotificationSetting[]>(notificationKey, (list) =>
    list && [...list.filter((s) => s.scopeId !== setting.scopeId), setting],
  );
}

export async function saveNotificationSetting(
  scopeId: string,
  input: { level: NotificationLevel | null; muted: boolean; muteMinutes?: number | null; suppressEveryone?: boolean; suppressRoles?: boolean },
) {
  const { setting } = await api<{ setting: NotificationSetting }>(`/api/notification-settings/${scopeId}`, { method: 'PUT', body: input });
  applyNotificationSetting(setting);
}

export async function leaveServer(serverId: string) {
  await api<void>(`/api/servers/${serverId}/leave`, { method: 'POST' });
  forgetServer(serverId);
}
