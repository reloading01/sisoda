import {
  hasPermission,
  isStageModerator,
  Permission,
  STAGE_TOPIC_MAX,
  startStageSchema,
  type Channel,
  type PublicUser,
  type StageState,
} from '@sisoda/shared';
import { useMutation } from '@tanstack/react-query';
import i18next from 'i18next';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { ApiError, useCurrentUser } from '../api';
import { MessagePane } from '../components/messages';
import { MenuButton } from '../pages/shell';
import { UserCard } from '../components/userCard';
import { UserContextMenu } from '../components/userMenu';
import { useAppearance } from '../appearance';
import { useNow } from '../format';
import { memberColors, useDisplayName, useMembers, useServer } from '../servers';
import { Avatar, dangerOutlineButton, Field, FormError, Dialog, DialogActions, ghostButton, Menu, primaryButton, secondaryButton, Switch, type MenuItem } from '../ui';
import { CloseIcon, LogoutIcon, PencilIcon, StageIcon, UserIcon } from '../icons';
import { CallStage } from './CallStage';
import { followedMove, isIn, join, useChannelParticipants, useVoice } from './connection';
import { ChatIcon, HandIcon, StepDownIcon, StepUpIcon } from './icons';
import { stageAction, useStage } from './stage';
import { E2eeBadge, PillButton, VoiceAlerts, VoiceControls } from './VoicePanel';
import { speakingOutline, StateIcons, useParticipantViews, type ParticipantView } from './VoiceParticipants';

type Side = 'chat' | 'manage' | null;

const noStage = (channelId: string): StageState => ({ channelId, live: null, speakerIds: [], hands: [], invitedIds: [] });

