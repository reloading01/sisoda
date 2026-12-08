import {
  isKlipyGif,
  isSpoilerAttachment,
  JOIN_MESSAGE_VARIANTS,
  TEXT_PREVIEW_COLLAPSED_LINES,
  TEXT_PREVIEW_MAX_BYTES,
  TEXT_PREVIEW_MAX_LINES,
  textPreviewLanguage,
  type Attachment,
  type PublicUser,
  type ThreadSummary,
} from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { useEvent, useEventListener } from 'expo';
import { Image as ExpoImage } from 'expo-image';
import { createVideoPlayer, useVideoPlayer, VideoView, type VideoPlayer, type VideoThumbnail } from 'expo-video';
import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { toast } from '../dialog';
import { GestureDetector, GestureStateManager, usePanGesture } from 'react-native-gesture-handler';
import Animated, { interpolate, useAnimatedStyle, useSharedValue, withSequence, withSpring, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppearance, useLowData, useMediaAppearance } from '../appearance';
import { gradientColors, isStored, plainSnippet, removeMessage, type ChatMessage, type RoleLook } from '../chat';
import { absoluteUrl, apiUrl } from '../config';
import { formatBytes, formatCallLength, formatTime } from '../format';
import { upper } from '../i18n';
import { myRoleIds } from '../servers';
import { openLinkMenu } from '../sheets';
import { font, fonts, italic, makeStyles, motion, radius, space, useColors } from '../theme';
import { InviteCards } from './InviteCard';
import { highlight, Markdown, type EmojiMap } from './Markdown';
import { MessageComponents } from './MessageComponents';
import { CrosspostLabel, ForwardedMessage, LinkPreview, Poll, RichEmbed, ThreadChip, VoiceMessage } from './MessageExtras';
import { MessageSticker } from './Stickers';
import { Burst } from './Burst';
import { AnimatedImage, Avatar, BotBadge, Icon, IconButton, longPressFeedback, openWeb, RoleIconView, Slider, StackedModal, TagBadge, useReduceMotion, withHaptics } from './ui';

// Reactions with a server emoji are stored as <:name:id>; those of other servers load by id.
export function customEmoji(emoji: string, emojis: EmojiMap) {
  const id = /^<a?:[a-zA-Z0-9_]{2,32}:([0-9a-f-]{36})>$/.exec(emoji)?.[1];
  return id ? (emojis.get(id) ?? `/api/emojis/${id}/image`) : undefined;
}

const imageMaxWidth = 280;
const imageMaxHeight = 320;

// A message that is only a KLIPY media URL shows as the GIF, loaded from KLIPY as its terms require.
function KlipyGif({ url }: { url: string }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const { autoplayGifs } = useMediaAppearance();
  const [ratio, setRatio] = useState(1);
  const width = Math.min(imageMaxWidth, imageMaxHeight * ratio);
  return (
    <ExpoImage
      source={{ uri: url }}
      autoplay={autoplayGifs}
      contentFit="contain"
      accessibilityLabel={t('gif.alt')}
      onLoad={(e) => setRatio(e.source.width / Math.max(1, e.source.height))}
      style={[styles.image, { width, height: width / ratio }]}
    />
  );
}
const avatarSize = 40;
// Compact rows have no avatars; the gutter holds the time instead, like the web.
const compactGutter = 44;
// Space above a new message group: comfortable, then compact.
const headGaps = { tight: [space.xs, 0], normal: [space.md, space.xs], wide: [space.xl, space.sm] } as const;
const ownHost = new URL(apiUrl).host;

const isOwnSite = (raw: string) => {
  try {
    return [ownHost, 'sisoda.app'].includes(new URL(raw).host);
  } catch {
    return false;
  }
};

// The start of a text file through a range request, like the web; null for a binary file.
async function readTextStart(url: string) {
  const response = await fetch(url, { headers: { Range: `bytes=0-${TEXT_PREVIEW_MAX_BYTES - 1}` } });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const text = (await response.text()).slice(0, TEXT_PREVIEW_MAX_BYTES);
  if (text.includes('\u0000')) return null;
  return text.replace(/\r\n?/g, '\n').replace(/[\u0001-\u0008\u000B-\u001F\u007F]/g, '');
}

function TextPreview({ attachment, fallback }: { attachment: Attachment; fallback: ReactNode }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const scale = useAppearance().fontScale;
  const [expanded, setExpanded] = useState(false);
  const url = absoluteUrl(attachment.url);
  const text = useQuery({ queryKey: ['file-preview', attachment.id], queryFn: () => readTextStart(url), staleTime: Infinity });
  if (text.isError || text.data === null) return fallback;
  const cut = attachment.size > TEXT_PREVIEW_MAX_BYTES;
  const allLines = (text.data ?? '').split('\n');
  const lines = (cut ? allLines.slice(0, -1) : allLines).slice(0, TEXT_PREVIEW_MAX_LINES);
  const truncated = cut || allLines.length > TEXT_PREVIEW_MAX_LINES;
  const collapsible = lines.length > TEXT_PREVIEW_COLLAPSED_LINES;
  const shown = (expanded ? lines : lines.slice(0, TEXT_PREVIEW_COLLAPSED_LINES)).join('\n');
  return (
    <View style={styles.textFile}>
      <View style={styles.textFileHead}>
        <Text numberOfLines={1} style={styles.textFileName}>{attachment.filename}</Text>
        <Text style={styles.fileSize}>{formatBytes(attachment.size)}</Text>
        <Pressable accessibilityRole="link" onPress={() => void openWeb(url)} hitSlop={6} style={styles.textFileAction}>
          <Text style={styles.textFileActionText}>{t('chatExtras.filePreview.download')}</Text>
        </Pressable>
      </View>
      <ScrollView horizontal contentContainerStyle={{ padding: space.sm }}>
        <Text selectable style={[styles.textFileCode, { fontSize: font.sm * scale, lineHeight: 19 * scale }]}>
          {text.isPending ? t('chatExtras.filePreview.loading') : highlight(shown, textPreviewLanguage(attachment.filename) ?? 'text', colors)}
        </Text>
      </ScrollView>
      {(collapsible || (expanded && truncated)) && (
        <View style={styles.textFileFoot}>
          {collapsible && (
            <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded((e) => !e)} style={styles.textFileAction}>
              <Text style={styles.textFileActionText}>
                {expanded ? t('chatExtras.filePreview.collapse') : t('chatExtras.filePreview.expand', { count: lines.length })}
              </Text>
            </Pressable>
          )}
          {expanded && truncated && <Text style={styles.fileSize}>{t('chatExtras.filePreview.truncated')}</Text>}
        </View>
      )}
    </View>
  );
}

