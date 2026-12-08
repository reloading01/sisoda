import {
  BULK_DELETE_MAX,
  SPOILER_PREFIX,
  commandLeaves,
  commandPath,
  displayNameOf,
  MESSAGE_MAX_LENGTH,
  nicknameSchema,
  Permission,
  type Attachment,
  type AttachmentResponse,
  type Channel,
  type CommandLeaf,
  type Message,
  type MessageResponse,
  type PublicUser,
  type ReactionUsersResponse,
  type InteractionResponse,
  type ServerCommandsResponse,
  type ServerSticker,
} from '@sisoda/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import * as DocumentPicker from 'expo-document-picker';
import { router } from 'expo-router';
import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import * as Speech from 'expo-speech';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Image as CachedImage } from 'expo-image';
import { ActivityIndicator, AppState, FlatList, Image, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View, type ListRenderItem, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { Alert, toast } from '../dialog';
import { KeyboardAvoidingView, KeyboardController } from 'react-native-keyboard-controller';
import Animated, { FadeInDown, FadeOutDown, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withSequence, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, errorText, fileForm, queryClient, upload, useCurrentUser } from '../api';
import { useAppearance } from '../appearance';
import {
  decodeEmoji,
  decodeMentions,
  deliver,
  encodeEmoji,
  encodeMentions,
  isStored,
  memberColors,
  memberLooks,
  newestFirst,
  patchMessage,
  plainSnippet,
  removeMessage,
  showInteractionNotice,
  uploadImage,
  upsertMessage,
  useMessages,
  useTypingUsers,
  type ChatMessage,
} from '../chat';
import { absoluteUrl } from '../config';
import { formatDateTime, formatDay, formatTime, sameDay } from '../format';
import i18next, { issueMessage, upper } from '../i18n';
import { createThread, publishMessage, setPinned, setSaved, useEmojis, useGifsEnabled, useSavedIds, useSendGif } from '../community';
import { openLocation, takeJumpTarget, webLink, type Location } from '../navigation';
import { canAny, displayName, serverKeys, useMembers, useServer } from '../servers';
import { useDms, useRelationships } from '../social';
import { openProfile, openUserMenu } from '../sheets';
import { font, fonts, makeStyles, motion, radius, space, useColors } from '../theme';
import { isHeldUnread, isUnread, markRead, markUnread, releaseUnread, useUnread } from '../unread';
import {
  AltTextSheet,
  AppCommandItems,
  builtinCommands,
  CommandSheet,
  EmojiPicker,
  GifPicker,
  localizeCommands,
  quickReactions,
  rememberEmoji,
  RecentPhotos,
  TimestampSheet,
  useAppCommands,
  VoiceRecorder,
  type BuiltinCommand,
  type Recording,
  type ServerCommand,
} from './ComposerExtras';
import { saveImage } from './Markdown';
import { Composer, drafts, type ComposerHandle } from './Composer';
import { ImageViewer, viewableImages } from './ImageViewer';
import { customEmoji, MessageRow } from './Message';
import { openInviteSheet } from './InviteSheet';
import { StickerPicker } from './Stickers';
import { AddToWikiSheet } from './Wiki';
import { useCanAddToWiki } from '../wiki';
import { DateTimeSheet } from './DateTimeSheet';
import { SuggestQuestionSheet } from './Rituals';
import { createReminder, presetTime, reminderPresets, scheduleMessage, useExpressions, useScheduledMessages } from '../organize';
import {
  Avatar,
  Button,
  Centered,
  copyText,
  ErrorText,
  Icon,
  IconButton,
  longPressFeedback,
  MessageSkeleton,
  openWeb,
  PressableScale,
  shareText,
  Sheet,
  SheetGroup,
  SheetHeader,
  SheetItem,
  SheetScroll,
  TextLink,
  useReduceMotion,
  whenModalsClosed,
  launchImageLibrary,
} from './ui';

// Messages from one author within this window share a header.
const groupWindowMs = 7 * 60 * 1000;
const imagesPerMessage = 10;
const highlightMs = 1500;
// How far back a jump pages through history before giving up, like the web.
const maxJumpPages = 40;
// Markdown source; the shrug's backslash and underscores are escaped so they show as typed.
const decorations: Partial<Record<BuiltinCommand['name'], string>> = {
  shrug: '¯\\\\\\_(ツ)\\_/¯',
  tableflip: '(╯°□°)╯︵ ┻━┻',
  unflip: '┬─┬ノ( º _ ºノ)',
};

// When this device last sent a message per channel, for the slow mode countdown.
const lastSentAt = new Map<string, number>();

type Upload = { key: string; uri: string; name: string; type: string; image: boolean; attachment?: Attachment; error?: string };
type Picked = { uri: string; name: string; type: string };
// A row's place in the conversation, worked out once per change of the list rather than per render.
type RowMeta = { head: boolean; newDay: boolean; divider: boolean };

interface ChatPaneProps {
  channelId: string;
  title: string;
  placeholder: string;
  startText: string;
  canSend: boolean;
  canAttach: boolean;
  canReact: boolean;
  // Server channels and threads; null in DMs.
  serverId: string | null;
  // Set when the channel is a thread of this text channel.
  parentId?: string | undefined;
  canPin: boolean;
  canThread: boolean;
  users: Map<string, PublicUser>;
  nameOf: (user: PublicUser) => string;
  // Shown in place of the composer when canSend is false; defaults to the missing-permission line.
  readOnly?: ReactNode;
}

const newNonce = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;

function useNow(active: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function remaining(ms: number) {
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  if (seconds < 60) return i18next.t('chatExtras.time.seconds', { count: seconds });
  if (seconds < 3600) return i18next.t('chatExtras.time.minutes', { count: Math.ceil(seconds / 60) });
  if (seconds < 86400) return i18next.t('chatExtras.time.hours', { count: Math.ceil(seconds / 3600) });
  return i18next.t('chatExtras.time.days', { count: Math.ceil(seconds / 86400) });
}

// `older` is the message shown above; a new author, a pause or a system message starts a new header.
const startsGroup = (older: ChatMessage | undefined, item: ChatMessage) =>
  !older ||
  !!older.system ||
  older.author?.id !== item.author?.id ||
  older.webhook?.name !== item.webhook?.name ||
  Date.parse(item.createdAt) - Date.parse(older.createdAt) > groupWindowMs;

// Name colors, role looks, emoji and the media filter a conversation's messages render with.
// `channel` is the one whose permissions apply: a thread's parent.
function useMessageLooks(serverId: string | null, channel: Channel | undefined) {
  const colors = useColors();
  const server = useServer(serverId).data;
  const members = useMembers(serverId).data;
  const { roleColors } = useAppearance();
  const nameColors = useMemo(() => memberColors(members, server?.roles ?? [], roleColors, colors), [members, server?.roles, roleColors, colors]);
  const looks = useMemo(() => memberLooks(members, server?.roles ?? [], roleColors, colors), [members, server?.roles, roleColors, colors]);
  // Threads carry their parent's age restriction; NO_ROLES blurs images from members without a role.
  const mediaFilter = server?.mediaFilter ?? 'OFF';
  const nsfw = !!channel?.nsfw;
  const meId = useCurrentUser().id;
  const relationships = useRelationships().data;
  const blurOf = useCallback(
    (authorId: string | null) =>
      serverId === null
        ? // Images from people who aren't friends start blurred, like a stranger's message request.
          authorId !== meId && !relationships?.some((r) => r.type === 'FRIEND' && r.user.id === authorId)
        : mediaFilter !== 'OFF' && (mediaFilter === 'ALL' || nsfw || !members?.find((m) => m.user.id === authorId)?.roleIds.length),
    [serverId, meId, relationships, mediaFilter, nsfw, members],
  );
  const emojis = useEmojis(serverId).data;
  const expressions = useExpressions().data;
  // Server emoji of every server the user is in render (and can be used) here too.
  const emojiMap = useMemo(
    () => new Map([...(expressions ?? []).flatMap((s) => s.emojis), ...(emojis ?? [])].map((e) => [e.id, e.url])),
    [emojis, expressions],
  );
  return { nameColors, looks, blurOf, emojis, expressions, emojiMap };
}

// Names shown in a conversation: server nickname, else display name, else username.
export function useConversationUsers(location: Location) {
  const me = useCurrentUser();
  const members = useMembers(location.serverId).data;
  const dm = useDms().data?.find((d) => d.id === location.channelId);
  const relationships = useRelationships().data;
  return useMemo(() => {
    const users = new Map<string, PublicUser>();
    const names = new Map<string, string>();
    if (location.serverId) {
      for (const m of members ?? []) {
        // The server avatar stands in for the user's own one in this server.
        users.set(m.user.id, m.avatarUrl ? { ...m.user, avatarUrl: m.avatarUrl } : m.user);
        names.set(m.user.id, displayName(m));
      }
    } else {
      for (const u of dm?.recipients ?? [me]) users.set(u.id, u);
      for (const r of relationships ?? []) if (r.nickname) names.set(r.user.id, r.nickname);
    }
    return { users, nameOf: (user: PublicUser) => names.get(user.id) ?? displayNameOf(user), dm };
  }, [location.serverId, members, dm, me, relationships]);
}

const noop = () => {};

// Messages shown without a composer or actions (the unreads screen); a tap on a reply or image opens the conversation.
export function ReadOnlyMessages({
  messages,
  serverId,
  channel,
  users,
  nameOf,
  onOpen,
}: {
  // Oldest first.
  messages: Message[];
  serverId: string | null;
  channel: Channel | undefined;
  users: Map<string, PublicUser>;
  nameOf: (user: PublicUser) => string;
  onOpen: () => void;
}) {
  const me = useCurrentUser();
  const { nameColors, looks, blurOf, emojiMap } = useMessageLooks(serverId, channel);
  const showProfile = useCallback((user: PublicUser) => openProfile(user.id, serverId), [serverId]);
  const showUserMenu = useCallback((user: PublicUser) => openUserMenu(user, serverId), [serverId]);
  return messages.map((message, i) => (
    <MessageRow
      key={message.id}
      message={message}
      head={startsGroup(messages[i - 1], message)}
      meId={me.id}
      serverId={serverId}
      users={users}
      emojis={emojiMap}
      colors={nameColors}
      looks={looks}
      blurOf={blurOf}
      nameOf={nameOf}
      onLongPress={noop}
      onOpenProfile={showProfile}
      onUserMenu={showUserMenu}
      onShowReactions={noop}
      onOpenThread={onOpen}
      onToggleReaction={noop}
      onOpenImage={onOpen}
      onImageMenu={noop}
      onJumpTo={onOpen}
      onRetry={noop}
      onDiscard={noop}
    />
  ));
}

const reactorPage = 50;

function TypingDot({ delay }: { delay: number }) {
  const styles = useStyles();
  const reduced = useReduceMotion();
  const lift = useSharedValue(0);
  useEffect(() => {
    lift.value = reduced
      ? 0
      : withDelay(delay, withRepeat(withSequence(withTiming(1, { duration: 320 }), withTiming(0, { duration: 320 }), withTiming(0, { duration: 320 })), -1));
  }, [reduced, delay, lift]);
  const style = useAnimatedStyle(() => ({ opacity: 0.45 + lift.value * 0.55, transform: [{ translateY: -lift.value * 2 }] }));
  return <Animated.View style={[styles.typingDot, style]} />;
}

// Paged from the API like the web, so people who left or aren't loaded here still show by name.
function ReactorList({
  channelId,
  messageId,
  emoji,
  burst,
  count,
  nameOf,
  onOpen,
  onMenu,
}: {
  channelId: string;
  messageId: string;
  emoji: string;
  burst: boolean;
  count: number;
  nameOf: (user: PublicUser) => string;
  onOpen: (user: PublicUser) => void;
  onMenu: (user: PublicUser) => void;
}) {
  const { t } = useTranslation();
  const colors = useColors();
  const styles = useStyles();
  const reactors = useInfiniteQuery({
    queryKey: ['reactors', messageId, burst ? 'b' : 'n', emoji, count],
    queryFn: ({ pageParam }) =>
      api<ReactionUsersResponse>(
        `/api/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}?limit=${reactorPage}&burst=${burst}${pageParam ? `&after=${pageParam}` : ''}`,
      ),
    initialPageParam: '',
    getNextPageParam: (page) => (page.users.length === reactorPage ? page.users.at(-1)?.id : undefined),
  });
  const list = reactors.data?.pages.flatMap((p) => p.users) ?? [];
  return (
    <SheetScroll>
      {reactors.isPending && <ActivityIndicator color={colors.muted} style={styles.reactorsLoading} />}
      {reactors.isError && <ErrorText>{errorText(reactors.error)}</ErrorText>}
      <SheetGroup>
        {list.map((user) => (
          <Pressable
            key={user.id}
            accessibilityRole="button"
            onPress={() => onOpen(user)}
            onLongPress={() => onMenu(user)}
            style={({ pressed }) => [styles.reactor, pressed && { backgroundColor: colors.hover }]}
          >
            <Avatar user={user} size={32} ring={colors.base} />
            <View style={styles.reactorText}>
              <Text numberOfLines={1} style={styles.reactorName}>
                {nameOf(user)}
              </Text>
              <Text numberOfLines={1} style={styles.reactorHandle}>
                @{user.username}
              </Text>
            </View>
          </Pressable>
        ))}
      </SheetGroup>
      {reactors.hasNextPage && (
        <View style={styles.reactorsLoading}>
          <Button title={t('organize.reactions.more')} variant="secondary" busy={reactors.isFetchingNextPage} onPress={() => void reactors.fetchNextPage()} />
        </View>
      )}
    </SheetScroll>
  );
}

export function ChatPane({ channelId, title, placeholder, startText, canSend: sendPermitted, canAttach, canReact, serverId, parentId, canPin, canThread, users, nameOf, readOnly }: ChatPaneProps) {
  const colors = useColors();
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const me = useCurrentUser();
  const insets = useSafeAreaInsets();
  const messages = useMessages(channelId);
  const list = useMemo(() => newestFirst(messages.data), [messages.data]);
  const unread = useUnread().data?.find((s) => s.channelId === channelId);
  const server = useServer(serverId).data;
  const members = useMembers(serverId).data;
  // A thread takes its parent channel's permissions and slow mode.
  const channel = server?.channels.find((c) => c.id === (parentId ?? channelId));
  const channelCan = (bit: bigint) => !!channel && canAny(channel.permissions, bit | Permission.ADMINISTRATOR);
  // Read-only for everyone, threads included; moderators can still delete.
  const archived = !!channel?.archived;
  const canSend = sendPermitted && !archived;
  const { nameColors, looks, blurOf, emojis, expressions, emojiMap } = useMessageLooks(serverId, channel);
  // Roles the composer can ping: mentionable ones, or all of them with MENTION_EVERYONE.
  const mentionRoles = (server?.roles ?? []).filter((role) => !role.isDefault && (role.mentionable || channelCan(Permission.MENTION_EVERYONE)));
  const [waved, setWaved] = useState<string[]>([]);
  const [suggesting, setSuggesting] = useState(false);
  const canWave = !!channel && !archived && canAny(channel.permissions, Permission.SEND_MESSAGES | Permission.ADMINISTRATOR);

  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  // The reply whose "@ ON" was switched off; a new reply pings again, as on Discord.
  const [unpingedReply, setUnpingedReply] = useState<string | null>(null);
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [actionsFor, setActionsFor] = useState<ChatMessage | null>(null);
  const [viewing, setViewing] = useState<{ message: ChatMessage; attachment: Attachment } | null>(null);
  const [imageMenu, setImageMenu] = useState<{ message: ChatMessage; attachment: Attachment } | null>(null);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [panel, setPanel] = useState<'attach' | 'emoji' | 'gif' | 'sticker' | 'timestamp' | null>(null);
  // The images whose alt text is being written; uploadKey for an upload not sent yet.
  const [altFor, setAltFor] = useState<{ attachments: Attachment[]; uploadKey?: string } | null>(null);
  const [gifQuery, setGifQuery] = useState('');
  const [recording, setRecording] = useState(false);
  // `starter` is the message the thread grows from; null starts one from the composer.
  const [threadFor, setThreadFor] = useState<{ starter: ChatMessage | null } | null>(null);
  const [wikiFor, setWikiFor] = useState<ChatMessage | null>(null);
  const canAddToWiki = useCanAddToWiki(serverId);
  const [threadName, setThreadName] = useState('');
  const [reactionsFor, setReactionsFor] = useState<{ messageId: string; emoji: string; burst: boolean } | null>(null);
  const [appsFor, setAppsFor] = useState<string | null>(null);
  const messageApps = useAppCommands('message', serverId, channelId);
  const [reactingTo, setReactingTo] = useState<{ message: ChatMessage; burst: boolean } | null>(null);
  const [remindFor, setRemindFor] = useState<ChatMessage | null>(null);
  const [remindCustom, setRemindCustom] = useState<ChatMessage | null>(null);
  const [scheduling, setScheduling] = useState(false);
  const scheduledHere = useScheduledMessages().data?.filter((m) => m.channelId === channelId) ?? [];
  const [commandError, setCommandError] = useState<string | null>(null);
  const [commandForm, setCommandForm] = useState<{ command: ServerCommand; leaf: CommandLeaf; typed?: string } | null>(null);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const otherEmojis = useMemo(
    () => (expressions ?? []).flatMap((s) => s.emojis).filter((e) => !emojis?.some((own) => own.id === e.id)),
    [emojis, expressions],
  );
  const allEmojis = useMemo(() => [...(emojis ?? []), ...otherEmojis], [emojis, otherEmojis]);
  const encode = (text: string) => encodeEmoji(encodeMentions(text, users.values(), mentionRoles), allEmojis);
  const gifsEnabled = useGifsEnabled();
  const sendGif = useSendGif();
  const savedIds = useSavedIds().data;
  const commands = useQuery({
    queryKey: ['commands', serverId ?? '', channelId],
    queryFn: async () => (await api<ServerCommandsResponse>(`/api/servers/${serverId}/commands?channelId=${channelId}`)).commands,
    select: (list) => localizeCommands(list, i18n.language),
    enabled: serverId !== null,
    staleTime: 5 * 60_000,
  }).data;
  // Where the reader left off when the conversation opened; the "new messages" line goes above the next one.
  const [lastSeen] = useState(() => unread?.lastReadMessageId ?? null);
  const composer = useRef<ComposerHandle>(null);
  const listRef = useRef<FlatList<ChatMessage>>(null);
  // Read by jumpTo, so the memoized rows don't re-render whenever a message arrives.
  const loaded = useRef(list);
  loaded.current = list;

  const timeoutUntil = members?.find((m) => m.user.id === me.id)?.timeoutUntil;
  const timeoutEnd = timeoutUntil ? Date.parse(timeoutUntil) : 0;
  const slowModeSeconds = canPin || !channel ? 0 : channel.slowModeSeconds;
  const slowModeEnd = slowModeSeconds > 0 ? (lastSentAt.get(channelId) ?? 0) + slowModeSeconds * 1000 : 0;
  const now = useNow(Math.max(timeoutEnd, slowModeEnd) > Date.now());
  const timeoutLeft = Math.max(0, timeoutEnd - now);
  const slowModeLeft = Math.max(0, slowModeEnd - now);
  const timedOut = timeoutLeft > 0;
  const reactAllowed = canReact && !timedOut && !archived;
  const threadAllowed = canThread && !timedOut && !archived;

  useEffect(() => {
    // A floating keyboard reports (almost) no height and leaves the system bar uncovered.
    const show = Keyboard.addListener('keyboardDidShow', (e) => setKeyboardOpen(e.endCoordinates.height > 100));
    const hide = Keyboard.addListener('keyboardDidHide', () => setKeyboardOpen(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  // /tts messages that arrive while this conversation is open are read aloud, for people who turned it on.
  const readAloud = useAppearance().tts;
  const newest = list[0];
  const heardId = useRef<string | null>(null);
  useEffect(() => {
    if (!newest || !isStored(newest)) return;
    const previous = heardId.current;
    heardId.current = newest.id;
    if (previous === null || newest.id <= previous || !newest.tts || !readAloud || newest.author?.id === me.id) return;
    if (AppState.currentState !== 'active') return;
    const name = newest.author ? nameOf(newest.author) : (newest.webhook?.name ?? '');
    Speech.speak(`${name}: ${plainSnippet(newest.content, users, t('chat.unknownUser'))}`, { language: i18next.language });
  }, [newest, readAloud, me.id, nameOf, users, t]);

  // The newest stored message marks the conversation read while it is on screen, unless it was marked unread by hand.
  const newestStored = list.find(isStored);
  useEffect(() => {
    if (isHeldUnread(channelId)) return;
    if (newestStored && (!unread?.lastReadMessageId || newestStored.id > unread.lastReadMessageId)) {
      void markRead(channelId, newestStored.id);
    }
  }, [channelId, newestStored, unread?.lastReadMessageId]);
  useEffect(() => () => void releaseUnread(channelId), [channelId]);

  const held = isHeldUnread(channelId) && isUnread(unread);
  const dividerAfter = held ? (unread?.lastReadMessageId ?? null) : lastSeen;
  // "X new messages" bar while the divider is above the screen. The list is newest first.
  const unreadRows = held || dividerAfter !== null ? list.filter((m) => isStored(m) && m.id > (dividerAfter ?? '') && (held || m.author?.id !== me.id)) : [];
  const firstUnread = unreadRows.at(-1);
  const firstUnreadIndex = firstUnread ? list.indexOf(firstUnread) : -1;
  const unreadLoaded = !messages.hasNextPage || list.some((m) => m.id <= (dividerAfter ?? ''));
  const [oldestVisible, setOldestVisible] = useState(Infinity);
  const onViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: { index?: number | null }[] }) =>
    setOldestVisible(Math.max(0, ...viewableItems.map((v) => v.index ?? 0))),
  ).current;
  const [farBack, setFarBack] = useState(false);
  const { height: windowHeight } = useWindowDimensions();
  const trackScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => setFarBack(e.nativeEvent.contentOffset.y > windowHeight / 2);
  const reduced = useReduceMotion();
  const [unreadBarClosed, setUnreadBarClosed] = useState(false);
  const showUnreadBar = !unreadBarClosed && !!firstUnread && firstUnreadIndex > oldestVisible;

  const currentText = () => composer.current?.text() ?? drafts.get(channelId) ?? '';
  // Text put into the box from outside it (emoji, timestamps, mentions); a draft unless a message is being edited.
  const replaceText = (value: string, cursor = value.length) => {
    composer.current?.set(value, cursor);
    if (!editing) drafts.set(channelId, value);
    composer.current?.focus();
  };

  const clearText = () => {
    composer.current?.set('');
    drafts.delete(channelId);
  };
  const clearCommandError = useCallback(() => setCommandError(null), []);

  const pickImages = async () => {
    try {
      const result = await launchImageLibrary({
        mediaTypes: ['images'],
        allowsMultipleSelection: true,
        selectionLimit: imagesPerMessage - uploads.length,
        quality: 0.9,
      });
      if (result.canceled) return;
      await addUploads(result.assets.map((asset, i) => ({ uri: asset.uri, name: asset.fileName ?? `image-${i + 1}.jpg`, type: asset.mimeType ?? 'image/jpeg' })));
    } catch (err) {
      console.error('Image picker failed', err);
      Alert.alert(t('errors.imagePicker'), errorText(err));
    }
  };

  const takePhoto = async () => {
    try {
      await whenModalsClosed();
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) return Alert.alert(t('chatExtras.attach.camera'), t('chatExtras.attach.cameraDenied'));
      const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.9 });
      if (result.canceled) return;
      await addUploads(result.assets.map((asset, i) => ({ uri: asset.uri, name: asset.fileName ?? `photo-${i + 1}.jpg`, type: asset.mimeType ?? 'image/jpeg' })));
    } catch (err) {
      console.error('Camera failed', err);
      Alert.alert(t('chatExtras.attach.camera'), errorText(err));
    }
  };

  // Shown in the composer at once and uploaded in the background, so sending waits only for what is left.
  const addUploads = async (files: Picked[]) => {
    const picked = files.slice(0, imagesPerMessage - uploads.length).map((file, i) => ({ ...file, key: `${Date.now()}-${i}` }));
    setUploads((current) => [...current, ...picked.map((file) => ({ ...file, image: file.type.startsWith('image/') }))]);
    await Promise.all(
      picked.map(async (file) => {
        try {
          const attachment = await uploadImage(channelId, file);
          setUploads((current) => current.map((u) => (u.key === file.key ? { ...u, attachment } : u)));
        } catch (err) {
          setUploads((current) => current.map((u) => (u.key === file.key ? { ...u, error: errorText(err) } : u)));
        }
      }),
    );
  };

  const pickFiles = async () => {
    try {
      await whenModalsClosed();
      const result = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
      if (result.canceled) return;
      await addUploads(result.assets.map((asset) => ({ uri: asset.uri, name: asset.name, type: asset.mimeType ?? 'application/octet-stream' })));
    } catch (err) {
      console.error('Document picker failed', err);
      Alert.alert(t('errors.filePicker'), errorText(err));
    }
  };

  // The SPOILER_ prefix lives in the stored file name, so marking an image uploads it again.
  const toggleSpoiler = async (item: Upload) => {
    const name = item.name.startsWith(SPOILER_PREFIX) ? item.name.slice(SPOILER_PREFIX.length) : SPOILER_PREFIX + item.name;
    setUploads((current) => current.map((u) => (u.key === item.key ? { ...u, name, attachment: undefined, error: undefined } : u)));
    try {
      const attachment = await uploadImage(channelId, { uri: item.uri, name, type: item.type });
      setUploads((current) => current.map((u) => (u.key === item.key ? { ...u, attachment } : u)));
    } catch (err) {
      setUploads((current) => current.map((u) => (u.key === item.key ? { ...u, error: errorText(err) } : u)));
    }
  };

  const sendRecording = async ({ uri, durationMs }: Recording) => {
    setRecording(false);
    try {
      const { attachment } = await upload<AttachmentResponse>(
        `/api/channels/${channelId}/attachments?voice=1&durationMs=${durationMs}`,
        fileForm('file', { uri, name: 'voice-message.m4a', type: 'audio/mp4' }),
      );
      const { message } = await api<MessageResponse>(`/api/channels/${channelId}/messages`, {
        method: 'POST',
        body: { content: '', attachmentIds: [attachment.id], nonce: newNonce() },
      });
      upsertMessage(message);
      if (slowModeSeconds > 0) lastSentAt.set(channelId, Date.now());
    } catch (err) {
      Alert.alert(t('voiceMessage.title'), errorText(err));
    }
  };

  // A leaf without options runs straight away; one with options opens the command sheet.
  const openCommand = async (command: ServerCommand, leaf: CommandLeaf, typed?: string) => {
    clearText();
    setCommandError(null);
    // The sheet opens once the keyboard is gone; mounted under an open keyboard it keeps the keyboard's padding.
    if (leaf.options.length > 0) return void KeyboardController.dismiss().then(() => setCommandForm({ command, leaf, typed }));
    try {
      const { interaction } = await api<InteractionResponse>(`/api/channels/${channelId}/interactions`, {
        method: 'POST',
        body: { type: 'command', commandId: command.id, group: leaf.group, subcommand: leaf.subcommand, options: {} },
      });
      showInteractionNotice(interaction.id, channelId, command.bot, 'thinking', false, { commandName: commandPath(command.name, leaf), user: me });
    } catch (err) {
      Alert.alert(`/${commandPath(command.name, leaf)}`, errorText(err));
    }
  };

  const allowed = (bit: bigint) => serverId !== null && channelCan(bit);
  const commandAllowed: Record<BuiltinCommand['name'], boolean> = {
    ban: allowed(Permission.BAN_MEMBERS),
    clear: allowed(Permission.MANAGE_MESSAGES),
    gif: canAttach && gifsEnabled,
    invite: allowed(Permission.CREATE_INVITE),
    kick: allowed(Permission.KICK_MEMBERS),
    me: true,
    nick: serverId !== null,
    poll: true,
    shrug: true,
    slowmode: allowed(Permission.MANAGE_CHANNELS),
    spoiler: true,
    tableflip: true,
    thread: threadAllowed,
    timeout: allowed(Permission.MODERATE_MEMBERS),
    // DMs have no permission bits; there anyone may use it.
    tts: serverId === null || allowed(Permission.SEND_TTS),
    unflip: true,
  };
  const builtins = builtinCommands.filter((c) => commandAllowed[c.name]);

  // Returns the text to post, null when the command did its work without a message, or undefined
  // when it can't run and the text should stay in the box.
  const runBuiltin = (builtin: BuiltinCommand, arg: string): string | null | undefined => {
    if (builtin.text === 'required' && !arg) {
      setCommandError(t('chatExtras.slash.needsText'));
      return undefined;
    }
    const fail = (err: unknown) => Alert.alert(`/${builtin.name}`, errorText(err));
    // "@name rest" or "name rest": a person in this server by username or nickname.
    const target = () => {
      const [first = '', ...rest] = arg.split(/\s+/);
      const wanted = first.replace(/^@/, '').toLocaleLowerCase('tr-TR');
      const user = [...users.values()].find((u) => u.username === wanted || nameOf(u).toLocaleLowerCase('tr-TR') === wanted);
      if (!user) setCommandError(t('chatExtras.slash.noSuchMember', { name: first }));
      return user && { user, rest: rest.join(' ') };
    };
    const wholeNumber = (raw: string, min: number, max: number) => {
      const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
      if (value >= min && value <= max) return value;
      setCommandError(t('chatExtras.slash.badNumber', { min, max }));
      return null;
    };
    const confirm = (key: 'clear' | 'kick' | 'ban', values: Record<string, string | number>, run: () => Promise<unknown>) =>
      Alert.alert(t(`chatExtras.slash.confirm.${key}.title`), t(`chatExtras.slash.confirm.${key}.message`, values), [
        { text: t('actions.cancel'), style: 'cancel' },
        { text: t(`chatExtras.slash.confirm.${key}.label`), style: 'destructive', onPress: () => void run().catch(fail) },
      ]);
    const sid = serverId!;
    switch (builtin.name) {
      case 'clear': {
        const count = wholeNumber(arg, 1, BULK_DELETE_MAX);
        if (count === null) return undefined;
        confirm('clear', { count }, () => api<unknown>(`/api/channels/${channelId}/messages/bulk-delete`, { method: 'POST', body: { count } }));
        return null;
      }
      case 'kick':
      case 'ban': {
        const found = target();
        if (!found) return undefined;
        const reason = found.rest || null;
        const name = nameOf(found.user);
        if (builtin.name === 'kick') {
          confirm('kick', { name }, () => api<unknown>(`/api/servers/${sid}/members/${found.user.id}`, { method: 'DELETE', body: { reason } }));
        } else {
          confirm('ban', { name }, () => api<unknown>(`/api/servers/${sid}/bans/${found.user.id}`, { method: 'PUT', body: { reason } }));
        }
        return null;
      }
      case 'timeout': {
        const found = target();
        if (!found) return undefined;
        const minutes = wholeNumber(found.rest, 1, 60 * 24 * 28);
        if (minutes === null) return undefined;
        api<unknown>(`/api/servers/${sid}/members/${found.user.id}/timeout`, { method: 'PUT', body: { minutes } }).catch(fail);
        return null;
      }
      case 'slowmode': {
        const seconds = wholeNumber(arg, 0, 21600);
        if (seconds === null) return undefined;
        api<unknown>(`/api/servers/${sid}/channels/${channelId}`, { method: 'PATCH', body: { slowModeSeconds: seconds } }).catch(fail);
        return null;
      }
      case 'invite':
        openInviteSheet({ serverId: sid, channelId: parentId ?? channelId });
        return null;
      case 'me':
        return `_${arg}_`;
      case 'spoiler':
        return `||${arg}||`;
      case 'tts':
        return arg;
      case 'shrug':
      case 'tableflip':
      case 'unflip':
        return [arg, decorations[builtin.name]].filter(Boolean).join(' ');
      case 'gif':
        Keyboard.dismiss();
        setGifQuery(arg);
        setPanel('gif');
        return null;
      case 'poll':
        router.push({ pathname: '/poll', params: { channelId } });
        return null;
      case 'thread':
        setThreadName('');
        setThreadFor({ starter: null });
        return null;
      case 'nick': {
        const parsed = nicknameSchema.safeParse(arg);
        if (!parsed.success) {
          setCommandError(issueMessage(parsed.error.issues[0]?.message ?? ''));
          return undefined;
        }
        api<unknown>(`/api/servers/${sid}/members/me/nickname`, { method: 'PATCH', body: { nickname: parsed.data } }).then(
          () => queryClient.invalidateQueries({ queryKey: serverKeys.members(sid) }),
          fail,
        );
        return null;
      }
    }
  };

  const uploading = uploads.some((u) => !u.attachment && !u.error);
  const ready = uploads.flatMap((u) => (u.attachment ? [u.attachment] : []));
  const blocked = uploading || slowModeLeft > 0;

  // A sticker goes out with whatever is typed, which is then sent as plain text, never as a command.
  const send = async (sticker?: ServerSticker) => {
    const text = currentText();
    const trimmed = text.trim();
    if (editing) {
      const content = encode(trimmed);
      if (!content) return;
      try {
        const { message } = await api<MessageResponse>(`/api/channels/${channelId}/messages/${editing.id}`, {
          method: 'PATCH',
          body: { content },
        });
        upsertMessage(message);
        setEditing(null);
        composer.current?.set(drafts.get(channelId) ?? '');
      } catch (err) {
        Alert.alert(t('chat.edit'), errorText(err));
      }
      return;
    }
    if (blocked || text.length > MESSAGE_MAX_LENGTH || (!sticker && !trimmed && ready.length === 0)) return;
    let body = trimmed;
    let tts = false;
    const typed = !sticker && /^\/([\p{L}\p{N}_-]+)(?:\s+([\s\S]*))?$/u.exec(trimmed);
    if (typed) {
      const name = typed[1]!.toLowerCase();
      const builtin = builtins.find((c) => c.name === name);
      const command = !builtin && commands?.find((c) => c.name === name);
      if (command) {
        const words = (typed[2] ?? '').trim().split(/\s+/);
        const leaf = commandLeaves(command).find((l) => [l.group, l.subcommand].filter(Boolean).every((part, i) => words[i]?.toLowerCase() === part));
        if (!leaf) return setCommandError(t('chatExtras.command.pickSubcommand', { name: command.name }));
        return openCommand(command, leaf, words.slice([leaf.group, leaf.subcommand].filter(Boolean).length).join(' '));
      }
      if (builtin) {
        const result = runBuiltin(builtin, typed[2]?.trim() ?? '');
        if (result === undefined) return;
        if (result === null) return clearText();
        body = result;
        tts = builtin.name === 'tts';
      }
    }
    const content = encode(body);
    const nonce = newNonce();
    const replyAuthorId = replyTo?.author && replyTo.author.id !== me.id ? replyTo.author.id : null;
    const optimistic: ChatMessage = {
      id: `local:${nonce}`,
      nonce,
      channelId,
      author: me,
      content,
      createdAt: new Date().toISOString(),
      editedAt: null,
      pinnedAt: null,
      replyTo: replyTo && {
        id: replyTo.id,
        author: replyTo.author,
        webhookName: replyTo.webhook?.name ?? null,
        dailyQuestion: replyTo.system?.type === 'DAILY_QUESTION',
        content: replyTo.content.slice(0, 200),
      },
      attachments: ready,
      reactions: [],
      // deliver() reads the reply ping from here.
      mentionIds: replyAuthorId && unpingedReply !== replyTo?.id ? [replyAuthorId] : [],
      mentionRoleIds: [],
      everyoneMention: null,
      embeds: [],
      poll: null,
      thread: null,
      webhook: null,
      richEmbeds: [],
      components: [],
      interaction: null,
      forward: null,
      publishedAt: null,
      crosspost: null,
      sticker: sticker ? { id: sticker.id, name: sticker.name, url: sticker.url } : null,
      system: null,
      silent: false,
      suppressEmbeds: false,
      tts,
      localState: 'sending',
    };
    if (slowModeSeconds > 0) lastSentAt.set(channelId, Date.now());
    upsertMessage(optimistic);
    clearText();
    setReplyTo(null);
    setUploads([]);
    await deliver(optimistic);
  };

  const startEdit = (message: ChatMessage) => {
    setReplyTo(null);
    setEditing(message);
    composer.current?.set(decodeEmoji(decodeMentions(message.content, users), allEmojis));
    composer.current?.focus();
  };

  const cancelEdit = () => {
    setEditing(null);
    composer.current?.set(drafts.get(channelId) ?? '');
  };

  const confirmDelete = (message: ChatMessage) =>
    Alert.alert(t('chat.delete'), t('chat.deleteMessage'), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('actions.delete'),
        style: 'destructive',
        onPress: () => {
          api<void>(`/api/channels/${channelId}/messages/${message.id}`, { method: 'DELETE' })
            .then(() => removeMessage(channelId, message.id))
            .catch((err: unknown) => Alert.alert(t('chat.delete'), errorText(err)));
        },
      },
    ]);

  const confirmPublish = (message: ChatMessage) =>
    Alert.alert(t('chatExtras.publish.title'), t('chatExtras.publish.message'), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('chatExtras.publish.action'),
        onPress: () => publishMessage(channelId, message.id).catch((err: unknown) => Alert.alert(t('chatExtras.publish.title'), errorText(err))),
      },
    ]);

  // One reaction per person and emoji; a super one replaces a normal one of the same emoji.
  const toggleReaction = useCallback(
    (message: ChatMessage, emoji: string, mine: boolean, burst = false) => {
      void Haptics.selectionAsync();
      const query = !mine && burst ? '?burst=true' : '';
      // A plain reaction shows at once; reaction:updated then brings the server's count.
      const before = message.reactions;
      if (!burst) {
        const current = before.find((r) => r.emoji === emoji && !r.burst);
        const userIds = mine ? (current?.userIds ?? []).filter((id) => id !== me.id) : [...(current?.userIds ?? []), me.id];
        const next = { emoji, burst: false, count: userIds.length, userIds };
        const reactions = current ? before.map((r) => (r === current ? next : r)) : [...before, next];
        patchMessage(channelId, message.id, { reactions: reactions.filter((r) => r.count > 0) });
      }
      api<void>(`/api/channels/${channelId}/messages/${message.id}/reactions/${encodeURIComponent(emoji)}${query}`, {
        method: mine ? 'DELETE' : 'PUT',
      }).catch((err: unknown) => {
        patchMessage(channelId, message.id, { reactions: before });
        Alert.alert(emoji, errorText(err));
      });
    },
    [channelId, me.id],
  );
  const remind = (message: ChatMessage, at: Date) => {
    if (at.getTime() <= Date.now()) return Alert.alert(t('organize.reminders.action'), t('organize.reminders.pastTime'));
    createReminder(channelId, message.id, at).then(
      (reminder) => toast(t('organize.reminders.setAt', { time: formatDateTime(reminder.remindAt) })),
      (err: unknown) => Alert.alert(t('organize.reminders.action'), errorText(err)),
    );
  };
  const schedule = (sendAt: Date) => {
    const content = encode(currentText().trim());
    if (sendAt.getTime() <= Date.now()) return Alert.alert(t('organize.scheduled.action'), t('organize.reminders.pastTime'));
    scheduleMessage(channelId, { content, replyToId: replyTo?.id ?? null, sendAt }).then(
      () => {
        clearText();
        setReplyTo(null);
        toast(t('organize.scheduled.scheduledFor', { time: formatDateTime(sendAt.toISOString()) }));
      },
      (err: unknown) => Alert.alert(t('organize.scheduled.action'), errorText(err)),
    );
  };
  const openActions = useCallback((message: ChatMessage) => {
    longPressFeedback();
    Keyboard.dismiss();
    setActionsFor(message);
  }, []);
  const retry = useCallback((message: ChatMessage) => void deliver(message), []);
  const answer = useCallback((message: ChatMessage) => {
    setEditing(null);
    setReplyTo(message);
    composer.current?.focus();
  }, []);
  const suggest = useCallback(() => setSuggesting(true), []);
  const wave = useCallback((message: ChatMessage) => {
    setWaved((ids) => [...ids, message.id]);
    api<{ message: ChatMessage }>(`/api/channels/${message.channelId}/messages`, {
      method: 'POST',
      body: { content: '👋', replyToId: message.id, attachmentIds: [] },
    }).then(
      ({ message: saved }) => upsertMessage(saved),
      (err: unknown) => {
        setWaved((ids) => ids.filter((id) => id !== message.id));
        toast(errorText(err));
      },
    );
  }, []);
  const showProfile = useCallback((user: PublicUser) => openProfile(user.id, serverId), [serverId]);
  const mention = useCallback(
    (user: PublicUser) => {
      const current = composer.current?.text() ?? '';
      const next = `${current}${current && !current.endsWith(' ') ? ' ' : ''}@${user.username} `;
      composer.current?.set(next);
      if (!editing) drafts.set(channelId, next);
      composer.current?.focus();
    },
    [channelId, editing],
  );
  const showUserMenu = useCallback(
    (user: PublicUser) => {
      longPressFeedback();
      Keyboard.dismiss();
      openUserMenu(user, serverId, canSend ? mention : undefined, channelId);
    },
    [serverId, canSend, mention, channelId],
  );
  const showReactions = useCallback((message: ChatMessage, emoji: string, burst = false) => {
    longPressFeedback();
    setReactionsFor({ messageId: message.id, emoji, burst });
  }, []);
  const openThread = useCallback(
    (thread: { id: string; parentId: string }) => {
      if (serverId) openLocation({ serverId, channelId: thread.id, parentId: thread.parentId });
    },
    [serverId],
  );
  const discard = useCallback((message: ChatMessage) => removeMessage(channelId, message.id), [channelId]);
  const jumpTo = useCallback(
    (messageId: string) => {
      const index = loaded.current.findIndex((m) => m.id === messageId);
      if (index === -1) {
        toast(t('chatExtras.replyNotLoaded'));
        return;
      }
      listRef.current?.scrollToIndex({ index, viewPosition: 0.5, animated: true });
      setHighlighted(messageId);
    },
    [t],
  );
  // A message opened from search or "jump to date": page back until it is loaded, then show it.
  const [jumpId, setJumpId] = useState(() => takeJumpTarget(channelId));
  useEffect(() => {
    const target = takeJumpTarget(channelId);
    if (target) setJumpId(target);
  });
  useEffect(() => {
    if (!jumpId || !messages.data || messages.isFetchingNextPage) return;
    if (!list.some((m) => m.id === jumpId) && messages.hasNextPage && messages.data.pages.length < maxJumpPages) {
      void messages.fetchNextPage();
      return;
    }
    setJumpId(null);
    requestAnimationFrame(() => jumpTo(jumpId));
  }, [jumpId, messages, list, jumpTo]);

  useEffect(() => {
    if (!highlighted) return;
    const timer = setTimeout(() => setHighlighted(null), highlightMs);
    return () => clearTimeout(timer);
  }, [highlighted]);

  const showTyping = useAppearance().showTyping;
  const typists = useTypingUsers(channelId).filter((id) => id !== me.id);
  const typistNames = typists.map((id) => {
    const user = users.get(id);
    return user ? nameOf(user) : t('chat.unknownUser');
  });
  const typingText =
    typistNames.length === 0 || !showTyping
      ? ''
      : typistNames.length === 1
        ? t('chat.typingOne', { a: typistNames[0] })
        : typistNames.length === 2
          ? t('chat.typingTwo', { a: typistNames[0], b: typistNames[1] })
          : t('chat.typingMany');

  const fetchOlder = () => void messages.fetchNextPage();

  const meta = useMemo(() => {
    const after = dividerAfter ?? '';
    return new Map(
      list.map((item, index): [string, RowMeta] => {
        const older = list[index + 1];
        const newDay = !older || !sameDay(older.createdAt, item.createdAt);
        const divider =
          (held || dividerAfter !== null) && isStored(item) && item.id > after && (!older || older.id <= after) && (held || item.author?.id !== me.id);
        return [item.id, { head: newDay || divider || startsGroup(older, item), newDay, divider }];
      }),
    );
  }, [list, dividerAfter, held, me.id]);
  const openImage = useCallback((message: ChatMessage, attachment: Attachment) => setViewing({ message, attachment }), []);
  const openImageMenu = useCallback((message: ChatMessage, attachment: Attachment) => setImageMenu({ message, attachment }), []);
  const swipeReply = canSend && !timedOut ? answer : undefined;
  const replyAllowed = canSend && !timedOut;
  const renderItem: ListRenderItem<ChatMessage> = useCallback(
    ({ item }) => {
      const row = meta.get(item.id);
      return (
        <>
          {/* Cells of an inverted list are flipped, so the divider goes after the row to show above it. */}
          <View style={item.id === highlighted && styles.highlighted}>
            <MessageRow
              message={item}
              head={row?.head ?? true}
              meId={me.id}
              serverId={serverId}
              users={users}
              emojis={emojiMap}
              colors={nameColors}
              looks={looks}
              blurOf={blurOf}
              onWave={canWave && !waved.includes(item.id) ? wave : undefined}
              onAnswer={replyAllowed ? answer : undefined}
              onSwipeReply={swipeReply}
              onSuggestQuestion={serverId && !archived ? suggest : undefined}
              nameOf={nameOf}
              onLongPress={openActions}
              onOpenProfile={showProfile}
              onUserMenu={showUserMenu}
              onShowReactions={showReactions}
              onOpenThread={openThread}
              onToggleReaction={archived ? noop : toggleReaction}
              archived={archived}
              onOpenImage={openImage}
              onImageMenu={openImageMenu}
              onJumpTo={jumpTo}
              onRetry={retry}
              onDiscard={discard}
            />
          </View>
          {row?.divider && (
            <View style={styles.newLine} accessibilityRole="header">
              <View style={styles.newLineRule} />
              <Text style={styles.newLineText}>{upper(t('chat.newMessages'))}</Text>
            </View>
          )}
          {row?.newDay && (
            <View style={styles.day} accessibilityRole="header">
              <View style={styles.dayLine} />
              <Text style={styles.dayText}>{formatDay(item.createdAt)}</Text>
              <View style={styles.dayLine} />
            </View>
          )}
        </>
      );
    },
    [
      meta,
      highlighted,
      styles,
      me.id,
      serverId,
      users,
      emojiMap,
      nameColors,
      looks,
      blurOf,
      canWave,
      waved,
      wave,
      replyAllowed,
      answer,
      swipeReply,
      archived,
      suggest,
      nameOf,
      openActions,
      showProfile,
      showUserMenu,
      showReactions,
      openThread,
      toggleReaction,
      openImage,
      openImageMenu,
      jumpTo,
      retry,
      discard,
      t,
    ],
  );

  const target = actionsFor && isStored(actionsFor) ? actionsFor : null;
  const own = target?.author?.id === me.id;
  const canEdit = own && !archived;
  // MANAGE_MESSAGES in a server; in DMs only one's own messages can go.
  const canModerate = serverId !== null && canPin;
  const canPublish =
    !!target &&
    !archived &&
    channel?.type === 'ANNOUNCEMENT' &&
    !parentId &&
    !target.publishedAt &&
    !target.poll &&
    !target.forward &&
    (canModerate || (own && channelCan(Permission.SEND_MESSAGES)));
  const closeActions = () => setActionsFor(null);
  const reactionsMessage = reactionsFor && list.find((m) => m.id === reactionsFor.messageId);
  const showAttach = !editing;
  // A 1:1 DM opens with the other person, like a profile.
  const dmOthers = serverId === null ? [...users.values()].filter((u) => u.id !== me.id) : [];
  const dmPartner = dmOthers.length === 1 ? dmOthers[0] : undefined;
  const composerEmojis = useMemo(() => [...(emojis ?? []), ...otherEmojis], [emojis, otherEmojis]);

  return (
    <KeyboardAvoidingView behavior="padding" style={styles.root}>
      <View style={styles.root}>
        {messages.isPending ? (
          <View style={{ flex: 1, justifyContent: 'flex-end' }}>
            <MessageSkeleton />
          </View>
        ) : messages.isError ? (
          <Centered>
            <ErrorText>
              {t('chat.messagesFailed')} {errorText(messages.error)}
            </ErrorText>
            <TextLink onPress={() => void messages.refetch()}>{t('actions.retry')}</TextLink>
          </Centered>
        ) : (
          <FlatList
            ref={listRef}
            inverted
            data={list}
            keyExtractor={(m) => m.id}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="interactive"
            contentContainerStyle={styles.listContent}
            onEndReachedThreshold={0.5}
            onEndReached={() => {
              if (messages.hasNextPage && !messages.isFetchingNextPage && !messages.isFetchNextPageError) fetchOlder();
            }}
            onViewableItemsChanged={onViewableItemsChanged}
            onScroll={trackScroll}
            onMomentumScrollEnd={trackScroll}
            scrollEventThrottle={100}
            onScrollToIndexFailed={({ index, averageItemLength }) => {
              listRef.current?.scrollToOffset({ offset: index * averageItemLength, animated: false });
              setTimeout(() => listRef.current?.scrollToIndex({ index, viewPosition: 0.5, animated: true }), 100);
            }}
            renderItem={renderItem}
            // A few screens around the visible ones stay mounted; older rows unmount as they scroll away.
            initialNumToRender={15}
            maxToRenderPerBatch={10}
            windowSize={9}
            removeClippedSubviews
            showsVerticalScrollIndicator={false}
            ListFooterComponent={
              messages.isFetchingNextPage ? (
                <MessageSkeleton rows={2} />
              ) : messages.isFetchNextPageError ? (
                <View style={styles.olderError}>
                  <ErrorText>{t('chat.loadOlderFailed')}</ErrorText>
                  <TextLink onPress={fetchOlder}>{t('actions.retry')}</TextLink>
                </View>
              ) : !messages.hasNextPage ? (
                <View style={styles.start}>
                  {dmPartner ? (
                    <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={() => showProfile(dmPartner)} style={styles.startAvatar}>
                      <Avatar user={dmPartner} size={80} />
                    </Pressable>
                  ) : (
                    <View style={styles.startIcon}>
                      <Icon name={title.startsWith('#') ? 'hash' : 'chat'} size={28} color={colors.text} />
                    </View>
                  )}
                  <Text style={styles.startTitle}>{title}</Text>
                  {dmPartner && <Text style={styles.startHandle}>@{dmPartner.username}</Text>}
                  <Text style={styles.startText}>{startText}</Text>
                </View>
              ) : undefined
            }
          />
        )}
        {farBack && (
          <Animated.View
            entering={reduced ? undefined : FadeInDown.springify().damping(motion.settle.damping)}
            exiting={reduced ? undefined : FadeOutDown.duration(motion.exitMs)}
            style={styles.present}
          >
            <PressableScale
              accessibilityRole="button"
              onPress={() => listRef.current?.scrollToOffset({ offset: 0, animated: !reduced })}
              style={({ pressed }) => [styles.presentButton, pressed && { backgroundColor: colors.hover }]}
            >
              <Text style={styles.presentText}>{t('chat.jumpToPresent')}</Text>
              <Icon name="arrowDown" size={16} color={colors.text} />
            </PressableScale>
          </Animated.View>
        )}
      </View>
      {showUnreadBar && (
        <View style={styles.unreadBar}>
          <Pressable
            accessibilityRole="button"
            onPress={() => listRef.current?.scrollToIndex({ index: firstUnreadIndex, viewPosition: 0.5, animated: true })}
            style={({ pressed }) => [styles.unreadBarJump, pressed && { backgroundColor: colors.accentPressed }]}
          >
            <Text numberOfLines={1} style={styles.unreadBarText}>
              {t(unreadLoaded ? 'chat.unreadBar' : 'chat.unreadBarMore', {
                count: unreadRows.length,
                since: sameDay(firstUnread.createdAt, new Date().toISOString()) ? formatTime(firstUnread.createdAt) : formatDateTime(firstUnread.createdAt),
              })}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setUnreadBarClosed(true);
              if (!held || !unread?.lastMessageId) return;
              releaseUnread(channelId);
              void markRead(channelId, unread.lastMessageId);
            }}
            style={({ pressed }) => [styles.unreadBarRead, pressed && { backgroundColor: colors.accentPressed }]}
          >
            <Text style={[styles.unreadBarText, { fontFamily: fonts.bold }]}>{t('chat.markRead')}</Text>
          </Pressable>
        </View>
      )}

      <View
        style={[
          styles.composerArea,
          (replyTo || editing) && styles.composerAttached,
          { paddingBottom: keyboardOpen ? space.sm : Math.max(insets.bottom, space.sm) },
        ]}
      >
        {typingText.length > 0 && (
          <View style={styles.typingRow} accessibilityLiveRegion="polite">
            <View style={styles.typingDots}>
              {[0, 1, 2].map((i) => (
                <TypingDot key={i} delay={i * 160} />
              ))}
            </View>
            <Text style={[styles.typing, styles.typingName]} numberOfLines={1}>
              {typingText}
            </Text>
          </View>
        )}
        {(replyTo || editing) && (
          <View style={styles.contextBar}>
            <Icon name={editing ? 'pencil' : 'reply'} size={16} color={colors.faint} />
            <Text numberOfLines={1} style={styles.contextText}>
              {editing
                ? t('chat.editing')
                : t('chat.replyingTo', {
                    name:
                      replyTo?.system?.type === 'DAILY_QUESTION'
                        ? t('rituals.question.title')
                        : replyTo?.author
                          ? nameOf(replyTo.author)
                          : (replyTo?.webhook?.name ?? t('chat.deletedUser')),
                  })}
            </Text>
            {!editing && replyTo?.author && replyTo.author.id !== me.id && (
              <Pressable
                accessibilityRole="switch"
                accessibilityLabel={t('chat.replyPing')}
                accessibilityState={{ checked: unpingedReply !== replyTo.id }}
                hitSlop={8}
                onPress={() => setUnpingedReply(unpingedReply === replyTo.id ? null : replyTo.id)}
                style={({ pressed }) => [styles.replyPing, pressed && { backgroundColor: colors.hover }]}
              >
                <Text style={[styles.replyPingText, unpingedReply !== replyTo.id && { color: colors.accent }]}>
                  {t(unpingedReply === replyTo.id ? 'chat.replyPingOff' : 'chat.replyPingOn')}
                </Text>
              </Pressable>
            )}
            <IconButton
              icon="close"
              size={16}
              label={editing ? t('chat.cancelEdit') : t('chat.cancelReply')}
              onPress={editing ? cancelEdit : () => setReplyTo(null)}
            />
          </View>
        )}
        {uploads.length > 0 && (
          <View style={styles.uploads}>
            {uploads.map((u) => (
              <View key={u.key} style={styles.upload}>
                {u.image ? (
                  <CachedImage source={{ uri: u.uri }} contentFit="cover" style={[styles.uploadImage, u.error !== undefined && { opacity: 0.4 }]} />
                ) : (
                  <View style={[styles.uploadImage, styles.uploadFile, u.error !== undefined && { opacity: 0.4 }]}>
                    <Icon name="file" size={22} color={colors.muted} />
                    <Text numberOfLines={1} style={styles.uploadName}>{u.name}</Text>
                  </View>
                )}
                {!u.attachment && !u.error && <ActivityIndicator style={styles.uploading} color={colors.white} />}
                {u.image && u.attachment && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: u.name.startsWith(SPOILER_PREFIX) }}
                    accessibilityLabel={t('serverAdmin.media.markSpoiler')}
                    onPress={() => void toggleSpoiler(u)}
                    hitSlop={6}
                    style={[styles.spoilerChip, u.name.startsWith(SPOILER_PREFIX) && styles.spoilerChipOn]}
                  >
                    <Text style={[styles.spoilerChipText, u.name.startsWith(SPOILER_PREFIX) && styles.spoilerChipTextOn]}>{t('serverAdmin.media.spoiler')}</Text>
                  </Pressable>
                )}
                {u.attachment?.contentType.startsWith('image/') && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('chatExtras.alt.edit', { name: u.name })}
                    onPress={() => setAltFor({ attachments: [u.attachment!], uploadKey: u.key })}
                    hitSlop={6}
                    style={styles.uploadAlt}
                  >
                    <Text style={[styles.uploadAltText, !u.attachment.description && { color: colors.muted }]}>ALT</Text>
                  </Pressable>
                )}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('chat.removeFile', { name: u.name })}
                  onPress={() => setUploads((current) => current.filter((x) => x.key !== u.key))}
                  hitSlop={8}
                  style={styles.uploadRemove}
                >
                  <Icon name="close" size={12} color={colors.text} />
                </Pressable>
              </View>
            ))}
          </View>
        )}
        {uploads.flatMap((u) => (u.error ? [u] : [])).map((u) => (
          <ErrorText key={u.key}>{t('chat.uploadFailed', { name: u.name, reason: u.error })}</ErrorText>
        ))}
        {commandError && <ErrorText>{commandError}</ErrorText>}
        {scheduledHere.length > 0 && (
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push({ pathname: '/inbox', params: { tab: 'scheduled' } })}
            style={styles.scheduledBar}
          >
            <Icon name="clock" size={14} color={colors.muted} />
            <Text style={styles.typing}>{t('organize.scheduled.bar', { count: scheduledHere.length })}</Text>
          </Pressable>
        )}
        {canSend && !timedOut && slowModeSeconds > 0 && (
          <Text style={styles.typing} numberOfLines={1}>
            {slowModeLeft > 0
              ? t('chatExtras.slowModeWait', { time: remaining(slowModeLeft) })
              : t('chatExtras.slowMode', { time: remaining(slowModeSeconds * 1000) })}
          </Text>
        )}
        {canSend && timedOut ? (
          <Text style={styles.readOnly}>{t('chatExtras.timedOut', { time: remaining(timeoutLeft) })}</Text>
        ) : canSend && recording ? (
          <VoiceRecorder onDone={(r) => void sendRecording(r)} onCancel={() => setRecording(false)} />
        ) : canSend ? (
          <Composer
            ref={composer}
            channelId={channelId}
            placeholder={placeholder}
            editing={editing !== null}
            showAttach={showAttach}
            canAttach={canAttach}
            blocked={blocked}
            slowModeWait={slowModeLeft > 0}
            hasAttachments={ready.length > 0}
            users={users}
            nameOf={nameOf}
            canMentionEveryone={channelCan(Permission.MENTION_EVERYONE)}
            mentionRoles={mentionRoles}
            emojis={composerEmojis}
            builtins={builtins}
            commands={commands}
            onTyped={clearCommandError}
            onSend={() => void send()}
            onAttach={() => setPanel('attach')}
            onEmoji={() => setPanel('emoji')}
            onRecord={() => setRecording(true)}
            onBuiltin={(command) => void runBuiltin(command, '')}
            onCommand={(command, leaf) => void openCommand(command, leaf)}
          />
        ) : (
          archived ? (
            <View accessibilityLiveRegion="polite" style={styles.archived}>
              <Icon name="archive" size={16} color={colors.faint} />
              <Text style={styles.archivedText}>{t('serverAdmin.archive.bar')}</Text>
            </View>
          ) : (
            (readOnly ?? <Text style={styles.readOnly}>{t('chat.noWritePermission')}</Text>)
          )
        )}
      </View>

      <Sheet visible={target !== null} onClose={closeActions}>
        {target && (
          <>
            <View style={styles.sheetPreview}>
              <Avatar user={target.author ?? { username: target.webhook?.name ?? '?', avatarUrl: null }} size={24} />
              <Text numberOfLines={2} style={styles.sheetPreviewText}>
                <Text style={styles.sheetPreviewName}>
                  {target.author ? nameOf(target.author) : (target.webhook?.name ?? t('chat.deletedUser'))}{' '}
                </Text>
                {plainSnippet(target.content, users, t('chat.unknownUser')) || target.sticker?.name || t('chat.attachmentOnly')}
              </Text>
            </View>
            {reactAllowed && (
              <View style={styles.quickReactions}>
                {quickReactions().map((emoji) => {
                  const mine = target.reactions.some((r) => r.emoji === emoji && r.userIds.includes(me.id));
                  return (
                    <PressableScale
                      key={emoji}
                      scaleTo={0.92}
                      accessibilityRole="button"
                      accessibilityState={{ selected: mine }}
                      accessibilityLabel={emoji}
                      onPress={() => {
                        if (!mine) rememberEmoji(emoji);
                        toggleReaction(target, emoji, mine);
                        closeActions();
                      }}
                      style={({ pressed }) => [styles.quickReaction, mine && styles.quickReactionMine, pressed && { backgroundColor: colors.hover }]}
                    >
                      <Text style={styles.quickReactionText}>{emoji}</Text>
                    </PressableScale>
                  );
                })}
                <PressableScale
                  scaleTo={0.92}
                  accessibilityRole="button"
                  accessibilityLabel={t('chat.moreReactions')}
                  onPress={() => {
                    closeActions();
                    setReactingTo({ message: target, burst: false });
                  }}
                  style={({ pressed }) => [styles.quickReaction, pressed && { backgroundColor: colors.hover }]}
                >
                  <Icon name="smile" size={22} color={colors.muted} />
                </PressableScale>
              </View>
            )}
            <SheetScroll>
              {/* The actions people use most come first, so they fit without scrolling. */}
              <SheetGroup>
                {replyAllowed && (
                  <SheetItem
                    icon="reply"
                    label={t('chat.reply')}
                    onPress={() => {
                      closeActions();
                      answer(target);
                    }}
                  />
                )}
                {canEdit && target.content.length > 0 && (
                  <SheetItem
                    icon="pencil"
                    label={t('chat.edit')}
                    onPress={() => {
                      closeActions();
                      startEdit(target);
                    }}
                  />
                )}
                {target.content.length > 0 && (
                  <SheetItem
                    icon="copy"
                    label={t('chat.copyText')}
                    onPress={() => {
                      closeActions();
                      void copyText(decodeMentions(target.content, users));
                    }}
                  />
                )}
                {canPin && !archived && (
                  <SheetItem
                    icon="pin"
                    label={target.pinnedAt ? t('chat.unpin') : t('chat.pin')}
                    onPress={() => {
                      closeActions();
                      setPinned(channelId, target.id, !target.pinnedAt).catch((err: unknown) => Alert.alert(t('chat.pin'), errorText(err)));
                    }}
                  />
                )}
                {(canEdit || canModerate) && (
                  <SheetItem
                    icon="trash"
                    label={t('chat.delete')}
                    danger
                    onPress={() => {
                      closeActions();
                      confirmDelete(target);
                    }}
                  />
                )}
              </SheetGroup>
              <SheetGroup>
                <SheetItem
                  icon="forward"
                  label={t('forward.action')}
                  onPress={() => {
                    closeActions();
                    router.push({ pathname: '/forward', params: { channelId, messageId: target.id } });
                  }}
                />
                {threadAllowed && !target.thread && (
                  <SheetItem
                    icon="thread"
                    label={t('threads.create')}
                    onPress={() => {
                      closeActions();
                      setThreadName(plainSnippet(target.content, users, '').slice(0, 60));
                      setThreadFor({ starter: target });
                    }}
                  />
                )}
                {reactAllowed && (
                  <SheetItem
                    icon="sparkle"
                    label={t('organize.reactions.addSuper')}
                    onPress={() => {
                      closeActions();
                      setReactingTo({ message: target, burst: true });
                    }}
                  />
                )}
                {target.reactions.length > 0 && (
                  <SheetItem
                    icon="smile"
                    label={t('organize.reactions.view')}
                    onPress={() => {
                      closeActions();
                      const first = target.reactions[0]!;
                      setReactionsFor({ messageId: target.id, emoji: first.emoji, burst: first.burst });
                    }}
                  />
                )}
                <SheetItem
                  icon="bookmark"
                  label={savedIds?.has(target.id) ? t('chat.unsave') : t('chat.save')}
                  onPress={() => {
                    closeActions();
                    setSaved(target.id, !savedIds?.has(target.id)).catch((err: unknown) => Alert.alert(t('chat.save'), errorText(err)));
                  }}
                />
                <SheetItem
                  icon="clock"
                  label={t('organize.reminders.action')}
                  onPress={() => {
                    closeActions();
                    setRemindFor(target);
                  }}
                />
                <SheetItem
                  icon="mailUnread"
                  label={t('chatExtras.markUnread')}
                  onPress={() => {
                    closeActions();
                    const previous = list.slice(list.indexOf(target) + 1).find(isStored)?.id ?? null;
                    markUnread(channelId, target.id, previous).catch((err: unknown) => Alert.alert(t('chatExtras.markUnread'), errorText(err)));
                  }}
                />
                {messageApps.length > 0 && (
                  <SheetItem
                    icon="bot"
                    label={t('userMenu.apps')}
                    more
                    onPress={() => {
                      closeActions();
                      setAppsFor(target.id);
                    }}
                  />
                )}
                {canEdit && target.attachments.some((a) => a.contentType.startsWith('image/')) && (
                  <SheetItem
                    icon="image"
                    label={t('chatExtras.alt.menu')}
                    onPress={() => {
                      closeActions();
                      setAltFor({ attachments: target.attachments.filter((a) => a.contentType.startsWith('image/')) });
                    }}
                  />
                )}
                {canPublish && (
                  <SheetItem
                    icon="megaphone"
                    label={t('chatExtras.publish.action')}
                    onPress={() => {
                      closeActions();
                      confirmPublish(target);
                    }}
                  />
                )}
                {canAddToWiki && isStored(target) && (
                  <SheetItem
                    icon="book"
                    label={t('wiki.addTo.action')}
                    onPress={() => {
                      closeActions();
                      setWikiFor(target);
                    }}
                  />
                )}
              </SheetGroup>
              <SheetGroup>
                <SheetItem
                  icon="link"
                  label={t('chat.copyLink')}
                  onPress={() => {
                    closeActions();
                    void copyText(webLink(serverId === null ? { serverId: null, channelId } : { serverId, channelId, ...(parentId && { parentId }) }, target.id));
                  }}
                />
                <SheetItem
                  icon="copy"
                  label={t('chat.copyId')}
                  onPress={() => {
                    closeActions();
                    void copyText(target.id);
                  }}
                />
                {!own && target.author && (
                  <SheetItem
                    icon="flag"
                    label={t('report.message')}
                    danger
                    onPress={() => {
                      closeActions();
                      router.push({ pathname: '/report', params: { messageId: target.id } });
                    }}
                  />
                )}
              </SheetGroup>
            </SheetScroll>
          </>
        )}
      </Sheet>

      <Sheet visible={reactionsMessage != null} onClose={() => setReactionsFor(null)}>
        {reactionsFor && reactionsMessage && (
          <>
            <SheetHeader title={t('chat.reactions')} />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.reactionTabs}>
              {reactionsMessage.reactions.map((r) => {
                const image = customEmoji(r.emoji, emojiMap);
                const on = r.emoji === reactionsFor.emoji && r.burst === reactionsFor.burst;
                return (
                  <Pressable
                    key={`${r.burst ? 'b' : 'n'}${r.emoji}`}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: on }}
                    accessibilityLabel={
                      r.burst
                        ? t('organize.reactions.super', { emoji: r.emoji, count: r.count })
                        : t('chat.reactionLabel', { emoji: r.emoji, count: r.count })
                    }
                    onPress={() => setReactionsFor({ messageId: reactionsMessage.id, emoji: r.emoji, burst: r.burst })}
                    style={[styles.reactionTab, on && styles.reactionTabOn]}
                  >
                    {image ? <Image source={{ uri: absoluteUrl(image) }} style={styles.reactionTabImage} /> : <Text style={styles.reactionTabEmoji}>{r.emoji}</Text>}
                    {r.burst && <Icon name="sparkle" size={12} color={colors.accent} />}
                    <Text style={[styles.reactionTabCount, on && { color: colors.accent }]}>{r.count}</Text>
                  </Pressable>
                );
              })}
            </ScrollView>
            <ReactorList
              key={`${reactionsFor.burst ? 'b' : 'n'}${reactionsFor.emoji}`}
              channelId={channelId}
              messageId={reactionsMessage.id}
              emoji={reactionsFor.emoji}
              burst={reactionsFor.burst}
              count={reactionsMessage.reactions.find((r) => r.emoji === reactionsFor.emoji && r.burst === reactionsFor.burst)?.count ?? 0}
              nameOf={nameOf}
              onOpen={(user) => {
                setReactionsFor(null);
                openProfile(user.id, serverId);
              }}
              onMenu={showUserMenu}
            />
          </>
        )}
      </Sheet>

      <Sheet visible={panel === 'attach'} onClose={() => setPanel(null)}>
        {canAttach && (
          <RecentPhotos
            selected={uploads.map((u) => u.uri)}
            full={uploads.length >= imagesPerMessage}
            onToggle={(photo) => {
              const added = uploads.find((u) => u.uri === photo.uri);
              if (added) setUploads((current) => current.filter((u) => u.key !== added.key));
              else void addUploads([photo]);
            }}
            onCamera={() => {
              setPanel(null);
              void takePhoto();
            }}
            onGallery={() => {
              setPanel(null);
              void pickImages();
            }}
          />
        )}
        {canAttach && uploads.length > 0 && (
          <View style={styles.attachSend}>
            <Button
              title={t('chatExtras.attach.send', { count: uploads.length })}
              busy={uploading}
              disabled={slowModeLeft > 0}
              onPress={() => {
                setPanel(null);
                void send();
              }}
            />
          </View>
        )}
        <SheetGroup>
          {canAttach && uploads.length < imagesPerMessage && (
            <SheetItem
              icon="file"
              label={t('chat.addFile')}
              onPress={() => {
                setPanel(null);
                void pickFiles();
              }}
            />
          )}
          {canAttach && gifsEnabled && (
            <SheetItem
              leading={
                <View style={styles.gifIcon}>
                  <Text style={styles.gifIconText}>GIF</Text>
                </View>
              }
              label={t('gif.title')}
              onPress={() => {
                setGifQuery('');
                setPanel('gif');
              }}
            />
          )}
          <SheetItem icon="sticker" label={t('chatExtras.stickers.button')} onPress={() => setPanel('sticker')} />
          <SheetItem
            icon="clock"
            label={t('organize.scheduled.action')}
            onPress={() => {
              setPanel(null);
              if (!currentText().trim() || uploads.length > 0) return void setCommandError(t('organize.scheduled.needText'));
              setCommandError(null);
              setScheduling(true);
            }}
          />
          <SheetItem
            icon="poll"
            label={t('poll.create')}
            onPress={() => {
              setPanel(null);
              router.push({ pathname: '/poll', params: { channelId } });
            }}
          />
          <SheetItem icon="calendar" label={t('chatExtras.timestamp.menu')} onPress={() => setPanel('timestamp')} />
        </SheetGroup>
      </Sheet>
      <TimestampSheet
        visible={panel === 'timestamp'}
        onClose={() => setPanel(null)}
        onInsert={(markup) => {
          setPanel(null);
          const text = currentText();
          const caret = composer.current?.caret() ?? text.length;
          const gap = caret > 0 && !/\s/.test(text[caret - 1] ?? '') ? ' ' : '';
          replaceText(`${text.slice(0, caret)}${gap}${markup} ${text.slice(caret)}`, caret + gap.length + markup.length + 1);
        }}
      />
      <AltTextSheet
        channelId={channelId}
        attachments={altFor?.attachments ?? null}
        onClose={() => setAltFor(null)}
        onSaved={(saved) => {
          if (altFor?.uploadKey) setUploads((current) => current.map((u) => (u.key === altFor.uploadKey ? { ...u, attachment: saved } : u)));
        }}
      />
      <EmojiPicker
        visible={panel === 'emoji' || reactingTo !== null}
        onClose={() => {
          setPanel(null);
          setReactingTo(null);
        }}
        serverEmojis={emojis ?? []}
        otherEmojis={otherEmojis}
        onPick={(emoji) => {
          setPanel(null);
          if (reactingTo) {
            setReactingTo(null);
            const own = reactingTo.message.reactions.find((r) => r.emoji === emoji && r.userIds.includes(me.id));
            // An emoji already given stays, unless a normal one is turned into a super one.
            if (!own || (reactingTo.burst && !own.burst)) toggleReaction(reactingTo.message, emoji, false, reactingTo.burst);
            return;
          }
          const text = currentText();
          replaceText(`${text}${text && !text.endsWith(' ') ? ' ' : ''}${decodeEmoji(emoji, allEmojis)} `);
        }}
      />
      <GifPicker
        visible={panel === 'gif'}
        initialQuery={gifQuery}
        onClose={() => setPanel(null)}
        onPick={(gif, query) => {
          setPanel(null);
          sendGif(channelId, gif, query).catch((err: unknown) => Alert.alert(t('gif.title'), errorText(err)));
        }}
      />
      {commandForm && serverId !== null && (
        <CommandSheet
          key={`${commandForm.command.id}:${commandPath(commandForm.command.name, commandForm.leaf)}`}
          command={commandForm.command}
          leaf={commandForm.leaf}
          typed={commandForm.typed}
          channelId={channelId}
          serverId={serverId}
          users={users}
          nameOf={nameOf}
          onClose={() => setCommandForm(null)}
        />
      )}
      <StickerPicker
        visible={panel === 'sticker'}
        serverId={serverId}
        disabled={blocked}
        onClose={() => setPanel(null)}
        onPick={(sticker) => {
          setPanel(null);
          void send(sticker);
        }}
      />
      <Sheet visible={appsFor !== null} onClose={() => setAppsFor(null)}>
        <SheetHeader title={t('userMenu.apps')} />
        <SheetGroup>
          {appsFor && <AppCommandItems commands={messageApps} channelId={channelId} targetId={appsFor} onDone={() => setAppsFor(null)} />}
        </SheetGroup>
      </Sheet>
      <Sheet visible={remindFor !== null} onClose={() => setRemindFor(null)}>
        <SheetHeader title={t('organize.reminders.title')} />
        <SheetGroup>
          {reminderPresets.map((preset) => (
            <SheetItem
              key={preset}
              icon="clock"
              label={t(`organize.reminders.presets.${preset}`)}
              onPress={() => {
                if (remindFor) remind(remindFor, presetTime(preset));
                setRemindFor(null);
              }}
            />
          ))}
          <SheetItem
            icon="calendar"
            label={t('organize.reminders.custom')}
            onPress={() => {
              setRemindCustom(remindFor);
              setRemindFor(null);
            }}
          />
        </SheetGroup>
      </Sheet>
      {serverId && <SuggestQuestionSheet serverId={serverId} visible={suggesting} onClose={() => setSuggesting(false)} />}
      <DateTimeSheet
        key={remindCustom ? `remind-${remindCustom.id}` : 'remind'}
        visible={remindCustom !== null}
        title={t('organize.reminders.title')}
        value={presetTime('1h')}
        onClose={() => setRemindCustom(null)}
        onPick={(at) => {
          if (remindCustom) remind(remindCustom, at);
          setRemindCustom(null);
        }}
      />
      <DateTimeSheet
        key={scheduling ? 'schedule-open' : 'schedule'}
        visible={scheduling}
        title={t('organize.scheduled.title')}
        value={presetTime('1h')}
        onClose={() => setScheduling(false)}
        onPick={(at) => {
          setScheduling(false);
          schedule(at);
        }}
      />
      {serverId && (
        <AddToWikiSheet
          serverId={serverId}
          message={wikiFor}
          link={wikiFor ? webLink({ serverId, channelId, ...(parentId && { parentId }) }, wikiFor.id) : ''}
          onClose={() => setWikiFor(null)}
        />
      )}
      <Sheet visible={threadFor !== null} onClose={() => setThreadFor(null)}>
        <View style={styles.threadSheet}>
          <Text style={styles.threadTitle}>{t('threads.create')}</Text>
          <TextInput
            value={threadName}
            onChangeText={setThreadName}
            placeholder={t('threads.namePlaceholder')}
            placeholderTextColor={colors.faint}
            selectionColor={colors.accent}
            cursorColor={colors.accent}
            maxLength={100}
            autoFocus
            accessibilityLabel={t('threads.name')}
            style={styles.threadInput}
          />
          <Button
            title={t('threads.create')}
            disabled={!threadName.trim()}
            onPress={() => {
              const starter = threadFor?.starter;
              setThreadFor(null);
              createThread(channelId, threadName.trim(), starter?.id).then(
                (thread) => openThread(thread),
                (err: unknown) => Alert.alert(t('threads.create'), errorText(err)),
              );
            }}
          />
        </View>
      </Sheet>

      {viewing && (
        <ImageViewer
          key={viewing.attachment.id}
          images={viewableImages(viewing.message.attachments)}
          start={Math.max(0, viewableImages(viewing.message.attachments).findIndex((a) => a.id === viewing.attachment.id))}
          author={
            viewing.message.author ? nameOf(viewing.message.author) : (viewing.message.webhook?.name ?? t('chat.deletedUser'))
          }
          sentAt={viewing.message.createdAt}
          onClose={() => setViewing(null)}
          onMenu={(attachment) => setImageMenu({ message: viewing.message, attachment })}
          onReply={
            replyAllowed && isStored(viewing.message)
              ? () => {
                  setViewing(null);
                  answer(viewing.message);
                }
              : undefined
          }
        />
      )}
      <Sheet visible={imageMenu !== null} onClose={() => setImageMenu(null)}>
        {imageMenu && (
          <>
            <SheetHeader
              leading={<Icon name="image" size={22} color={colors.muted} />}
              title={imageMenu.attachment.filename}
              subtitle={t('chat.imageActions')}
            />
            <SheetGroup>
              {replyAllowed && isStored(imageMenu.message) && (
                <SheetItem
                  icon="reply"
                  label={t('chat.reply')}
                  onPress={() => {
                    setImageMenu(null);
                    setViewing(null);
                    answer(imageMenu.message);
                  }}
                />
              )}
              {viewing && (
                <SheetItem
                  icon="arrowRight"
                  label={t('chat.jump')}
                  onPress={() => {
                    setImageMenu(null);
                    setViewing(null);
                    jumpTo(imageMenu.message.id);
                  }}
                />
              )}
              <SheetItem
                icon="download"
                label={t('chatExtras.gallery.save')}
                onPress={() => {
                  setImageMenu(null);
                  saveImage(absoluteUrl(imageMenu.attachment.url), imageMenu.attachment.filename, imageMenu.attachment.contentType);
                }}
              />
              <SheetItem
                icon="external"
                label={t('chat.openOriginal')}
                onPress={() => {
                  setImageMenu(null);
                  void openWeb(absoluteUrl(imageMenu.attachment.url));
                }}
              />
              <SheetItem
                icon="copy"
                label={t('link.copy')}
                onPress={() => {
                  setImageMenu(null);
                  void copyText(absoluteUrl(imageMenu.attachment.url));
                }}
              />
              <SheetItem
                icon="share"
                label={t('link.share')}
                onPress={() => {
                  setImageMenu(null);
                  void shareText(absoluteUrl(imageMenu.attachment.url));
                }}
              />
            </SheetGroup>
          </>
        )}
      </Sheet>
    </KeyboardAvoidingView>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  scheduledBar: { flexDirection: 'row', alignItems: 'center', gap: space.xs, alignSelf: 'flex-start', paddingVertical: 2 },
  root: { flex: 1 },
  unreadBar: {
    position: 'absolute',
    top: space.sm,
    left: space.md,
    right: space.md,
    flexDirection: 'row',
    alignItems: 'stretch',
    minHeight: 36,
    borderRadius: radius.pill,
    backgroundColor: colors.accent,
    overflow: 'hidden',
  },
  unreadBarJump: { flex: 1, justifyContent: 'center', paddingLeft: space.lg, paddingRight: space.md },
  unreadBarRead: { justifyContent: 'center', paddingLeft: space.md, paddingRight: space.lg },
  unreadBarText: { color: colors.accentFg, fontSize: font.sm, fontFamily: fonts.medium },
  day: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, marginTop: space.xl, marginBottom: space.xs },
  dayLine: { flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: colors.fieldBorder },
  dayText: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.semibold },
  olderError: { alignItems: 'center', gap: space.xs, padding: space.lg },
  start: { paddingHorizontal: space.lg, paddingTop: space.xl * 2, paddingBottom: space.sm, gap: space.xs },
  startIcon: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.raised,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: space.sm,
  },
  startAvatar: { alignSelf: 'flex-start', marginBottom: space.sm },
  startTitle: { color: colors.text, fontSize: 24, fontFamily: fonts.bold },
  startHandle: { color: colors.muted, fontSize: font.base, fontFamily: fonts.medium },
  startText: { color: colors.muted, fontSize: font.base, fontFamily: fonts.regular, lineHeight: 21 },
  highlighted: { backgroundColor: colors.hover },
  // The list is inverted: paddingTop is the room between the newest message and the composer.
  listContent: { paddingTop: space.xl, paddingBottom: space.sm },
  composerArea: { paddingHorizontal: space.md, paddingTop: space.sm, gap: space.xs },
  attachSend: { paddingHorizontal: space.lg, paddingBottom: space.md },
  gifIcon: { width: 22, height: 22, borderRadius: radius.sm, borderWidth: 1.75, borderColor: colors.muted, alignItems: 'center', justifyContent: 'center' },
  gifIconText: { color: colors.muted, fontSize: 8, fontFamily: fonts.bold },
  typing: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.medium, paddingHorizontal: space.xs },
  typingRow: { flexDirection: 'row', alignItems: 'center', paddingLeft: space.sm },
  typingName: { flexShrink: 1 },
  typingDots: { flexDirection: 'row', alignItems: 'center', gap: 3, height: 16 },
  typingDot: { width: 5, height: 5, borderRadius: 2.5, backgroundColor: colors.muted },
  present: { position: 'absolute', bottom: space.sm, right: space.md },
  presentButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    height: 36,
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    backgroundColor: colors.raised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.fieldBorder,
  },
  presentText: { color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold },
  composerAttached: { backgroundColor: colors.surface, borderTopLeftRadius: radius.card, borderTopRightRadius: radius.card },
  contextBar: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingLeft: space.xs, minHeight: 36 },
  contextText: { flex: 1, color: colors.muted, fontSize: font.sm, fontFamily: fonts.medium },
  replyPing: { paddingHorizontal: space.sm, paddingVertical: space.xs, borderRadius: radius.pill },
  replyPingText: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.bold },
  uploads: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, paddingVertical: space.xs },
  upload: { width: 72, height: 72 },
  spoilerChip: { position: 'absolute', left: 4, top: 4, borderRadius: radius.sm, paddingHorizontal: 4, backgroundColor: colors.scrim },
  spoilerChipOn: { backgroundColor: colors.accent },
  spoilerChipText: { color: colors.white, fontSize: 10, fontFamily: fonts.bold },
  spoilerChipTextOn: { color: colors.accentFg },
  uploadImage: { width: 72, height: 72, borderRadius: radius.xl, backgroundColor: colors.sunken },
  uploading: { ...StyleSheet.absoluteFill, borderRadius: radius.xl, backgroundColor: colors.scrim },
  uploadAlt: { position: 'absolute', left: 4, bottom: 4, borderRadius: radius.sm, backgroundColor: colors.scrim, paddingHorizontal: 4, paddingVertical: 1 },
  uploadAltText: { color: colors.white, fontSize: 10, fontFamily: fonts.bold },
  uploadRemove: {
    position: 'absolute',
    top: -6,
    right: -6,
    backgroundColor: colors.raised,
    borderRadius: 11,
    width: 22,
    height: 22,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.border,
  },
  newLine: { flexDirection: 'row', alignItems: 'center', paddingLeft: space.lg, paddingRight: space.md, marginTop: space.lg, marginBottom: space.xs },
  newLineRule: { flex: 1, height: 1, backgroundColor: colors.danger },
  newLineText: {
    color: colors.danger,
    backgroundColor: colors.dangerSoft,
    fontSize: 11,
    fontFamily: fonts.bold,
    letterSpacing: 0.4,
    borderRadius: radius.pill,
    paddingHorizontal: space.sm,
    paddingVertical: 2,
    overflow: 'hidden',
  },
  uploadFile: { alignItems: 'center', justifyContent: 'center', gap: 2, paddingHorizontal: 4, backgroundColor: colors.raised },
  uploadName: { color: colors.muted, fontSize: 10, fontFamily: fonts.medium },
  threadSheet: { paddingHorizontal: space.lg, paddingBottom: space.sm, gap: space.md },
  threadTitle: { color: colors.text, fontSize: font.lg, fontFamily: fonts.bold, paddingHorizontal: space.xs },
  threadInput: {
    minHeight: 48,
    backgroundColor: colors.field,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.lg,
    paddingHorizontal: space.md,
    color: colors.text,
    fontSize: font.base,
    fontFamily: fonts.regular,
  },
  readOnly: { color: colors.faint, fontSize: font.sm, fontFamily: fonts.regular, textAlign: 'center', padding: space.md },
  archived: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm, padding: space.md },
  archivedText: { flexShrink: 1, color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19 },
  sheetPreview: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.xl, paddingVertical: space.sm },
  sheetPreviewText: { flex: 1, color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular },
  sheetPreviewName: { color: colors.text, fontFamily: fonts.semibold },
  quickReactions: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: space.lg, paddingVertical: space.sm },
  quickReaction: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' },
  quickReactionMine: { backgroundColor: colors.accentSoft, borderWidth: 1, borderColor: colors.accent },
  quickReactionText: { fontSize: 22 },
  reactionTabs: { gap: space.sm, paddingHorizontal: space.lg, paddingBottom: space.xs },
  reactionTab: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 36, paddingHorizontal: space.md, borderRadius: 18, backgroundColor: colors.raised },
  reactionTabOn: { backgroundColor: colors.accentSoft, borderWidth: 1, borderColor: colors.accent },
  reactionTabEmoji: { fontSize: 17 },
  reactionTabImage: { width: 20, height: 20 },
  reactionTabCount: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.semibold },
  reactor: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 52, paddingHorizontal: space.lg },
  reactorsLoading: { padding: space.lg },
  reactorText: { flex: 1, minWidth: 0 },
  reactorName: { color: colors.text, fontSize: font.base, fontFamily: fonts.medium },
  reactorHandle: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular },
}));
