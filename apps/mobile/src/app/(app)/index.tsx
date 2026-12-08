import AsyncStorage from '@react-native-async-storage/async-storage';
import { isForumType, Permission, type ServerDetail } from '@sisoda/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BackHandler, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Drawer } from 'react-native-drawer-layout';
import type { LegacyPanGesture, PanGesture } from 'react-native-gesture-handler';
import { router, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, errorText, queryClient, useCurrentUser } from '../../api';
import { Markdown } from '../../components/Markdown';
import { CannotMessage, canWriteDm } from '../../components/CannotMessage';
import { ChatPane, useConversationUsers } from '../../components/ChatPane';
import { BoardView } from '../../components/Board';
import { ForumPostActions, ForumView } from '../../components/Forum';
import { DmMembers, ServerMembers } from '../../components/MemberPanel';
import { Navigator, navigatorState, openVoiceChannel, usePermanentNavigatorWidth } from '../../components/Navigator';
import { ChannelMenu, DmMenu, ThreadMenu } from '../../components/ServerMenu';
import { openLocation, useLocationOpener, type Location } from '../../navigation';
import { canManageBoard } from '../../boards';
import { useThreads } from '../../community';
import { managesThreads } from '../../forums';
import { VoiceBar } from '../../components/Voice';
import { Avatar, Button, EmptyState, ErrorText, Icon, IconButton, Layer, MessageSkeleton, ServerIcon, withHaptics } from '../../components/ui';
import { canAny, channelTypeIcons, firstTextChannel, serverKeys, useServer, useServers } from '../../servers';
import { openUserMenu } from '../../sheets';
import { dmName, otherRecipients, useDms, useRelationships } from '../../social';
import { activeCustomStatus } from '../../profile';
import { useConnected } from '../../socket';
import { font, fonts, makeStyles, space, useColors } from '../../theme';
import { AgeGate, OnboardingGate, RaidBanner, VerificationLine } from '../../serverAdmin';
import { startCall } from '../../voice/calls';
import { getVoice, isIn, useCallState, useVoiceSelect } from '../../voice/connection';

const locationKey = 'sisoda-location';
const lastByScopeKey = 'sisoda-last-by-scope';
// Usable width from which the member list also stays open beside the chat.
const membersBesideWidth = 860;
const membersWidth = 240;

// A closed panel reacts to one swipe direction only, so the list and the members can both listen everywhere.
// The drawer types its pan as a v3 gesture but builds it with the legacy builder.
const far = Number.MAX_SAFE_INTEGER;
const oneWay = (direction: 'right' | 'left') => (pan: PanGesture) => {
  const legacy = pan as unknown as LegacyPanGesture;
  return (
    direction === 'right' ? legacy.activeOffsetX([-far, 12]).failOffsetX([-12, far]) : legacy.activeOffsetX([-12, far]).failOffsetX([-far, 12])
  ) as unknown as PanGesture;
};

