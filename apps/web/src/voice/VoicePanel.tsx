import { hasPermission, Permission, type Channel } from '@sisoda/shared';
import { useCallback, useState, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { SettingsLink, useOpenSettings } from '../pages/settings';
import { SoundboardButton } from './soundboard';
import { useCurrentUser } from '../api';
import { useServer } from '../servers';
import { Menu, secondaryButton, Tooltip, type MenuItem } from '../ui';
import { ChevronIcon, CloseIcon, GearIcon, LockIcon } from '../icons';
import { screenQualities, setPrefs, usePrefs } from './audio';
import { AudioToggles } from './AudioControls';
import { ClipButton } from './ClipButton';
import {
  dismissError,
  leave,
  screenShareSupported,
  setScreenShare,
  startAudio,
  toggleCamera,
  useCallState,
  useVoice,
} from './connection';
import { ActivityIcon, CameraIcon, CameraOffIcon, HangUpIcon, NoiseIcon, ScreenShareIcon, ScreenShareOffIcon } from './icons';
import { ConnectionDetails } from './ConnectionDetails';
import { useFocusCue } from './FocusTimer';
import { useDevices } from './VoiceSettings';
import { useListening } from './stage';

const iconButton =
  'flex size-8 shrink-0 items-center justify-center rounded-md transition-colors duration-(--sis-duration-fast) hover:bg-text/7 pointer-coarse:size-10';
const quiet = 'text-muted hover:text-text';
const linkClass = 'block truncate text-xs text-muted hover:text-text hover:underline';
// The sidebar panel's row of equal-width buttons.
// Active buttons swap the whole style instead of adding to it: two hover colors on one element
// resolve by stylesheet order, which left the icon the color of its background.
const panelBase =
  'flex h-8 w-full items-center justify-center rounded-md transition-[background-color,color,scale] duration-(--sis-duration-fast) motion:active:scale-[0.97] pointer-coarse:h-10';
const panelButton = `${panelBase} bg-text/7 text-text hover:bg-text/12`;
const panelActive = `${panelBase} bg-text text-sunken hover:opacity-90`;
// The call screen's control bar: filled rounded squares on the dark stage, labelled by a tooltip.
const pillShape = 'flex h-11 shrink-0 items-center rounded-lg transition-colors duration-(--sis-duration-fast)';
const pill = `${pillShape} bg-raised text-text`;
const pillBase =
  'flex size-11 shrink-0 items-center justify-center rounded-lg transition-[background-color,color,opacity] duration-(--sis-duration-fast)';
const pillButton = `${pillBase} hover:bg-text/10`;
const pillActive = `${pillBase} bg-text text-sunken hover:opacity-90`;
const pillGroupActive = `${pillShape} bg-text text-sunken`;
const pillChevron =
  'flex h-11 w-7 items-center justify-center rounded-r-lg pr-1 transition-colors duration-(--sis-duration-fast) hover:bg-text/10 aria-expanded:bg-text/10';
const groupDivider = 'hidden h-6 w-px shrink-0 bg-field-border/40 sm:block';

function Frame({ children }: { children: ReactNode }) {
  const { t } = useTranslation('voice');
  return (
    <section aria-label={t('panel.label')} className="relative flex flex-col gap-2 border-b border-field-border/30 px-2 pt-2 pb-2.5">
      {children}
    </section>
  );
}

// Camera and screen sharing need VIDEO in server channels, and a speaker seat on a stage; DM calls pass no channel.
function useMediaAllowed(channel: Channel | undefined) {
  const voice = useVoice();
  const listening = useListening(voice.serverId, channel);
  return voice.status === 'connected' && !listening && (!channel || hasPermission(channel.permissions, Permission.VIDEO));
}

function useScreenItems(): MenuItem[] {
  const { t } = useTranslation('voice');
  const prefs = usePrefs();
  return screenQualities.map((quality) => ({
    label: t(`screenQuality.${quality}`),
    checked: prefs.screenQuality === quality,
    onSelect: () => setPrefs({ screenQuality: quality }),
  }));
}

function useCameraItems(): MenuItem[] {
  const { t } = useTranslation('voice');
  const voice = useVoice();
  const prefs = usePrefs();
  const openSettings = useOpenSettings();
  const cameras = useDevices(voice.camera).filter((d) => d.kind === 'videoinput');
  return [
    { label: t('settings.defaultDevice'), checked: prefs.videoDeviceId === '', onSelect: () => setPrefs({ videoDeviceId: '' }) },
    ...cameras.map((d, i) => ({
      label: d.label || t('settings.unnamedCamera', { n: i + 1 }),
      checked: prefs.videoDeviceId === d.deviceId,
      onSelect: () => setPrefs({ videoDeviceId: d.deviceId }),
    })),
    { label: t('panel.settings'), icon: <GearIcon />, separatorBefore: true, onSelect: () => openSettings('voice') },
  ];
}

// The voice room's control bar in three groups: microphone, headphones and camera; screen share,
// settings and the room's extras; then leave.
// `channel` is the server voice channel (its permissions apply); DM calls pass none.
export function VoiceControls({
  leaveLabel,
  channel,
  extra,
}: {
  leaveLabel?: string;
  channel?: Channel | undefined;
  // The room's extras (soundboard, focus timer, music, activities), in a pill of their own.
  extra?: ReactNode;
}) {
  const { t } = useTranslation('voice');
  const voice = useVoice();
  const media = useMediaAllowed(channel);
  const prefs = usePrefs();
  const screenItems = useScreenItems();
  const cameraItems = useCameraItems();
  const leaveText = leaveLabel ?? t('panel.leave');
  const cameraLabel = voice.camera ? t('panel.cameraOff') : t('panel.cameraOn');
  const screenLabel = voice.screen ? t('panel.screenOff') : t('panel.screenOn');
  return (
    <>
      <AudioToggles variant="bar" />
      {media && (
        <div className={voice.camera ? pillGroupActive : pill}>
          <Tooltip label={cameraLabel}>
            <button type="button" aria-label={cameraLabel} aria-pressed={voice.camera} onClick={toggleCamera} className={pillButton}>
              {voice.camera ? <CameraIcon /> : <CameraOffIcon />}
            </button>
          </Tooltip>
          <Tooltip label={t('audio.cameraOptions')}>
            <Menu label={t('audio.cameraOptions')} up items={cameraItems} buttonClassName={pillChevron}>
              <span className="flex rotate-180">
                <ChevronIcon open />
              </span>
            </Menu>
          </Tooltip>
        </div>
      )}
      <span aria-hidden className={groupDivider} />
      <div className={pill}>
        {media && screenShareSupported && (
          <div className={voice.screen ? pillGroupActive : 'flex'}>
            <Tooltip label={screenLabel}>
              <button
                type="button"
                aria-label={screenLabel}
                aria-pressed={voice.screen}
                onClick={() => void setScreenShare(voice.screen ? null : prefs.screenQuality)}
                className={pillButton}
              >
                {voice.screen ? <ScreenShareOffIcon /> : <ScreenShareIcon />}
              </button>
            </Tooltip>
            <Tooltip label={t('audio.screenOptions')}>
              <Menu label={t('audio.screenOptions')} up items={screenItems} buttonClassName={pillChevron}>
                <span className="flex rotate-180">
                  <ChevronIcon open />
                </span>
              </Menu>
            </Tooltip>
          </div>
        )}
        {extra && (
          <div role="group" aria-label={t('panel.extras')} className="flex">
            {extra}
          </div>
        )}
        <ClipButton />
        <Tooltip label={t('panel.settings')}>
          {/* The voice store lives outside React, so moving to the settings page keeps the call up. */}
          <SettingsLink section="voice" aria-label={t('panel.settings')} className={pillButton}>
            <GearIcon />
          </SettingsLink>
        </Tooltip>
      </div>
      <span aria-hidden className={groupDivider} />
      <Tooltip label={leaveText}>
        <button
          type="button"
          className="flex h-11 w-16 shrink-0 items-center justify-center rounded-lg bg-danger text-accent-fg transition-[opacity,scale] duration-(--sis-duration-fast) hover:opacity-90 motion:active:scale-[0.97]"
          aria-label={leaveText}
          onClick={leave}
        >
          <HangUpIcon />
        </button>
      </Tooltip>
    </>
  );
}

// Media of the current connection is end-to-end encrypted once the room key arrived; the tooltip
// carries the code everyone in the room should see. `compact` shows only the lock.
export function E2eeBadge({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation('voice');
  const voice = useVoice();
  if (voice.status === 'idle' || !voice.encrypted) return null;
  const ready = voice.e2eeCode !== null;
  const label = ready ? t('e2ee.badge') : t('e2ee.pending');
  return (
    <span
      role="img"
      aria-label={label}
      title={ready ? t('e2ee.code', { code: voice.e2eeCode }) : t('e2ee.pendingHint')}
      className={`flex shrink-0 items-center gap-1 px-1.5 py-0.5 text-xs font-medium ${ready ? 'text-success' : 'text-warning'}`}
    >
      <LockIcon />
      {!compact && <span className="whitespace-nowrap">{label}</span>}
    </span>
  );
}

// The pill buttons for VoiceControls' `extra`. `active` is announced as expanded (it opens
// something) or, with `toggle`, as pressed.
export function PillButton({
  label,
  active,
  toggle,
  onClick,
  buttonRef,
  children,
}: {
  label: string;
  active: boolean;
  toggle?: boolean;
  onClick: () => void;
  buttonRef?: Ref<HTMLButtonElement>;
  children: ReactNode;
}) {
  return (
    <Tooltip label={label}>
      <button
        ref={buttonRef}
        type="button"
        aria-label={label}
        aria-expanded={toggle ? undefined : active}
        aria-pressed={toggle ? active : undefined}
        onClick={onClick}
        className={active ? pillActive : pillButton}
      >
        {children}
      </button>
    </Tooltip>
  );
}

// Notices, blocked playback and device failures of the current connection.
export function VoiceAlerts() {
  const { t } = useTranslation('voice');
  const voice = useVoice();
  return (
    <>
      {voice.notice === 'moved' && (
        <p role="status" className="pl-1 text-xs text-muted">
          {t('panel.moved')}
        </p>
      )}
      {voice.audioBlocked && (
        <div className="flex items-center gap-2 pl-1">
          <p className="min-w-0 flex-1 text-xs text-muted">{t('panel.audioBlocked')}</p>
          <button type="button" className={secondaryButton} onClick={startAudio}>
            {t('panel.startAudio')}
          </button>
        </div>
      )}
      {voice.deviceError && (
        <p role="alert" className="pl-1 text-xs text-danger">
          {voice.deviceError.device === 'denoiser'
            ? t('errors.denoiser')
            : t(`errors.${voice.deviceError.device}.${voice.deviceError.reason}`)}
        </p>
      )}
    </>
  );
}

// Camera, screen share, activities and soundboard under the sidebar's connection status.
function PanelButtons({ serverId, channel }: { serverId?: string; channel?: Channel | undefined }) {
  const { t } = useTranslation('voice');
  const voice = useVoice();
  const navigate = useNavigate();
  const media = useMediaAllowed(channel);
  const prefs = usePrefs();
  const cameraLabel = voice.camera ? t('panel.cameraOff') : t('panel.cameraOn');
  const screenLabel = voice.screen ? t('panel.screenOff') : t('panel.screenOn');
  return (
    <div className="grid auto-cols-fr grid-flow-col gap-1.5">
      {media && (
        <button
          type="button"
          aria-label={cameraLabel}
          title={cameraLabel}
          aria-pressed={voice.camera}
          onClick={toggleCamera}
          className={voice.camera ? panelActive : panelButton}
        >
          {voice.camera ? <CameraIcon /> : <CameraOffIcon />}
        </button>
      )}
      {media && screenShareSupported && (
        <button
          type="button"
          aria-label={screenLabel}
          title={screenLabel}
          aria-pressed={voice.screen}
          onClick={() => void setScreenShare(voice.screen ? null : prefs.screenQuality)}
          className={voice.screen ? panelActive : panelButton}
        >
          {voice.screen ? <ScreenShareOffIcon /> : <ScreenShareIcon />}
        </button>
      )}
      {serverId && channel && voice.status === 'connected' && hasPermission(channel.permissions, Permission.USE_ACTIVITIES) && (
        <button
          type="button"
          aria-label={t('activity.title')}
          title={t('activity.title')}
          // The picker lives in the room view, which then shows the activity that starts.
          onClick={() => navigate(`/app/servers/${serverId}/${channel.id}`, { state: { activities: true } })}
          className={panelButton}
        >
          <ActivityIcon />
        </button>
      )}
      {serverId && channel && <SoundboardButton serverId={serverId} channel={channel} triggerClassName={panelButton} />}
    </div>
  );
}

export function VoicePanel() {
  const { t } = useTranslation('voice');
  const voice = useVoice();
  const me = useCurrentUser();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const closeDetails = useCallback(() => setDetailsOpen(false), []);
  const dmCall = useCallState(voice.channelId ?? '', !!voice.channelId && !voice.serverId).data;
  // Our own DM call is connected to the room but only "calling" until someone else joins.
  const calling =
    !voice.serverId && dmCall?.ringing?.caller.id === me.id && !dmCall.participants.some((p) => p.user.id !== me.id);

  if (voice.status === 'idle' || !voice.channelId) {
    const { error } = voice;
    if (!error) return null;
    const title =
      error.code === 'declined' || error.code === 'missed'
        ? t('panel.callEnded')
        : error.code === 'connectFailed'
          ? t('panel.failed')
          : t('panel.ended');
    return (
      <Frame>
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1 pl-1">
            <p className="text-sm font-medium text-danger">{title}</p>
            <p role="alert" className="text-xs text-muted">
              {error.message ?? t(`errors.${error.code}`)}
            </p>
          </div>
          <button
            type="button"
            className={`${iconButton} ${quiet}`}
            aria-label={t('panel.dismiss')}
            title={t('panel.dismiss')}
            onClick={dismissError}
          >
            <CloseIcon />
          </button>
        </div>
      </Frame>
    );
  }

  const statusText = calling
    ? t('call.calling')
    : {
        connecting: t('panel.connecting'),
        connected: t('panel.connected'),
        reconnecting: t('panel.reconnecting'),
      }[voice.status];
  const good = voice.status === 'connected' && !calling;
  const leaveText = voice.serverId ? t('panel.leave') : t('call.leave');
  const status = (
    <div className="flex min-w-0 items-center gap-1">
      <p role="status" className={`flex min-w-0 items-center gap-1.5 text-sm font-semibold ${good ? 'text-success' : 'text-warning'}`}>
        <span aria-hidden className={`size-2 shrink-0 rounded-full ${good ? 'bg-success' : 'bg-warning'} ${calling || voice.status !== 'connected' ? 'motion-safe:animate-pulse' : ''}`} />
        <button
          type="button"
          className="max-w-full truncate rounded-sm text-left hover:underline"
          aria-expanded={detailsOpen}
          title={t('panel.details')}
          onClick={() => setDetailsOpen((open) => !open)}
        >
          {statusText}
        </button>
      </p>
      {good && <E2eeBadge compact />}
    </div>
  );
  return (
    <Frame>
      {voice.serverId ? (
        <ServerRows serverId={voice.serverId} channelId={voice.channelId} status={status} leaveText={leaveText} />
      ) : (
        <>
          <StatusRow status={status} leaveText={leaveText}>
            <Link to={`/app/dm/${voice.channelId}`} className={linkClass}>
              {voice.callName ?? t('call.panel')}
            </Link>
          </StatusRow>
          <PanelButtons />
        </>
      )}
      <VoiceAlerts />
      {detailsOpen && <ConnectionDetails onClose={closeDetails} />}
    </Frame>
  );
}

function StatusRow({ status, leaveText, children }: { status: ReactNode; leaveText: string; children: ReactNode }) {
  const { t } = useTranslation('voice');
  const prefs = usePrefs();
  const noiseLabel = prefs.noiseSuppression ? t('panel.noiseOff') : t('panel.noiseOn');
  return (
    <div className="flex items-center gap-2">
      <div className="min-w-0 flex-1 pl-1">
        {status}
        {children}
      </div>
      <button
        type="button"
        className={`${iconButton} ${prefs.noiseSuppression ? 'text-text' : 'text-danger'}`}
        aria-label={noiseLabel}
        title={noiseLabel}
        aria-pressed={prefs.noiseSuppression}
        onClick={() => setPrefs({ noiseSuppression: !prefs.noiseSuppression })}
      >
        <span key={String(prefs.noiseSuppression)} className="sis-icon-motion flex">
          <NoiseIcon off={!prefs.noiseSuppression} />
        </span>
      </button>
      <button
        type="button"
        className={`${iconButton} text-muted hover:text-danger`}
        aria-label={leaveText}
        title={leaveText}
        onClick={leave}
      >
        <HangUpIcon />
      </button>
    </div>
  );
}

function ServerRows({
  serverId,
  channelId,
  status,
  leaveText,
}: {
  serverId: string;
  channelId: string;
  status: ReactNode;
  leaveText: string;
}) {
  useFocusCue(channelId);
  const server = useServer(serverId).data;
  const channel = server?.channels.find((c) => c.id === channelId);
  return (
    <>
      <StatusRow status={status} leaveText={leaveText}>
        <Link to={`/app/servers/${serverId}/${channelId}`} className={linkClass}>
          {channel && server ? `${channel.name} / ${server.name}` : '…'}
        </Link>
      </StatusRow>
      <PanelButtons serverId={serverId} channel={channel} />
    </>
  );
}
