import { displayNameOf, hasPermission, Permission, type Channel } from '@sisoda/shared';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import { InviteDialog } from '../components/dialogs';
import { MessagePane } from '../components/messages';
import { MenuButton } from '../pages/shell';
import { useServer } from '../servers';
import { Avatar, FormError, primaryButton, secondaryButton, Tooltip } from '../ui';
import { SpeakerIcon, UserPlusIcon } from '../icons';
import { isUnread, useChannelUnread } from '../unread';
import { ActivityPicker, useStageActivity } from './Activities';
import { CallStage } from './CallStage';
import { followedMove, isIn, join, useChannelParticipants, useVoice } from './connection';
import { FocusStartForm, FocusTimerCard, useFocus } from './FocusTimer';
import { ActivityIcon, ChatIcon, FullscreenIcon, TimerIcon } from './icons';
import { SoundboardActivity, SoundboardButton } from './soundboard';
import { E2eeBadge, PillButton, VoiceAlerts, VoiceControls } from './VoicePanel';
import { VoiceStatusEditor } from './VoiceStatus';
import { useParticipantViews, type ParticipantView } from './VoiceParticipants';

// Left and right arrows move between the control bar's buttons; Tab still reaches each of them.
function toolbarArrows(e: KeyboardEvent<HTMLDivElement>) {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  const buttons = [...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), a[href]')];
  const index = buttons.indexOf(document.activeElement as HTMLElement);
  if (index === -1) return;
  e.preventDefault();
  buttons[(index + (e.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
}

// True after a few seconds without pointer or key input, unless a keyboard user is on a control.
function useIdle(enabled: boolean) {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    setIdle(false);
    if (!enabled) return;
    let timer = 0;
    const wake = () => {
      setIdle(false);
      clearTimeout(timer);
      timer = window.setTimeout(() => setIdle(!document.querySelector(':focus-visible')), 3000);
    };
    const events = ['pointermove', 'pointerdown', 'keydown', 'focusin'] as const;
    wake();
    for (const name of events) window.addEventListener(name, wake);
    return () => {
      clearTimeout(timer);
      for (const name of events) window.removeEventListener(name, wake);
    };
  }, [enabled]);
  return idle;
}

export function VoiceChannelView({ serverId, channel }: { serverId: string; channel: Channel }) {
  const { t } = useTranslation('voice');
  const { t: comfort } = useTranslation('comfort');
  const voice = useVoice();
  const participants = useParticipantViews(useChannelParticipants(serverId, channel.id), channel.id);
  const [chatOpen, setChatOpen] = useState(false);
  const chatUnread = useChannelUnread(channel.id);
  const chatMentions = chatOpen ? 0 : (chatUnread?.mentionCount ?? 0);
  const chatHasUnread = !chatOpen && isUnread(chatUnread);
  const chatLabel =
    chatMentions > 0
      ? t('channel.chatMentions', { count: chatMentions })
      : chatHasUnread
        ? t('channel.chatUnread')
        : t('channel.chat');
  const inChannel = isIn(voice, channel.id);
  const connected = inChannel && voice.status !== 'connecting';
  const pending = voice.joining === channel.id || (inChannel && voice.status === 'connecting');
  const full = !inChannel && channel.userLimit > 0 && participants.length >= channel.userLimit;
  const error = voice.error?.channelId === channel.id ? voice.error : null;
  const navigate = useNavigate();
  const moved = voice.moved?.from === channel.id ? voice.moved : null;
  const focus = useFocus(channel.id).data ?? null;
  const [focusFormOpen, setFocusFormOpen] = useState(false);
  const focusButton = useRef<HTMLButtonElement>(null);
  const server = useServer(serverId).data;
  const canInvite = !!server && hasPermission(server.permissions, Permission.CREATE_INVITE);
  const [inviting, setInviting] = useState(false);
  const alone = connected && participants.length === 1 && participants[0]!.self;
  const [activityFormOpen, setActivityFormOpen] = useState(false);
  const canUseActivities = connected && hasPermission(channel.permissions, Permission.USE_ACTIVITIES);
  const activity = useStageActivity(serverId, channel.id, canUseActivities, () => setActivityFormOpen(true));
  // The sidebar's activities button lands here with { activities: true }.
  const location = useLocation();
  const askedForActivities = (location.state as { activities?: boolean } | null)?.activities === true;
  useEffect(() => {
    if (!askedForActivities) return;
    setActivityFormOpen(true);
    void navigate(location.pathname, { replace: true, state: null });
  }, [askedForActivities, navigate, location.pathname]);

  const stageRef = useRef<HTMLElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const sync = () => setFullscreen(!!stageRef.current && document.fullscreenElement === stageRef.current);
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);
  const fullscreenLabel = fullscreen ? t('channel.exitFullscreen') : t('stage.fullscreen');
  const toggleFullscreen = () =>
    (fullscreen ? document.exitFullscreen() : stageRef.current!.requestFullscreen()).catch((err: unknown) =>
      console.error('Fullscreen failed', err),
    );

  const idle = useIdle(connected && participants.length > 0 && !chatOpen && !focusFormOpen && !activityFormOpen);
  // Mouse users get the room to themselves when they stop moving; touch screens keep the controls.
  const fades = `motion:transition-opacity motion:duration-300 ${idle ? 'pointer-fine:opacity-0' : ''}`;

  function closeFocusForm() {
    setFocusFormOpen(false);
    focusButton.current?.focus();
  }

  useEffect(() => {
    if (!moved) return;
    followedMove();
    navigate(`/app/servers/${moved.serverId}/${moved.channelId}`);
  }, [moved, navigate]);

  const preJoin = (
    <PreJoin
      serverId={serverId}
      channel={channel}
      participants={participants}
      pending={pending}
      full={full}
      error={error && !full ? (error.message ?? t(`errors.${error.code}`)) : null}
    />
  );
  return (
    <>
      <header className={`flex h-12 shrink-0 items-center gap-2 border-b border-border px-4 ${fades}`}>
        <MenuButton />
        <span className="text-faint">
          <SpeakerIcon />
        </span>
        <h1 className="min-w-0 shrink truncate font-semibold">{channel.name}</h1>
        {channel.userLimit > 0 && (
          <span className="shrink-0 text-sm text-faint">
            {t('channel.limit', { count: participants.length, limit: channel.userLimit })}
          </span>
        )}
        <VoiceStatusEditor serverId={serverId} channel={channel} />
        {connected && <E2eeBadge compact />}
        <button
          type="button"
          aria-label={chatLabel}
          title={chatLabel}
          aria-expanded={chatOpen}
          onClick={() => setChatOpen((open) => !open)}
          className={`relative ml-auto flex size-8 shrink-0 items-center justify-center rounded-md transition-colors duration-(--sis-duration-fast) hover:bg-hover hover:text-text aria-expanded:bg-hover pointer-coarse:size-10 ${
            chatOpen || chatHasUnread ? 'text-text' : 'text-muted'
          }`}
        >
          <ChatIcon />
          {chatMentions > 0 ? (
            <span
              aria-hidden
              className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold text-accent-fg ring-2 ring-surface"
            >
              {chatMentions}
            </span>
          ) : (
            chatHasUnread && <span aria-hidden className="absolute top-1 right-1 size-2 rounded-full bg-text ring-2 ring-surface" />
          )}
        </button>
      </header>
      <div className="flex min-h-0 flex-1">
        <section
          ref={stageRef}
          aria-label={t('channel.participants')}
          className={`min-w-0 flex-1 flex-col ${chatOpen ? 'hidden lg:flex' : 'flex'} ${
            !connected && participants.length === 0
              ? 'bg-[radial-gradient(ellipse_at_center,var(--color-raised),var(--color-sunken)_70%)]'
              : 'bg-sunken light:bg-surface'
          }`}
        >
          {(focus || (focusFormOpen && connected)) && (
            <div className="flex max-h-[70%] shrink-0 flex-col gap-2 overflow-y-auto px-3 pt-3 sm:px-4">
              {focusFormOpen && connected && (
                <FocusStartForm channelId={channel.id} running={Boolean(focus)} onClose={closeFocusForm} />
              )}
              {focus && <FocusTimerCard focus={focus} canControl={connected} />}
            </div>
          )}
          <div className="flex min-h-0 flex-1 overflow-y-auto p-3 sm:p-4">
            {participants.length > 0 ? (
              <CallStage serverId={serverId} participants={participants} connected={connected} activity={activity} />
            ) : (
              !connected && preJoin
            )}
          </div>
          <div className="relative flex shrink-0 flex-col items-center gap-2 px-3 pt-1 pb-3">
            {connected && document.fullscreenEnabled && (
              <div className={`absolute right-3 bottom-3 hidden lg:block ${fades}`}>
                <Tooltip label={fullscreenLabel} align="end">
                  <button
                    type="button"
                    aria-label={fullscreenLabel}
                    aria-pressed={fullscreen}
                    onClick={() => void toggleFullscreen()}
                    className="flex size-11 items-center justify-center rounded-lg text-muted transition-colors duration-(--sis-duration-fast) hover:bg-text/10 hover:text-text"
                  >
                    <FullscreenIcon />
                  </button>
                </Tooltip>
              </div>
            )}
            {connected ? (
              <>
                {alone && (
                  <div className="flex flex-col items-center gap-2.5 pb-3 text-center">
                    <p className="text-sm text-muted">{t('channel.alone')}</p>
                    {(canInvite || canUseActivities) && (
                      <div className="flex flex-wrap justify-center gap-2">
                        {canInvite && (
                          <button type="button" className={`${secondaryButton} gap-2`} onClick={() => setInviting(true)}>
                            <UserPlusIcon />
                            {t('channel.invite')}
                          </button>
                        )}
                        {canUseActivities && !activity && (
                          <button type="button" className={`${secondaryButton} gap-2`} onClick={() => setActivityFormOpen(true)}>
                            <ActivityIcon />
                            {t('activity.title')}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
                <div
                  role="toolbar"
                  aria-label={t('channel.controls')}
                  onKeyDown={toolbarArrows}
                  className={`flex flex-wrap items-center justify-center gap-2 sm:gap-3 ${fades}`}
                >
                  <VoiceControls
                    channel={channel}
                    extra={
                      <>
                        {canUseActivities && (
                          <PillButton
                            label={t('activity.open')}
                            active={activityFormOpen}
                            onClick={() => setActivityFormOpen((open) => !open)}
                          >
                            <ActivityIcon />
                          </PillButton>
                        )}
                        <SoundboardButton serverId={serverId} channel={channel} />
                        <PillButton
                          buttonRef={focusButton}
                          label={comfort('focus.open')}
                          active={focusFormOpen}
                          onClick={() => setFocusFormOpen((open) => !open)}
                        >
                          <TimerIcon />
                        </PillButton>
                      </>
                    }
                  />
                </div>
                <SoundboardActivity serverId={serverId} channelId={channel.id} />
                <VoiceAlerts />
              </>
            ) : (
              participants.length > 0 && preJoin
            )}
          </div>
        </section>
        {chatOpen && (
          <div className="flex min-w-0 flex-1 flex-col border-border lg:max-w-96 lg:border-l">
            <MessagePane serverId={serverId} channel={channel} />
          </div>
        )}
      </div>
      {activityFormOpen && canUseActivities && (
        <ActivityPicker channelId={channel.id} running={!!activity} onClose={() => setActivityFormOpen(false)} />
      )}
      {inviting && <InviteDialog serverId={serverId} channel={channel} onClose={() => setInviting(false)} />}
    </>
  );
}


// Before joining: who is inside, the microphone and camera to join with, and one way in. With
// nobody inside it stands alone in the middle; otherwise it is a bar under the room's tiles.
function PreJoin({
  serverId,
  channel,
  participants,
  pending,
  full,
  error,
}: {
  serverId: string;
  channel: Channel;
  participants: ParticipantView[];
  pending: boolean;
  full: boolean;
  error: string | null;
}) {
  const { t } = useTranslation('voice');
  const canConnect = hasPermission(channel.permissions, Permission.CONNECT);
  const empty = participants.length === 0;

  if (!canConnect) return <p className={`text-sm text-muted ${empty ? 'm-auto' : ''}`}>{t('panel.noConnect')}</p>;

  const button = (
    <button type="button" className={`${primaryButton} h-10 px-5`} disabled={pending || full} onClick={() => void join(serverId, channel.id)}>
      {pending ? t('channel.connecting') : full ? t('channel.full') : t('channel.joinVoice')}
    </button>
  );

  if (!empty) {
    const names = participants.slice(0, 2).map((p) => displayNameOf(p.user));
    return (
      <div className="flex w-full max-w-md flex-col items-center gap-3">
        <p className="flex items-center gap-2 text-sm text-muted">
          <span className="flex -space-x-1.5">
            {participants.slice(0, 4).map((p) => (
              <Avatar key={p.user.id} user={p.user} size="sm" />
            ))}
          </span>
          {participants.length > names.length
            ? t('channel.insideMore', { names: names.join(', '), others: participants.length - names.length })
            : t('channel.inside', { names: names.join(', ') })}
        </p>
        {error && <FormError message={error} />}
        {button}
      </div>
    );
  }
  return (
    <div className="m-auto flex w-full max-w-md flex-col items-center gap-2 text-center">
      <h2 className="flex max-w-full min-w-0 items-center gap-2 text-2xl font-bold sm:text-3xl">
        <span className="shrink-0 text-muted [&_svg]:size-7">
          <SpeakerIcon />
        </span>
        <span className="truncate">{channel.name}</span>
      </h2>
      <p className="text-sm text-muted">{t('channel.emptyJoinFirst')}</p>
      {channel.userLimit > 0 && <p className="text-xs text-faint">{t('channel.limit', { count: 0, limit: channel.userLimit })}</p>}
      {error && <FormError message={error} />}
      <div className="mt-3">{button}</div>
    </div>
  );
}
