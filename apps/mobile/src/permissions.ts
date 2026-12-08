import { CHANNEL_PERMISSIONS, Permission, type PermissionName } from '@sisoda/shared';

// The web's grouping (apps/web/src/components/roles.tsx); labels are `permissions.<NAME>.label` and `.hint`.
export const permissionGroups: { key: 'general' | 'text' | 'voice' | 'moderation'; names: PermissionName[] }[] = [
  {
    key: 'general',
    names: [
      'VIEW_CHANNEL',
      'MANAGE_CHANNELS',
      'MANAGE_ROLES',
      'MANAGE_SERVER',
      'MANAGE_EMOJIS',
      'MANAGE_EVENTS',
      'MANAGE_WIKI',
      'MANAGE_WEBHOOKS',
      'VIEW_INSIGHTS',
      'CREATE_INVITE',
      'CHANGE_NICKNAME',
      'ADMINISTRATOR',
    ],
  },
  { key: 'text', names: ['SEND_MESSAGES', 'ADD_REACTIONS', 'ATTACH_FILES', 'MENTION_EVERYONE', 'CREATE_THREADS', 'SEND_TTS', 'MANAGE_MESSAGES'] },
  { key: 'voice', names: ['CONNECT', 'SPEAK', 'VIDEO', 'SET_VOICE_CHANNEL_STATUS', 'USE_ACTIVITIES', 'MUTE_MEMBERS', 'DEAFEN_MEMBERS', 'MOVE_MEMBERS'] },
  { key: 'moderation', names: ['KICK_MEMBERS', 'BAN_MEMBERS', 'MODERATE_MEMBERS', 'MANAGE_NICKNAMES', 'VIEW_AUDIT_LOG'] },
];

// The same groups cut down to what a channel or category overwrite can change.
export const channelPermissionGroups = permissionGroups
  .map((group) => ({ ...group, names: group.names.filter((name) => (CHANNEL_PERMISSIONS & Permission[name]) !== 0n) }))
  .filter((group) => group.names.length > 0);