// One mutation for every stage action, so a failure shows in one place whichever button caused it.
function useStageActions(channelId: string) {
  const mutation = useMutation({
    mutationFn: ({ path, method, body }: { path: string; method: 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: unknown }) =>
      stageAction(path ? `${channelId}/${path}` : channelId, method, body),
  });
  const run = (path: string, method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', body?: unknown) =>
    mutation.mutateAsync({ path, method, body }).then(
      () => true,
      (err: unknown) => {
        console.error('Stage action failed', err);
        return false;
      },
    );
  const error = mutation.error ? (mutation.error instanceof ApiError ? mutation.error.message : i18next.t('voice:stageChannel.failed')) : null;
  return { run, error, pending: mutation.isPending, reset: mutation.reset };
}
type StageActions = ReturnType<typeof useStageActions>;

export function StageChannelView({ serverId, channel }: { serverId: string; channel: Channel }) {
  const { t } = useTranslation('voice');
  const voice = useVoice();
  const me = useCurrentUser();
  const navigate = useNavigate();
  const participants = useParticipantViews(useChannelParticipants(serverId, channel.id), channel.id);
  const stage = useStage(serverId, channel.id) ?? noStage(channel.id);
  const actions = useStageActions(channel.id);
  const [side, setSide] = useState<Side>(null);
  const moderator = isStageModerator(channel.permissions);
  const inChannel = isIn(voice, channel.id);
  const connected = inChannel && voice.status !== 'connecting';
  const pending = voice.joining === channel.id || (inChannel && voice.status === 'connecting');
  const joinError = voice.error?.channelId === channel.id ? voice.error : null;
  const canConnect = hasPermission(channel.permissions, Permission.CONNECT);
  const moved = voice.moved?.from === channel.id ? voice.moved : null;

  const speakerIds = new Set(stage.speakerIds);
  const speakers = participants.filter((p) => speakerIds.has(p.user.id));
  const audience = participants.filter((p) => !speakerIds.has(p.user.id));
  const amSpeaker = connected && speakerIds.has(me.id);
  const handRaised = stage.hands.some((h) => h.userId === me.id);
  const invited = connected && stage.invitedIds.includes(me.id);
  const seatsFull = channel.userLimit > 0 && speakers.length >= channel.userLimit;
  const feeds = connected ? voice.videos : [];
  const filmed = speakers.filter((p) => feeds.some((f) => f.userId === p.user.id));
  const seated = speakers.filter((p) => !feeds.some((f) => f.userId === p.user.id && f.source === 'camera'));
  const members = useMembers(serverId).data;
  const roles = useServer(serverId).data?.roles;
  useAppearance();
  const colors = memberColors(members, roles ?? []);

  useEffect(() => {
    if (!moved) return;
    followedMove();
    navigate(`/app/servers/${moved.serverId}/${moved.channelId}`);
  }, [moved, navigate]);

  const toggleSide = (next: Exclude<Side, null>) => setSide((current) => (current === next ? null : next));

  return (
    <>
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
        <MenuButton />
        <span className="text-faint">
          <StageIcon />
        </span>
        <h1 className="min-w-0 shrink truncate font-semibold">{channel.name}</h1>
        {stage.live && <LiveBadge />}
        {connected && <E2eeBadge compact />}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {moderator && (stage.live || stage.hands.length > 0) && (
            <HeaderButton label={t('stageChannel.manage')} active={side === 'manage'} onClick={() => toggleSide('manage')}>
              <HandIcon />
              {stage.hands.length > 0 && (
                <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold text-accent-fg">
                  {stage.hands.length}
                </span>
              )}
            </HeaderButton>
          )}
          <HeaderButton label={t('channel.chat')} active={side === 'chat'} onClick={() => toggleSide('chat')}>
            <ChatIcon />
          </HeaderButton>
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <section
          aria-label={t('stageChannel.label')}
          className={`min-w-0 flex-1 flex-col bg-sunken light:bg-surface ${side ? 'hidden lg:flex' : 'flex'}`}
        >
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            <StageHeader channel={channel} stage={stage} moderator={moderator} listeners={audience.length} actions={actions} />
            <div className="mx-auto flex w-full max-w-5xl flex-col items-center gap-8 px-4 pt-8 pb-10 sm:px-6 sm:pt-[9vh]">
              {invited && (
                <div
                  role="status"
                  className="flex w-full max-w-xl flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-accent/50 bg-accent-soft px-3 py-2.5"
                >
                  <p className="min-w-0 flex-1 text-sm">{t('stageChannel.invited')}</p>
                  <div className="flex gap-2">
                    <button type="button" className={secondaryButton} onClick={() => void actions.run('invitation', 'POST', { accept: false })}>
                      {t('stageChannel.stayListener')}
                    </button>
                    <button
                      type="button"
                      className={primaryButton}
                      disabled={actions.pending}
                      onClick={() => void actions.run('invitation', 'POST', { accept: true })}
                    >
                      {t('stageChannel.becomeSpeaker')}
                    </button>
                  </div>
                </div>
              )}
              <section aria-label={t('stageChannel.speakers')} className="flex w-full flex-col items-center gap-4">
                <h2 className={sectionLabel}>
                  {t('stageChannel.speakersCount', { count: speakers.length })}
                  {channel.userLimit > 0 && (
                    <span className="font-normal tracking-normal normal-case">
                      {' '}
                      ({t('stageChannel.seats', { count: speakers.length, limit: channel.userLimit })})
                    </span>
                  )}
                </h2>
                {filmed.length > 0 && (
                  <div className="w-full max-w-3xl">
                    <CallStage serverId={serverId} participants={filmed} connected={connected} videoOnly />
                  </div>
                )}
                {seated.length > 0 ? (
                  <ul className="flex flex-wrap justify-center gap-x-3 gap-y-4 sm:gap-x-6">
                    {seated.map((p) => (
                      <SpeakerCard
                        key={p.user.id}
                        serverId={serverId}
                        participant={p}
                        color={colors.get(p.user.id)}
                        moderator={moderator}
                        actions={actions}
                      />
                    ))}
                  </ul>
                ) : (
                  speakers.length === 0 && <p className="text-sm text-muted">{t('stageChannel.noSpeakers')}</p>
                )}
              </section>
              <div aria-hidden className="h-px w-full max-w-2xl bg-border" />
              <section aria-label={t('stageChannel.audience')} className="flex w-full flex-col items-center gap-3">
                <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
                  <h2 className={sectionLabel}>{t('stageChannel.audienceCount', { count: audience.length })}</h2>
                  {moderator && stage.hands.length > 0 && (
                    <button
                      type="button"
                      className="inline-flex h-6 items-center gap-1.5 rounded-sm px-1.5 text-xs font-medium text-accent hover:bg-hover pointer-coarse:h-9"
                      onClick={() => setSide('manage')}
                    >
                      <HandIcon size={14} />
                      {t('stageChannel.handsCount', { count: stage.hands.length })}
                    </button>
                  )}
                </div>
                {audience.length > 0 ? (
                  <ul className="flex max-w-3xl flex-wrap justify-center gap-1">
                    {audience.map((p) => (
                      <AudienceMember
                        key={p.user.id}
                        serverId={serverId}
                        participant={p}
                        stage={stage}
                        moderator={moderator}
                        actions={actions}
                      />
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted">{t('stageChannel.noAudience')}</p>
                )}
              </section>
            </div>
          </div>
          <div className="flex shrink-0 flex-col items-center gap-2 border-t border-border px-3 pt-3 pb-3">
            <FormError message={actions.error ?? undefined} />
            {connected ? (
              <>
                <div role="toolbar" aria-label={t('channel.controls')} className="flex flex-wrap items-center justify-center gap-2 sm:gap-3">
                  <VoiceControls
                    channel={channel}
                    extra={
                      amSpeaker ? (
                        <PillButton
                          label={t('stageChannel.stepDown')}
                          active={false}
                          onClick={() => void actions.run(`speakers/${me.id}`, 'DELETE')}
                        >
                          <StepDownIcon />
                        </PillButton>
                      ) : moderator ? (
                        <PillButton
                          label={t('stageChannel.takeStage')}
                          active={false}
                          onClick={() => void actions.run(`speakers/${me.id}`, 'POST')}
                        >
                          <StepUpIcon />
                        </PillButton>
                      ) : (
                        <PillButton
                          label={handRaised ? t('stageChannel.lowerHand') : t('stageChannel.raiseHand')}
                          active={handRaised}
                          toggle
                          onClick={() => void actions.run('hand', 'PUT', { raised: !handRaised })}
                        >
                          <HandIcon />
                        </PillButton>
                      )
                    }
                  />
                </div>
                <VoiceAlerts />
              </>
            ) : (
              <>
                {joinError && <FormError message={joinError.message ?? t(`errors.${joinError.code}`)} />}
                {canConnect ? (
                  // Before the stage goes live, starting it is the moderator's main action, so joining stays secondary.
                  <button
                    type="button"
                    className={stage.live ? primaryButton : secondaryButton}
                    disabled={pending}
                    onClick={() => void join(serverId, channel.id)}
                  >
                    {pending ? t('channel.connecting') : moderator ? t('channel.join') : t('stageChannel.joinAudience')}
                  </button>
                ) : (
                  <p className="text-sm text-muted">{t('panel.noConnect')}</p>
                )}
              </>
            )}
          </div>
        </section>
        {side === 'chat' && (
          <div className="flex min-w-0 flex-1 flex-col border-border lg:max-w-96 lg:border-l">
            <MessagePane serverId={serverId} channel={channel} />
          </div>
        )}
        {side === 'manage' && moderator && (
          <ManagePanel
            serverId={serverId}
            stage={stage}
            participants={participants}
            seatsFull={seatsFull}
            actions={actions}
            onClose={() => setSide(null)}
          />
        )}
      </div>
    </>
  );
}

function HeaderButton({ label, active, onClick, children }: { label: string; active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-expanded={active}
      onClick={onClick}
      className={`relative flex size-8 shrink-0 items-center justify-center rounded-md transition-colors duration-(--sis-duration-fast) hover:bg-hover hover:text-text aria-expanded:bg-hover pointer-coarse:size-10 ${
        active ? 'text-text' : 'text-muted'
      }`}
    >
      {children}
    </button>
  );
}

function LiveBadge() {
  const { t } = useTranslation('voice');
  return (
    <span className="shrink-0 rounded-sm bg-accent px-1.5 text-[11px] leading-5 font-bold tracking-wide text-accent-fg">
      {t('stageChannel.live')}
    </span>
  );
}

const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = String(Math.floor(s / 60) % 60).padStart(h ? 2 : 1, '0');
  return `${h ? `${h}:` : ''}${m}:${String(s % 60).padStart(2, '0')}`;
};

// Its own component, so the ticking clock re-renders only itself.
function LiveMeta({ startedAt, listeners }: { startedAt: string; listeners: number }) {
  const { t } = useTranslation('voice');
  const time = clock(useNow(true) - new Date(startedAt).getTime());
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
      <LiveBadge />
      <time dateTime={startedAt} aria-label={t('stageChannel.elapsed', { time })} className="font-mono tabular-nums">
        {time}
      </time>
      <span aria-hidden className="text-faint">
        ·
      </span>
      <span>{t('stageChannel.listeners', { count: listeners })}</span>
    </p>
  );
}

const sectionLabel = 'text-xs font-semibold tracking-wide text-faint uppercase';

// What is on: the topic as the headline, with starting, editing and ending for moderators.
function StageHeader({
  channel,
  stage,
  moderator,
  listeners,
  actions,
}: {
  channel: Channel;
  stage: StageState;
  moderator: boolean;
  listeners: number;
  actions: StageActions;
}) {
  const { t } = useTranslation('voice');
  const [dialog, setDialog] = useState<'start' | 'edit' | null>(null);
  const { live } = stage;
  return (
    <div className="border-b border-border">
      <div className="mx-auto flex w-full max-w-5xl flex-wrap items-end gap-x-6 gap-y-4 px-4 py-5 sm:px-6 sm:py-6">
        <div className="min-w-0 flex-1 basis-72">
          {live && <LiveMeta startedAt={live.startedAt} listeners={listeners} />}
          <p className={`text-2xl leading-tight font-semibold break-words sm:text-[1.75rem] ${live ? 'mt-2' : ''}`}>{live ? live.topic : channel.name}</p>
          {!live && <p className="mt-1.5 text-sm text-muted">{t(moderator ? 'stageChannel.idleModerator' : 'stageChannel.idle')}</p>}
        </div>
        {moderator && (
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {live ? (
              <>
                <button type="button" className={`${secondaryButton} gap-2 px-3`} onClick={() => setDialog('edit')}>
                  <PencilIcon />
                  {t('stageChannel.editTopic')}
                </button>
                <button type="button" className={dangerOutlineButton} disabled={actions.pending} onClick={() => void actions.run('', 'DELETE')}>
                  {t('stageChannel.end')}
                </button>
              </>
            ) : (
              <button type="button" className={primaryButton} onClick={() => setDialog('start')}>
                {t('stageChannel.startTitle')}
              </button>
            )}
          </div>
        )}
      </div>
      {dialog && (
        <TopicDialog
          initial={dialog === 'edit' ? (live?.topic ?? '') : ''}
          start={dialog === 'start'}
          actions={actions}
          onClose={() => {
            actions.reset();
            setDialog(null);
          }}
        />
      )}
    </div>
  );
}

// Starting a stage (topic and the server notice) or renaming the running one's topic.
function TopicDialog({ initial, start, actions, onClose }: { initial: string; start: boolean; actions: StageActions; onClose: () => void }) {
  const { t } = useTranslation('voice');
  const [topic, setTopic] = useState(initial);
  const [notify, setNotify] = useState(false);
  const [error, setError] = useState<string | undefined>();

  async function submit(e: FormEvent) {
    e.preventDefault();
    const parsed = startStageSchema.shape.topic.safeParse(topic);
    setError(parsed.success ? undefined : t('stageChannel.topicRequired'));
    if (!parsed.success) return;
    const done = start
      ? await actions.run('start', 'POST', { topic: parsed.data, notify })
      : await actions.run('', 'PATCH', { topic: parsed.data });
    if (done) onClose();
  }

  return (
    <Dialog title={t(start ? 'stageChannel.startTitle' : 'stageChannel.editTopic')} onClose={onClose}>
      <form noValidate onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
        {start && <p className="-mt-2 text-sm text-muted">{t('stageChannel.startHint')}</p>}
        <Field
          label={t('stageChannel.topic')}
          value={topic}
          maxLength={STAGE_TOPIC_MAX}
          autoComplete="off"
          autoFocus
          placeholder={t('stageChannel.topicPlaceholder')}
          onChange={(e) => setTopic(e.target.value)}
          error={error}
        />
        {start && (
          <Switch
            label={t('stageChannel.notify')}
            description={t('stageChannel.notifyHint')}
            checked={notify}
            onChange={(e) => setNotify(e.target.checked)}
          />
        )}
        <FormError message={actions.error ?? undefined} />
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {i18next.t('common:actions.cancel')}
          </button>
          <button type="submit" className={primaryButton} disabled={actions.pending}>
            {start ? t('stageChannel.start') : i18next.t('common:actions.save')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

// A speaker without video: a large avatar with the speaking ring; moderators get the stage actions on click.
function SpeakerCard({
  serverId,
  participant: p,
  color,
  moderator,
  actions,
}: {
  serverId: string;
  participant: ParticipantView;
  color: string | undefined;
  moderator: boolean;
  actions: StageActions;
}) {
  const { t } = useTranslation('voice');
  const name = useDisplayName(serverId, p.user);
  const ref = useRef<HTMLLIElement>(null);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const muted = p.muted || p.deafened || p.serverMuted || p.serverDeafened;
  const face = (
    <>
      <span className={`relative flex rounded-full outline-2 outline-offset-3 transition-[outline-color] duration-(--sis-duration-fast) ${p.speaking ? 'outline-success' : 'outline-transparent'}`}>
        <Avatar user={p.user} size="xl" />
        {muted && (
          <span className="absolute -right-1 -bottom-1 flex h-7 min-w-7 items-center justify-center gap-0.5 rounded-full bg-raised px-1.5 ring-3 ring-surface">
            <StateIcons participant={p} />
          </span>
        )}
      </span>
      <span className="w-full truncate text-center text-sm font-medium sm:text-base" style={color ? { color } : undefined}>
        {name}
      </span>
    </>
  );
  const cardClass =
    'flex w-28 flex-col items-center gap-3 rounded-lg px-1.5 pt-3 pb-2 text-text transition-colors duration-(--sis-duration-fast) hover:bg-hover aria-expanded:bg-hover sm:w-36';
  const items: MenuItem[] = [
    ...(p.self ? [] : [{ label: t('stageChannel.toAudience'), icon: <StepDownIcon />, onSelect: () => void actions.run(`speakers/${p.user.id}`, 'DELETE') }]),
    { label: t('stageChannel.profile'), icon: <UserIcon />, onSelect: () => setAnchor(ref.current) },
    ...(p.self
      ? []
      : [{ label: t('stageChannel.remove'), icon: <LogoutIcon />, danger: true, separatorBefore: true, onSelect: () => void actions.run(`participants/${p.user.id}`, 'DELETE') }]),
  ];
  return (
    <li ref={ref} aria-label={name}>
      <UserContextMenu user={p.user} serverId={serverId}>
        {moderator ? (
          <Menu label={name} items={items} buttonClassName={cardClass}>
            {face}
          </Menu>
        ) : (
          <button type="button" aria-label={name} aria-expanded={!!anchor} onClick={(e) => setAnchor(anchor ? null : e.currentTarget)} className={cardClass}>
            {face}
          </button>
        )}
      </UserContextMenu>
      {anchor && <UserCard user={p.user} anchor={anchor} onClose={() => setAnchor(null)} />}
    </li>
  );
}

// A listener's avatar; for moderators it opens the stage actions, for everyone else the profile card.
function AudienceMember({
  serverId,
  participant: p,
  stage,
  moderator,
  actions,
}: {
  serverId: string;
  participant: ParticipantView;
  stage: StageState;
  moderator: boolean;
  actions: StageActions;
}) {
  const { t } = useTranslation('voice');
  const name = useDisplayName(serverId, p.user);
  const ref = useRef<HTMLLIElement>(null);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const hand = stage.hands.some((h) => h.userId === p.user.id);
  const invited = stage.invitedIds.includes(p.user.id);
  const status = invited ? t('stageChannel.invitedBadge') : hand ? t('stageChannel.handRaised') : null;
  const label = status ? `${name}, ${status}` : name;
  const face = (
    <>
      <span className={`relative flex rounded-full ${speakingOutline(p.speaking)} ${invited ? 'outline-2 outline-offset-2 outline-accent/60 outline-dashed' : ''}`}>
        <Avatar user={p.user} size="chat" />
        {hand && (
          <span aria-hidden className="absolute -top-1 -right-1.5 flex size-5 items-center justify-center rounded-full bg-accent text-accent-fg ring-2 ring-sunken">
            <HandIcon size={12} />
          </span>
        )}
      </span>
      <span className="w-full truncate text-center text-xs">{name}</span>
    </>
  );
  const tileClass =
    'flex w-full flex-col items-center gap-1.5 rounded-md px-1 pt-2 pb-1.5 text-muted transition-colors duration-(--sis-duration-fast) hover:bg-hover hover:text-text aria-expanded:bg-hover aria-expanded:text-text';
  const items: MenuItem[] = [
    ...(invited || p.self
      ? []
      : [{ label: t('stageChannel.invite'), icon: <StepUpIcon />, onSelect: () => void actions.run(`speakers/${p.user.id}`, 'POST') }]),
    { label: t('stageChannel.profile'), icon: <UserIcon />, onSelect: () => setAnchor(ref.current) },
    ...(p.self
      ? []
      : [{ label: t('stageChannel.remove'), icon: <LogoutIcon />, danger: true, separatorBefore: true, onSelect: () => void actions.run(`participants/${p.user.id}`, 'DELETE') }]),
  ];
  return (
    <li ref={ref} className="w-20">
      <UserContextMenu user={p.user} serverId={serverId}>
        {moderator ? (
          <Menu label={label} items={items} buttonClassName={tileClass}>
            {face}
          </Menu>
        ) : (
          <button type="button" aria-label={label} aria-expanded={!!anchor} onClick={(e) => setAnchor(anchor ? null : e.currentTarget)} className={tileClass}>
            {face}
          </button>
        )}
      </UserContextMenu>
      {anchor && <UserCard user={p.user} anchor={anchor} onClose={() => setAnchor(null)} />}
    </li>
  );
}

// The moderator drawer: the hand queue in raising order, then the speakers.
function ManagePanel({
  serverId,
  stage,
  participants,
  seatsFull,
  actions,
  onClose,
}: {
  serverId: string;
  stage: StageState;
  participants: ParticipantView[];
  seatsFull: boolean;
  actions: StageActions;
  onClose: () => void;
}) {
  const { t } = useTranslation('voice');
  const byId = new Map(participants.map((p) => [p.user.id, p]));
  const hands = stage.hands.flatMap((h) => byId.get(h.userId) ?? []);
  const speakers = stage.speakerIds.flatMap((id) => byId.get(id) ?? []);
  return (
    <aside aria-label={t('stageChannel.manage')} className="flex min-w-0 flex-1 flex-col border-border bg-surface lg:max-w-80 lg:border-l">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{t('stageChannel.manage')}</h2>
        <button type="button" aria-label={i18next.t('common:actions.close')} onClick={onClose} className={`${ghostButton} size-8 px-0 pointer-coarse:size-10`}>
          <CloseIcon />
        </button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3">
        <section aria-label={t('stageChannel.hands')} className="flex flex-col gap-1">
          <h3 className="pb-1 text-xs font-semibold tracking-wide text-faint uppercase">
            {t('stageChannel.handsCount', { count: hands.length })}
          </h3>
          {seatsFull && <p className="pb-1 text-xs text-warning">{t('stageChannel.seatsFull')}</p>}
          {hands.length === 0 ? (
            <p className="text-sm text-muted">{t('stageChannel.noHands')}</p>
          ) : (
            <ul className="flex flex-col gap-px">
              {hands.map((p) => (
                <QueueRow key={p.user.id} serverId={serverId} user={p.user}>
                  <button
                    type="button"
                    className={`${ghostButton} pointer-coarse:h-10`}
                    disabled={actions.pending}
                    onClick={() => void actions.run(`speakers/${p.user.id}`, 'POST')}
                  >
                    {t('stageChannel.invite')}
                  </button>
                  <button
                    type="button"
                    aria-label={t('stageChannel.dismissHand')}
                    title={t('stageChannel.dismissHand')}
                    className={`${ghostButton} px-1.5 pointer-coarse:h-10`}
                    onClick={() => void actions.run(`hands/${p.user.id}`, 'DELETE')}
                  >
                    <CloseIcon />
                  </button>
                </QueueRow>
              ))}
            </ul>
          )}
        </section>
        <section aria-label={t('stageChannel.speakers')} className="flex flex-col gap-1">
          <h3 className="pb-1 text-xs font-semibold tracking-wide text-faint uppercase">
            {t('stageChannel.speakersCount', { count: speakers.length })}
          </h3>
          {speakers.length === 0 ? (
            <p className="text-sm text-muted">{t('stageChannel.noSpeakers')}</p>
          ) : (
            <ul className="flex flex-col gap-px">
              {speakers.map((p) => (
                <QueueRow key={p.user.id} serverId={serverId} user={p.user}>
                  {!p.self && (
                    <>
                      <button
                        type="button"
                        className={`${ghostButton} pointer-coarse:h-10`}
                        onClick={() => void actions.run(`speakers/${p.user.id}`, 'DELETE')}
                      >
                        {t('stageChannel.toAudience')}
                      </button>
                      <button
                        type="button"
                        className={`${ghostButton} hover:text-danger pointer-coarse:h-10`}
                        onClick={() => void actions.run(`participants/${p.user.id}`, 'DELETE')}
                      >
                        {t('stageChannel.removeShort')}
                      </button>
                    </>
                  )}
                </QueueRow>
              ))}
            </ul>
          )}
        </section>
      </div>
    </aside>
  );
}

function QueueRow({ serverId, user, children }: { serverId: string; user: PublicUser; children: ReactNode }) {
  const name = useDisplayName(serverId, user);
  return (
    <li className="flex min-h-10 items-center gap-2 rounded-md px-1.5 hover:bg-hover">
      <UserContextMenu user={user} serverId={serverId}>
        <Avatar user={user} size="md" />
        <span className="min-w-0 flex-1 truncate text-sm">{name}</span>
      </UserContextMenu>
      {children}
    </li>
  );
}
