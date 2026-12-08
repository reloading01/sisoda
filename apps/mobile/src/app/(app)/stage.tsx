import { VideoView } from '@livekit/react-native';
import {
  displayNameOf,
  hasPermission,
  isStageModerator,
  Permission,
  STAGE_TOPIC_MAX,
  startStageSchema,
  type PublicUser,
  type StageState,
  type VoiceParticipant,
} from '@sisoda/shared';
import { useMutation } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Alert } from '../../dialog';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { errorText, useCurrentUser } from '../../api';
import { useAppearance } from '../../appearance';
import { memberColors } from '../../chat';
import { SpeakingFrame, voiceErrorText } from '../../components/Voice';
import {
  Avatar,
  Button,
  EmptyState,
  ErrorText,
  Field,
  Icon,
  IconButton,
  ListSkeleton,
  PressableScale,
  Sheet,
  SheetGroup,
  SheetHeader,
  SheetItem,
  SheetScroll,
  ToggleRow,
  withHaptics,
  type IconName,
} from '../../components/ui';
import { issueMessage, upper } from '../../i18n';
import { openLocation } from '../../navigation';
import { displayName, useMembers, useServer } from '../../servers';
import { openProfile, openUserMenu } from '../../sheets';
import { font, fonts, makeStyles, radius, space, useColors } from '../../theme';
import { isIn, join, leave, setTalking, stageAction, toggleDeafen, toggleMute, useRoomParticipants, useSpeakers, useStageStates, useVoice } from '../../voice/connection';
import { useVoicePrefs } from '../../voice/prefs';

type Method = 'POST' | 'PUT' | 'PATCH' | 'DELETE';

const noStage = (channelId: string): StageState => ({ channelId, live: null, speakerIds: [], hands: [], invitedIds: [] });

// One mutation for every stage action, so a failure shows in one place whichever button caused it.
function useStageActions(channelId: string) {
  const mutation = useMutation({
    mutationFn: ({ path, method, body }: { path: string; method: Method; body?: unknown }) => stageAction(channelId, path, method, body),
  });
  const run = (path: string, method: Method, body?: unknown) =>
    mutation.mutateAsync({ path, method, body }).then(
      () => true,
      (err: unknown) => {
        console.error('Stage action failed', err);
        return false;
      },
    );
  return { run, error: mutation.error ? errorText(mutation.error) : null, pending: mutation.isPending };
}
type StageActions = ReturnType<typeof useStageActions>;