export default function Main() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const width = window.width - insets.left - insets.right;
  // Set on wide screens, where the signed-in layout draws the navigator left of this screen.
  const navigatorWidth = usePermanentNavigatorWidth();
  const wide = navigatorWidth !== null;
  const contentWidth = wide ? window.width - navigatorWidth - insets.left : window.width;
  // A swipe anywhere on the chat works, like Discord, and starts clear of Android's edge back gesture.
  const swipeWidth = Math.round(width);
  const [location, setLocation] = useState<Location | null>(null);
  const [scope, setScope] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(true);
  const [membersOpen, setMembersOpen] = useState(false);
  // The member list beside a wide chat is open unless hidden from the header.
  const [membersHidden, setMembersHidden] = useState(false);
  const connected = useConnected();
  // A board pages its columns sideways, so swipes there don't open the side panels.
  const openServer = useServer(location?.serverId ?? null).data;
  const onBoard = !location?.parentId && openServer?.channels.find((c) => c.id === location?.channelId)?.type === 'BOARD';

  // The last conversation of each server ('' for direct messages), so a swipe after switching opens that one.
  // Kept across launches, like the server's last channel on the web.
  const lastByScope = useRef(new Map<string, Location>());
  // Set once anything opens a conversation, so the slower restore below can't replace it.
  const opened = useRef(false);
  // Reopens the conversation from the last session, unless a notification tap already opened one.
  useEffect(() => {
    AsyncStorage.getItem(lastByScopeKey).then(
      (saved) => {
        if (!saved) return;
        for (const [scopeKey, last] of Object.entries(JSON.parse(saved) as Record<string, Location>)) {
          if (!lastByScope.current.has(scopeKey)) lastByScope.current.set(scopeKey, last);
        }
      },
      (err: unknown) => console.error('Reading the last conversations failed', err),
    );
    AsyncStorage.getItem(locationKey).then(
      (saved) => {
        if (!saved || opened.current) return;
        const restored = JSON.parse(saved) as Location;
        lastByScope.current.set(restored.serverId ?? '', restored);
        setLocation(restored);
        setScope(restored.serverId);
        setMenuOpen(false);
      },
      (err: unknown) => console.error('Reading the last conversation failed', err),
    );
  }, []);

  // A server or DM that went away (left, deleted, closed) closes its conversation.
  const servers = useServers().data;
  const dms = useDms().data;
  const gone =
    location !== null &&
    (location.serverId === null
      ? dms !== undefined && !dms.some((d) => d.id === location.channelId)
      : servers !== undefined && !servers.some((s) => s.id === location.serverId));
  const hasMembers =
    location !== null && (location.serverId !== null || dms?.find((d) => d.id === location.channelId)?.type === 'GROUP_DM');
  const membersFit = width >= membersBesideWidth && hasMembers;
  const membersBeside = membersFit && !membersHidden;
  useEffect(() => {
    if (!gone) return;
    setLocation(null);
    setScope(null);
    setMenuOpen(true);
    AsyncStorage.removeItem(locationKey).catch((err: unknown) => console.error('Forgetting the last conversation failed', err));
  }, [gone]);

  const scopeServer = useServer(scope).data;
  // Another server or Direct Messages picked in the list: its conversation shows behind the list right away,
  // so swiping the list shut doesn't slide the old one in first.
  const scopeFirst = scope === null ? dms?.[0] : scopeServer && firstTextChannel(scopeServer);
  const shown =
    scope === (location?.serverId ?? null)
      ? location
      : (lastByScope.current.get(scope ?? '') ?? (scopeFirst ? { serverId: scope, channelId: scopeFirst.id } : null));
  const open = useCallback((next: Location) => {
    opened.current = true;
    lastByScope.current.set(next.serverId ?? '', next);
    setLocation(next);
    setScope(next.serverId);
    setMenuOpen(false);
    setMembersOpen(false);
    AsyncStorage.multiSet([
      [locationKey, JSON.stringify(next)],
      [lastByScopeKey, JSON.stringify(Object.fromEntries(lastByScope.current))],
    ]).catch((err: unknown) => console.error('Saving the conversation failed', err));
  }, []);
  useLocationOpener(open);
  useEffect(() => navigatorState.set({ scope, onScope: setScope, current: location, onOpen: open }), [scope, location, open]);
  useEffect(() => () => navigatorState.set(null), []);

  // Back closes the member list, then shows the channel list, like Discord. A list swiped open over a
  // conversation goes back to it; a list that Back itself opened leaves the app on the next Back.
  const menuFromBack = useRef(false);
  // Back from the chat of the voice channel you are in returns to the call, where that chat opens from.
  const voiceChannelId = useVoiceSelect((v) => v.channelId);
  const inCallChat = !!location && location.channelId === voiceChannelId;
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        if (membersOpen) {
          setMembersOpen(false);
          return true;
        }
        if (!location || wide) return false;
        if (inCallChat && !menuOpen) {
          router.push('/voice');
          return true;
        }
        if (menuOpen) {
          if (menuFromBack.current) return false;
          setMenuOpen(false);
          return true;
        }
        menuFromBack.current = true;
        setMenuOpen(true);
        return true;
      });
      return () => sub.remove();
    }, [menuOpen, membersOpen, location, wide, inCallChat]),
  );
  useEffect(() => {
    if (!menuOpen) menuFromBack.current = false;
  }, [menuOpen]);

  return (
    <Drawer
      open={menuOpen}
      onOpen={() => setMenuOpen(true)}
      onClose={() => {
        if (scope === (location?.serverId ?? null)) return setMenuOpen(false);
        if (shown) return open(shown);
        // Nothing to open there yet: the drawer has already slid shut, so the old conversation must not stay behind it.
        setLocation(null);
        setMenuOpen(false);
      }}
      drawerType={wide ? 'permanent' : 'slide'}
      layout={{ width: contentWidth, height: window.height }}
      swipeEnabled={!membersOpen && !onBoard}
      swipeEdgeWidth={swipeWidth}
      configureGestureHandler={menuOpen ? undefined : oneWay('right')}
      drawerStyle={{ width: wide ? 0 : '100%', backgroundColor: colors.sunken }}
      renderDrawerContent={() => (wide ? null : <Navigator scope={scope} onScope={setScope} current={location} onOpen={open} wide={false} />)}
    >
      <Drawer
        open={membersOpen}
        onOpen={() => setMembersOpen(true)}
        onClose={() => setMembersOpen(false)}
        drawerPosition="right"
        drawerType={membersBeside ? 'permanent' : 'front'}
        layout={{ width: contentWidth, height: window.height }}
        swipeEnabled={location !== null && !onBoard}
        swipeEdgeWidth={swipeWidth}
        configureGestureHandler={membersOpen ? undefined : oneWay('left')}
        drawerStyle={{ width: membersBeside ? membersWidth + insets.right : wide ? 360 + insets.right : '100%', backgroundColor: colors.surface }}
        renderDrawerContent={() =>
          location ? <Members location={location} onClose={membersBeside ? undefined : () => setMembersOpen(false)} /> : null
        }
      >
        <Layer
          kind="base"
          style={[styles.screen, { paddingTop: insets.top, paddingLeft: wide ? 0 : insets.left, paddingRight: membersBeside ? 0 : insets.right }]}
        >
          {!shown && <VoiceBar />}
          {shown ? (
            <Conversation
              key={shown.channelId}
              location={shown}
              onMenu={wide ? undefined : inCallChat ? () => router.push('/voice') : () => setMenuOpen(true)}
              onMembers={membersFit ? () => setMembersHidden(!membersHidden) : () => setMembersOpen(true)}
              membersShown={membersFit ? membersBeside : undefined}
              connected={connected}
            />
          ) : (
            <>
              {!wide && (
                <View style={styles.header}>
                  <IconButton icon="menu" label={t('shell.openMenu')} onPress={() => setMenuOpen(true)} />
                </View>
              )}
              {servers?.length === 0 ? (
                <EmptyState title={t('shell.noServersTitle')} text={t('shell.noServers')} />
              ) : (
                <EmptyState
                  title={t('shell.pickChannelTitle')}
                  text={t('shell.pickChannel')}
                  action={wide ? undefined : <Button title={t('shell.openMenu')} variant="secondary" onPress={() => setMenuOpen(true)} />}
                />
              )}
            </>
          )}
        </Layer>
      </Drawer>
    </Drawer>
  );
}


