import type { Message, ServerDetail, JoinedThread, UnreadChannel, UnreadGroup } from '@sisoda/shared';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Pressable, RefreshControl, SectionList, StyleSheet, Text, View } from 'react-native';
import { Alert } from '../../dialog';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { errorText, queryClient, useCurrentUser } from '../../api';
import { ReadOnlyMessages, useConversationUsers } from '../../components/ChatPane';
import { ScreenHeader } from '../../components/ScreenHeader';
import { EmptyState, ErrorText, Icon, ListSkeleton, ServerIcon, type IconName } from '../../components/ui';
import { locationOf, openLocation } from '../../navigation';
import { joinedThreadsKey } from '../../organize';
import { serverKeys, useNotificationSettings, useServer } from '../../servers';
import { socket } from '../../socket';
import { font, fonts, makeStyles, radius, space, useColors } from '../../theme';
import { channelBadge, markChannelsRead, readUpTo, useUnread, useUnreads } from '../../unread';

const markAllConfirmAt = 10;

const lastShown = (channel: UnreadChannel) => channel.messages.at(-1)?.id ?? channel.lastMessageId;

const channelIcons: Record<UnreadChannel['channelType'], IconName> = {
  TEXT: 'hash',
  ANNOUNCEMENT: 'megaphone',
  THREAD: 'thread',
  DM: 'users',
  GROUP_DM: 'users',
};

// Whether a message arriving now would show up here after a refresh.
function listable(channelId: string, serverId: string | null) {
  if (serverId === null || queryClient.getQueryData<JoinedThread[]>(joinedThreadsKey)?.some((th) => th.id === channelId)) return true;
  const type = queryClient.getQueryData<ServerDetail>(serverKeys.detail(serverId))?.channels.find((c) => c.id === channelId)?.type;
  return type === 'TEXT' || type === 'ANNOUNCEMENT';
}

function go(channel: UnreadChannel) {
  openLocation(locationOf(channel));
  router.dismissTo('/');
}