// Formats that can move; the web's list (messageContent.tsx).
const animatedTypes = new Set(['image/gif', 'image/webp', 'image/apng', 'image/png']);

function AttachmentView({
  attachment,
  blur,
  onOpenImage,
  onImageMenu,
}: {
  attachment: Attachment;
  blur: boolean;
  onOpenImage: (attachment: Attachment) => void;
  onImageMenu: (attachment: Attachment) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [revealed, setRevealed] = useState(false);
  const [requested, setRequested] = useState(false);
  const { autoplayGifs, spoilers, showAltText, fontScale } = useMediaAppearance();
  const deferred = useLowData() && !requested;
  const label = t('chat.openAttachment', { name: attachment.description ?? attachment.filename });
  const url = absoluteUrl(attachment.url);
  if (attachment.isVoiceMessage) return <VoiceMessage attachment={attachment} />;
  if (attachment.width && attachment.height) {
    const scale = Math.min(1, imageMaxWidth / attachment.width, imageMaxHeight / attachment.height);
    // A spoiler, or blurred by the server's media filter: the first tap only reveals it.
    const hidden = isSpoilerAttachment(attachment) ? 'spoiler' : blur ? 'sensitive' : null;
    const covered = hidden !== null && !revealed && !(hidden === 'spoiler' && spoilers === 'always');
    const description = attachment.description;
    const caption = showAltText ? description : null;
    const size = { width: attachment.width * scale, height: attachment.height * scale };
    if (deferred) {
      return (
        <Pressable
          accessibilityRole="imagebutton"
          accessibilityLabel={t('looks.lowData.loadImage', { name: attachment.description ?? attachment.filename, size: formatBytes(attachment.size) })}
          onPress={() => setRequested(true)}
          style={[styles.image, size, styles.deferred]}
        >
          <Text style={styles.coverText}>{t('looks.lowData.tapToLoad')}</Text>
          <Text style={styles.fileSize}>{formatBytes(attachment.size)}</Text>
        </Pressable>
      );
    }
    const image = (
      <Pressable
        accessibilityRole="imagebutton"
        accessibilityLabel={covered ? t(hidden === 'spoiler' ? 'serverAdmin.media.revealSpoiler' : 'serverAdmin.media.revealSensitive') : label}
        onPress={() => (covered ? setRevealed(true) : onOpenImage(attachment))}
        onLongPress={covered ? undefined : withHaptics(() => onImageMenu(attachment))}
      >
        {/* expo-image decodes at the size shown, not the upload's full resolution. */}
        <ExpoImage
          source={{ uri: url }}
          blurRadius={covered ? 40 : undefined}
          autoplay={autoplayGifs || !animatedTypes.has(attachment.contentType)}
          contentFit="cover"
          recyclingKey={attachment.id}
          style={[styles.image, size]}
        />
        {covered && (
          <View style={styles.cover}>
            <Text style={styles.coverText}>{t(hidden === 'spoiler' ? 'serverAdmin.media.spoiler' : 'serverAdmin.media.sensitive')}</Text>
          </View>
        )}
        {description && !caption && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('chatExtras.alt.show')}
            onPress={() => toast(description, true)}
            hitSlop={8}
            style={styles.altBadge}
          >
            <Text style={styles.altBadgeText}>ALT</Text>
          </Pressable>
        )}
      </Pressable>
    );
    if (!caption) return image;
    return (
      <View>
        {image}
        <Text style={[styles.altCaption, { fontSize: font.xs * fontScale }]}>{caption}</Text>
      </View>
    );
  }
  if (attachment.contentType.startsWith('video/')) return <VideoAttachment attachment={attachment} url={url} />;
  const extension = attachment.filename.includes('.') ? attachment.filename.split('.').pop()! : '';
  const card = (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={label}
      onPress={() => void openWeb(url)}
      onLongPress={withHaptics(() => openLinkMenu(url))}
      style={({ pressed }) => [styles.file, pressed && { backgroundColor: colors.hover }]}
    >
      <View style={styles.fileType}>
        <Text style={styles.fileTypeText}>{extension.slice(0, 4).toLocaleUpperCase('en-US') || '?'}</Text>
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={styles.fileName}>{attachment.filename}</Text>
        <Text style={styles.fileSize}>{formatBytes(attachment.size)}</Text>
      </View>
      <Icon name="external" size={18} color={colors.faint} />
    </Pressable>
  );
  return textPreviewLanguage(attachment.filename) ? <TextPreview attachment={attachment} fallback={card} /> : card;
}

