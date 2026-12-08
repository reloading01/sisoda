import type { Attachment, EmbedImage, LinkEmbed, MessageCrosspost, MessageEmbed, MessageForward, PollView, PublicUser, ThreadSummary } from '@sisoda/shared';
import { displayNameOf, hasPermission, Permission, playableEmbedOf } from '@sisoda/shared';
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { errorText } from '../api';
import { useLowData, useMediaAppearance } from '../appearance';
import { createPollEvent, votePoll } from '../community';
import { dateTimeLabel } from '../events';
import { absoluteUrl, apiUrl } from '../config';
import { formatDay, formatTime, locale } from '../format';
import { openLocation } from '../navigation';
import { useServer, useServers } from '../servers';
import { openLinkMenu } from '../sheets';
import { font, fonts, makeStyles, radius, space, useColors } from '../theme';
import { linkProps, Markdown, type EmojiMap } from './Markdown';
import { AnimatedImage, Button, ErrorText, Icon, openWeb, Sheet, SheetHeader, withHaptics } from './ui';

const appHost = new URL(apiUrl).hostname;

// Server-made link preview: site, title, description and image when the page has one. Video and
// music links get a play mark and open in their own app (YouTube, Spotify...) or the browser.
export function LinkPreview({ embed }: { embed: LinkEmbed }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const { autoplayGifs } = useMediaAppearance();
  const lowData = useLowData();
  const [imageShown, setImageShown] = useState(false);
  const image = embed.image;
  const playable = playableEmbedOf(embed.url, appHost) !== null;
  return (
    <Pressable
      accessibilityRole="link"
      onPress={() => void openWeb(embed.url)}
      onLongPress={withHaptics(() => openLinkMenu(embed.url))}
      style={({ pressed }) => [styles.embed, pressed && { opacity: 0.8 }]}
    >
      {embed.siteName && <Text style={styles.site}>{embed.siteName}</Text>}
      {embed.title && (
        <Text numberOfLines={2} style={styles.embedTitle}>
          {embed.title}
        </Text>
      )}
      {embed.description && !lowData && (
        <Text numberOfLines={3} style={styles.embedText}>
          {embed.description}
        </Text>
      )}
      {image && !playable && lowData && !imageShown && (
        <Pressable accessibilityRole="button" onPress={() => setImageShown(true)} hitSlop={6} style={styles.showImage}>
          <Text style={styles.showImageText}>{t('looks.lowData.showImage')}</Text>
        </Pressable>
      )}
      {image && !playable && (!lowData || imageShown) && (
        <AnimatedImage
          uri={absoluteUrl(image.url)}
          still={!autoplayGifs}
          pressable={false}
          style={[styles.embedImage, { aspectRatio: Math.max(0.6, Math.min(2.5, image.width / Math.max(1, image.height))) }]}
        />
      )}
      {playable && (
        <View accessibilityLabel={t('chatExtras.embed.play', { title: embed.title ?? embed.url })} style={[styles.embedImage, styles.player]}>
          {image && !lowData && <Image source={{ uri: absoluteUrl(image.url) }} style={StyleSheet.absoluteFill} resizeMode="cover" />}
          <View style={styles.playButton}>
            <Icon name="play" size={22} color={colors.white} />
          </View>
        </View>
      )}
    </Pressable>
  );
}

function EmbedImageView({ image, box }: { image: EmbedImage; box: { width: number; height: number } }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const { autoplayGifs } = useMediaAppearance();
  const [shown, setShown] = useState(false);
  const scale = Math.min(1, box.width / image.width, box.height / image.height);
  if (useLowData() && !shown) {
    return (
      <Pressable accessibilityRole="button" onPress={() => setShown(true)} hitSlop={6} style={styles.showImage}>
        <Text style={styles.showImageText}>{t('looks.lowData.showImage')}</Text>
      </Pressable>
    );
  }
  return (
    <Pressable onPress={() => void openWeb(image.url)} onLongPress={withHaptics(() => openLinkMenu(absoluteUrl(image.url)))}>
      <AnimatedImage
        uri={absoluteUrl(image.url)}
        still={!autoplayGifs}
        pressable={false}
        style={[styles.richImage, { width: Math.round(image.width * scale), height: Math.round(image.height * scale) }]}
        resizeMode="contain"
      />
    </Pressable>
  );
}

