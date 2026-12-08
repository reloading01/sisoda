import { displayNameOf, hasGuide, hasVoiceRoom, isForumType, Permission, userStatusSchema, type Category, type Channel, type DmChannel, type Relationship, type ServerRailFolder, type UserStatus, type VoiceParticipant } from '@sisoda/shared';
import { router } from 'expo-router';
import type { TFunction } from 'i18next';
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { Alert } from '../dialog';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { errorText, useCurrentUser } from '../api';
import { plainSnippet } from '../chat';
import { absoluteUrl } from '../config';
import { formatAgo } from '../format';
import { endOf, useEvents } from '../events';
import { useOnboarding } from '../serverAdmin';
import { upper, upperName } from '../i18n';
import type { Location } from '../navigation';
import { activeCustomStatus, activityText, presenceOf, useUpdateProfile } from '../profile';
import { canAny, channelGroups, channelTypeIcons, displayName, useMembers, useNotificationSettings, useServer, useServerRail, useServers } from '../servers';
import { openProfile, openUserMenu, sheetStore } from '../sheets';
import { dmName, otherRecipients, useDms, useFriendActivity, useRelationships, useVisibleDms } from '../social';
import { font, fonts, makeStyles, motion, presenceColor, radius, space, squircle, useColors } from '../theme';
import { channelBadge, isUnread, scopeUnread, useUnread, useUnreadsCount } from '../unread';
import { getVoice, isIn, join, toggleMute, useStageStates, useVoice, useVoiceSelect, useVoiceStates } from '../voice/connection';
import { openWikiPage, useWikiPages } from '../wiki';
import {
  Avatar,
  Button,
  Centered,
  copyText,
  EmptyState,
  ErrorText,
  Icon,
  IconButton,
  Layer,
  ListSkeleton,
  MentionBadge,
  PressableScale,
  ServerIcon,
  Sheet,
  SheetGroup,
  SheetHeader,
  SheetItem,
  useReduceMotion,
  withHaptics,
} from './ui';
import { AddServerSheet } from './AddServerSheet';
import { openInviteSheet } from './InviteSheet';
import { useFavorites, useJoinedThreads } from '../organize';
import { useInbox } from '../community';
import { CategoryMenu, ChannelMenu, DmMenu, FolderMenu, ServerMenu } from './ServerMenu';
import { ChannelParticipants, VoiceBar } from './Voice';
import { RoomOpenTime, VoiceStatusLine } from './VoiceExtras';

// Folded categories, kept while the app runs since the drawer remounts the list per server.
let collapsedCategories: ReadonlySet<string> = new Set();
// Archived channels leave their categories and sit together at the bottom, foldable like a category.
const ARCHIVE_GROUP = 'archive';

export function openVoiceChannel(serverId: string | null, channel: Pick<Channel, 'id' | 'name' | 'type'>) {
  if (!isIn(getVoice(), channel.id)) void join(serverId, channel.id, { label: channel.name });
  if (serverId && channel.type === 'STAGE') router.push({ pathname: '/stage', params: { serverId, channelId: channel.id } });
  else router.push('/voice');
}

// From this usable width (unfolded iPhone Duo, tablets, unfolded foldables) the navigator stays open
// left of everything, pushed pages included; null below it, where it is the chat's swipe-in drawer.
export function usePermanentNavigatorWidth() {
  const insets = useSafeAreaInsets();
  const width = useWindowDimensions().width - insets.left - insets.right;
  return width < 660 ? null : width >= 1000 ? 344 : 312;
}

interface NavigatorState {
  scope: string | null;
  onScope: (serverId: string | null) => void;
  current: Location | null;
  onOpen: (location: Location) => void;
}
// The chat owns the navigator's state; the signed-in layout draws the permanent one from it.
export const navigatorState = sheetStore<NavigatorState>();