function Conversation({
  location,
  onMenu,
  onMembers,
  membersShown,
  connected,
}: {
  location: Location;
  // Missing while the channel list stays open beside the chat.
  onMenu: (() => void) | undefined;
  onMembers: () => void;
  // Set while the member list fits beside the chat, where the header button shows and hides it.
  membersShown: boolean | undefined;
  connected: boolean;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const server = useServer(location.serverId).data;
  const { users, nameOf, dm } = useConversationUsers(location);
  const parent = location.parentId ? server?.channels.find((c) => c.id === location.parentId) : undefined;
  const thread = useThreads(location.parentId ?? null).data?.find((th) => th.id === location.channelId);
  const [details, setDetails] = useState(false);
  // A thread takes its parent channel's permissions.
  const channel = parent ?? server?.channels.find((c) => c.id === location.channelId);

  const relationships = useRelationships().data;
  // A 1:1 DM without a friend on the other side (or with a deleted account) can neither write nor call.
  const canWrite = !dm || canWriteDm(dm, me.id, relationships);
  const call = (video: boolean) => {
    if (!dm) return;
    if (!isIn(getVoice(), dm.id)) startCall(dm, me.id, video);
    router.push('/voice');
  };

  let title = '';
  let subtitle: string | null = null;
  let pane = null;
  const other = dm?.type === 'DM' ? otherRecipients(dm, me.id)[0] : undefined;
  const friend = other && relationships?.find((r) => r.type === 'FRIEND' && r.user.id === other.id);
  const status = friend && (activeCustomStatus(friend.presence?.customStatus)?.text ?? t(`presence.${friend.presence?.presence ?? 'OFFLINE'}`));
  if (location.serverId === null && dm) {
    title = dmName(dm, me.id);
    const group = dm.type === 'GROUP_DM';
    subtitle = group ? t('dm.memberCount', { count: dm.recipients.length }) : (status ?? null);
    pane = (
      <ChatPane
        channelId={dm.id}
        title={title}
        placeholder={group ? t('dm.placeholderGroup', { name: title }) : t('dm.placeholder', { name: title })}
        startText={group ? t('dm.startGroup', { name: title }) : t('dm.start', { name: title })}
        canSend={canWrite}
        readOnly={<CannotMessage user={other} />}
        canAttach
        canReact
        serverId={null}
        canPin
        canThread={false}
        users={users}
        nameOf={nameOf}
      />
    );
  } else if (channel && server && server.rulesText && !server.rulesAccepted) {
    title = channel.name;
    pane = <RulesGate serverId={server.id} name={server.name} rules={server.rulesText} />;
  } else if (channel && server?.onboarding.pending) {
    title = channel.name;
    pane = <OnboardingGate server={server} />;
  } else if (channel?.nsfw && !me.ageConfirmed) {
    title = channel.name;
    pane = <AgeGate serverId={location.serverId!} channelId={channel.id} onBack={onMenu} />;
  } else if (channel && (!location.parentId || thread)) {
    title = thread ? thread.name : channel.name;
    subtitle = thread ? `#${channel.name}` : channel.topic;
    pane =
      channel.type === 'BOARD' && !thread ? (
        <BoardView serverId={location.serverId!} channel={channel} />
      ) : isForumType(channel.type) && !thread ? (
        <ForumView serverId={location.serverId!} channel={channel} />
      ) : (
        <ChatPane
          channelId={location.channelId}
          title={thread ? thread.name : `#${channel.name}`}
          placeholder={t('chat.placeholder', { name: thread ? thread.name : channel.name })}
          startText={thread ? t('threads.start', { name: thread.name }) : (channel.topic ?? t('chat.channelStart', { name: channel.name }))}
          serverId={location.serverId}
          parentId={location.parentId}
          canPin={canAny(channel.permissions, Permission.MANAGE_MESSAGES | Permission.ADMINISTRATOR)}
          canThread={!thread && canAny(channel.permissions, Permission.CREATE_THREADS | Permission.ADMINISTRATOR)}
          canSend={
            canAny(channel.permissions, Permission.SEND_MESSAGES) &&
            !(thread?.locked && !managesThreads(channel.permissions)) &&
            !server?.verificationGate
          }
          readOnly={server?.verificationGate ? <VerificationLine server={server} /> : undefined}
          canAttach={canAny(channel.permissions, Permission.ATTACH_FILES)}
          canReact={canAny(channel.permissions, Permission.ADD_REACTIONS)}
          users={users}
          nameOf={nameOf}
        />
      );
  }
  const forumList = isForumType(channel?.type) && !thread;

  return (
    <>
      <View style={[styles.header, !onMenu && !(thread && location.parentId) && { paddingLeft: space.lg }]}>
        {thread && location.parentId ? (
          <IconButton
            icon="chevronLeft"
            label={t('threads.back')}
            onPress={() => openLocation({ serverId: location.serverId, channelId: location.parentId! })}
          />
        ) : (
          onMenu && <IconButton icon="arrowLeft" label={t('shell.openMenu')} color={colors.text} onPress={onMenu} />
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('details.open', { name: title })}
          disabled={!dm && !channel}
          onPress={() => setDetails(true)}
          onLongPress={other ? withHaptics(() => openUserMenu(other, null)) : undefined}
          style={({ pressed }) => [styles.person, pressed && { opacity: 0.7 }]}
        >
          {other ? (
            <Avatar user={other} size={32} presence={friend ? (friend.presence?.presence ?? 'OFFLINE') : undefined} ring={colors.base} />
          ) : dm ? (
            <ServerIcon server={{ name: title, iconUrl: dm.iconUrl }} size={32} />
          ) : (
            <Icon name={thread ? 'thread' : channel ? channelTypeIcons[channel.type] : 'users'} size={20} color={colors.faint} />
          )}
          <View style={styles.titleBlock}>
            <View style={styles.personName}>
              <Text numberOfLines={1} accessibilityRole="header" style={[styles.title, { flexShrink: 1 }]}>
                {title}
              </Text>
              {(dm || channel) && <Icon name="chevronRight" size={16} color={colors.muted} />}
            </View>
            {!connected ? (
              <Text style={styles.connecting}>{t('shell.connecting')}</Text>
            ) : subtitle ? (
              <Text numberOfLines={1} style={styles.subtitle}>
                {subtitle}
              </Text>
            ) : null}
          </View>
        </Pressable>
        {dm && canWrite && (
          <>
            <IconButton icon="phone" label={t('voice.startVoiceCall')} onPress={() => call(false)} />
            <IconButton icon="video" label={t('voice.startVideoCall')} onPress={() => call(true)} />
          </>
        )}
        {isForumType(channel?.type) && thread && location.serverId && (
          <ForumPostActions serverId={location.serverId} forum={channel} postId={thread.id} />
        )}
        {channel?.type === 'BOARD' && location.serverId && (thread || canManageBoard(channel)) && (
          <IconButton
            icon={thread ? 'list' : 'layers'}
            label={thread ? t('boards.card.open') : t('boards.columns.edit')}
            onPress={() =>
              router.push(
                thread
                  ? { pathname: '/board-card', params: { serverId: location.serverId!, channelId: channel.id, threadId: thread.id } }
                  : { pathname: '/board-columns', params: { serverId: location.serverId!, channelId: channel.id } },
              )
            }
          />
        )}
        {forumList && canAny(channel.permissions, Permission.MANAGE_CHANNELS | Permission.ADMINISTRATOR) && (
          <IconButton
            icon="gear"
            label={t('channelKinds.forum.settings.title')}
            onPress={() => router.push({ pathname: '/forum-settings', params: { serverId: location.serverId!, channelId: channel.id } })}
          />
        )}
        <IconButton
          icon="search"
          label={t('search.title')}
          onPress={() =>
            router.push({
              pathname: '/search',
              params: location.serverId ? { serverId: location.serverId, channelId: channel?.id ?? '' } : { dmId: location.channelId },
            })
          }
        />
        {(!dm || membersShown !== undefined) && (
          <IconButton icon="users" label={t('members.toggle')} color={membersShown ? colors.text : undefined} onPress={onMembers} />
        )}
      </View>
      <VoiceBar />
      {server && <RaidBanner server={server} />}
      {dm && canWrite && <OngoingCall channelId={dm.id} onJoin={() => call(false)} />}
      {thread && location.serverId && (
        <ThreadMenu thread={thread} serverId={location.serverId} visible={details} onClose={() => setDetails(false)} />
      )}
      {!thread && channel && server && (
        <ChannelMenu
          server={server}
          channel={details ? channel : null}
          details
          onJoin={(voiceChannel) => openVoiceChannel(server.id, voiceChannel)}
          onClose={() => setDetails(false)}
        />
      )}
      {dm && <DmMenu dm={details ? dm : null} details={{ onMembers }} onClose={() => setDetails(false)} />}
      {/* A loaded server without the channel means it was deleted or hidden from this user. */}
      {pane ?? (server ? <EmptyState title={t('shell.pickChannelTitle')} text={t('shell.channelGone')} /> : <MessageSkeleton />)}
    </>
  );
}

// New members accept the server's rules before they can take part, like the web's welcome screen.
function RulesGate({ serverId, name, rules }: { serverId: string; name: string; rules: string }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const accept = async () => {
    setBusy(true);
    setError(null);
    try {
      await api<void>(`/api/servers/${serverId}/accept-rules`, { method: 'POST' });
      queryClient.setQueryData<ServerDetail>(serverKeys.detail(serverId), (detail) => detail && { ...detail, rulesAccepted: true });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.rules}>
      <Text style={styles.rulesKicker}>{t('rules.welcome', { name })}</Text>
      <Text style={styles.rulesTitle}>{t('rules.title')}</Text>
      <View style={styles.rulesCard}>
        <Markdown content={rules} users={new Map()} />
      </View>
      {error && <ErrorText>{error}</ErrorText>}
      <Button title={t('rules.accept')} busy={busy} onPress={() => void accept()} />
    </ScrollView>
  );
}

// Someone is in this DM's call and we are not: offer to join.
function OngoingCall({ channelId, onJoin }: { channelId: string; onJoin: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const inside = useVoiceSelect((v) => isIn(v, channelId));
  const others = (useCallState(channelId).data?.participants ?? []).filter((p) => p.user.id !== me.id);
  if (others.length === 0 || inside) return null;
  return (
    <View style={styles.ongoing}>
      <Icon name="phone" size={18} color={colors.success} />
      <Text numberOfLines={1} style={styles.ongoingText}>
        {t('voice.ongoing', { count: others.length })}
      </Text>
      <Button title={t('voice.joinCall')} onPress={onJoin} />
    </View>
  );
}

function Members({ location, onClose }: { location: Location; onClose: (() => void) | undefined }) {
  const { users, nameOf, dm } = useConversationUsers(location);
  if (location.serverId) return <ServerMembers serverId={location.serverId} onClose={onClose} />;
  return <DmMembers users={[...users.values()]} nameOf={nameOf} dm={dm} onClose={onClose} />;
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.base },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    paddingHorizontal: space.xs,
    minHeight: 56,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  titleBlock: { flex: 1, minWidth: 0 },
  person: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 44 },
  personName: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  title: { color: colors.text, fontSize: font.lg, fontFamily: fonts.bold },
  subtitle: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular },
  connecting: { color: colors.warning, fontSize: font.xs, fontFamily: fonts.medium },
  ongoing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingLeft: space.lg,
    paddingRight: space.sm,
    paddingVertical: space.xs,
    backgroundColor: colors.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  rules: { padding: space.lg, gap: space.md },
  rulesKicker: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.medium },
  rulesTitle: { color: colors.text, fontSize: font.xl, fontFamily: fonts.bold },
  rulesCard: { backgroundColor: colors.surface, borderRadius: 12, padding: space.lg },
  ongoingText: { flex: 1, color: colors.text, fontSize: font.sm, fontFamily: fonts.medium },
}));
