import { currentAppearance } from './appearance';
import {
  isTextChannelType,
  displayNameOf,
  hasPermission,
  Permission,
  type Channel,
  type CustomStatus,
  type PresenceInfo,
  type PublicUser,
  type Role,
  type ServerMemberInfo,
  type MembersResponse,
  type ServerDetail,
  type ServerEmoji,
  type ServerDetailResponse,
  type ServerLayout,
  type ServerRailEntry,
  type ServerRailResponse,
  type ServerSummary,
  type ServersResponse,
} from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { api, queryClient, refetchIfInFlight } from './api';

export const serverKeys = {
  list: ['servers'],
  detail: (id: string) => ['server', id],
  members: (id: string) => ['members', id],
  invites: (id: string) => ['invites', id],
  bans: (id: string) => ['bans', id],
  audit: (id: string) => ['audit', id],
  reports: (id: string) => ['reports', id],
  emojis: (id: string) => ['emojis', id],
  stickers: (id: string) => ['stickers', id],
  sounds: (id: string) => ['sounds', id],
  export: (id: string) => ['serverExport', id],
  discordImports: (id: string) => ['discordImports', id],
  discordLink: (id: string) => ['discordLink', id],
  rail: ['serverRail'],
};

export function useServers() {
  return useQuery({
    queryKey: serverKeys.list,
    queryFn: async () => (await api<ServersResponse>('/api/servers')).servers,
  });
}

// The user's own server order and folders.
export function useServerRail() {
  return useQuery({
    queryKey: serverKeys.rail,
    queryFn: async () => (await api<ServerRailResponse>('/api/users/me/server-layout')).entries,
  });
}

export const setServerRail = (entries: ServerRailEntry[]) => queryClient.setQueryData(serverKeys.rail, entries);

export const serverDetailQuery = (id: string) => ({
  queryKey: serverKeys.detail(id),
  queryFn: async () => (await api<ServerDetailResponse>(`/api/servers/${id}`)).server,
});

export function useServer(id: string, enabled = true) {
  return useQuery({ ...serverDetailQuery(id), enabled });
}

// Custom statuses arrive with presence:updated; the members endpoint may not include them.
export type Member = ServerMemberInfo & { customStatus?: CustomStatus | null };

export const membersQuery = (id: string) => ({
  queryKey: serverKeys.members(id),
  queryFn: async (): Promise<Member[]> => (await api<MembersResponse>(`/api/servers/${id}/members`)).members,
});

export function useMembers(id: string, enabled = true) {
  return useQuery({ ...membersQuery(id), enabled });
}