// Left drawer: server rail, then the DM list or the picked server's channels, then the user bar.
// `wide`: it stays open beside the content, so its title bar lines up with the chat header.
export function Navigator({ scope, onScope, current, onOpen, wide }: NavigatorState & { wide: boolean }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const me = useCurrentUser();
  const servers = useServers();
  const rail = useServerRail();
  const unread = useUnread().data;
  const settings = useNotificationSettings().data;
  const home = scopeUnread(unread, null, settings);
  const [openFolders, setOpenFolders] = useState<ReadonlySet<string>>(new Set());
  const [adding, setAdding] = useState(false);
  const [menuServer, setMenuServer] = useState<string | null>(null);
  const [menuFolder, setMenuFolder] = useState<ServerRailFolder | null>(null);
  const [selfMenu, setSelfMenu] = useState(false);
  const byId = new Map(servers.data?.map((s) => [s.id, s]));

  const serverItem = (id: string) => {
    const server = byId.get(id);
    if (!server) return null;
    const state = scopeUnread(unread, server.id, settings);
    return (
      <RailItem
        key={server.id}
        label={server.name}
        active={scope === server.id}
        unread={state.unread}
        mentions={state.mentions}
        onPress={() => onScope(server.id)}
        onLongPress={() => setMenuServer(server.id)}
      >
        <ServerIcon server={server} />
      </RailItem>
    );
  };

  return (
    <Layer kind="sunken" style={[styles.root, { paddingTop: insets.top, paddingLeft: insets.left, paddingRight: wide ? 0 : insets.right }]}>
      <View style={styles.columns}>
        <ScrollView keyboardShouldPersistTaps="handled"
          style={styles.rail}
          contentContainerStyle={[styles.railContent, { paddingBottom: space.md }]}
          accessibilityLabel={t('shell.servers')}
          showsVerticalScrollIndicator={false}
        >
          {/* The unread DMs below carry their own counts. */}
          <RailItem label={t('shell.home')} active={scope === null} unread={home.unread} mentions={0} onPress={() => onScope(null)}>
            <View style={[styles.homeIcon, scope === null && styles.homeIconActive]}>
              <Image
                source={require('../../assets/logo-mark.png')}
                style={[styles.homeMark, { tintColor: scope === null ? colors.accentFg : colors.text }]}
              />
            </View>
          </RailItem>
          <UnreadDms onOpen={onOpen} />
          <View style={styles.railDivider} />
          {servers.isPending && <RailSkeleton />}
          {rail?.map((entry) => {
            if (entry.type === 'server') return serverItem(entry.id);
            const expanded = openFolders.has(entry.id);
            const tint = entry.color ?? colors.fieldBorder;
            const members = entry.serverIds.flatMap((id) => byId.get(id) ?? []);
            const state = members.reduce(
              (sum, s) => {
                const one = scopeUnread(unread, s.id, settings);
                return { unread: sum.unread || one.unread, mentions: sum.mentions + one.mentions };
              },
              { unread: false, mentions: 0 },
            );
            const toggle = () =>
              setOpenFolders((current) => {
                const next = new Set(current);
                if (next.has(entry.id)) next.delete(entry.id);
                else next.add(entry.id);
                return next;
              });
            return (
              <View key={entry.id} style={[styles.folder, expanded && { backgroundColor: colors.surface }]}>
                <RailItem
                  label={entry.name ?? t('shell.folder')}
                  active={!expanded && members.some((s) => s.id === scope)}
                  unread={!expanded && state.unread}
                  mentions={expanded ? 0 : state.mentions}
                  onPress={toggle}
                  onLongPress={() => setMenuFolder(entry)}
                >
                  {expanded ? (
                    <View style={[styles.folderIcon, { backgroundColor: `${tint}33` }]}>
                      <Icon name="folder" size={22} color={tint} />
                    </View>
                  ) : (
                    <View style={[styles.folderIcon, styles.folderGrid, { backgroundColor: `${tint}33` }]}>
                      {members.slice(0, 4).map((s) => (
                        <ServerIcon key={s.id} server={s} size={18} />
                      ))}
                    </View>
                  )}
                </RailItem>
                {expanded && entry.serverIds.map(serverItem)}
              </View>
            );
          })}
          {servers.data && (
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={t('addServer.title')}
              onPress={() => setAdding(true)}
              scaleTo={0.92}
              style={({ pressed }) => [styles.addServer, pressed && { backgroundColor: colors.hover }]}
            >
              <Icon name="plus" size={24} color={colors.success} />
            </PressableScale>
          )}
          {servers.data && (
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={t('explore.discover.open')}
              onPress={() => router.push('/discover')}
              scaleTo={0.92}
              style={({ pressed }) => [styles.addServer, pressed && { backgroundColor: colors.hover }]}
            >
              <Icon name="compass" size={24} color={colors.success} />
            </PressableScale>
          )}
        </ScrollView>
        <AddServerSheet visible={adding} onClose={() => setAdding(false)} />
        <RailServerMenu serverId={menuServer} onClose={() => setMenuServer(null)} />
        <FolderMenu folder={menuFolder} onClose={() => setMenuFolder(null)} />

        <Layer kind="surface" style={styles.panel}>
          {servers.isError ? (
            <Centered>
              <ErrorText>{errorText(servers.error)}</ErrorText>
            </Centered>
          ) : scope === null ? (
            <DmList current={current} onOpen={onOpen} wide={wide} />
          ) : (
            <ChannelList key={scope} serverId={scope} current={current} onOpen={onOpen} wide={wide} />
          )}
        </Layer>
      </View>
      {/* Spans the rail and the list, like Discord's user panel. */}
      {/* Beside the chat its bottom lines up with the composer's. */}
      <View style={[styles.userBar, { paddingBottom: insets.bottom + (wide ? 0 : space.sm) }]}>
        <View style={styles.userCard}>
          <VoiceBar docked />
          <View style={styles.userRow}>
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={t('home.profileOf', { name: me.displayName ?? me.username })}
              onPress={() => router.push('/me')}
              onLongPress={withHaptics(() => setSelfMenu(true))}
              scaleTo={0.98}
              style={({ pressed }) => [styles.userCardMain, pressed && { opacity: 0.8 }]}
            >
              <Avatar user={me} size={40} presence={presenceOf(me.status)} ring={colors.raised} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={styles.userName}>{me.displayName ?? me.username}</Text>
                <Text numberOfLines={1} style={styles.userStatus}>
                  {activeCustomStatus(me.customStatus)?.text ?? t(`status.${me.status}`)}
                </Text>
              </View>
            </PressableScale>
            <UnreadsButton />
            <MentionsButton />
          </View>
        </View>
      </View>
      <SelfMenu visible={selfMenu} onClose={() => setSelfMenu(false)} />
    </Layer>
  );
}

// The badge counts channels with unread messages, as the screen lists them.
function UnreadsButton() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const count = useUnreadsCount();
  return (
    <View>
      <IconButton
        icon="inbox"
        label={count > 0 ? t('unreads.openCount', { count }) : t('unreads.title')}
        color={colors.text}
        onPress={() => router.push('/unreads')}
      />
      {count > 0 && (
        <View pointerEvents="none" style={styles.unreadsBadge}>
          <MentionBadge count={count} neutral />
        </View>
      )}
    </View>
  );
}

// Unread mentions and replies, in red like a mention on a channel; the unreads tray beside it stays neutral.
function MentionsButton() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const count = useInbox().data?.pages[0]?.unreadCount ?? 0;
  return (
    <View>
      <IconButton
        icon="bell"
        label={count > 0 ? t('home.notificationsCount', { count }) : t('home.notifications')}
        color={colors.text}
        onPress={() => router.push('/inbox')}
      />
      {count > 0 && (
        <View pointerEvents="none" style={styles.unreadsBadge}>
          <MentionBadge count={count} />
        </View>
      )}
    </View>
  );
}