function ChannelBlock({ channel, onMarkRead }: { channel: UnreadChannel; onMarkRead: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const location = locationOf(channel);
  const { users, nameOf } = useConversationUsers(location);
  const server = useServer(channel.serverId).data;
  const permissionsFrom = server?.channels.find((c) => c.id === (channel.threadParentId ?? channel.channelId));
  const remaining = channel.unreadCount - channel.messages.length;
  const open = () => go(channel);
  return (
    <View style={styles.block}>
      <View style={styles.blockHead}>
        <Pressable accessibilityRole="link" onPress={open} style={styles.blockTitle}>
          <Icon name={channelIcons[channel.channelType]} size={16} color={colors.faint} />
          <Text numberOfLines={1} style={styles.blockName}>
            {channel.channelName}
          </Text>
        </Pressable>
        <Text style={styles.count}>{t('unreads.count', { count: channel.unreadCount })}</Text>
        {channel.mentionCount > 0 && <Text style={styles.mentions}>{t('unreads.mentions', { count: channel.mentionCount })}</Text>}
      </View>
      <ReadOnlyMessages messages={channel.messages} serverId={channel.serverId} channel={permissionsFrom} users={users} nameOf={nameOf} onOpen={open} />
      {remaining > 0 && <Text style={styles.more}>{t('unreads.more', { count: remaining })}</Text>}
      <View style={styles.actions}>
        <Pressable accessibilityRole="button" onPress={onMarkRead} style={({ pressed }) => [styles.action, pressed && { backgroundColor: colors.hover }]}>
          <Icon name="check" size={16} color={colors.text} />
          <Text style={styles.actionText}>{t('unreads.markRead')}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={open} style={({ pressed }) => [styles.action, pressed && { backgroundColor: colors.hover }]}>
          <Icon name="arrowRight" size={16} color={colors.text} />
          <Text style={styles.actionText}>{t('unreads.goToChannel')}</Text>
        </Pressable>
      </View>
    </View>
  );
}

function GroupHeader({ group }: { group: UnreadGroup }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const name = group.serverName ?? t('unreads.directMessages');
  return (
    <View style={styles.groupHead}>
      {group.serverId ? <ServerIcon server={{ name, iconUrl: group.serverIconUrl }} size={24} /> : <Icon name="users" size={18} color={colors.muted} />}
      <Text accessibilityRole="header" numberOfLines={1} style={styles.groupName}>
        {name}
      </Text>
    </View>
  );
}

// Every unread channel across servers and DMs, a block per channel, grouped by server.
export default function Unreads() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const me = useCurrentUser();
  const query = useUnreads();
  const states = useUnread().data;
  const settings = useNotificationSettings().data;
  const [pending, setPending] = useState(false);
  // Channels a message arrived in since the list loaded, with their server (null for DMs).
  const [arrivals, setArrivals] = useState<Map<string, string | null>>(new Map());

  const groups = (query.data?.pages.flatMap((p) => p.groups) ?? [])
    .map((group) => ({ ...group, channels: group.channels.filter((c) => !readUpTo(states, c.channelId, lastShown(c))) }))
    .filter((group) => group.channels.length > 0);
  const listed = new Set(groups.flatMap((g) => g.channels.map((c) => c.channelId)));
  const all = (query.data?.pages[0]?.all ?? []).filter((c) => !readUpTo(states, c.channelId, c.lastMessageId));

  useEffect(() => {
    const onCreated = ({ serverId, message }: { serverId: string | null; message: Message }) => {
      if (message.author?.id === me.id) return;
      setArrivals((current) => (current.has(message.channelId) ? current : new Map(current).set(message.channelId, serverId)));
    };
    socket.on('message:created', onCreated);
    return () => {
      socket.off('message:created', onCreated);
    };
  }, [me.id]);
  const fresh = [...arrivals].some(([channelId, serverId]) => {
    const state = states?.find((s) => s.channelId === channelId);
    const badge = channelBadge(state, settings);
    return (badge.unread || badge.mentions > 0) && (listed.has(channelId) || listable(channelId, serverId));
  });

  const refresh = () => {
    setArrivals(new Map());
    void query.refetch();
  };

  const markBlock = (channel: UnreadChannel) =>
    markChannelsRead([{ channelId: channel.channelId, messageId: lastShown(channel) }]).then(
      // The rest of a long backlog comes in as the next block.
      () => {
        if (channel.unreadCount > channel.messages.length) void query.refetch();
      },
      (err: unknown) => Alert.alert(t('unreads.markRead'), errorText(err)),
    );

  const markAll = async () => {
    setPending(true);
    try {
      await markChannelsRead(all.map((c) => ({ channelId: c.channelId, messageId: c.lastMessageId })));
      setArrivals(new Map());
      void query.refetch();
    } catch (err) {
      Alert.alert(t('unreads.markAll'), errorText(err));
    } finally {
      setPending(false);
    }
  };
  const askMarkAll = () => {
    if (all.length < markAllConfirmAt) return void markAll();
    Alert.alert(t('unreads.markAllTitle'), t('unreads.markAllMessage', { count: all.length }), [
      { text: t('actions.cancel'), style: 'cancel' },
      { text: t('unreads.markAll'), onPress: () => void markAll() },
    ]);
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <ScreenHeader
        title={t('unreads.title')}
        actions={
          all.length > 0 && (
            <Pressable accessibilityRole="button" disabled={pending} onPress={askMarkAll} hitSlop={6} style={[styles.markAll, pending && { opacity: 0.6 }]}>
              <Text style={styles.markAllText}>{t('unreads.markAll')}</Text>
            </Pressable>
          )
        }
      />
      {fresh && (
        <View accessibilityRole="alert" style={styles.fresh}>
          <Text style={styles.freshText}>{t('unreads.newMessages')}</Text>
          <Pressable accessibilityRole="button" onPress={refresh} hitSlop={6}>
            <Text style={styles.markAllText}>{t('unreads.refresh')}</Text>
          </Pressable>
        </View>
      )}
      {query.isPending ? (
        <ListSkeleton avatar rows={5} />
      ) : query.isError ? (
        <ErrorText>{errorText(query.error)}</ErrorText>
      ) : (
        <SectionList
          showsVerticalScrollIndicator={false}
          sections={groups.map((group) => ({ group, data: group.channels }))}
          keyExtractor={(channel) => channel.channelId}
          stickySectionHeadersEnabled
          refreshControl={<RefreshControl refreshing={query.isRefetching} onRefresh={refresh} tintColor={colors.accent} colors={[colors.accent]} />}
          onEndReached={() => {
            if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
          }}
          contentContainerStyle={{ paddingBottom: insets.bottom + space.lg, flexGrow: 1 }}
          renderSectionHeader={({ section }) => <GroupHeader group={section.group} />}
          renderItem={({ item }) => <ChannelBlock channel={item} onMarkRead={() => void markBlock(item)} />}
          ListEmptyComponent={query.hasNextPage ? undefined : <EmptyState title={t('unreads.emptyTitle')} text={t('unreads.empty')} />}
          ListFooterComponent={query.isFetchingNextPage ? <ActivityIndicator color={colors.muted} style={{ padding: space.lg }} /> : undefined}
        />
      )}
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.base },
  markAll: { paddingVertical: space.xs, paddingHorizontal: space.sm, borderRadius: radius.md },
  markAllText: { color: colors.accent, fontSize: font.sm, fontFamily: fonts.semibold },
  fresh: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    backgroundColor: colors.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  freshText: { flex: 1, color: colors.text, fontSize: font.sm, fontFamily: fonts.medium },
  groupHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    backgroundColor: colors.base,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  groupName: { flex: 1, color: colors.text, fontSize: font.sm, fontFamily: fonts.bold },
  block: { paddingVertical: space.sm, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  blockHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.md, paddingBottom: space.xs },
  blockTitle: { flexDirection: 'row', alignItems: 'center', gap: space.xs, flexShrink: 1, minHeight: 32 },
  blockName: { flexShrink: 1, color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
  count: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.medium },
  mentions: {
    color: colors.accentFg,
    backgroundColor: colors.accent,
    fontSize: 11,
    fontFamily: fonts.bold,
    borderRadius: radius.sm,
    paddingHorizontal: 6,
    overflow: 'hidden',
  },
  more: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, paddingHorizontal: space.md, paddingTop: space.xs },
  actions: { flexDirection: 'row', gap: space.sm, paddingHorizontal: space.md, paddingTop: space.sm },
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    minHeight: 36,
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    backgroundColor: colors.raised,
  },
  actionText: { color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold },
}));