const videoSpeeds = [1, 1.25, 1.5, 2, 0.5] as const;
const videoClock = (seconds: number) => {
  const s = Math.max(0, Math.floor(seconds || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

// First frames, one per video for the session; a player made just for this reads the frame and goes.
const posters = new Map<string, Promise<VideoThumbnail | null>>();

function videoPoster(id: string, url: string) {
  let poster = posters.get(id);
  if (!poster) {
    const player = createVideoPlayer(url);
    poster = player
      .generateThumbnailsAsync(0, { maxWidth: imageMaxWidth * 2 })
      .then(
        ([frame]) => frame ?? null,
        (err: unknown) => {
          console.error('Reading a video frame failed', err);
          return null;
        },
      )
      .finally(() => player.release());
    posters.set(id, poster);
  }
  return poster;
}

function useVideoPoster(id: string, url: string) {
  const [poster, setPoster] = useState<VideoThumbnail | null>(null);
  useEffect(() => {
    let live = true;
    void videoPoster(id, url).then((frame) => live && setPoster(frame));
    return () => {
      live = false;
    };
  }, [id, url]);
  return poster;
}

// The poster comes from a short-lived player; the one that plays (and its decoder) exists only once someone taps play.
function VideoAttachment({ attachment, url }: { attachment: Attachment; url: string }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [started, setStarted] = useState(false);
  const poster = useVideoPoster(attachment.id, url);
  const aspect = poster && poster.width > 0 && poster.height > 0 ? poster.width / poster.height : 16 / 9;
  if (started) return <InlineVideo url={url} title={attachment.filename} aspect={aspect} poster={poster} />;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('chat.playVideo', { name: attachment.filename })}
      onPress={() => setStarted(true)}
      onLongPress={withHaptics(() => openLinkMenu(url))}
      style={[styles.video, styles.videoCover, { height: Math.min(imageMaxHeight, imageMaxWidth / aspect) }]}
    >
      {poster && <ExpoImage source={poster} contentFit="cover" style={StyleSheet.absoluteFill} />}
      <View style={styles.videoPlay}>
        <Icon name="play" size={26} color={colors.white} />
      </View>
      <Text numberOfLines={1} style={styles.videoName}>
        {attachment.filename} · {formatBytes(attachment.size)}
      </Text>
    </Pressable>
  );
}

// Plays in the message like Discord, with one control row under the picture; full screen moves the same
// player into a modal and back, so playback carries on where it was.
function InlineVideo({ url, title, aspect: posterAspect, poster }: { url: string; title: string; aspect: number; poster: VideoThumbnail | null }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const player = useVideoPlayer(null, (p) => {
    p.timeUpdateEventInterval = 0.25;
  });
  const [aspect, setAspect] = useState(posterAspect);
  const [fullscreen, setFullscreen] = useState(false);
  const [rendered, setRendered] = useState(false);
  const loading = useRef(false);
  // The source loads only once the view is on screen. Loaded earlier, the decoder starts on a stand-in
  // surface and must switch to the view's; decoders that can't switch (the emulator's VP8 one) stay black.
  const load = () => {
    if (loading.current) return;
    loading.current = true;
    requestAnimationFrame(() =>
      player.replaceAsync(url).then(
        () => player.play(),
        (err: unknown) => console.error('Loading the video failed', err),
      ),
    );
  };
  // A finished video shows its poster again: a view scrolled away and back has lost its last frame.
  const [ended, setEnded] = useState(false);
  useEventListener(player, 'playToEnd', () => setEnded(true));
  useEventListener(player, 'playingChange', ({ isPlaying }) => isPlaying && setEnded(false));
  useEventListener(player, 'sourceLoad', ({ availableVideoTracks }) => {
    const size = availableVideoTracks[0]?.size;
    if (size?.width && size.height) setAspect(size.width / size.height);
  });
  const height = Math.min(imageMaxHeight, imageMaxWidth / aspect);
  return (
    <View style={[styles.videoFrame, { width: imageMaxWidth }]}>
      <View style={{ height }} onLayout={load}>
        {!fullscreen && (
          <VideoView
            player={player}
            nativeControls={false}
            surfaceType="textureView"
            contentFit="contain"
            onFirstFrameRender={() => setRendered(true)}
            style={StyleSheet.absoluteFill}
          />
        )}
        {poster && (!rendered || ended) && <ExpoImage source={poster} contentFit="contain" style={StyleSheet.absoluteFill} />}
      </View>
      <VideoControls player={player} onFullscreen={() => setFullscreen(true)} />
      {fullscreen && (
        <StackedModal visible animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={() => setFullscreen(false)}>
          <View style={styles.viewer}>
            <View style={[styles.viewerBar, { paddingTop: insets.top + space.xs, paddingLeft: insets.left + space.xs, paddingRight: insets.right + space.xs }]}>
              <IconButton icon="close" label={t('actions.close')} color={colors.white} onPress={() => setFullscreen(false)} />
              <Text numberOfLines={1} style={styles.viewerTitle}>
                {title}
              </Text>
            </View>
            <VideoView player={player} nativeControls={false} surfaceType="textureView" contentFit="contain" style={{ flex: 1 }} />
            <VideoControls player={player} fullscreen onFullscreen={() => setFullscreen(false)} />
          </View>
        </StackedModal>
      )}
    </View>
  );
}

function VideoControls({
  player,
  fullscreen = false,
  onFullscreen,
}: {
  player: VideoPlayer;
  fullscreen?: boolean;
  onFullscreen: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { isPlaying } = useEvent(player, 'playingChange', { isPlaying: player.playing });
  const { muted } = useEvent(player, 'mutedChange', { muted: player.muted });
  const [time, setTime] = useState(player.currentTime);
  const [duration, setDuration] = useState(player.duration);
  const [scrub, setScrub] = useState<number | null>(null);
  const [speed, setSpeed] = useState<(typeof videoSpeeds)[number]>(1);
  useEventListener(player, 'timeUpdate', ({ currentTime }) => {
    setTime(currentTime);
    if (player.duration > 0) setDuration(player.duration);
  });
  // The last time update can land short of the end; the clock and the scrubber both show the end.
  useEventListener(player, 'playToEnd', () => {
    setTime(player.duration);
    setScrub(null);
  });
  const toggle = () => {
    if (isPlaying) return player.pause();
    if (duration > 0 && time >= duration - 0.25) player.currentTime = 0;
    player.play();
  };
  const position = scrub ?? time;
  return (
    <View
      style={[
        styles.videoBar,
        fullscreen && { paddingBottom: insets.bottom + space.xs, paddingLeft: insets.left + space.xs, paddingRight: insets.right + space.xs },
      ]}
    >
      <IconButton icon={isPlaying ? 'pause' : 'play'} label={t(isPlaying ? 'chat.video.pause' : 'chat.video.play')} color={colors.white} onPress={toggle} />
      <Text style={styles.videoTime}>
        {videoClock(position)} / {videoClock(duration)}
      </Text>
      <View style={{ flex: 1 }}>
        <Slider
          value={duration > 0 ? Math.min(position, duration) : 0}
          min={0}
          max={duration > 0 ? duration : 1}
          step={0.1}
          label={t('chat.video.seek')}
          onChange={setScrub}
          onDone={(value) => {
            player.currentTime = value;
            setTime(value);
            setScrub(null);
          }}
        />
      </View>
      {fullscreen && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('chat.video.speed', { speed })}
          onPress={() => {
            const next = videoSpeeds[(videoSpeeds.indexOf(speed) + 1) % videoSpeeds.length]!;
            player.playbackRate = next;
            setSpeed(next);
          }}
          style={styles.videoChip}
        >
          <Text style={styles.videoChipText}>{speed}x</Text>
        </Pressable>
      )}
      <IconButton
        icon={muted ? 'speakerOff' : 'speaker'}
        label={t(muted ? 'chat.video.unmute' : 'chat.video.mute')}
        color={colors.white}
        onPress={() => {
          player.muted = !muted;
        }}
      />
      <IconButton
        icon={fullscreen ? 'minimize' : 'maximize'}
        label={t(fullscreen ? 'chat.video.exitFullscreen' : 'chat.video.fullscreen')}
        color={colors.white}
        onPress={onFullscreen}
      />
    </View>
  );
}

