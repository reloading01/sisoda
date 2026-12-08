import type { PublicUser } from '@sisoda/shared';
import { useSyncExternalStore } from 'react';

// App-wide sheets, mounted once in the signed-in layout and opened from anywhere.
export function sheetStore<T>() {
  let current: T | null = null;
  const listeners = new Set<() => void>();
  const set = (next: T | null) => {
    current = next;
    for (const listener of listeners) listener();
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  return { set, get: () => current, use: () => useSyncExternalStore(subscribe, () => current) };
}

// serverId adds the person's roles and nickname there.
export const profileSheet = sheetStore<{ userId: string; serverId: string | null }>();
export const openProfile = (userId: string, serverId: string | null) => profileSheet.set({ userId, serverId });
export const closeProfile = () => profileSheet.set(null);

export interface UserMenuTarget {
  user: PublicUser;
  // Adds the person's server actions (roles, nickname, moderation) there.
  serverId: string | null;
  // Set inside a conversation: "Mention" puts @username into its composer.
  onMention?: ((user: PublicUser) => void) | undefined;
  // The conversation it was opened from: the server's "Apps" commands run there.
  channelId?: string | undefined;
}

// The one menu for a person, wherever they appear: member list, messages, mentions, friends, voice.
export const userMenu = sheetStore<UserMenuTarget>();
export const openUserMenu = (user: PublicUser, serverId: string | null, onMention?: (user: PublicUser) => void, channelId?: string) =>
  userMenu.set({ user, serverId, onMention, channelId });

// Tapping a role mention: the role and who has it.
export const roleSheet = sheetStore<string>();
export const openRoleSheet = (roleId: string) => roleSheet.set(roleId);

// Long press on a link or a file: open, copy or share it.
export const linkMenu = sheetStore<string>();
export const openLinkMenu = (url: string) => linkMenu.set(url);