// A bot's or webhook's card: author, title, text, fields, images and footer.
export function RichEmbed({ embed, users, emojis, scale }: { embed: MessageEmbed; users: Map<string, PublicUser>; emojis: EmojiMap; scale: number }) {
  const styles = useStyles();
  const footer = [embed.footer?.text, embed.timestamp && `${formatDay(embed.timestamp)} ${formatTime(embed.timestamp)}`].filter(Boolean).join(' · ');
  return (
    <View style={[styles.rich, embed.color ? { borderLeftColor: embed.color } : null]}>
      <View style={styles.richTop}>
        <View style={styles.richMain}>
          {embed.author && (
            <View style={styles.richAuthor}>
              {embed.author.iconUrl && <Image source={{ uri: absoluteUrl(embed.author.iconUrl) }} style={styles.richAuthorIcon} />}
              <Text numberOfLines={1} style={[styles.richAuthorName, embed.author.url && styles.richLink]} {...(embed.author.url ? linkProps(embed.author.url) : {})}>
                {embed.author.name}
              </Text>
            </View>
          )}
          {embed.title && (
            <Text style={[styles.richTitle, { fontSize: font.sm * scale }, embed.url && styles.richLink]} {...(embed.url ? linkProps(embed.url) : {})}>
              {embed.title}
            </Text>
          )}
          {embed.description && <Markdown content={embed.description} users={users} emojis={emojis} />}
          {embed.fields.map((field, i) => (
            <View key={i} style={styles.richField}>
              <Text style={[styles.richFieldName, { fontSize: font.sm * scale }]}>{field.name}</Text>
              <Markdown content={field.value} users={users} emojis={emojis} />
            </View>
          ))}
        </View>
        {embed.thumbnail && <EmbedImageView image={embed.thumbnail} box={{ width: 80, height: 80 }} />}
      </View>
      {embed.image && <EmbedImageView image={embed.image} box={{ width: 300, height: 240 }} />}
      {footer.length > 0 && (
        <View style={styles.richAuthor}>
          {embed.footer?.iconUrl && <Image source={{ uri: absoluteUrl(embed.footer.iconUrl) }} style={styles.richFooterIcon} />}
          <Text style={styles.richFooter}>{footer}</Text>
        </View>
      )}
    </View>
  );
}

// Above a copy's text: where it was published; opens there when the viewer is in that server.
export function CrosspostLabel({ crosspost }: { crosspost: MessageCrosspost }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const member = !!useServers().data?.some((s) => s.id === crosspost.serverId);
  return (
    <Pressable
      accessibilityRole={member ? 'link' : undefined}
      disabled={!member}
      onPress={() => openLocation({ serverId: crosspost.serverId, channelId: crosspost.channelId })}
      style={styles.crosspost}
    >
      <Icon name="megaphone" size={12} color={colors.faint} />
      <Text numberOfLines={1} style={styles.crosspostText}>
        {t('chatExtras.crosspost.label')} · {t('chatExtras.crosspost.source', { channel: crosspost.channelName, server: crosspost.serverName })}
      </Text>
    </Pressable>
  );
}