export default function StageRoom() {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const { serverId, channelId } = useLocalSearchParams<{ serverId: string; channelId: string }>();
  const me = useCurrentUser();
  const voice = useVoice();
  const talking = useSpeakers();
  const prefs = useVoicePrefs();
  const server = useServer(serverId);
  const channel = server.data?.channels.find((c) => c.id === channelId);
  const members = useMembers(serverId).data;
  const stages = useStageStates(serverId);
  const stage = stages.data?.find((s) => s.channelId === channelId) ?? noStage(channelId);
  const { participants } = useRoomParticipants(serverId, channelId);
  const actions = useStageActions(channelId);
  const [manageOpen, setManageOpen] = useState(false);
  const [target, setTarget] = useState<PublicUser | null>(null);
  const { roleColors } = useAppearance();
  const nameColors = useMemo(() => memberColors(members, server.data?.roles ?? [], roleColors, colors), [members, server.data?.roles, roleColors, colors]);

  const nameOf = useMemo(() => {
    const names = new Map(members?.map((m) => [m.user.id, displayName(m)]));
    return (user: PublicUser) => names.get(user.id) ?? displayNameOf(user);
  }, [members]);

  const inChannel = isIn(voice, channelId);
  const connected = inChannel && voice.status !== 'connecting';
  // LiveKit's join reaches the API a moment after we connect; until then we list ourselves from local state.
  const people = useMemo(() => {
    if (!inChannel || participants.some((p) => p.user.id === me.id)) return participants;
    const self: VoiceParticipant = {
      user: me,
      muted: voice.muted,
      deafened: voice.deafened,
      serverMuted: false,
      serverDeafened: false,
      camera: false,
      screen: false,
      joinedAt: '',
      allowClips: me.allowClips,
    };
    return [...participants, self];
  }, [participants, inChannel, me, voice.muted, voice.deafened]);

  if (!channel) {
    return (
      <View style={[styles.root, { paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }]}>
        <View style={styles.header}>
          <IconButton icon="chevronDown" label={t('voice.minimize')} color={colors.text} onPress={() => router.back()} />
        </View>
        {server.isPending ? <ListSkeleton rows={6} avatar /> : <EmptyState title={t('shell.channelGone')} />}
      </View>
    );
  }

  const moderator = isStageModerator(channel.permissions);
  const canConnect = hasPermission(channel.permissions, Permission.CONNECT);
  const speakerIds = new Set(stage.speakerIds);
  const speakers = people.filter((p) => speakerIds.has(p.user.id));
  const audience = people.filter((p) => !speakerIds.has(p.user.id));
  const amSpeaker = connected && speakerIds.has(me.id);
  const handRaised = stage.hands.some((h) => h.userId === me.id);
  const invited = connected && stage.invitedIds.includes(me.id);
  const seatsFull = channel.userLimit > 0 && speakers.length >= channel.userLimit;
  const joinError = voice.error?.channelId === channelId ? voice.error : null;
  const pending = voice.joining === channelId || (inChannel && voice.status === 'connecting');
  const feeds = voice.videos.filter((v) => speakerIds.has(v.userId));
  const filmed = new Set(feeds.filter((v) => v.source === 'camera').map((v) => v.userId));
  const seated = speakers.filter((p) => !filmed.has(p.user.id));
  const contentWidth = window.width - space.lg * 2;
  const speakerWidth = Math.min(120, contentWidth / 3);
  const audienceWidth = Math.min(84, (contentWidth - space.xs * 3) / 4);
  const status =
    voice.status === 'reconnecting' && inChannel
      ? t('voice.reconnecting')
      : pending
        ? t('voice.connecting')
        : channel.userLimit > 0
          ? t('channelKinds.stage.seats', { count: speakers.length, limit: channel.userLimit })
          : t('voice.people', { count: people.length });

  const select = (user: PublicUser) => (moderator ? setTarget(user) : openProfile(user.id, serverId));
  const targetSpeaker = target ? speakerIds.has(target.id) : false;
  const targetInvited = target ? stage.invitedIds.includes(target.id) : false;
  const targetHand = target ? stage.hands.some((h) => h.userId === target.id) : false;
  const closeTarget = () => setTarget(null);

  return (
    <View style={[styles.root, { paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }]}>
      <View style={styles.header}>
        <IconButton icon="chevronDown" label={t('voice.minimize')} color={colors.text} onPress={() => router.back()} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={styles.titleRow}>
            <Icon name="stage" size={16} color={colors.muted} />
            <Text numberOfLines={1} accessibilityRole="header" style={styles.title}>
              {channel.name}
            </Text>
            {stage.live && <LiveBadge />}
          </View>
          <Text numberOfLines={1} style={[styles.status, pending && { color: colors.warning }]}>
            {status}
          </Text>
        </View>
        <IconButton
          icon="chat"
          label={t('channelKinds.stage.chat')}
          color={colors.text}
          onPress={() => {
            openLocation({ serverId, channelId });
            router.back();
          }}
        />
        {moderator && (
          <View>
            <IconButton icon="hand" label={t('channelKinds.stage.manage')} color={colors.text} onPress={() => setManageOpen(true)} />
            {stage.hands.length > 0 && (
              <View pointerEvents="none" style={styles.handCount}>
                <Text style={styles.handCountText}>{stage.hands.length}</Text>
              </View>
            )}
          </View>
        )}
      </View>

      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.body}>
        <StageHeader title={channel.name} stage={stage} moderator={moderator} listeners={audience.length} actions={actions} />
        <View style={styles.content}>
        {invited && (
          <View accessibilityLiveRegion="polite" style={styles.invited}>
            <Text style={styles.invitedText}>{t('channelKinds.stage.invited')}</Text>
            <View style={styles.invitedActions}>
              <View style={{ flex: 1 }}>
                <Button
                  title={t('channelKinds.stage.stayListener')}
                  variant="secondary"
                  onPress={() => void actions.run('invitation', 'POST', { accept: false })}
                />
              </View>
              <View style={{ flex: 1 }}>
                <Button
                  title={t('channelKinds.stage.becomeSpeaker')}
                  busy={actions.pending}
                  onPress={() => void actions.run('invitation', 'POST', { accept: true })}
                />
              </View>
            </View>
          </View>
        )}

          <View accessibilityLabel={t('channelKinds.stage.speakers')} style={styles.section}>
            <Text style={styles.sectionLabel}>{upper(t('channelKinds.stage.speakersCount', { count: speakers.length }))}</Text>
            {feeds.map((feed) => (
              <View key={feed.key} style={[styles.feed, { width: contentWidth, height: Math.round((contentWidth * 9) / 16) }]}>
                <VideoView videoTrack={feed.track} style={StyleSheet.absoluteFill} objectFit="contain" mirror={feed.mirror} />
              </View>
            ))}
            {seated.length > 0 ? (
              <View style={[styles.grid, styles.centered, { rowGap: space.md }]}>
                {seated.map((p) => (
                  <Person
                    key={p.user.id}
                    participant={p}
                    name={nameOf(p.user)}
                    color={nameColors.get(p.user.id)}
                    width={speakerWidth}
                    avatar={88}
                    speaking={connected && talking.has(p.user.id)}
                    onPress={() => select(p.user)}
                    onLongPress={() => openUserMenu(p.user, serverId)}
                  />
                ))}
              </View>
            ) : (
              speakers.length === 0 && <Text style={styles.muted}>{t('channelKinds.stage.noSpeakers')}</Text>
            )}
          </View>

          <View style={styles.divider} />

          <View accessibilityLabel={t('channelKinds.stage.audience')} style={styles.section}>
            <View style={styles.audienceHead}>
              <Text style={styles.sectionLabel}>{upper(t('channelKinds.stage.audienceCount', { count: audience.length }))}</Text>
              {moderator && stage.hands.length > 0 && (
                <PressableScale
                  accessibilityRole="button"
                  onPress={() => setManageOpen(true)}
                  hitSlop={8}
                  style={({ pressed }) => [styles.handsChip, pressed && { opacity: 0.8 }]}
                >
                  <Icon name="hand" size={14} color={colors.accent} />
                  <Text style={styles.handsChipText}>{t('channelKinds.stage.handsCount', { count: stage.hands.length })}</Text>
                </PressableScale>
              )}
            </View>
            {audience.length > 0 ? (
              <View style={[styles.grid, styles.centered, { gap: space.xs }]}>
                {audience.map((p) => (
                  <Person
                    key={p.user.id}
                    participant={p}
                    name={nameOf(p.user)}
                    width={audienceWidth}
                    avatar={44}
                    speaking={false}
                    hand={stage.hands.some((h) => h.userId === p.user.id)}
                    invited={stage.invitedIds.includes(p.user.id)}
                    onPress={() => select(p.user)}
                    onLongPress={() => openUserMenu(p.user, serverId)}
                  />
                ))}
              </View>
            ) : (
              <Text style={styles.muted}>{t('channelKinds.stage.noAudience')}</Text>
            )}
          </View>
        </View>
      </ScrollView>

      {/* The control sheet's background reaches the screen edges; its buttons stay inside the safe area. */}
      <View
        style={[
          styles.controls,
          {
            paddingBottom: insets.bottom + space.md,
            marginLeft: -insets.left,
            marginRight: -insets.right,
            paddingLeft: insets.left + space.md,
            paddingRight: insets.right + space.md,
          },
        ]}
      >
        {actions.error && <ErrorText>{actions.error}</ErrorText>}
        {connected && voice.deviceError && <Text style={styles.warning}>{t(`voice.deviceErrors.${voice.deviceError}`)}</Text>}
        {connected && (voice.serverMuted || voice.serverDeafened) && (
          <Text style={styles.warning}>{t(voice.serverDeafened ? 'voice.serverDeafened' : 'voice.serverMuted')}</Text>
        )}
        {connected ? (
          <>
            {amSpeaker && prefs.mode === 'ptt' && (
              <PressableScale
                accessibilityRole="button"
                accessibilityLabel={t('voice.holdToTalk')}
                disabled={voice.muted || voice.deafened}
                onPressIn={() => setTalking(true)}
                onPressOut={() => setTalking(false)}
                style={[styles.ptt, voice.talking && styles.pttOn, (voice.muted || voice.deafened) && { opacity: 0.4 }]}
              >
                <Icon name="mic" size={20} color={voice.talking ? colors.accentFg : colors.text} />
                <Text style={[styles.pttText, voice.talking && { color: colors.accentFg }]}>{t(voice.talking ? 'voice.talking' : 'voice.holdToTalk')}</Text>
              </PressableScale>
            )}
            <View style={styles.controlRow}>
              {amSpeaker && (
                <Control icon={voice.muted ? 'micOff' : 'mic'} label={t(voice.muted ? 'voice.unmute' : 'voice.mute')} off={voice.muted} onPress={toggleMute} />
              )}
              {amSpeaker ? (
                <Control icon="arrowDown" label={t('channelKinds.stage.stepDown')} onPress={() => void actions.run(`speakers/${me.id}`, 'DELETE')} />
              ) : moderator ? (
                <Control icon="arrowUp" label={t('channelKinds.stage.takeStage')} onPress={() => void actions.run(`speakers/${me.id}`, 'POST')} />
              ) : (
                <Control
                  icon="hand"
                  label={handRaised ? t('channelKinds.stage.lowerHand') : t('channelKinds.stage.raiseHand')}
                  on={handRaised}
                  onPress={() => void actions.run('hand', 'PUT', { raised: !handRaised })}
                />
              )}
              <Control
                icon={voice.deafened ? 'headphonesOff' : 'headphones'}
                label={t(voice.deafened ? 'voice.undeafen' : 'voice.deafen')}
                on={voice.deafened}
                onPress={toggleDeafen}
              />
              <Control
                icon="hangup"
                label={t('voice.leave')}
                danger
                onPress={() => {
                  leave();
                  router.back();
                }}
              />
            </View>
          </>
        ) : canConnect ? (
          <>
            {joinError && <ErrorText>{voiceErrorText(t, joinError)}</ErrorText>}
            <Button
              title={pending ? t('voice.connecting') : moderator ? t('channelKinds.stage.join') : t('channelKinds.stage.joinAudience')}
              busy={pending}
              onPress={() => void join(serverId, channelId, { label: channel.name })}
            />
          </>
        ) : (
          <Text style={styles.muted}>{t('channelKinds.stage.noConnect')}</Text>
        )}
      </View>

      <Sheet visible={manageOpen} onClose={() => setManageOpen(false)}>
        <SheetHeader leading={<Icon name="stage" size={22} color={colors.muted} />} title={t('channelKinds.stage.manage')} />
        <SheetScroll>
          <ManageList
            stage={stage}
            people={people}
            meId={me.id}
            seatsFull={seatsFull}
            nameOf={nameOf}
            actions={actions}
          />
        </SheetScroll>
      </Sheet>

      <Sheet visible={target !== null} onClose={closeTarget}>
        {target && (
          <>
            <SheetHeader
              leading={<Avatar user={target} size={40} ring={colors.surface} />}
              title={nameOf(target)}
              subtitle={
                targetInvited
                  ? t('channelKinds.stage.invitedBadge')
                  : targetHand
                    ? t('channelKinds.stage.handRaised')
                    : targetSpeaker
                      ? t('channelKinds.stage.speakers')
                      : t('channelKinds.stage.audience')
              }
            />
            <SheetGroup>
              {!targetSpeaker && !targetInvited && target.id !== me.id && (
                <SheetItem
                  icon="arrowUp"
                  label={t('channelKinds.stage.invite')}
                  onPress={() => {
                    closeTarget();
                    void actions.run(`speakers/${target.id}`, 'POST');
                  }}
                />
              )}
              {targetSpeaker && (
                <SheetItem
                  icon="arrowDown"
                  label={t('channelKinds.stage.toAudience')}
                  onPress={() => {
                    closeTarget();
                    void actions.run(`speakers/${target.id}`, 'DELETE');
                  }}
                />
              )}
              {targetHand && (
                <SheetItem
                  icon="hand"
                  label={t('channelKinds.stage.dismissHand')}
                  onPress={() => {
                    closeTarget();
                    void actions.run(`hands/${target.id}`, 'DELETE');
                  }}
                />
              )}
              <SheetItem
                icon="users"
                label={t('channelKinds.stage.profile')}
                onPress={() => {
                  closeTarget();
                  openProfile(target.id, serverId);
                }}
              />
            </SheetGroup>
            {target.id !== me.id && (
              <SheetGroup>
                <SheetItem
                  icon="userMinus"
                  danger
                  label={t('channelKinds.stage.remove')}
                  onPress={() => {
                    closeTarget();
                    void actions.run(`participants/${target.id}`, 'DELETE');
                  }}
                />
              </SheetGroup>
            )}
          </>
        )}
      </Sheet>
    </View>
  );
}