interface MessageProps {
  message: ChatMessage;
  // Starts a new group: shows the avatar and name row.
  head: boolean;
  meId: string;
  serverId: string | null;
  users: Map<string, PublicUser>;
  emojis: EmojiMap;
  // Name colors from server roles.
  colors: Map<string, string>;
  looks: Map<string, RoleLook>;
  // The server's media filter blurs this author's images.
  blurOf: (authorId: string | null) => boolean;
  // Set when the viewer may answer a join message with a wave.
  onWave?: ((message: ChatMessage) => void) | undefined;
  // Question of the day: reply to it, or suggest one; unset where neither is possible.
  onAnswer?: ((message: ChatMessage) => void) | undefined;
  onSuggestQuestion?: (() => void) | undefined;
  // An archived channel's polls take no votes.
  archived?: boolean;
  nameOf: (user: PublicUser) => string;
  onLongPress: (message: ChatMessage) => void;
  onOpenProfile: (user: PublicUser) => void;
  onUserMenu: (user: PublicUser) => void;
  onShowReactions: (message: ChatMessage, emoji: string, burst: boolean) => void;
  onOpenThread: (thread: ThreadSummary) => void;
  onToggleReaction: (message: ChatMessage, emoji: string, mine: boolean, burst: boolean) => void;
  onOpenImage: (message: ChatMessage, attachment: Attachment) => void;
  onImageMenu: (message: ChatMessage, attachment: Attachment) => void;
  // Set where the viewer may reply: a swipe to the left on the message starts one.
  onSwipeReply?: ((message: ChatMessage) => void) | undefined;
  onJumpTo: (messageId: string) => void;
  onRetry: (message: ChatMessage) => void;
  onDiscard: (message: ChatMessage) => void;
}

