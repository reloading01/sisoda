// Server permission bits. Sent over the wire as decimal strings (BigInt isn't JSON).
export const Permission = {
  VIEW_CHANNEL: 1n << 0n,
  SEND_MESSAGES: 1n << 1n,
  ADD_REACTIONS: 1n << 2n,
  ATTACH_FILES: 1n << 3n,
  MENTION_EVERYONE: 1n << 4n,
  MANAGE_MESSAGES: 1n << 5n,
  CONNECT: 1n << 6n,
  SPEAK: 1n << 7n,
  VIDEO: 1n << 8n,
  MUTE_MEMBERS: 1n << 9n,
  DEAFEN_MEMBERS: 1n << 10n,
  MOVE_MEMBERS: 1n << 11n,
  CREATE_INVITE: 1n << 12n,
  MANAGE_CHANNELS: 1n << 13n,
  MANAGE_ROLES: 1n << 14n,
  MANAGE_SERVER: 1n << 15n,
  KICK_MEMBERS: 1n << 16n,
  BAN_MEMBERS: 1n << 17n,
  MODERATE_MEMBERS: 1n << 18n,
  VIEW_AUDIT_LOG: 1n << 19n,
  ADMINISTRATOR: 1n << 20n,
  MANAGE_EMOJIS: 1n << 21n,
  CHANGE_NICKNAME: 1n << 22n,
  MANAGE_NICKNAMES: 1n << 23n,
  MANAGE_EVENTS: 1n << 24n,
  CREATE_THREADS: 1n << 25n,
  MANAGE_WEBHOOKS: 1n << 26n,
  SEND_TTS: 1n << 27n,
  VIEW_INSIGHTS: 1n << 28n,
  SET_VOICE_CHANNEL_STATUS: 1n << 29n,
  USE_ACTIVITIES: 1n << 30n,
  MANAGE_WIKI: 1n << 31n,
} as const;
export type PermissionName = keyof typeof Permission;

export const ALL_PERMISSIONS = Object.values(Permission).reduce((all, bit) => all | bit, 0n);

export const DEFAULT_EVERYONE_PERMISSIONS =
  Permission.VIEW_CHANNEL |
  Permission.SEND_MESSAGES |
  Permission.ADD_REACTIONS |
  Permission.ATTACH_FILES |
  Permission.CONNECT |
  Permission.SPEAK |
  Permission.VIDEO |
  Permission.CREATE_INVITE |
  Permission.CHANGE_NICKNAME |
  Permission.CREATE_THREADS |
  Permission.SET_VOICE_CHANNEL_STATUS |
  Permission.USE_ACTIVITIES;

export const MODERATOR_PERMISSIONS =
  Permission.MANAGE_MESSAGES |
  Permission.KICK_MEMBERS |
  Permission.BAN_MEMBERS |
  Permission.MODERATE_MEMBERS |
  Permission.MUTE_MEMBERS |
  Permission.DEAFEN_MEMBERS |
  Permission.MOVE_MEMBERS |
  Permission.VIEW_AUDIT_LOG |
  Permission.MANAGE_NICKNAMES |
  Permission.MANAGE_EVENTS;

// Channel overwrites only touch channel-scoped bits; server-wide bits come from roles alone.
export const CHANNEL_PERMISSIONS =
  Permission.MANAGE_WEBHOOKS |
  Permission.VIEW_CHANNEL |
  Permission.SEND_MESSAGES |
  Permission.ADD_REACTIONS |
  Permission.ATTACH_FILES |
  Permission.MENTION_EVERYONE |
  Permission.MANAGE_MESSAGES |
  Permission.CONNECT |
  Permission.SPEAK |
  Permission.VIDEO |
  Permission.MUTE_MEMBERS |
  Permission.DEAFEN_MEMBERS |
  Permission.MOVE_MEMBERS |
  Permission.CREATE_INVITE |
  Permission.MANAGE_CHANNELS |
  Permission.CREATE_THREADS |
  Permission.SEND_TTS |
  Permission.SET_VOICE_CHANNEL_STATUS |
  Permission.USE_ACTIVITIES;

export interface PermissionContext {
  isOwner: boolean;
  defaultRolePermissions: bigint;
  // Permissions of the member's other roles.
  rolePermissions: bigint[];
}

export function serverPermissions({ isOwner, defaultRolePermissions, rolePermissions }: PermissionContext) {
  if (isOwner) return ALL_PERMISSIONS;
  const base = rolePermissions.reduce((all, bits) => all | bits, defaultRolePermissions);
  return base & Permission.ADMINISTRATOR ? ALL_PERMISSIONS : base;
}

export interface OverwriteSet {
  defaultRole: { allow: bigint; deny: bigint } | null;
  // Overwrites of the member's other roles, combined.
  roles: { allow: bigint; deny: bigint }[];
  member: { allow: bigint; deny: bigint } | null;
}

// Within a layer, Discord's order: default role overwrite, then all role overwrites together, then the
// member's own. Layers apply in order: the category's first, then the channel's own on top.
export function channelPermissions(base: bigint, layers: OverwriteSet[]) {
  if (base & Permission.ADMINISTRATOR) return ALL_PERMISSIONS;
  let perms = base;
  for (const overwrites of layers) {
    if (overwrites.defaultRole) perms = (perms & ~overwrites.defaultRole.deny) | overwrites.defaultRole.allow;
    const roleDeny = overwrites.roles.reduce((all, o) => all | o.deny, 0n);
    const roleAllow = overwrites.roles.reduce((all, o) => all | o.allow, 0n);
    perms = (perms & ~roleDeny) | roleAllow;
    if (overwrites.member) perms = (perms & ~overwrites.member.deny) | overwrites.member.allow;
  }
  // Without VIEW_CHANNEL nothing else in the channel applies.
  return perms & Permission.VIEW_CHANNEL ? perms : 0n;
}

export const hasPermission = (perms: bigint | string, bit: bigint) => (BigInt(perms) & bit) === bit;