// Long press on one's own avatar in the user bar: status and profile.
export function SelfMenu({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const update = useUpdateProfile();
  const custom = activeCustomStatus(me.customStatus);
  const setStatus = (status: UserStatus) => {
    onClose();
    update.mutate({ status }, { onError: (err) => Alert.alert(t('status.title'), t('settings.statusFailed', { reason: errorText(err) })) });
  };
  const go = (path: '/profile' | '/settings') => {
    onClose();
    router.push(path);
  };
  return (
    <Sheet visible={visible} onClose={onClose}>
      <SheetHeader
        leading={<Avatar user={me} size={40} presence={presenceOf(me.status)} ring={colors.surface} />}
        title={me.displayName ?? me.username}
        subtitle={`@${me.username}`}
      />
      <SheetGroup>
        {userStatusSchema.options.map((status) => (
          <SheetItem
            key={status}
            leading={
              <View style={styles.statusDot}>
                <View style={[styles.statusInner, { backgroundColor: presenceColor(colors, presenceOf(status)) }]} />
              </View>
            }
            label={t(`status.${status}`)}
            selected={me.status === status}
            onPress={() => setStatus(status)}
          />
        ))}
      </SheetGroup>
      <SheetGroup>
        <SheetItem icon="smile" label={custom ? t('selfMenu.editCustom') : t('selfMenu.setCustom')} hint={custom?.text} more onPress={() => go('/profile')} />
        <SheetItem icon="pencil" label={t('profile.edit')} more onPress={() => go('/profile')} />
        <SheetItem icon="gear" label={t('settings.title')} more onPress={() => go('/settings')} />
        <SheetItem
          icon="copy"
          label={t('userMenu.copyUserId')}
          onPress={() => {
            onClose();
            void copyText(me.id);
          }}
        />
      </SheetGroup>
    </Sheet>
  );
}

function RailSkeleton() {
  const styles = useStyles();
  return (
    <>
      {[0, 1, 2].map((i) => (
        <View key={i} style={styles.railBone} />
      ))}
    </>
  );
}

// A long press on a server opens its menu, like a right click on the web; the detail loads then.
function RailServerMenu({ serverId, onClose }: { serverId: string | null; onClose: () => void }) {
  const server = useServer(serverId);
  return server.data ? <ServerMenu server={server.data} visible={serverId !== null} onClose={onClose} /> : null;
}

// DMs with unread messages sit under the home button with their count, newest first, like Discord.
function UnreadDms({ onOpen }: { onOpen: (location: Location) => void }) {
  const me = useCurrentUser();
  const dms = useDms().data;
  const unread = useUnread().data;
  const settings = useNotificationSettings().data;
  return dms?.map((dm) => {
    const { mentions } = channelBadge(unread?.find((s) => s.channelId === dm.id), settings);
    if (mentions === 0) return null;
    const other = dm.type === 'DM' ? otherRecipients(dm, me.id)[0] : undefined;
    const name = dmName(dm, me.id);
    return (
      <RailItem key={dm.id} label={name} active={false} unread={false} mentions={mentions} onPress={() => onOpen({ serverId: null, channelId: dm.id })}>
        {other ? <Avatar user={other} size={48} /> : <ServerIcon server={{ name, iconUrl: dm.iconUrl }} />}
      </RailItem>
    );
  });
}

function RailItem({
  label,
  active,
  unread,
  mentions,
  onPress,
  onLongPress,
  children,
}: {
  label: string;
  active: boolean;
  unread: boolean;
  mentions: number;
  onPress: () => void;
  onLongPress?: () => void;
  children: ReactNode;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const suffix = [mentions > 0 ? t('shell.mentions', { count: mentions }) : '', unread ? t('shell.unread') : ''].filter(Boolean).join(', ');
  return (
    <View style={styles.railItem}>
      <RailPill height={active ? 40 : unread ? 8 : 0} />
      <PressableScale
        accessibilityRole="button"
        accessibilityState={{ selected: active }}
        accessibilityLabel={suffix ? `${label}, ${suffix}` : label}
        onPress={onPress}
        onLongPress={onLongPress && withHaptics(onLongPress)}
        scaleTo={0.92}
      >
        {({ pressed }) => (
          <>
            <View style={[styles.railIcon, pressed && { opacity: 0.85 }]}>{children}</View>
            {mentions > 0 && <MentionBadge count={mentions} style={styles.railBadge} />}
          </>
        )}
      </PressableScale>
    </View>
  );
}

function RailPill({ height }: { height: number }) {
  const styles = useStyles();
  const reduced = useReduceMotion();
  const size = useSharedValue(height);
  useEffect(() => {
    size.value = reduced ? height : withSpring(height, motion.settle);
  }, [height, reduced, size]);
  const grow = useAnimatedStyle(() => ({ height: Math.max(0, size.value), opacity: Math.min(1, Math.max(0, size.value) / 4) }));
  return (
    <View pointerEvents="none" style={styles.pillTrack}>
      <Animated.View style={[styles.pill, grow]} />
    </View>
  );
}

function PanelHeader({ title, onPress, children }: { title: string; onPress?: () => void; children?: ReactNode }) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <View style={styles.panelHeader}>
      <Pressable
        accessibilityRole={onPress ? 'button' : 'header'}
        disabled={!onPress}
        onPress={onPress}
        style={styles.panelTitleButton}
      >
        <Text numberOfLines={1} style={styles.panelTitle}>
          {title}
        </Text>
        {onPress && <Icon name="chevronDown" size={18} color={colors.muted} />}
      </Pressable>
      {children}
    </View>
  );
}