export const MessageRow = memo(function MessageRow({
  message,
  head,
  meId,
  serverId,
  users,
  emojis,
  colors: nameColors,
  looks,
  blurOf,
  onWave,
  onAnswer,
  onSuggestQuestion,
  archived,
  nameOf,
  onLongPress,
  onOpenProfile,
  onUserMenu,
  onShowReactions,
  onOpenThread,
  onToggleReaction,
  onOpenImage,
  onImageMenu,
  onSwipeReply,
  onJumpTo,
  onRetry,
  onDiscard,
}: MessageProps) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const { density, fontScale: scale, linkPreviews, autoplayEmoji, messageSpacing, highlightMentions, showReactions } = useMediaAppearance();
  const compact = density === 'compact';
  const { author, webhook, crosspost } = message;
  const name = webhook ? webhook.name : author ? nameOf(author) : t('chat.deletedUser');
  const nameColor = author ? nameColors.get(author.id) : undefined;
  const look = author ? looks.get(author.id) : undefined;
  const reply = message.replyTo;
  const replyAuthor = reply?.dailyQuestion
    ? t('rituals.question.title')
    : reply?.author
      ? nameOf(reply.author)
      : (reply?.webhookName ?? t('chat.deletedUser'));
  const own = author?.id === meId;
  const myRoles = serverId ? myRoleIds(serverId, meId) : undefined;
  const mentioned =
    message.mentionIds.includes(meId) ||
    (!own && (message.everyoneMention !== null || message.mentionRoleIds.some((id) => !!myRoles?.includes(id))));
  const showHead = head || reply !== null || message.interaction !== null;
  const local = !isStored(message);
  const gutter = compact ? compactGutter : avatarSize;
  const indent = gutter + (compact ? space.sm : space.md);
  const avatarUser = webhook ? { username: crosspost?.serverName ?? webhook.name, avatarUrl: crosspost?.serverIconUrl ?? null } : (author ?? { username: name, avatarUrl: null });
  const embeds = linkPreviews ? message.embeds.filter((embed) => !isOwnSite(embed.url)) : [];
  const reactionKey = (r: { burst: boolean; emoji: string }) => `${r.burst ? 'b' : 'n'}${r.emoji}`;
  // Reactions drawn by an earlier render; one that was not there yet pops in.
  const shownReactions = useRef<Set<string> | null>(null);
  useEffect(() => {
    shownReactions.current = new Set(message.reactions.map(reactionKey));
  });

  const nameText = (
    <Text
      numberOfLines={1}
      style={[styles.name, { fontSize: font.base * scale }, nameColor ? { color: nameColor } : null, !author && !webhook && { color: colors.muted }, compact && styles.compactName]}
      onPress={author ? () => onOpenProfile(author) : undefined}
      onLongPress={author ? () => onUserMenu(author) : undefined}
    >
      {look?.gradient ? gradientColors(name, look.gradient).map(({ char, color }, i) => <Text key={i} style={{ color }}>{char}</Text>) : name}
    </Text>
  );
  const badges = (
    <>
      <RoleIconView icon={look?.icon} />
      {(author?.bot || webhook) && !crosspost && <BotBadge webhook={!!webhook} />}
      <TagBadge tag={author?.tag} />
      {message.pinnedAt && <Icon name="pin" size={12} color={colors.faint} />}
      {message.publishedAt && <Text style={[styles.time, { fontSize: font.xs * scale }]}>{t('chatExtras.publish.badge')}</Text>}
    </>
  );
  const edited = message.editedAt ? <Text style={[styles.edited, { fontSize: font.xs * scale }]}>{t('chat.edited')}</Text> : undefined;
  const content = message.localNotice ? (
    <Text style={[styles.notice, { fontSize: font.base * scale }, message.localNotice === 'failed' && styles.noticeFailed]}>
      {message.localNotice === 'failed' ? t('chatExtras.interaction.failed') : t('chatExtras.interaction.thinking', { name })}
    </Text>
  ) : isKlipyGif(message.content) ? (
    <KlipyGif url={message.content.trim()} />
  ) : message.content.length > 0 && message.content !== message.poll?.question ? (
    <Markdown
      content={message.content}
      users={users}
      emojis={emojis}
      nameOf={nameOf}
      colors={nameColors}
      faded={message.localState === 'sending'}
      suffix={edited}
      onMention={onOpenProfile}
      onMentionLongPress={onUserMenu}
      serverId={serverId}
      everyone={message.everyoneMention !== null}
    />
  ) : null;

  if (message.system?.type === 'CALL') {
    const { participantIds, endedAt } = message.system;
    const missed = endedAt !== null && !participantIds.includes(meId);
    return (
      <View style={styles.call}>
        <Icon name={missed ? 'hangup' : 'phone'} size={22} color={missed ? colors.danger : endedAt ? colors.muted : colors.success} />
        <View style={styles.callText}>
          <Text style={[styles.callTitle, { fontSize: font.base * scale }]}>
            {t(missed ? 'home.call.missed' : endedAt ? 'home.call.ended' : 'home.call.ongoing')}
          </Text>
          <Text style={[styles.callDetail, { fontSize: font.sm * scale }]}>
            {endedAt ? `${formatCallLength(Date.parse(endedAt) - Date.parse(message.createdAt))} · ` : ''}
            {formatTime(message.createdAt)}
          </Text>
        </View>
        {author && <Avatar user={author} size={28} ring={colors.raised} />}
      </View>
    );
  }

  // The quiet lines a board posts in a card's thread: who assigned whom, who finished the card.
  if (message.system?.type === 'BOARD_ASSIGN' || message.system?.type === 'BOARD_DONE') {
    const names = message.mentionIds.map((id) => {
      const user = users.get(id);
      return user ? nameOf(user) : t('boards.panel.formerMember');
    });
    const line = t(message.system.type === 'BOARD_DONE' ? 'boards.system.done' : 'boards.system.assigned', { author: '\u0000', names: names.join(', ') });
    return (
      <View style={styles.system}>
        <Icon name="arrowRight" size={16} color={colors.faint} />
        <Text style={[styles.systemText, { fontSize: font.sm * scale }]}>
          {line
            .split('\u0000')
            .flatMap((part, i) => (i === 0 ? [part] : [<Text key={i} style={[styles.systemName, nameColor ? { color: nameColor } : null]}>{name}</Text>, part]))}
          <Text style={styles.time}> {formatTime(message.createdAt)}</Text>
        </Text>
      </View>
    );
  }

  if (message.system?.type === 'VOICE_RECAP') {
    const { participantIds, startedAt, endedAt, screenShares, peak } = message.system;
    const minutes = Math.max(1, Math.round((Date.parse(endedAt) - Date.parse(startedAt)) / 60_000));
    const duration =
      minutes < 60
        ? t('rituals.recap.minutes', { count: minutes })
        : t('rituals.recap.hoursMinutes', { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
    const people = participantIds.map((id) => users.get(id));
    const names = people.map((user) => (user ? nameOf(user) : t('rituals.recap.formerMember')));
    const shownNames = names.length > 3 ? t('rituals.recap.more', { names: names.slice(0, 2).join(', '), count: names.length - 2 }) : names.join(', ');
    const details = [t('rituals.recap.peak', { count: peak }), ...(screenShares > 0 ? [t('rituals.recap.screenShares', { count: screenShares })] : [])];
    return (
      <View style={styles.call} accessible accessibilityLabel={`${t('rituals.recap.title')}, ${duration}, ${names.join(', ')}, ${details.join(', ')}`}>
        <Icon name="headphones" size={22} color={colors.muted} />
        <View style={styles.callText}>
          <Text style={[styles.callTitle, { fontSize: font.base * scale }]}>{t('rituals.recap.title')}</Text>
          <Text style={[styles.callDetail, { fontSize: font.sm * scale }]}>
            {duration} · {formatTime(message.createdAt)}
          </Text>
          <View style={styles.recapPeople}>
            <View style={styles.recapAvatars}>
              {people.slice(0, 5).map((user, index) => (
                <View key={participantIds[index]} style={index > 0 && styles.recapStacked}>
                  <Avatar user={user ?? { username: '?', avatarUrl: null }} size={20} ring={colors.raised} />
                </View>
              ))}
            </View>
            <Text numberOfLines={2} style={[styles.callDetail, styles.recapNames, { fontSize: font.sm * scale }]}>
              <Text style={styles.systemName}>{shownNames}</Text> · {details.join(' · ')}
            </Text>
          </View>
        </View>
      </View>
    );
  }

  if (message.system?.type === 'DAILY_QUESTION') {
    return (
      <Pressable onLongPress={() => onLongPress(message)} delayLongPress={280} style={styles.call}>
        <Icon name="question" size={22} color={colors.accent} />
        <View style={styles.callText}>
          <Text style={[styles.questionLabel, { fontSize: font.xs * scale }]}>
            {upper(t('rituals.question.title'))}
            {author ? ` · ${t('rituals.question.suggestedBy', { name: nameOf(author) })}` : ''} · {formatTime(message.createdAt)}
          </Text>
          <Text style={[styles.callTitle, { fontSize: font.base * scale }]}>{message.content}</Text>
          {(onAnswer || onSuggestQuestion) && (
            <View style={styles.questionActions}>
              {onAnswer && (
                <Pressable accessibilityRole="button" onPress={() => onAnswer(message)} style={({ pressed }) => [styles.wave, styles.questionButton, pressed && { backgroundColor: colors.hover }]}>
                  <Text style={styles.waveText}>{t('rituals.question.answer')}</Text>
                </Pressable>
              )}
              {onSuggestQuestion && (
                <Pressable accessibilityRole="button" onPress={onSuggestQuestion} style={({ pressed }) => [styles.wave, styles.questionButton, pressed && { backgroundColor: colors.hover }]}>
                  <Text style={styles.waveText}>{t('rituals.question.suggest')}</Text>
                </Pressable>
              )}
            </View>
          )}
        </View>
      </Pressable>
    );
  }

  if (message.system?.type === 'BIRTHDAY') {
    const names = message.mentionIds.flatMap((id) => {
      const user = users.get(id);
      return user ? [`@${nameOf(user)}`] : [];
    });
    if (names.length === 0) return null;
    return (
      <View style={[styles.system, message.mentionIds.includes(meId) && highlightMentions && styles.mentioned]}>
        <Icon name="cake" size={18} color={colors.accent} />
        <Text style={[styles.systemText, { fontSize: font.sm * scale }]}>
          {t(names.length === 1 ? 'rituals.birthday.one' : 'rituals.birthday.many', { names: '\u0000' })
            .replace(/<\/?name>/g, '')
            .split('\u0000')
            .flatMap((part, i) => (i === 0 ? [part] : [<Text key={i} style={styles.systemName}>{names.join(', ')}</Text>, part]))}
          <Text style={styles.time}> {formatTime(message.createdAt)}</Text>
        </Text>
      </View>
    );
  }
  if (message.system && author) {
    return (
      <Pressable onLongPress={() => onLongPress(message)} delayLongPress={280} style={styles.system}>
        <Icon name="arrowRight" size={16} color={colors.success} />
        <Text style={[styles.systemText, { fontSize: font.sm * scale }]}>
          {t(`serverAdmin.join.variants.${message.system.variant % JOIN_MESSAGE_VARIANTS}`, { name: '\u0000' })
            .split('\u0000')
            .flatMap((part, i) => (i === 0 ? [part] : [<Text key={i} style={[styles.systemName, nameColor ? { color: nameColor } : null]}>{name}</Text>, part]))}
          <Text style={styles.time}> {formatTime(message.createdAt)}</Text>
        </Text>
        {onWave && author.id !== meId && (
          <Pressable
            accessibilityRole="button"
            onPress={() => onWave(message)}
            style={({ pressed }) => [styles.wave, pressed && { backgroundColor: colors.hover }]}
          >
            <Text style={styles.waveText}>👋 {t('serverAdmin.join.wave')}</Text>
          </Pressable>
        )}
      </Pressable>
    );
  }

  const row = (
    <Pressable
      onLongPress={() => onLongPress(message)}
      delayLongPress={280}
      accessibilityLabel={`${name}, ${formatTime(message.createdAt)}`}
      accessibilityActions={onSwipeReply && !local ? [{ name: 'reply', label: t('chat.reply') }] : undefined}
      onAccessibilityAction={(e) => e.nativeEvent.actionName === 'reply' && onSwipeReply?.(message)}
      style={({ pressed }) => [
        styles.row,
        compact && styles.rowCompact,
        showHead && (compact ? styles.rowHeadCompact : styles.rowHead),
        showHead && { marginTop: headGaps[messageSpacing][compact ? 1 : 0] },
        mentioned && highlightMentions && styles.mentioned,
        pressed && styles.pressed,
      ]}
    >
      {reply && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('chatExtras.jumpToReply', { name: replyAuthor })}
          onPress={() => onJumpTo(reply.id)}
          style={[styles.reply, { marginLeft: gutter / 2 }]}
        >
          <View style={[styles.replySpine, { width: indent - gutter / 2 - 4 }]} />
          {reply.author && !compact && <Avatar user={reply.author} size={16} />}
          <Text numberOfLines={1} style={[styles.replyText, { fontSize: font.sm * scale }]}>
            <Text style={styles.replyName}>{replyAuthor} </Text>
            {plainSnippet(reply.content, users, t('chat.unknownUser')) || t('chat.attachmentOnly')}
          </Text>
        </Pressable>
      )}
      {message.interaction && (
        <Text numberOfLines={1} style={[styles.interaction, { marginLeft: indent, fontSize: font.xs * scale }]}>
          {t('chat.usedCommand', { name: message.interaction.user ? nameOf(message.interaction.user) : t('chat.unknownUser'), command: message.interaction.commandName })}
        </Text>
      )}
      <View style={[styles.body, compact && { gap: space.sm }]}>
        <View style={{ width: gutter }}>
          {showHead && compact ? (
            <Text style={[styles.compactTime, { fontSize: 11 * scale }]}>{formatTime(message.createdAt)}</Text>
          ) : showHead ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={name}
              disabled={!author}
              onPress={() => author && onOpenProfile(author)}
              onLongPress={() => author && onUserMenu(author)}
            >
              <Avatar user={avatarUser} size={avatarSize} />
            </Pressable>
          ) : null}
        </View>
        <View style={styles.main}>
          {showHead && compact ? (
            <View style={styles.compactLine}>
              {nameText}
              {badges}
              <View style={styles.compactContent}>{content}</View>
            </View>
          ) : (
            <>
              {showHead && (
                <View style={styles.meta}>
                  {nameText}
                  {badges}
                  <Text style={[styles.time, { fontSize: font.xs * scale }]}>{formatTime(message.createdAt)}</Text>
                </View>
              )}
              {content}
            </>
          )}
          {message.forward && <ForwardedMessage forward={message.forward} users={users} emojis={emojis} />}
          {crosspost && <CrosspostLabel crosspost={crosspost} />}
          {message.sticker && <MessageSticker sticker={message.sticker} />}
          {message.attachments.length > 0 && (
            <View style={styles.attachments}>
              {message.attachments.map((a) => (
                <AttachmentView
                  key={a.id}
                  attachment={a}
                  blur={blurOf(author?.id ?? null)}
                  onOpenImage={(attachment) => onOpenImage(message, attachment)}
                  onImageMenu={(attachment) => onImageMenu(message, attachment)}
                />
              ))}
            </View>
          )}
          {message.content.length > 0 && <InviteCards content={message.content} />}
          {embeds.map((embed) => (
            <LinkPreview key={embed.url} embed={embed} />
          ))}
          {message.richEmbeds.map((embed, i) => (
            <RichEmbed key={i} embed={embed} users={users} emojis={emojis} scale={scale} />
          ))}
          <MessageComponents message={message} serverId={serverId} users={users} nameOf={nameOf} />
          {message.ephemeral && (
            <Text style={[styles.ephemeral, { fontSize: font.xs * scale }]}>
              {t('chatExtras.ephemeral.onlyYou')} ·{' '}
              <Text accessibilityRole="button" onPress={() => removeMessage(message.channelId, message.id)} style={styles.ephemeralDismiss}>
                {t('chatExtras.ephemeral.dismiss')}
              </Text>
            </Text>
          )}
          {message.poll && <Poll poll={message.poll} channelId={message.channelId} messageId={message.id} serverId={serverId} closed={archived} />}
          {message.thread && message.thread.id !== message.channelId && <ThreadChip thread={message.thread} onOpen={onOpenThread} />}
          {!local && showReactions && message.reactions.length > 0 && (
            <View style={styles.reactions}>
              {message.reactions.map((r) => {
                const mine = r.userIds.includes(meId);
                const image = customEmoji(r.emoji, emojis);
                const face = image ? (
                  <AnimatedImage uri={absoluteUrl(image)} still={!autoplayEmoji} pressable={false} style={styles.reactionImage} />
                ) : (
                  <Text style={styles.reactionEmoji}>{r.emoji}</Text>
                );
                return (
                  <ReactionPop key={reactionKey(r)} count={r.count} fresh={!!shownReactions.current && !shownReactions.current.has(reactionKey(r))}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ selected: mine }}
                      accessibilityLabel={
                        r.burst
                          ? t('organize.reactions.super', { emoji: r.emoji, count: r.count })
                          : t('chat.reactionLabel', { emoji: r.emoji, count: r.count })
                      }
                      onPress={() => onToggleReaction(message, r.emoji, mine, r.burst)}
                      onLongPress={() => onShowReactions(message, r.emoji, r.burst)}
                      hitSlop={4}
                      style={({ pressed }) => [
                        styles.reaction,
                        r.burst && styles.reactionSuper,
                        mine && styles.reactionMine,
                        pressed && { opacity: 0.7 },
                      ]}
                    >
                      {face}
                      {r.burst && <Icon name="sparkle" size={12} color={colors.accent} />}
                      <Text style={[styles.reactionCount, mine && { color: colors.text }, r.burst && { color: colors.accent }]}>{r.count}</Text>
                      {r.burst && <Burst messageId={message.id} emoji={r.emoji} face={face} />}
                    </Pressable>
                  </ReactionPop>
                );
              })}
            </View>
          )}
          {message.localState === 'failed' && (
            <View style={styles.failed}>
              <Text style={styles.failedText}>{t('chat.sendFailed', { reason: message.localError ?? '' })}</Text>
              <View style={styles.failedActions}>
                <Text accessibilityRole="button" onPress={() => onRetry(message)} style={styles.failedAction}>
                  {t('chat.retrySend')}
                </Text>
                <Text accessibilityRole="button" onPress={() => onDiscard(message)} style={styles.failedAction}>
                  {t('chat.discard')}
                </Text>
              </View>
            </View>
          )}
        </View>
      </View>
    </Pressable>
  );
  return onSwipeReply && !local ? <SwipeToReply onReply={() => onSwipeReply(message)}>{row}</SwipeToReply> : row;
});