function LiveBadge() {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <View style={styles.live}>
      <Text style={styles.liveText}>{t('channelKinds.stage.live')}</Text>
    </View>
  );
}

// What is on: the topic as the headline, with starting, editing and ending for moderators.
function StageHeader({
  title,
  stage,
  moderator,
  listeners,
  actions,
}: {
  title: string;
  stage: StageState;
  moderator: boolean;
  listeners: number;
  actions: StageActions;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [sheet, setSheet] = useState<'start' | 'edit' | null>(null);
  const { live } = stage;
  const end = () =>
    live &&
    Alert.alert(t('channelKinds.stage.end'), live.topic, [
      { text: t('actions.cancel'), style: 'cancel' },
      { text: t('channelKinds.stage.end'), style: 'destructive', onPress: () => void actions.run('', 'DELETE') },
    ]);
  return (
    <View style={styles.headline}>
      {live ? (
        <View style={styles.liveRow}>
          <LiveBadge />
          <Elapsed since={live.startedAt} />
          <Text style={styles.faint}>·</Text>
          <Text style={styles.muted}>{t('channelKinds.stage.listeners', { count: listeners })}</Text>
        </View>
      ) : null}
      <Text style={styles.topic}>{live ? live.topic : title}</Text>
      {!live && <Text style={styles.muted}>{t(moderator ? 'channelKinds.stage.idleModerator' : 'channelKinds.stage.idle')}</Text>}
      {moderator && (
        <View style={styles.topicActions}>
          {live ? (
            <>
              <Button small icon="pencil" variant="secondary" title={t('channelKinds.stage.editTopic')} onPress={() => setSheet('edit')} />
              <Button small icon="stop" variant="danger" title={t('channelKinds.stage.end')} onPress={end} />
            </>
          ) : (
            <Button title={t('channelKinds.stage.startTitle')} onPress={() => setSheet('start')} />
          )}
        </View>
      )}
      <Sheet visible={sheet !== null} onClose={() => setSheet(null)}>
        {sheet && <TopicSheet initial={sheet === 'edit' ? (live?.topic ?? '') : ''} start={sheet === 'start'} actions={actions} onDone={() => setSheet(null)} />}
      </Sheet>
    </View>
  );
}

function Elapsed({ since }: { since: string }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const total = Math.max(0, Math.floor((now - new Date(since).getTime()) / 1000));
  const h = Math.floor(total / 3600);
  const m = String(Math.floor(total / 60) % 60).padStart(h ? 2 : 1, '0');
  const time = `${h ? `${h}:` : ''}${m}:${String(total % 60).padStart(2, '0')}`;
  return (
    <Text accessibilityLabel={t('channelKinds.stage.elapsed', { time })} style={styles.elapsed}>
      {time}
    </Text>
  );
}

// Starting a stage (topic and the server notice) or renaming the running one's topic.
function TopicSheet({ initial, start, actions, onDone }: { initial: string; start: boolean; actions: StageActions; onDone: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const { height } = useWindowDimensions();
  const [topic, setTopic] = useState(initial);
  const [notify, setNotify] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const submit = async () => {
    const parsed = startStageSchema.shape.topic.safeParse(topic);
    setError(parsed.success ? undefined : issueMessage(parsed.error.issues[0]?.message ?? ''));
    if (!parsed.success) return;
    const done = start ? await actions.run('start', 'POST', { topic: parsed.data, notify }) : await actions.run('', 'PATCH', { topic: parsed.data });
    if (done) onDone();
  };
  return (
    <KeyboardAwareScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" bottomOffset={space.lg} style={{ maxHeight: height * 0.8 }}>
      <SheetHeader title={t(start ? 'channelKinds.stage.startTitle' : 'channelKinds.stage.editTopic')} subtitle={start ? t('channelKinds.stage.startHint') : undefined} />
      <View style={styles.formBody}>
        <Field
          label={t('channelKinds.stage.topic')}
          value={topic}
          onChangeText={setTopic}
          maxLength={STAGE_TOPIC_MAX}
          placeholder={t('channelKinds.stage.topicPlaceholder')}
          autoFocus
          returnKeyType="done"
          onSubmitEditing={() => void submit()}
          error={error}
        />
      </View>
      {start && <ToggleRow label={t('channelKinds.stage.notify')} hint={t('channelKinds.stage.notifyHint')} value={notify} onChange={setNotify} />}
      <View style={styles.formBody}>
        {actions.error && <ErrorText>{actions.error}</ErrorText>}
        <Button title={start ? t('channelKinds.stage.start') : t('actions.save')} busy={actions.pending} onPress={() => void submit()} />
      </View>
    </KeyboardAwareScrollView>
  );
}

function Person({
  participant: p,
  name,
  color,
  width,
  avatar,
  speaking,
  hand,
  invited,
  onPress,
  onLongPress,
}: {
  participant: VoiceParticipant;
  name: string;
  color?: string | undefined;
  width: number;
  avatar: number;
  speaking: boolean;
  hand?: boolean;
  invited?: boolean;
  onPress: () => void;
  onLongPress: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const muted = p.muted || p.serverMuted;
  const status = invited ? t('channelKinds.stage.invitedBadge') : hand ? t('channelKinds.stage.handRaised') : null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={status ? `${name}, ${status}` : name}
      onPress={onPress}
      onLongPress={withHaptics(onLongPress)}
      delayLongPress={300}
      style={({ pressed }) => [styles.person, { width }, pressed && { backgroundColor: colors.hover }]}
    >
      <View style={[styles.ring, { borderRadius: avatar / 2 + 4 }, invited && styles.ringInvited]}>
        <Avatar user={p.user} size={avatar} ring={colors.sunken} />
        <SpeakingFrame speaking={speaking} radius={avatar / 2 + 4} />
        {hand && (
          <View style={styles.handBadge}>
            <Icon name="hand" size={12} color={colors.accentFg} />
          </View>
        )}
        {muted && avatar > 50 && (
          <View style={styles.mutedBadge}>
            <Icon name="micOff" size={12} color={p.serverMuted ? colors.danger : colors.text} />
          </View>
        )}
      </View>
      <Text numberOfLines={1} style={[styles.personName, avatar < 50 && { fontSize: font.xs }, color !== undefined && { color }]}>
        {name}
      </Text>
    </Pressable>
  );
}

// The moderator's queue: raised hands in raising order, then the speakers.
function ManageList({
  stage,
  people,
  meId,
  seatsFull,
  nameOf,
  actions,
}: {
  stage: StageState;
  people: VoiceParticipant[];
  meId: string;
  seatsFull: boolean;
  nameOf: (user: PublicUser) => string;
  actions: StageActions;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const byId = new Map(people.map((p) => [p.user.id, p.user]));
  const hands = stage.hands.flatMap((h) => byId.get(h.userId) ?? []);
  const speakers = stage.speakerIds.flatMap((id) => byId.get(id) ?? []);
  return (
    <View style={styles.manage}>
      <Text style={styles.sectionLabel}>{upper(t('channelKinds.stage.handsCount', { count: hands.length }))}</Text>
      {seatsFull && <Text style={styles.warning}>{t('channelKinds.stage.seatsFull')}</Text>}
      {hands.length === 0 ? (
        <Text style={styles.muted}>{t('channelKinds.stage.noHands')}</Text>
      ) : (
        hands.map((user) => (
          <QueueRow key={user.id} user={user} name={nameOf(user)}>
            <Button small variant="secondary" title={t('channelKinds.stage.invite')} disabled={actions.pending} onPress={() => void actions.run(`speakers/${user.id}`, 'POST')} />
            <IconButton icon="close" size={18} label={t('channelKinds.stage.dismissHand')} onPress={() => void actions.run(`hands/${user.id}`, 'DELETE')} />
          </QueueRow>
        ))
      )}
      <Text style={[styles.sectionLabel, { marginTop: space.md }]}>{upper(t('channelKinds.stage.speakersCount', { count: speakers.length }))}</Text>
      {speakers.length === 0 ? (
        <Text style={styles.muted}>{t('channelKinds.stage.noSpeakers')}</Text>
      ) : (
        speakers.map((user) => (
          <QueueRow key={user.id} user={user} name={nameOf(user)}>
            {user.id !== meId && (
              <>
                <Button small variant="secondary" title={t('channelKinds.stage.toAudience')} onPress={() => void actions.run(`speakers/${user.id}`, 'DELETE')} />
                <Button small variant="danger" title={t('channelKinds.stage.removeShort')} onPress={() => void actions.run(`participants/${user.id}`, 'DELETE')} />
              </>
            )}
          </QueueRow>
        ))
      )}
    </View>
  );
}

function QueueRow({ user, name, children }: { user: PublicUser; name: string; children: ReactNode }) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <View style={styles.queueRow}>
      <Avatar user={user} size={32} ring={colors.surface} />
      <Text numberOfLines={1} style={styles.queueName}>
        {name}
      </Text>
      {children}
    </View>
  );
}

// `off`: a muted mic, red as in the voice room.
function Control({ icon, label, onPress, on, off, danger }: { icon: IconName; label: string; onPress: () => void; on?: boolean; off?: boolean; danger?: boolean }) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={on === undefined && off === undefined ? undefined : { selected: on ?? off }}
      onPress={onPress}
      scaleTo={0.94}
      style={({ pressed }) => [styles.controlCell, pressed && { opacity: 0.8 }]}
    >
      <View style={[styles.control, on && styles.controlOn, off && styles.controlOff, danger && { backgroundColor: colors.danger }]}>
        <Icon name={icon} size={24} color={danger ? colors.accentFg : on ? colors.base : off ? colors.danger : colors.text} />
      </View>
      <Text numberOfLines={1} style={styles.controlLabel}>
        {label}
      </Text>
    </PressableScale>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.sunken },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingHorizontal: space.xs, minHeight: 60 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  title: { flexShrink: 1, color: colors.text, fontSize: font.lg, fontFamily: fonts.bold },
  status: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.medium, fontVariant: ['tabular-nums'] },
  handCount: {
    position: 'absolute',
    top: 2,
    right: 0,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 4,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  handCountText: { color: colors.accentFg, fontSize: 11, fontFamily: fonts.bold },
  body: { paddingBottom: space.xl },
  liveRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  headline: {
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingTop: space.sm,
    paddingBottom: space.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  content: { alignItems: 'center', gap: space.xl, paddingHorizontal: space.lg, paddingTop: space.xl },
  section: { alignSelf: 'stretch', alignItems: 'center', gap: space.md },
  centered: { justifyContent: 'center' },
  divider: { alignSelf: 'stretch', height: StyleSheet.hairlineWidth, backgroundColor: colors.border },
  elapsed: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.mono, fontVariant: ['tabular-nums'] },
  faint: { color: colors.faint, fontSize: font.sm, fontFamily: fonts.regular },
  topic: { color: colors.text, fontSize: 24, fontFamily: fonts.bold, lineHeight: 30 },
  topicActions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, paddingTop: space.xs },
  formBody: { paddingHorizontal: space.lg, paddingTop: space.sm, gap: space.md },
  live: { borderRadius: radius.pill, backgroundColor: colors.accent, paddingHorizontal: 7, paddingVertical: 1 },
  liveText: { color: colors.accentFg, fontSize: 11, fontFamily: fonts.bold, letterSpacing: 0.5 },
  invited: { alignSelf: 'stretch', backgroundColor: colors.accentSoft, borderRadius: radius.card, padding: space.md, gap: space.md },
  invitedText: { color: colors.text, fontSize: font.base, fontFamily: fonts.medium },
  invitedActions: { flexDirection: 'row', gap: space.sm },
  sectionLabel: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5, paddingTop: space.xs },
  audienceHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: space.sm, minHeight: 28 },
  handsChip: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 32, paddingHorizontal: space.md, borderRadius: radius.pill, backgroundColor: colors.accentSoft },
  handsChipText: { color: colors.accent, fontSize: font.sm, fontFamily: fonts.semibold },
  feed: { borderRadius: radius.card, backgroundColor: colors.sunken, overflow: 'hidden' },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  person: { alignItems: 'center', gap: 6, paddingVertical: space.sm, borderRadius: radius.lg },
  ring: { padding: 4 },
  ringInvited: { borderWidth: 2, padding: 2, borderColor: colors.accent, borderStyle: 'dashed' },
  handBadge: {
    position: 'absolute',
    top: -4,
    right: -6,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: colors.sunken,
  },
  mutedBadge: {
    position: 'absolute',
    right: -2,
    bottom: -2,
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: colors.raised,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 3,
    borderColor: colors.sunken,
  },
  personName: { maxWidth: '100%', paddingHorizontal: 2, color: colors.text, fontSize: font.sm, fontFamily: fonts.medium, textAlign: 'center' },
  muted: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19 },
  warning: { color: colors.warning, fontSize: font.sm, fontFamily: fonts.medium, textAlign: 'center' },
  controls: { paddingTop: space.md, paddingHorizontal: space.md, gap: space.md, backgroundColor: colors.base, borderTopLeftRadius: radius.sheet, borderTopRightRadius: radius.sheet },
  controlRow: { flexDirection: 'row', justifyContent: 'space-evenly', alignItems: 'flex-start' },
  controlCell: { flex: 1, alignItems: 'center', gap: 6, minWidth: 0 },
  control: { width: 52, height: 52, borderRadius: 26, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' },
  controlOn: { backgroundColor: colors.text },
  controlOff: { backgroundColor: colors.dangerSoft },
  controlLabel: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.medium, textAlign: 'center', paddingHorizontal: 2 },
  ptt: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    minHeight: 52,
    borderRadius: radius.pill,
    backgroundColor: colors.raised,
  },
  pttOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  pttText: { color: colors.text, fontSize: font.base, fontFamily: fonts.semibold },
  manage: { paddingHorizontal: space.lg, paddingBottom: space.md, gap: space.xs },
  queueRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 52 },
  queueName: { flex: 1, minWidth: 0, color: colors.text, fontSize: font.base, fontFamily: fonts.medium },
}));