function DmList({ current, onOpen, wide }: { current: Location | null; onOpen: (location: Location) => void; wide: boolean }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const dms = useDms();
  const shown = useVisibleDms(dms.data);
  const pinnedIds = useFavorites().data?.pinnedDmIds ?? [];
  // Pinned conversations first, in the order they were pinned; the rest keep their recent-first order.
  const visible = shown && [
    ...shown.filter((dm) => pinnedIds.includes(dm.id)).sort((a, b) => pinnedIds.indexOf(a.id) - pinnedIds.indexOf(b.id)),
    ...shown.filter((dm) => !pinnedIds.includes(dm.id)),
  ];
  const unread = useUnread().data;
  const settings = useNotificationSettings().data;
  const relationships = useRelationships().data;
  const friends = new Map(relationships?.filter((r) => r.type === 'FRIEND').map((r) => [r.user.id, r]));
  const requests = relationships?.filter((r) => r.type === 'INCOMING').length ?? 0;
  const [menuDm, setMenuDm] = useState<DmChannel | null>(null);

  return (
    <View style={{ flex: 1 }}>
      {wide && (
        <View style={styles.titleBar}>
          <Text accessibilityRole="header" numberOfLines={1} style={styles.panelTitle}>
            {t('home.messages')}
          </Text>
        </View>
      )}
      <View style={[styles.homeHeader, wide && styles.homeHeaderWide]}>
        {!wide && (
          <Text accessibilityRole="header" numberOfLines={1} style={styles.homeTitle}>
            {t('home.messages')}
          </Text>
        )}
        <View style={styles.homeActions}>
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel={t('home.search')}
            onPress={() => router.push('/quick-switcher')}
            scaleTo={0.92}
            style={({ pressed }) => [styles.squareButton, pressed && { backgroundColor: colors.hover }]}
          >
            <Icon name="search" size={20} color={colors.text} />
          </PressableScale>
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel={requests ? `${t('friends.open')}, ${t('friends.requests', { count: requests })}` : t('friends.open')}
            onPress={() => router.push('/friends')}
            style={({ pressed }) => [styles.wideButton, pressed && { backgroundColor: colors.hover }]}
          >
            <Icon name="users" size={18} color={colors.text} />
            <Text numberOfLines={1} style={styles.wideButtonText}>
              {t('friends.open')}
            </Text>
            {requests > 0 && <MentionBadge count={requests} />}
          </PressableScale>
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel={t('home.newMessage')}
            onPress={() => router.push('/new-dm')}
            scaleTo={0.92}
            style={({ pressed }) => [styles.squareButton, styles.accentButton, pressed && { backgroundColor: colors.accentPressed }]}
          >
            <Icon name="plus" size={22} color={colors.accentFg} />
          </PressableScale>
        </View>
      </View>
      {dms.isPending ? (
        <ListSkeleton avatar rows={6} />
      ) : dms.isError ? (
        <Centered>
          <ErrorText>{errorText(dms.error)}</ErrorText>
        </Centered>
      ) : (
        <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.dmList}>
          <ActiveNow friends={[...friends.values()]} />
          <Favorites current={current} onOpen={onOpen} />
          {!visible?.length && <EmptyState title={t('dm.emptyTitle')} text={t('dm.empty')} />}
          {visible?.map((dm) => {
            const others = otherRecipients(dm, me.id);
            const friend = dm.type === 'DM' && others[0] ? friends.get(others[0].id) : undefined;
            const badge = channelBadge(unread?.find((s) => s.channelId === dm.id), settings);
            const active = current?.channelId === dm.id;
            const name = dmName(dm, me.id);
            return (
              <Pressable
                key={dm.id}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                accessibilityLabel={`${name}${badge.unread ? `, ${t('shell.unread')}` : ''}`}
                onPress={() => onOpen({ serverId: null, channelId: dm.id })}
                onLongPress={withHaptics(() => setMenuDm(dm))}
                style={({ pressed }) => [styles.dmRow, active && styles.rowActive, pressed && !active && { backgroundColor: colors.hover }]}
              >
                {badge.unread && !active && <View style={styles.dmUnread} />}
                {dm.type === 'DM' && others[0] ? (
                  <Avatar user={others[0]} size={44} presence={friend ? (friend.presence?.presence ?? 'OFFLINE') : undefined} ring={colors.surface} />
                ) : (
                  <ServerIcon server={{ name, iconUrl: dm.iconUrl }} size={44} />
                )}
                <View style={styles.dmText}>
                  <View style={styles.dmNameRow}>
                    <Text numberOfLines={1} style={[styles.dmName, badge.unread && styles.dmNameUnread]}>
                      {name}
                    </Text>
                    {pinnedIds.includes(dm.id) && (
                      <View accessible accessibilityLabel={t('organize.favorites.pinned')}>
                        <Icon name="pin" size={12} color={colors.faint} />
                      </View>
                    )}
                    <View style={{ flex: 1 }} />
                    {dm.lastMessage && <Text style={styles.dmAge}>{formatAgo(dm.lastMessage.createdAt)}</Text>}
                  </View>
                  <View style={styles.dmNameRow}>
                    <Text numberOfLines={1} style={[styles.dmPreview, badge.unread && { color: colors.text }]}>
                      {withEmoji(dmPreview(dm, me.id, t))}
                    </Text>
                    {badge.mentions > 0 && <MentionBadge count={badge.mentions} />}
                  </View>
                </View>
              </Pressable>
            );
          })}
        </ScrollView>
      )}
      <DmMenu dm={menuDm} onClose={() => setMenuDm(null)} />
    </View>
  );
}

// Server emoji tokens left in a preview drawn as small images inside the line.
function withEmoji(text: string) {
  return text.split(/(<a?:[a-zA-Z0-9_]{2,32}:[0-9a-f-]{36}>)/).map((part, i) => {
    const id = /^<a?:[a-zA-Z0-9_]{2,32}:([0-9a-f-]{36})>$/.exec(part)?.[1];
    return id ? <Image key={i} source={{ uri: absoluteUrl(`/api/emojis/${id}/image`) }} style={{ width: 16, height: 16 }} /> : part;
  });
}

// "Sen: ..." for one's own message, "name: ..." for someone else's in a group, like Discord's list.
function dmPreview(dm: DmChannel, meId: string, t: TFunction) {
  const last = dm.lastMessage;
  if (!last) return dm.type === 'GROUP_DM' ? t('dm.memberCount', { count: dm.recipients.length }) : t('home.preview.noMessages');
  const users = new Map(dm.recipients.map((u) => [u.id, u]));
  const text =
    last.kind === 'text'
      ? plainSnippet(last.content, users, t('chat.unknownUser'), true).replace(/\s+/g, ' ')
      : last.kind === 'poll'
        ? t('home.preview.poll', { question: last.content })
        : t(`home.preview.${last.kind}`);
  if (last.authorId === meId) return t('home.preview.byYou', { text });
  const author = last.authorId ? users.get(last.authorId) : undefined;
  return author && dm.type === 'GROUP_DM' ? t('home.preview.byOther', { name: displayNameOf(author), text }) : text;
}