// Roles of every server loaded so far, for showing <@&id> as "@name" outside a chat view.
export function cachedRoles() {
  const roles = new Map<string, Role>();
  for (const [, server] of queryClient.getQueriesData<ServerDetail>({ queryKey: ['server'] })) {
    for (const role of server?.roles ?? []) roles.set(role.id, role);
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

export function upsertServer(server: ServerSummary) {
  const summary: ServerSummary = {
    id: server.id,
    name: server.name,
    iconUrl: server.iconUrl,
    bannerUrl: server.bannerUrl,
    ownerId: server.ownerId,
    description: server.description,
    defaultNotificationLevel: server.defaultNotificationLevel,
    tag: server.tag,
  };
  queryClient.setQueryData<ServerSummary[]>(serverKeys.list, (list) =>
    list && (list.some((s) => s.id === summary.id) ? list.map((s) => (s.id === summary.id ? summary : s)) : [...list, summary]),
  );
  queryClient.setQueryData<ServerDetail>(serverKeys.detail(summary.id), (detail) => detail && { ...detail, ...summary });
}

export function forgetServer(id: string) {
  queryClient.setQueryData<ServerSummary[]>(serverKeys.list, (list) => list?.filter((s) => s.id !== id));
  for (const key of [
    serverKeys.detail(id),
    serverKeys.members(id),
    serverKeys.invites(id),
    serverKeys.bans(id),
    serverKeys.audit(id),
    serverKeys.reports(id),
    serverKeys.emojis(id),
    serverKeys.stickers(id),
    serverKeys.sounds(id),
  ]) {
    queryClient.removeQueries({ queryKey: key });
  }
  // Invite cards say whether I'm in their server.
  void queryClient.invalidateQueries({ queryKey: ['invite'] });
}

export function setLayout(id: string, layout: ServerLayout) {
  queryClient.setQueryData<ServerDetail>(
    serverKeys.detail(id),
    (detail) => detail && { ...detail, categories: layout.categories, channels: layout.channels },
  );
}

const byPosition = (a: { position: number }, b: { position: number }) => a.position - b.position;

// Display order: uncategorized channels on top, then each category; null id = uncategorized.
export function channelGroups(server: ServerLayout): { categoryId: string | null; channels: Channel[] }[] {
  const ofCategory = (categoryId: string | null) =>
    server.channels.filter((c) => c.categoryId === categoryId).sort(byPosition);
  return [
    { categoryId: null, channels: ofCategory(null) },
    ...[...server.categories].sort(byPosition).map((category) => ({
      categoryId: category.id,
      channels: ofCategory(category.id),
    })),
  ];
}

// Server nickname when set, otherwise the user's own display name or username.
export const displayName = (member: Pick<ServerMemberInfo, 'nickname' | 'user'>) => member.nickname ?? displayNameOf(member.user);

export function memberNames(members: ServerMemberInfo[] | undefined) {
  return new Map((members ?? []).map((m) => [m.user.id, displayName(m)]));
}

// A user's name as shown in a server: their nickname from the members cache, else their own name.
export function useDisplayName(serverId: string | null, user: PublicUser) {
  const member = useMembers(serverId ?? '', !!serverId).data?.find((m) => m.user.id === user.id);
  return member ? displayName(member) : displayNameOf(user);
}

export function useServerEmojis(serverId: string | null) {
  return useQuery({
    queryKey: serverKeys.emojis(serverId ?? ''),
    queryFn: async () => (await api<{ emojis: ServerEmoji[] }>(`/api/servers/${serverId}/emojis`)).emojis,
    enabled: !!serverId,
  });
}

export function upsertMember(serverId: string, member: Member) {
  queryClient.setQueryData<Member[]>(serverKeys.members(serverId), (members) =>
    members?.some((m) => m.user.id === member.user.id)
      ? members.map((m) => (m.user.id === member.user.id ? { ...m, ...member } : m))
      : members && [...members, member],
  );
}

// Settings sections and the permission each one needs.
export const settingsSections = [
  { path: '', bit: Permission.MANAGE_SERVER },
  { path: 'invites', bit: Permission.MANAGE_SERVER },
  { path: 'roles', bit: Permission.MANAGE_ROLES },
  { path: 'members', bit: Permission.KICK_MEMBERS | Permission.BAN_MEMBERS | Permission.MODERATE_MEMBERS | Permission.MANAGE_ROLES },
  { path: 'bans', bit: Permission.BAN_MEMBERS },
  { path: 'audit-log', bit: Permission.VIEW_AUDIT_LOG },
  { path: 'emojis', bit: Permission.MANAGE_EMOJIS },
  { path: 'stickers', bit: Permission.MANAGE_EMOJIS },
  { path: 'soundboard', bit: Permission.MANAGE_EMOJIS },
  { path: 'reports', bit: Permission.MANAGE_MESSAGES | Permission.KICK_MEMBERS },
  { path: 'automod', bit: Permission.MANAGE_SERVER },
  { path: 'template', bit: Permission.MANAGE_SERVER },
  { path: 'discord-import', bit: Permission.MANAGE_SERVER },
  { path: 'discovery', bit: Permission.MANAGE_SERVER },
  { path: 'safety', bit: Permission.MANAGE_SERVER },
  { path: 'onboarding', bit: Permission.MANAGE_SERVER },
  { path: 'rituals', bit: Permission.MANAGE_SERVER },
  { path: 'insights', bit: Permission.VIEW_INSIGHTS },
  { path: 'appeals', bit: Permission.BAN_MEMBERS },
] as const;

export const webhookChannels = (server: ServerDetail) =>
  server.channels.filter((c) => c.type === 'TEXT' && hasPermission(c.permissions, Permission.MANAGE_WEBHOOKS));

// Who sees the server settings "Integrations" page: bot managers and anyone managing a channel's webhooks.
export const canManageIntegrations = (server: ServerDetail) =>
  hasPermission(server.permissions, Permission.MANAGE_SERVER) || webhookChannels(server).length > 0;

// True when the viewer has any of the bits.
export const canAny = (permissions: string, bits: bigint) => (BigInt(permissions) & bits) !== 0n;

export const byRoleRank = (a: Role, b: Role) => b.position - a.position;

// The default role sits at position 0, so a member without roles ranks 0.
function topRolePosition(roleIds: string[], roles: Role[]) {
  return roles.reduce((top, role) => (roleIds.includes(role.id) ? Math.max(top, role.position) : top), 0);
}

// What the viewer may do to other members and roles; the API enforces the same hierarchy.
export function useHierarchy(server: ServerDetail | undefined, meId: string) {
  const members = useMembers(server?.id ?? '', !!server).data;
  const roles = server?.roles ?? [];
  const isOwner = server?.ownerId === meId;
  const myRoleIds = members?.find((m) => m.user.id === meId)?.roleIds ?? [];
  const myTop = isOwner ? Infinity : topRolePosition(myRoleIds, roles);
  return {
    isOwner,
    myTop,
    outranksRole: (role: Role) => !role.isDefault && role.position < myTop,
    outranksMember: (member: ServerMemberInfo) =>
      member.user.id !== meId &&
      member.user.id !== server?.ownerId &&
      (isOwner || topRolePosition(member.roleIds, roles) < myTop),
  };
}

function luminance(hex: string) {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// WCAG contrast ratio of two #rrggbb colors.
export function contrastRatio(a: string, b: string) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

const hex = (color: string) => [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));

// Blends two #rrggbb colors; weight 0 is `base`, 1 is `color`.
export const mix = (base: string, color: string, weight: number) =>
  `#${hex(base)
    .map((v, i) => Math.round(v + ((hex(color)[i] ?? v) - v) * weight).toString(16).padStart(2, '0'))
    .join('')}`;

// Role colors are picked freely: one too close to the page background is blended toward the text
// color just until it reads, so a dark blue shows as a lighter blue instead of disappearing.
export function readableColor(color: string | null | undefined) {
  if (!color) return undefined;
  const css = getComputedStyle(document.documentElement);
  const [background, text] = ['--sis-base', '--sis-text'].map((name) => css.getPropertyValue(name).trim());
  if (!/^#[0-9a-f]{6}$/i.test(color) || ![background, text].every((c) => /^#[0-9a-f]{6}$/i.test(c ?? ''))) return color;
  for (let weight = 0; weight < 1; weight += 0.05) {
    const candidate = mix(color, text!, weight);
    if (contrastRatio(candidate, background!) >= 3) return candidate;
  }
  return text;
}

// Display color of each member: their highest role that has a color.
export function memberColors(members: ServerMemberInfo[] | undefined, roles: Role[]) {
  if (!currentAppearance().roleColors) return new Map<string, string>();
  const ranked = roles.filter((r) => r.color).sort(byRoleRank);
  const colors = new Map<string, string>();
  for (const member of members ?? []) {
    const color = readableColor(ranked.find((r) => member.roleIds.includes(r.id))?.color);
    if (color) colors.set(member.user.id, color);
  }
  return colors;
}

// Gradient names and role icons come from the highest role that has one, like the color.
export interface RoleLook {
  gradient: [string, string] | null;
  icon: Pick<Role, 'name' | 'iconUrl' | 'iconEmoji'> | null;
}

export function memberLooks(members: ServerMemberInfo[] | undefined, roles: Role[]) {
  const ranked = [...roles].sort(byRoleRank);
  const colored = currentAppearance().roleColors;
  const looks = new Map<string, RoleLook>();
  for (const member of members ?? []) {
    const own = ranked.filter((r) => member.roleIds.includes(r.id));
    const top = colored ? own.find((r) => r.color) : undefined;
    const first = readableColor(top?.color);
    const second = readableColor(top?.color2);
    const icon = own.find((r) => r.iconUrl || r.iconEmoji) ?? null;
    if ((first && second) || icon) looks.set(member.user.id, { gradient: first && second ? [first, second] : null, icon });
  }
  return looks;
}

// A name drawn in its role gradient; `color` stays as the fallback where text clipping isn't drawn.
export const gradientText = ([from, to]: [string, string]) => ({
  color: from,
  backgroundImage: `linear-gradient(90deg, ${from}, ${to})`,
  WebkitBackgroundClip: 'text',
  backgroundClip: 'text',
  WebkitTextFillColor: 'transparent',
});

export function firstTextChannel(server: ServerLayout) {
  return channelGroups(server)
    .flatMap((group) => group.channels)
    .find((channel) => isTextChannelType(channel.type));
}

// The channel a server opens on: where the user last was in it, on this device.
const lastChannelKey = (serverId: string) => `sisoda-last-channel:${serverId}`;
export const rememberChannel = (serverId: string, channelId: string) => localStorage.setItem(lastChannelKey(serverId), channelId);
export function lastChannel(serverId: string, server: ServerLayout) {
  const id = localStorage.getItem(lastChannelKey(serverId));
  return server.channels.find((channel) => channel.id === id && channel.type !== 'VOICE' && channel.type !== 'STAGE');
}

export function inviteLink(code: string) {
  return `${location.origin}/invite/${encodeURIComponent(code)}`;
}