function ReactionPop({ count, fresh, children }: { count: number; fresh: boolean; children: ReactNode }) {
  const reduced = useReduceMotion();
  const scale = useSharedValue(1);
  const last = useRef(fresh ? 0 : count);
  useEffect(() => {
    if (count > last.current && !reduced) scale.value = withSequence(withTiming(1.18, { duration: 90 }), withSpring(1, motion.settle));
    last.current = count;
  }, [count, reduced, scale]);
  const pop = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  return <Animated.View style={pop}>{children}</Animated.View>;
}

const replyDistance = 64;
// Swipes that start this close to the right edge open the member list instead.
const memberSwipeEdge = 40;

// Drag a message to the left to reply to it, like Discord; past the mark it buzzes once and replies on release.
function SwipeToReply({ onReply, children }: { onReply: () => void; children: ReactNode }) {
  const colors = useColors();
  const styles = useStyles();
  const { width } = useWindowDimensions();
  // The icon exists only during a drag, so idle rows carry one extra view, not two.
  const [dragging, setDragging] = useState(false);
  const x = useSharedValue(0);
  const armed = useSharedValue(false);
  const pan = usePanGesture({
    activeOffsetX: -12,
    failOffsetY: [-10, 10],
    onBegin: (e) => {
      'worklet';
      if (e.absoluteX > width - memberSwipeEdge) GestureStateManager.fail(e.handlerTag);
    },
    onActivate: () => {
      'worklet';
      scheduleOnRN(setDragging, true);
    },
    onUpdate: (e) => {
      'worklet';
      x.value = Math.min(0, Math.max(-replyDistance * 1.5, e.translationX));
      const past = x.value <= -replyDistance;
      if (past !== armed.value) {
        armed.value = past;
        if (past) scheduleOnRN(longPressFeedback);
      }
    },
    onFinalize: () => {
      'worklet';
      if (armed.value) scheduleOnRN(onReply);
      armed.value = false;
      x.value = withTiming(0, { duration: 160 }, (finished) => {
        if (finished) scheduleOnRN(setDragging, false);
      });
    },
  });
  const slide = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  const icon = useAnimatedStyle(() => ({
    opacity: interpolate(x.value, [-replyDistance, -16, 0], [1, 0, 0]),
    transform: [{ scale: interpolate(x.value, [-replyDistance, -16], [1, 0.6], 'clamp') }],
  }));
  return (
    <GestureDetector gesture={pan}>
      <Animated.View style={slide}>
        {children}
        {dragging && (
          <Animated.View style={[styles.swipeIcon, icon]} pointerEvents="none">
            <Icon name="reply" size={18} color={colors.text} />
          </Animated.View>
        )}
      </Animated.View>
    </GestureDetector>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  row: { paddingHorizontal: space.lg, paddingVertical: 2 },
  rowCompact: { paddingVertical: 1 },
  rowHead: { marginTop: space.md, paddingTop: 4 },
  rowHeadCompact: { marginTop: space.xs },
  pressed: { backgroundColor: colors.surface },
  mentioned: { backgroundColor: colors.accentSoft, borderLeftWidth: 3, borderLeftColor: colors.accent, paddingLeft: space.lg - 3 },
  reply: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4, paddingRight: space.lg, minHeight: 24 },
  replySpine: {
    height: 10,
    marginTop: 8,
    borderTopLeftRadius: 6,
    borderLeftWidth: 2,
    borderTopWidth: 2,
    borderColor: colors.fieldBorder,
  },
  replyText: { flex: 1, color: colors.muted, fontFamily: fonts.regular },
  replyName: { color: colors.text, fontFamily: fonts.semibold },
  body: { flexDirection: 'row', gap: space.md },
  main: { flex: 1, minWidth: 0 },
  meta: { flexDirection: 'row', alignItems: 'baseline', gap: space.sm, marginBottom: 1 },
  name: { color: colors.text, fontFamily: fonts.semibold, flexShrink: 1 },
  compactName: { maxWidth: '40%', flexShrink: 0 },
  compactLine: { flexDirection: 'row', alignItems: 'baseline', gap: space.sm },
  compactContent: { flex: 1, minWidth: 0 },
  compactTime: { color: colors.faint, fontFamily: fonts.regular, textAlign: 'right', paddingTop: 3 },
  time: { color: colors.faint, fontFamily: fonts.regular },
  edited: { color: colors.faint, fontFamily: fonts.regular },
  notice: { color: colors.muted, ...italic },
  noticeFailed: { color: colors.danger, fontFamily: fonts.regular },
  ephemeral: { marginTop: 4, color: colors.faint, fontFamily: fonts.regular },
  ephemeralDismiss: { color: colors.muted, textDecorationLine: 'underline' },
  attachments: { gap: space.sm, marginTop: 6, alignItems: 'flex-start' },
  image: { borderRadius: radius.xl, backgroundColor: colors.sunken },
  video: { width: imageMaxWidth, borderRadius: radius.xl, overflow: 'hidden', backgroundColor: colors.sunken },
  videoCover: { alignItems: 'center', justifyContent: 'center' },
  videoPlay: { width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.scrim, paddingLeft: 3 },
  viewer: { flex: 1, backgroundColor: '#000000' },
  viewerBar: { flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingHorizontal: space.xs },
  viewerTitle: { flex: 1, color: colors.white, fontSize: font.base, fontFamily: fonts.semibold },
  videoFrame: { borderRadius: radius.xl, overflow: 'hidden', backgroundColor: '#000000' },
  videoBar: { flexDirection: 'row', alignItems: 'center', gap: 2, paddingHorizontal: space.xs, backgroundColor: 'rgba(0, 0, 0, 0.85)' },
  videoTime: { color: colors.white, fontSize: font.xs, fontFamily: fonts.medium, fontVariant: ['tabular-nums'], marginRight: space.xs },
  videoChip: { minWidth: 40, height: 28, paddingHorizontal: space.xs, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: 'rgba(255, 255, 255, 0.4)' },
  videoChipText: { color: colors.white, fontSize: font.xs, fontFamily: fonts.semibold, fontVariant: ['tabular-nums'] },
  videoName: { position: 'absolute', left: space.sm, bottom: space.sm, maxWidth: imageMaxWidth - space.lg, color: colors.white, fontSize: font.xs, fontFamily: fonts.medium, backgroundColor: colors.scrim, borderRadius: radius.sm, paddingHorizontal: 6, paddingVertical: 2, overflow: 'hidden' },
  cover: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  deferred: { alignItems: 'center', justifyContent: 'center', gap: space.xs, minWidth: 140, minHeight: 72, borderWidth: 1, borderColor: colors.border, padding: space.sm },
  coverText: { color: colors.white, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5, backgroundColor: colors.scrim, borderRadius: 99, paddingHorizontal: space.md, paddingVertical: 4, overflow: 'hidden' },
  system: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.sm, marginTop: space.xs },
  call: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    marginHorizontal: space.md,
    marginTop: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderRadius: radius.card,
    backgroundColor: colors.raised,
  },
  callText: { flex: 1, minWidth: 0, gap: 2 },
  callTitle: { color: colors.text, fontFamily: fonts.semibold },
  callDetail: { color: colors.muted, fontFamily: fonts.regular },
  systemText: { flex: 1, color: colors.muted, fontFamily: fonts.regular },
  systemName: { color: colors.text, fontFamily: fonts.semibold },
  wave: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.raised, borderRadius: radius.pill, paddingHorizontal: space.md, minHeight: 36 },
  recapPeople: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: 4 },
  recapAvatars: { flexDirection: 'row' },
  recapStacked: { marginLeft: -6 },
  recapNames: { flex: 1, minWidth: 0 },
  questionLabel: { color: colors.accent, fontFamily: fonts.bold, letterSpacing: 0.3 },
  questionActions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.sm },
  questionButton: { backgroundColor: colors.surface },
  waveText: { color: colors.text, fontSize: font.sm, fontFamily: fonts.medium },
  file: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    width: 280,
    maxWidth: '100%',
  },
  fileType: { width: 36, height: 40, borderRadius: radius.md, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' },
  fileTypeText: { color: colors.muted, fontSize: 10, fontFamily: fonts.bold },
  fileName: { color: colors.text, fontSize: font.sm, fontFamily: fonts.medium },
  fileSize: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular },
  altBadge: { position: 'absolute', left: 6, bottom: 6, borderRadius: radius.sm, backgroundColor: colors.scrim, paddingHorizontal: 5, paddingVertical: 1 },
  altCaption: { color: colors.muted, fontFamily: fonts.regular, marginTop: 4, maxWidth: imageMaxWidth },
  altBadgeText: { color: colors.white, fontSize: 11, fontFamily: fonts.bold },
  textFile: { alignSelf: 'stretch', borderWidth: 1, borderColor: colors.border, backgroundColor: colors.sunken, borderRadius: radius.xl, overflow: 'hidden' },
  textFileHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingLeft: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    backgroundColor: colors.surface,
  },
  textFileName: { flex: 1, minWidth: 0, color: colors.text, fontSize: font.xs, fontFamily: fonts.medium },
  textFileAction: { minHeight: 36, justifyContent: 'center', paddingHorizontal: space.md },
  textFileActionText: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.medium },
  textFileCode: { color: colors.text, fontFamily: fonts.mono },
  textFileFoot: { flexDirection: 'row', alignItems: 'center', gap: space.sm, borderTopWidth: 1, borderTopColor: colors.border },
  reactions: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 },
  // Off the row's right edge; it comes into view as the row slides left.
  swipeIcon: { position: 'absolute', right: -replyDistance + space.md, top: 0, bottom: 0, justifyContent: 'center' },
  reaction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.raised,
    paddingHorizontal: 10,
    height: 30,
  },
  reactionMine: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  reactionSuper: { borderColor: colors.accent },
  reactionEmoji: { fontSize: 15 },
  reactionImage: { width: 18, height: 18 },
  interaction: { color: colors.faint, fontFamily: fonts.regular, marginBottom: 2 },
  reactionCount: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.semibold },
  failed: { marginTop: 4, gap: 4 },
  failedText: { color: colors.danger, fontSize: font.sm, fontFamily: fonts.medium },
  failedActions: { flexDirection: 'row', gap: space.lg },
  failedAction: { color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold, textDecorationLine: 'underline' },
}));