// Friends in a voice room or playing/listening right now, as cards across the top of the DM list.
function ActiveNow({ friends }: { friends: Relationship[] }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const activity = useFriendActivity().data;
  const servers = useServers().data;
  const active = friends.flatMap((friend) => {
    const voice = activity?.find((a) => a.userId === friend.user.id);
    const server = voice && servers?.find((s) => s.id === voice.serverId);
    const where = voice
      ? server
        ? voice.channelName
          ? `${server.name} · ${voice.channelName}`
          : server.name
        : t('home.inVoice')
      : activityText(friend.presence?.activities);
    return where ? [{ friend, where, voice }] : [];
  });
  if (active.length === 0) return null;
  return (
    <View style={styles.activeNow}>
      <Text style={[styles.category, styles.activeTitle]}>{upper(t('voiceExtras.friends.activeNow'))}</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.activeCards}>
        {active.map(({ friend, where, voice }) => (
          <Pressable
            key={friend.user.id}
            accessibilityRole="button"
            onPress={() =>
              voice
                ? openVoiceChannel(voice.serverId, { id: voice.channelId, name: voice.channelName ?? where, type: voice.stage ? 'STAGE' : 'VOICE' })
                : openProfile(friend.user.id, null)
            }
            onLongPress={withHaptics(() => openUserMenu(friend.user, null))}
            style={({ pressed }) => [styles.activeCard, pressed && { backgroundColor: colors.hover }]}
          >
            <Avatar user={friend.user} size={36} presence={friend.presence?.presence ?? 'OFFLINE'} ring={colors.raised} />
            <View style={styles.activeText}>
              <Text numberOfLines={1} style={styles.activeName}>
                {displayNameOf(friend.user)}
              </Text>
              <View style={styles.activeWhere}>
                {voice && <Icon name="speaker" size={13} color={colors.success} />}
                <Text numberOfLines={1} style={styles.activeWhereText}>
                  {where}
                </Text>
              </View>
            </View>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

function VoicePreview({
  serverId,
  channel,
  participants,
  nameOf,
  onJoin,
  onChat,
  onClose,
}: {
  serverId: string;
  channel: Channel | null;
  participants: VoiceParticipant[];
  nameOf: (p: VoiceParticipant) => string;
  onJoin: (channel: Channel) => void;
  onChat: (channel: Channel) => void;
  onClose: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const voice = useVoice();
  const full = !!channel && channel.userLimit > 0 && participants.length >= channel.userLimit;
  return (
    <Sheet visible={channel !== null} onClose={onClose}>
      {channel && (
        <>
          <SheetHeader
            leading={<Icon name={channelTypeIcons[channel.type]} size={22} color={colors.muted} />}
            title={channel.name}
            subtitle={
              full
                ? t('voice.previewFull', { limit: channel.userLimit })
                : participants.length > 0
                  ? t('voice.people', { count: participants.length })
                  : t('voice.previewEmpty')
            }
          />
          {participants.length > 0 ? (
            <ScrollView style={styles.previewPeople}>
              <ChannelParticipants serverId={serverId} participants={participants} live={false} nameOf={nameOf} />
            </ScrollView>
          ) : (
            <View style={styles.previewEmpty}>
              <View style={styles.previewEmptyIcon}>
                <Icon name={channelTypeIcons[channel.type]} size={28} color={colors.muted} />
              </View>
            </View>
          )}
          <View style={styles.previewActions}>
            <IconButton
              icon={voice.muted ? 'micOff' : 'mic'}
              label={t(voice.muted ? 'voice.unmute' : 'voice.mute')}
              onPress={toggleMute}
              filled
              diameter={52}
              size={22}
              color={voice.muted ? colors.danger : colors.text}
              fill={voice.muted ? colors.dangerSoft : undefined}
            />
            <View style={{ flex: 1 }}>
              <Button title={t(voice.status === 'idle' ? 'voice.join' : 'voice.switchHere')} onPress={() => onJoin(channel)} />
            </View>
            {channel.type === 'VOICE' && (
              <IconButton icon="chat" label={t('voiceExtras.panel.showChat')} onPress={() => onChat(channel)} filled diameter={52} size={22} color={colors.text} />
            )}
          </View>
        </>
      )}
    </Sheet>
  );
}

function ChannelList({
  serverId,
  current,
  onOpen,
  wide,
}: {
  serverId: string;
  current: Location | null;
  onOpen: (location: Location) => void;
  wide: boolean;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const server = useServer(serverId);
  const unread = useUnread().data;
  const settings = useNotificationSettings().data;
  const [menuOpen, setMenuOpen] = useState(false);
  const [channelMenu, setChannelMenu] = useState<Channel | null>(null);
  const [categoryMenu, setCategoryMenu] = useState<Category | null>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => collapsedCategories);
  const toggleCategory = (id: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      collapsedCategories = next;
      return next;
    });
  const voiceChannelId = useVoiceSelect((v) => (v.status === 'idle' ? null : v.channelId));
  const joining = useVoiceSelect((v) => v.joining);
  const voiceStates = useVoiceStates(serverId).data;
  const members = useMembers(serverId).data;
  const names = new Map(members?.map((m) => [m.user.id, displayName(m)]));
  const nameOf = (p: VoiceParticipant) => names.get(p.user.id) ?? displayNameOf(p.user);
  const stages = useStageStates(serverId).data;
  const events = useEvents(serverId).data;
  const onboarding = useOnboarding(serverId).data;
  const wiki = useWikiPages(serverId).data;
  const upcoming = events?.filter((e) => !e.cancelled && endOf(e) > Date.now()).length ?? 0;
  const openVoice = (channel: Channel) => openVoiceChannel(serverId, channel);
  // A tap on a voice channel shows who is inside first, like Discord; a stage has a screen of its own.
  const [preview, setPreview] = useState<Channel | null>(null);
  const tapVoice = (channel: Channel) => (channel.type === 'STAGE' || voiceChannelId === channel.id ? openVoice(channel) : setPreview(channel));

  if (server.isPending) {
    return (
      <View style={{ flex: 1 }}>
        <PanelHeader title={t('common.loading')} />
        <ListSkeleton rows={9} />
      </View>
    );
  }
  if (server.isError) {
    return (
      <Centered>
        <ErrorText>{errorText(server.error)}</ErrorText>
      </Centered>
    );
  }
  const archived = server.data.channels.filter((c) => c.archived);
  const groups: { id: string | null; name: string | null; channels: Channel[] }[] = channelGroups({
    ...server.data,
    channels: server.data.channels.filter((c) => !c.archived),
  });
  if (archived.length > 0) groups.push({ id: ARCHIVE_GROUP, name: t('serverAdmin.archive.section'), channels: archived });
  const title = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('home.serverMenu', { name: server.data.name })}
      onPress={() => setMenuOpen(true)}
      style={({ pressed }) => [styles.serverTitleRow, wide && { alignSelf: 'stretch' }, pressed && { opacity: 0.7 }]}
    >
      <Text numberOfLines={1} style={wide ? styles.panelTitle : styles.homeTitle}>
        {server.data.name}
      </Text>
      <Icon name="chevronRight" size={18} color={colors.muted} />
    </Pressable>
  );

  return (
    <View style={{ flex: 1 }}>
      {wide && <View style={styles.titleBar}>{title}</View>}
      <ScrollView
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        // The banner and shortcuts scroll away while the server header stays pinned, as on Discord.
        stickyHeaderIndices={[server.data.bannerUrl ? 1 : 0]}
        contentContainerStyle={groups.length === 0 && { flexGrow: 1 }}
      >
        {server.data.bannerUrl ? <Image source={{ uri: absoluteUrl(server.data.bannerUrl) }} style={styles.serverBanner} /> : null}
        <View style={[styles.serverHeader, styles.pinnedHeader, wide && styles.homeHeaderWide]}>
          {!wide && title}
          {members && (
            <Text numberOfLines={1} style={styles.serverMeta}>
              {t('home.memberCount', { count: members.length })} · {t('home.onlineCount', { count: members.filter((m) => m.presence !== 'OFFLINE').length })}
            </Text>
          )}
          <View style={styles.homeActions}>
            <PressableScale
              accessibilityRole="button"
              onPress={() => router.push({ pathname: '/search', params: { serverId } })}
              style={({ pressed }) => [styles.wideButton, pressed && { backgroundColor: colors.hover }]}
            >
              <Icon name="search" size={18} color={colors.text} />
              <Text numberOfLines={1} style={styles.wideButtonText}>
                {t('home.search')}
              </Text>
            </PressableScale>
            {canAny(server.data.permissions, Permission.CREATE_INVITE | Permission.ADMINISTRATOR) && (
              <PressableScale
                accessibilityRole="button"
                onPress={() => openInviteSheet({ serverId })}
                style={({ pressed }) => [styles.wideButton, pressed && { backgroundColor: colors.hover }]}
              >
                <Icon name="userPlus" size={18} color={colors.text} />
                <Text numberOfLines={1} style={styles.wideButtonText}>
                  {t('home.invite')}
                </Text>
              </PressableScale>
            )}
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={upcoming > 0 ? `${t('explore.events.title')}, ${t('explore.events.upcomingCount', { count: upcoming })}` : t('explore.events.title')}
              onPress={() => router.push({ pathname: '/events', params: { serverId } })}
              scaleTo={0.92}
              style={({ pressed }) => [styles.squareButton, pressed && { backgroundColor: colors.hover }]}
            >
              <Icon name="calendar" size={20} color={colors.text} />
              {upcoming > 0 && <View style={styles.squareDot} />}
            </PressableScale>
          </View>
        </View>
        {onboarding && hasGuide(onboarding.guide) && (
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push({ pathname: '/guide', params: { serverId } })}
            style={({ pressed }) => [styles.eventsRow, pressed && { backgroundColor: colors.hover }]}
          >
            <Icon name="compass" size={18} color={colors.faint} />
            <Text numberOfLines={1} style={styles.rowName}>
              {t('serverAdmin.guide.title')}
            </Text>
          </Pressable>
        )}
        {onboarding?.enabled && onboarding.prompts.length > 0 && (
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push({ pathname: '/channels-roles', params: { serverId } })}
            style={({ pressed }) => [styles.eventsRow, { marginTop: 0 }, pressed && { backgroundColor: colors.hover }]}
          >
            <Icon name="list" size={18} color={colors.faint} />
            <Text numberOfLines={1} style={styles.rowName}>
              {t('serverAdmin.channelsRoles.title')}
            </Text>
          </Pressable>
        )}
        {wiki && (wiki.canManage || wiki.pages.length > 0) && (
          <Pressable
            accessibilityRole="button"
            onPress={() => openWikiPage(serverId)}
            style={({ pressed }) => [
              styles.eventsRow,
              onboarding && (hasGuide(onboarding.guide) || (onboarding.enabled && onboarding.prompts.length > 0)) && { marginTop: 0 },
              pressed && { backgroundColor: colors.hover },
            ]}
          >
            <Icon name="book" size={18} color={colors.faint} />
            <Text numberOfLines={1} style={styles.rowName}>
              {t('wiki.title')}
            </Text>
          </Pressable>
        )}
        {groups.length === 0 ? (
          <EmptyState title={t('channels.emptyTitle')} text={t('channels.empty')} />
        ) : (
          <View style={styles.list}>
            <Favorites serverId={serverId} current={current} onOpen={onOpen} />
            {groups.map((group) => {
              const category = server.data.categories.find((c) => c.id === group.id);
              const groupId = group.id;
              const folded = !!groupId && collapsed.has(groupId);
              return (
                <View key={groupId ?? 'none'} style={styles.group}>
                  {groupId && group.name && (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ expanded: !folded }}
                      onPress={() => toggleCategory(groupId)}
                      onLongPress={category ? withHaptics(() => setCategoryMenu(category)) : undefined}
                      style={styles.categoryRow}
                    >
                      <FoldChevron folded={folded} />
                      <Text numberOfLines={1} style={styles.category}>{upperName(group.name)}</Text>
                    </Pressable>
                  )}
                  {group.channels.map((channel) => {
                    const state = unread?.find((s) => s.channelId === channel.id);
                    const isVoice = hasVoiceRoom(channel.type);
                    const connected = isVoice && voiceChannelId === channel.id;
                    const active = connected || (!isVoice && current?.channelId === channel.id);
                    const badge = channelBadge(state, settings);
                    const isNew = !isVoice && badge.unread;
                    const inside = isVoice ? (voiceStates?.find((c) => c.channelId === channel.id)?.participants ?? []) : [];
                    const full = isVoice && channel.userLimit > 0 && inside.length >= channel.userLimit && !connected;
                    // A folded category still shows where the reader is and what is unread, like Discord.
                    if (folded && !active && !isNew && inside.length === 0) return null;
                    return (
                      <View key={channel.id}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        accessibilityLabel={`${channel.name}${isNew ? `, ${t('shell.unread')}` : ''}${isVoice ? `, ${t('voice.people', { count: inside.length })}` : ''}`}
                        onPress={() => (isVoice ? tapVoice(channel) : onOpen({ serverId, channelId: channel.id }))}
                        onLongPress={withHaptics(() => setChannelMenu(channel))}
                        style={({ pressed }) => [styles.channel, active && styles.rowActive, pressed && !active && { backgroundColor: colors.hover }]}
                      >
                        {isNew && !active && <View style={styles.channelUnread} />}
                        <Icon name={channelTypeIcons[channel.type]} size={18} color={active ? colors.accent : isNew ? colors.text : colors.faint} />
                        <Text numberOfLines={1} style={[styles.rowName, (isNew || active) && styles.rowNameStrong]}>
                          {channel.name}
                        </Text>
                        {channel.private && <Icon name="lock" size={12} color={colors.faint} />}
                        {!isVoice && settings?.some((s) => s.scopeId === channel.id && s.muted) && <Icon name="bellOff" size={14} color={colors.faint} />}
                        {!isVoice && badge.mentions > 0 && <MentionBadge count={badge.mentions} />}
                        {channel.type === 'VOICE' && <RoomOpenTime serverId={serverId} channelId={channel.id} />}
                        {channel.type === 'VOICE' && channel.userLimit > 0 && (
                          <Text style={[styles.limit, full && { color: colors.danger }]}>
                            {inside.length}/{channel.userLimit}
                          </Text>
                        )}
                        {joining === channel.id && <ActivityIndicator size="small" color={colors.muted} />}
                      </Pressable>
                      {channel.type === 'STAGE' && <StageTopic topic={stages?.find((s) => s.channelId === channel.id)?.live?.topic} />}
                      {channel.type === 'VOICE' && <VoiceStatusLine serverId={serverId} channelId={channel.id} />}
                      {!folded && !isForumType(channel.type) && <JoinedThreads serverId={serverId} channelId={channel.id} current={current} onOpen={onOpen} />}
                      {isVoice && (
                        <ChannelParticipants serverId={serverId} participants={inside} live={connected} nameOf={nameOf} />
                      )}
                      </View>
                    );
                  })}
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>
      <ServerMenu server={server.data} visible={menuOpen} onClose={() => setMenuOpen(false)} />
      <ChannelMenu server={server.data} channel={channelMenu} onJoin={openVoice} onClose={() => setChannelMenu(null)} />
      <VoicePreview
        serverId={serverId}
        channel={preview}
        participants={voiceStates?.find((c) => c.channelId === preview?.id)?.participants ?? []}
        nameOf={nameOf}
        onJoin={(channel) => {
          setPreview(null);
          openVoice(channel);
        }}
        onChat={(channel) => {
          setPreview(null);
          onOpen({ serverId, channelId: channel.id });
        }}
        onClose={() => setPreview(null)}
      />
      <CategoryMenu
        server={server.data}
        category={categoryMenu}
        collapsed={!!categoryMenu && collapsed.has(categoryMenu.id)}
        onToggle={() => categoryMenu && toggleCategory(categoryMenu.id)}
        onClose={() => setCategoryMenu(null)}
      />
    </View>
  );
}

function FoldChevron({ folded }: { folded: boolean }) {
  const colors = useColors();
  const reduced = useReduceMotion();
  const turn = useSharedValue(folded ? 1 : 0);
  useEffect(() => {
    turn.value = reduced ? (folded ? 1 : 0) : withSpring(folded ? 1 : 0, motion.settle);
  }, [folded, reduced, turn]);
  const rotation = useAnimatedStyle(() => ({ transform: [{ rotate: `${-90 * turn.value}deg` }] }));
  return (
    <Animated.View style={rotation}>
      <Icon name="chevronDown" size={12} color={colors.faint} />
    </Animated.View>
  );
}

// "Favoriler" on top of the DM list (every favorite) and of a server's channels (its own).
function Favorites({ serverId, current, onOpen }: { serverId?: string; current: Location | null; onOpen: (location: Location) => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const dms = useDms().data;
  const unread = useUnread().data;
  const favorites = useFavorites().data?.channels.filter((c) => serverId === undefined || c.serverId === serverId) ?? [];
  if (favorites.length === 0) return null;
  return (
    <View style={styles.group}>
      <Text style={[styles.category, styles.favoritesTitle]}>{upper(t('organize.favorites.title'))}</Text>
      {favorites.map((favorite) => {
        const dm = favorite.serverId === null ? dms?.find((d) => d.id === favorite.id) : undefined;
        if (favorite.serverId === null && !dm) return null;
        const active = current?.channelId === favorite.id;
        const state = unread?.find((s) => s.channelId === favorite.id);
        return (
          <Pressable
            key={favorite.id}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            onPress={() => onOpen({ serverId: favorite.serverId, channelId: favorite.id })}
            style={({ pressed }) => [styles.channel, active && styles.rowActive, pressed && !active && { backgroundColor: colors.hover }]}
          >
            <Icon name={favorite.serverId === null ? 'at' : channelTypeIcons[favorite.type as Channel['type']]} size={18} color={active ? colors.accent : colors.faint} />
            <Text numberOfLines={1} style={[styles.rowName, (isUnread(state) || active) && styles.rowNameStrong]}>
              {dm ? dmName(dm, me.id) : favorite.name}
            </Text>
            {serverId === undefined && favorite.serverName && (
              <Text numberOfLines={1} style={styles.favoriteServer}>
                {favorite.serverName}
              </Text>
            )}
            {!!state?.mentionCount && <MentionBadge count={state.mentionCount} />}
          </Pressable>
        );
      })}
    </View>
  );
}

// Threads the user joined, under their channel.
function JoinedThreads({ serverId, channelId, current, onOpen }: { serverId: string; channelId: string; current: Location | null; onOpen: (location: Location) => void }) {
  const colors = useColors();
  const styles = useStyles();
  const threads = useJoinedThreads().data?.filter((thread) => thread.parentId === channelId) ?? [];
  const unread = useUnread().data;
  return threads.map((thread) => {
    const active = current?.channelId === thread.id;
    const state = unread?.find((s) => s.channelId === thread.id);
    return (
      <Pressable
        key={thread.id}
        accessibilityRole="button"
        accessibilityState={{ selected: active }}
        onPress={() => onOpen({ serverId, channelId: thread.id, parentId: channelId })}
        style={({ pressed }) => [styles.channel, styles.joinedThread, active && styles.rowActive, pressed && !active && { backgroundColor: colors.hover }]}
      >
        <Icon name="thread" size={14} color={active ? colors.accent : colors.faint} />
        <Text numberOfLines={1} style={[styles.rowName, (isUnread(state) || active) && styles.rowNameStrong]}>
          {thread.name}
        </Text>
        {!!state?.mentionCount && <MentionBadge count={state.mentionCount} />}
      </Pressable>
    );
  });
}

// A live stage shows its topic under the channel, like a voice channel shows who is inside.
function StageTopic({ topic }: { topic: string | undefined }) {
  const styles = useStyles();
  const { t } = useTranslation();
  if (topic === undefined) return null;
  return (
    <Text numberOfLines={1} style={styles.stageTopic}>
      {t('channelKinds.stage.live')}
      {topic && <Text style={styles.stageTopicText}> · {topic}</Text>}
    </Text>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  dmNameRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  favoritesTitle: { paddingHorizontal: space.sm, paddingTop: space.xs, paddingBottom: space.xs },
  favoriteServer: { flexShrink: 1, maxWidth: '40%', color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular },
  joinedThread: { marginLeft: space.lg },
  eventsRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 40, marginHorizontal: space.sm, marginTop: space.sm, paddingHorizontal: space.sm, borderRadius: radius.lg },
  stageTopic: { color: colors.accent, fontSize: font.xs, fontFamily: fonts.semibold, paddingLeft: 34, paddingRight: space.sm, paddingBottom: space.xs },
  stageTopicText: { color: colors.muted, fontFamily: fonts.regular },
  root: { flex: 1, backgroundColor: colors.sunken },
  columns: { flex: 1, flexDirection: 'row' },
  rail: { width: 72, flexGrow: 0 },
  railContent: { alignItems: 'center', paddingTop: space.sm, gap: space.sm },
  railItem: { width: 72, alignItems: 'center' },
  railIcon: { borderRadius: squircle(48), overflow: 'hidden' },
  railBone: { width: 48, height: 48, borderRadius: squircle(48), backgroundColor: colors.raised, opacity: 0.6 },
  pillTrack: { position: 'absolute', left: 0, top: 0, bottom: 0, justifyContent: 'center' },
  pill: { width: 4, borderTopRightRadius: 4, borderBottomRightRadius: 4, backgroundColor: colors.text },
  railBadge: { position: 'absolute', right: 6, bottom: -3, borderWidth: 3, borderColor: colors.sunken, height: 22, borderRadius: 11 },
  unreadsBadge: { position: 'absolute', top: 2, right: 0 },
  previewPeople: { maxHeight: 280, marginHorizontal: space.lg, borderRadius: radius.card, backgroundColor: colors.base, paddingVertical: space.xs },
  previewEmpty: { alignItems: 'center', paddingVertical: space.lg },
  previewEmptyIcon: { width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.base },
  previewActions: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingTop: space.lg, paddingBottom: space.sm },
  folder: { width: 64, alignItems: 'center', gap: space.sm, borderRadius: 18, paddingBottom: 0 },
  folderIcon: { width: 48, height: 48, borderRadius: squircle(48), alignItems: 'center', justifyContent: 'center' },
  folderGrid: { flexDirection: 'row', flexWrap: 'wrap', alignContent: 'center', gap: 3, padding: 4 },
  addServer: { width: 48, height: 48, borderRadius: 24, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
  railDivider: { width: 32, height: 2, borderRadius: 1, backgroundColor: colors.border, marginVertical: 2 },
  homeIcon: { width: 48, height: 48, borderRadius: squircle(48), backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' },
  homeIconActive: { backgroundColor: colors.accent },
  homeMark: { width: 27, height: 24 },
  panel: { flex: 1, backgroundColor: colors.surface, borderTopLeftRadius: radius.card, overflow: 'hidden' },
  panelHeader: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: space.lg,
    paddingRight: space.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  panelTitle: { flexShrink: 1, color: colors.text, fontSize: font.lg, fontFamily: fonts.bold },
  panelTitleButton: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.xs, minHeight: 44 },
  homeHeader: { paddingHorizontal: space.lg, paddingTop: space.lg, paddingBottom: space.md, gap: space.md },
  homeHeaderWide: { paddingTop: space.md },
  titleBar: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  homeTitle: { flexShrink: 1, color: colors.text, fontSize: 22, fontFamily: fonts.bold },
  homeActions: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  squareButton: { width: 38, height: 38, borderRadius: 19, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' },
  squareDot: { position: 'absolute', top: 7, right: 7, width: 8, height: 8, borderRadius: 4, backgroundColor: colors.accent },
  accentButton: { backgroundColor: colors.accent },
  wideButton: {
    flexGrow: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    height: 38,
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    backgroundColor: colors.raised,
  },
  wideButtonText: { flexShrink: 1, color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold },
  serverBanner: { width: '100%', height: 112, backgroundColor: colors.raised },
  pinnedHeader: { backgroundColor: colors.surface },
  serverHeader: { paddingHorizontal: space.lg, paddingTop: space.md, paddingBottom: space.md, gap: 2, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  serverTitleRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs, alignSelf: 'flex-start', maxWidth: '100%', minHeight: 32 },
  serverMeta: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, marginBottom: space.md },
  activeNow: { marginBottom: space.md },
  activeTitle: { paddingHorizontal: space.sm, paddingBottom: space.sm },
  activeCards: { gap: space.sm, paddingHorizontal: space.xs },
  activeCard: { flexDirection: 'row', alignItems: 'center', gap: space.md, width: 220, padding: space.md, borderRadius: radius.card, backgroundColor: colors.raised, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  activeText: { flex: 1, minWidth: 0, gap: 2 },
  activeName: { color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
  activeWhere: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  activeWhereText: { flexShrink: 1, color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular },
  dmList: { paddingHorizontal: space.sm, paddingBottom: space.sm },
  list: { paddingHorizontal: space.sm, paddingVertical: space.sm },
  group: { marginBottom: space.sm },
  categoryRow: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: space.xs, paddingTop: space.lg, paddingBottom: space.xs, minHeight: 40 },
  category: { flex: 1, color: colors.faint, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5 },
  statusDot: { width: 20, height: 20, alignItems: 'center', justifyContent: 'center' },
  statusInner: { width: 12, height: 12, borderRadius: 6 },
  channel: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 42, paddingHorizontal: space.sm, borderRadius: radius.lg },
  channelUnread: { position: 'absolute', left: -space.sm, width: 4, height: 8, borderTopRightRadius: 4, borderBottomRightRadius: 4, backgroundColor: colors.text },
  rowActive: { backgroundColor: colors.accentSoft },
  rowName: { flex: 1, color: colors.faint, fontSize: font.lg, fontFamily: fonts.medium },
  rowNameStrong: { color: colors.text, fontFamily: fonts.bold },
  dmRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 64, paddingHorizontal: space.sm, borderRadius: radius.lg },
  dmUnread: { position: 'absolute', left: -space.sm, width: 4, height: 8, borderTopRightRadius: 4, borderBottomRightRadius: 4, backgroundColor: colors.text },
  dmText: { flex: 1, minWidth: 0, gap: 2 },
  dmName: { flexShrink: 1, color: colors.muted, fontSize: font.lg, fontFamily: fonts.medium },
  dmNameUnread: { color: colors.text, fontFamily: fonts.bold },
  dmAge: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, fontVariant: ['tabular-nums'] },
  dmPreview: { flex: 1, color: colors.faint, fontSize: font.sm, fontFamily: fonts.regular },
  userBar: { paddingHorizontal: space.sm, paddingTop: space.sm },
  userCard: { overflow: 'hidden', borderRadius: radius.card, backgroundColor: colors.raised, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  userRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingRight: space.xs },
  userCardMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.sm },
  userName: { color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
  userStatus: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular },
  limit: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.semibold, fontVariant: ['tabular-nums'] },
}));

// A 1:1 DM row's second line: the friend's status message, else what they're playing or listening to.