const two = (n: number) => String(n).padStart(2, '0');
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${two(Math.floor(seconds % 60))}`;

export function VoiceMessage({ attachment }: { attachment: Attachment }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const player = useAudioPlayer(absoluteUrl(attachment.url));
  const status = useAudioPlayerStatus(player);
  const total = status.duration || (attachment.durationMs ?? 0) / 1000;
  const progress = total > 0 ? Math.min(1, status.currentTime / total) : 0;
  const toggle = () => {
    if (status.playing) player.pause();
    else {
      if (status.didJustFinish || (total > 0 && status.currentTime >= total - 0.1)) void player.seekTo(0);
      player.play();
    }
  };
  return (
    <View style={styles.voice}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t(status.playing ? 'voiceMessage.pause' : 'voiceMessage.play')}
        onPress={toggle}
        style={({ pressed }) => [styles.voicePlay, pressed && { backgroundColor: colors.accentPressed }]}
      >
        <Icon name={status.playing ? 'pause' : 'play'} size={18} color={colors.accentFg} />
      </Pressable>
      <View style={{ flex: 1, gap: 6 }}>
        <View style={styles.voiceTrack}>
          <View style={[styles.voiceFill, { width: `${progress * 100}%` }]} />
        </View>
        <Text style={styles.voiceTime}>{status.playing || status.currentTime > 0 ? `${clock(status.currentTime)} / ${clock(total)}` : clock(total)}</Text>
      </View>
    </View>
  );
}

export function ForwardedMessage({ forward, users, emojis }: { forward: MessageForward; users: Map<string, PublicUser>; emojis: EmojiMap }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const author = forward.author ? displayNameOf(forward.author) : (forward.webhookName ?? t('chat.deletedUser'));
  const where = [forward.sourceServerName, forward.sourceChannelName].filter(Boolean).join(' / ');
  return (
    <View style={styles.forward}>
      <View style={styles.forwardHead}>
        <Icon name="forward" size={14} color={colors.faint} />
        <Text style={styles.forwardLabel}>{t('forward.forwarded')}</Text>
      </View>
      <Text style={styles.forwardAuthor}>
        {author} <Text style={styles.forwardMeta}>{formatTime(forward.createdAt)}</Text>
      </Text>
      {forward.content.length > 0 && <Markdown content={forward.content} users={users} emojis={emojis} />}
      {forward.attachments.map((a) =>
        a.width && a.height ? (
          <Image key={a.id} source={{ uri: absoluteUrl(a.url) }} style={[styles.forwardImage, { aspectRatio: a.width / a.height }]} />
        ) : (
          <Text key={a.id} style={styles.forwardMeta}>
            {a.filename}
          </Text>
        ),
      )}
      {where && <Text style={styles.forwardMeta}>{where}</Text>}
    </View>
  );
}

export function Poll({
  poll,
  channelId,
  messageId,
  serverId,
  closed,
}: {
  poll: PollView;
  channelId: string;
  messageId: string;
  serverId: string | null;
  closed?: boolean | undefined;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const scheduling = poll.options.some((o) => o.startsAt !== null);
  const isPast = (option: PollView['options'][number]) => option.startsAt !== null && Date.parse(option.startsAt) <= Date.now();
  const server = useServer(scheduling ? serverId : null).data;
  const canSchedule =
    scheduling && !poll.eventId && !!server && hasPermission(server.permissions, Permission.MANAGE_EVENTS) && poll.options.some((o) => !isPast(o));
  // "Show results" before voting; as on Discord, results stay hidden until you vote or the poll ends.
  const [peeking, setPeeking] = useState(false);
  const ended = poll.expiresAt !== null && Date.parse(poll.expiresAt) <= Date.now();
  const voted = poll.myVotes.length > 0;
  const results = voted || ended || peeking || !!closed;
  const locked = ended || peeking || !!closed;
  const max = Math.max(1, ...poll.options.map((o) => o.votes));
  const top = Math.max(...poll.options.map((o) => o.votes));
  const vote = (optionId: string) => {
    const mine = poll.myVotes.includes(optionId);
    const next = poll.multiple ? (mine ? poll.myVotes.filter((id) => id !== optionId) : [...poll.myVotes, optionId]) : mine ? [] : [optionId];
    votePoll(channelId, messageId, poll.id, next).then(
      () => setError(null),
      (err: unknown) => setError(errorText(err)),
    );
  };
  return (
    <View style={styles.poll}>
      <View style={styles.pollHead}>
        <Icon name="poll" size={16} color={colors.accent} />
        <Text style={styles.pollQuestion}>{poll.question}</Text>
      </View>
      <Text style={styles.pollHint}>{t(scheduling ? 'poll.timesHint' : poll.multiple ? 'poll.pickMany' : 'poll.pickOne')}</Text>
      {poll.options.map((option) => {
        const mine = poll.myVotes.includes(option.id);
        const share = poll.totalVoters > 0 ? Math.round((option.votes / poll.totalVoters) * 100) : 0;
        const past = isPast(option);
        // A scheduling poll marks its leading times as soon as results show.
        const leading = scheduling && results && option.votes > 0 && option.votes === top;
        return (
          <Pressable
            key={option.id}
            accessibilityRole={poll.multiple ? 'checkbox' : 'radio'}
            accessibilityState={{ checked: mine, disabled: locked || past }}
            disabled={locked || past}
            onPress={() => vote(option.id)}
            style={[styles.option, mine && styles.optionMine, past && { opacity: 0.5 }]}
          >
            {results && <View style={[styles.optionBar, { width: `${(option.votes / max) * 100}%` }, mine && { backgroundColor: colors.accentSoft }]} />}
            <View style={[styles.optionCheck, mine && styles.optionCheckOn, !poll.multiple && { borderRadius: 9 }]}>
              {mine && <Icon name="check" size={12} color={colors.accentFg} />}
            </View>
            <Text style={styles.optionText}>
              {option.startsAt ? dateTimeLabel(option.startsAt) : option.text}
              {leading && <Text style={styles.optionLeading}>{`  ${t('poll.leading')}`}</Text>}
              {past && <Text style={styles.optionTag}>{`  ${t('poll.slotPassed')}`}</Text>}
            </Text>
            {results && <Text style={styles.optionShare}>{share}%</Text>}
          </Pressable>
        );
      })}
      <View style={styles.pollFoot}>
        <Text style={[styles.pollHint, { flex: 1 }]}>
          {t('poll.voters', { count: poll.totalVoters })}
          {poll.expiresAt && ` · ${ended ? t('poll.ended') : t('poll.endsAt', { time: new Date(poll.expiresAt).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) })}`}
        </Text>
        {!ended && !voted && !closed && (
          <Pressable accessibilityRole="button" hitSlop={8} onPress={() => setPeeking(!peeking)}>
            <Text style={styles.pollPeek}>{t(peeking ? 'poll.backToVote' : 'poll.showResults')}</Text>
          </Pressable>
        )}
      </View>
      {poll.eventId && serverId && (
        <Pressable
          accessibilityRole="link"
          hitSlop={8}
          onPress={() => router.push({ pathname: '/events', params: { serverId, eventId: poll.eventId! } })}
          style={styles.pollLink}
        >
          <Icon name="calendar" size={16} color={colors.accent} />
          <Text style={styles.pollLinkText}>{t('poll.eventCreated')}</Text>
        </Pressable>
      )}
      {canSchedule && <Button title={t('poll.createEvent')} variant="secondary" onPress={() => setScheduleOpen(true)} />}
      {error && <ErrorText>{error}</ErrorText>}
      {canSchedule && (
        <ScheduleSheet
          visible={scheduleOpen}
          poll={poll}
          choices={poll.options.filter((o) => !isPast(o))}
          onClose={() => setScheduleOpen(false)}
          onPick={(optionId) => createPollEvent(channelId, messageId, poll.id, optionId)}
        />
      )}
    </View>
  );
}

// Which of the poll's upcoming times becomes the event; the most voted one is preselected.
function ScheduleSheet({
  visible,
  poll,
  choices,
  onClose,
  onPick,
}: {
  visible: boolean;
  poll: PollView;
  choices: PollView['options'];
  onClose: () => void;
  onPick: (optionId: string) => Promise<unknown>;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [optionId, setOptionId] = useState(() => choices.reduce((best, o) => (o.votes > best.votes ? o : best), choices[0]!).id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = () => {
    setBusy(true);
    setError(null);
    onPick(optionId).then(onClose, (err: unknown) => setError(errorText(err))).finally(() => setBusy(false));
  };
  return (
    <Sheet visible={visible} onClose={onClose}>
      <SheetHeader title={t('poll.createEvent')} />
      <View style={styles.scheduleBody}>
        <Text style={styles.scheduleText}>{t('poll.createEventMessage', { question: poll.question })}</Text>
        <View accessibilityRole="radiogroup" style={{ gap: space.xs }}>
          {choices.map((option) => {
            const on = option.id === optionId;
            return (
              <Pressable
                key={option.id}
                accessibilityRole="radio"
                accessibilityState={{ checked: on }}
                onPress={() => setOptionId(option.id)}
                style={[styles.option, on && styles.optionMine]}
              >
                <View style={[styles.optionCheck, { borderRadius: 9 }, on && styles.optionCheckOn]}>
                  {on && <Icon name="check" size={12} color={colors.accentFg} />}
                </View>
                <Text style={styles.optionText}>{dateTimeLabel(option.startsAt!)}</Text>
                <Text style={styles.optionShare}>{t('poll.slotVotes', { count: option.votes })}</Text>
              </Pressable>
            );
          })}
        </View>
        {error && <ErrorText>{error}</ErrorText>}
        <Button title={t('poll.createEvent')} busy={busy} onPress={confirm} />
      </View>
    </Sheet>
  );
}

export function ThreadChip({ thread, onOpen }: { thread: ThreadSummary; onOpen: (thread: ThreadSummary) => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <Pressable accessibilityRole="button" onPress={() => onOpen(thread)} style={({ pressed }) => [styles.thread, pressed && { backgroundColor: colors.hover }]}>
      <Icon name="thread" size={16} color={colors.muted} />
      <Text numberOfLines={1} style={styles.threadName}>
        {thread.name}
      </Text>
      <Text style={styles.threadCount}>{t('threads.messages', { count: thread.messageCount })}</Text>
      <Icon name="chevronRight" size={14} color={colors.faint} />
    </Pressable>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  rich: {
    marginTop: 6,
    maxWidth: 340,
    borderLeftWidth: 3,
    borderLeftColor: colors.fieldBorder,
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    padding: space.md,
    gap: 6,
  },
  richTop: { flexDirection: 'row', gap: space.md },
  richMain: { flex: 1, minWidth: 0, gap: 6 },
  richAuthor: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  richAuthorIcon: { width: 24, height: 24, borderRadius: 12, backgroundColor: colors.raised },
  richAuthorName: { flexShrink: 1, color: colors.text, fontSize: font.sm, fontFamily: fonts.medium },
  richTitle: { color: colors.text, fontFamily: fonts.semibold },
  richLink: { textDecorationLine: 'underline', textDecorationColor: colors.faint },
  richField: { gap: 2 },
  richFieldName: { color: colors.text, fontFamily: fonts.semibold },
  richImage: { borderRadius: radius.lg, backgroundColor: colors.sunken, maxWidth: '100%' },
  richFooterIcon: { width: 20, height: 20, borderRadius: 10, backgroundColor: colors.raised },
  richFooter: { flexShrink: 1, color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular },
  crosspost: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2, alignSelf: 'flex-start', maxWidth: '100%' },
  crosspostText: { flexShrink: 1, color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular },
  embed: {
    marginTop: 6,
    maxWidth: 320,
    borderLeftWidth: 3,
    borderLeftColor: colors.fieldBorder,
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    padding: space.md,
    gap: 4,
  },
  site: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.medium },
  embedTitle: { color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold },
  embedText: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 18 },
  showImage: { alignSelf: 'flex-start', marginTop: space.xs, paddingHorizontal: space.sm, paddingVertical: 4, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border },
  showImageText: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.semibold },
  embedImage: { width: '100%', borderRadius: radius.lg, marginTop: 4, backgroundColor: colors.sunken },
  player: { aspectRatio: 16 / 9, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  playButton: { width: 48, height: 48, borderRadius: 24, backgroundColor: colors.scrim, alignItems: 'center', justifyContent: 'center', paddingLeft: 3 },
  voice: {
    marginTop: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    width: 260,
    backgroundColor: colors.surface,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 6,
    paddingRight: space.lg,
  },
  voicePlay: { width: 36, height: 36, borderRadius: 18, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' },
  voiceTrack: { height: 4, borderRadius: 2, backgroundColor: colors.raised, overflow: 'hidden' },
  voiceFill: { height: 4, backgroundColor: colors.accent },
  voiceTime: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.medium, fontVariant: ['tabular-nums'] },
  forward: { marginTop: 4, borderLeftWidth: 3, borderLeftColor: colors.fieldBorder, paddingLeft: space.md, gap: 4 },
  forwardHead: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  forwardLabel: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.semibold, fontStyle: 'italic' },
  forwardAuthor: { color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold },
  forwardMeta: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular },
  forwardImage: { width: 220, borderRadius: radius.xl, backgroundColor: colors.sunken },
  poll: { marginTop: 6, maxWidth: 340, backgroundColor: colors.surface, borderRadius: radius.xl, padding: space.md, gap: space.sm, borderWidth: 1, borderColor: colors.border },
  pollHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  pollQuestion: { flex: 1, color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
  pollHint: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular },
  pollFoot: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  pollPeek: { color: colors.text, fontSize: font.xs, fontFamily: fonts.semibold },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    minHeight: 44,
    paddingHorizontal: space.md,
    borderRadius: radius.lg,
    backgroundColor: colors.base,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  optionMine: { borderColor: colors.accent },
  optionBar: { position: 'absolute', left: 0, top: 0, bottom: 0, backgroundColor: colors.raised },
  optionCheck: { width: 18, height: 18, borderRadius: 4, borderWidth: 2, borderColor: colors.fieldBorder, alignItems: 'center', justifyContent: 'center' },
  optionCheckOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  optionText: { flex: 1, color: colors.text, fontSize: font.sm, fontFamily: fonts.medium },
  optionLeading: { color: colors.accent, fontSize: font.xs, fontFamily: fonts.semibold },
  optionTag: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.medium },
  pollLink: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start' },
  pollLinkText: { color: colors.accent, fontSize: font.sm, fontFamily: fonts.semibold },
  scheduleBody: { paddingHorizontal: space.lg, paddingBottom: space.sm, gap: space.md },
  scheduleText: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19 },
  optionShare: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.semibold, fontVariant: ['tabular-nums'] },
  thread: {
    marginTop: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    alignSelf: 'flex-start',
    maxWidth: 320,
    backgroundColor: colors.surface,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: space.md,
    minHeight: 38,
  },
  threadName: { flexShrink: 1, color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold },
  threadCount: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular },
}));
