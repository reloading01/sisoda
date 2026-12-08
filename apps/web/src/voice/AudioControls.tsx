import { hasPermission, Permission } from '@sisoda/shared';
import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { SettingsLink } from '../pages/settings';
import { useServer } from '../servers';
import { FormError, SelectField, Switch, Tooltip } from '../ui';
import { ChevronIcon } from '../icons';
import { outputSelectable, setPrefs, usePrefs } from './audio';
import { toggleDeafen, toggleMute, useMicLevel, useVoice } from './connection';
import { useListening } from './stage';
import { HeadphonesIcon, HeadphonesOffIcon, MicIcon, MicOffIcon } from './icons';
import { LevelMeter, useDevices, useMicTest, VolumeSlider } from './VoiceSettings';

const popoverWidth = 288;
const margin = 8;

// Opens above its anchor, kept inside the viewport; outside clicks and Esc close it.
function AudioPopover({
  label,
  anchor,
  onClose,
  children,
}: {
  label: string;
  anchor: RefObject<HTMLButtonElement | null>;
  onClose: (restoreFocus: boolean) => void;
  children: ReactNode;
}) {
  const { t } = useTranslation('voice');
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; bottom: number } | null>(null);

  useLayoutEffect(() => {
    const rect = anchor.current?.getBoundingClientRect();
    if (!rect) return;
    const left = Math.min(Math.max(margin, rect.left + rect.width / 2 - popoverWidth / 2), window.innerWidth - popoverWidth - margin);
    setPosition({ left: Math.max(margin, left), bottom: window.innerHeight - rect.top + margin });
    ref.current?.querySelector<HTMLElement>('select, input')?.focus();
  }, [anchor]);

  useLayoutEffect(() => {
    function onPointerDown(e: PointerEvent) {
      const target = e.target as Node;
      if (!ref.current?.contains(target) && !anchor.current?.contains(target)) onClose(false);
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      onClose(true);
    }
    const onResize = () => onClose(false);
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
    };
  }, [anchor, onClose]);

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={label}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget) && e.relatedTarget !== anchor.current && e.relatedTarget) onClose(false);
      }}
      style={
        {
          width: Math.min(popoverWidth, window.innerWidth - margin * 2),
          left: position?.left ?? -9999,
          bottom: position?.bottom ?? 0,
          '--sis-pop-origin': 'bottom',
        } as CSSProperties
      }
      className="sis-pop-in fixed z-40 flex flex-col gap-3 rounded-lg border border-border bg-raised p-3 text-text shadow-pop"
    >
      {children}
      <SettingsLink section="voice" onClick={() => onClose(false)} className="text-sm text-muted hover:text-text hover:underline">
        {t('audio.settings')}
      </SettingsLink>
    </div>,
    document.body,
  );
}

function MicOptions() {
  const { t } = useTranslation('voice');
  const prefs = usePrefs();
  const voice = useVoice();
  const idle = voice.status === 'idle';
  const live = useMicLevel();
  const test = useMicTest(prefs, idle);
  const level = idle ? test.level : live;
  const inputs = useDevices(level !== null).filter((d) => d.kind === 'audioinput');
  return (
    <>
      <SelectField label={t('audio.inputDevice')} value={prefs.inputDeviceId} onChange={(e) => setPrefs({ inputDeviceId: e.target.value })}>
        <option value="">{t('settings.defaultDevice')}</option>
        {inputs.map((d, i) => (
          <option key={d.deviceId} value={d.deviceId}>
            {d.label || t('settings.unnamedInput', { n: i + 1 })}
          </option>
        ))}
      </SelectField>
      <VolumeSlider label={t('audio.inputVolume')} value={prefs.inputGain} onChange={(inputGain) => setPrefs({ inputGain })} />
      <LevelMeter level={level} threshold={prefs.mode === 'vad' ? prefs.threshold : null} />
      {test.error && <FormError message={t(`errors.mic.${test.error}`)} />}
    </>
  );
}

function OutputOptions() {
  const { t } = useTranslation('voice');
  const prefs = usePrefs();
  const voice = useVoice();
  const outputs = useDevices(voice.status).filter((d) => d.kind === 'audiooutput');
  return (
    <>
      {outputSelectable && (
        <SelectField label={t('audio.outputDevice')} value={prefs.outputDeviceId} onChange={(e) => setPrefs({ outputDeviceId: e.target.value })}>
          <option value="">{t('settings.defaultDevice')}</option>
          {outputs.map((d, i) => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label || t('settings.unnamedOutput', { n: i + 1 })}
            </option>
          ))}
        </SelectField>
      )}
      <VolumeSlider label={t('audio.outputVolume')} value={prefs.outputVolume} onChange={(outputVolume) => setPrefs({ outputVolume })} />
      <Switch
        label={t('panel.deafen')}
        checked={voice.deafened || voice.serverDeafened}
        disabled={voice.serverDeafened}
        onChange={toggleDeafen}
      />
    </>
  );
}

type AudioVariant = 'panel' | 'bar';

const fade = 'transition-colors duration-(--sis-duration-fast)';

// `on` and `off` color the whole group, so a muted toggle and its chevron read as one soft red block.
const styles = {
  panel: {
    group: `flex shrink-0 items-center rounded-md ${fade}`,
    main: `flex size-8 items-center justify-center rounded-md ${fade} disabled:cursor-not-allowed disabled:opacity-60`,
    chevron: `flex h-8 w-4 items-center justify-center rounded-sm ${fade} pointer-coarse:w-6`,
    on: 'bg-danger/15 text-danger',
    off: 'text-muted',
    onHover: 'hover:bg-danger/20 aria-expanded:bg-danger/20',
    offHover: 'hover:bg-text/7 hover:text-text aria-expanded:bg-text/7 aria-expanded:text-text',
  },
  bar: {
    group: `flex h-11 shrink-0 items-center rounded-lg ${fade}`,
    main: `flex size-11 items-center justify-center rounded-lg ${fade} disabled:cursor-not-allowed disabled:opacity-60`,
    chevron: `flex h-11 w-7 items-center justify-center rounded-r-lg pr-1 ${fade}`,
    on: 'bg-danger text-accent-fg',
    off: 'bg-raised text-text',
    onHover: 'hover:bg-text/10 aria-expanded:bg-text/10',
    offHover: 'hover:bg-text/10 aria-expanded:bg-text/10',
  },
};

// A toggle with a chevron beside it that opens its options.
function AudioToggle({
  variant,
  on,
  label,
  disabled,
  icon,
  optionsLabel,
  onToggle,
  options,
}: {
  variant: AudioVariant;
  on: boolean;
  label: string;
  disabled: boolean;
  icon: ReactNode;
  optionsLabel: string;
  onToggle: () => void;
  options: ReactNode;
}) {
  const style = styles[variant];
  const chevron = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) chevron.current?.focus();
  }, []);
  const bar = variant === 'bar';
  const hover = on ? style.onHover : style.offHover;
  const main = (
    <button
      type="button"
      aria-label={label}
      title={bar ? undefined : label}
      aria-pressed={on}
      disabled={disabled}
      onClick={onToggle}
      className={`${style.main} ${hover}`}
    >
      {icon}
    </button>
  );
  const optionsButton = (
    <button
      ref={chevron}
      type="button"
      aria-label={optionsLabel}
      title={bar ? undefined : optionsLabel}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={() => setOpen((o) => !o)}
      className={`${style.chevron} ${hover}`}
    >
      <span className="flex rotate-180">
        <ChevronIcon open />
      </span>
    </button>
  );
  return (
    <div className={`${style.group} ${on ? style.on : style.off}`}>
      {bar ? <Tooltip label={label}>{main}</Tooltip> : main}
      {bar ? <Tooltip label={optionsLabel}>{optionsButton}</Tooltip> : optionsButton}
      {open && (
        <AudioPopover label={optionsLabel} anchor={chevron} onClose={close}>
          {options}
        </AudioPopover>
      )}
    </div>
  );
}

// The voice channel this tab is connected to, for its permissions; undefined in DM calls and while idle.
function useVoiceChannel() {
  const voice = useVoice();
  const server = useServer(voice.serverId ?? '', voice.serverId !== null).data;
  return voice.serverId ? server?.channels.find((c) => c.id === voice.channelId) : undefined;
}

// Mute and deafen with their device options; they work before joining too and carry into the next join.
export function AudioToggles({ variant }: { variant: AudioVariant }) {
  const { t } = useTranslation('voice');
  const voice = useVoice();
  const channel = useVoiceChannel();
  const listening = useListening(voice.serverId, channel);
  const speak = !channel || hasPermission(channel.permissions, Permission.SPEAK);
  const micBlocked = listening
    ? t('stageChannel.listening')
    : voice.serverMuted
      ? t('state.serverMuted')
      : speak
        ? null
        : t('panel.noSpeak');
  const muted = voice.muted || micBlocked !== null;
  const deafened = voice.deafened || voice.serverDeafened;
  return (
    <>
      <AudioToggle
        variant={variant}
        on={muted}
        label={micBlocked ?? (voice.muted ? t('panel.unmute') : t('panel.mute'))}
        disabled={micBlocked !== null}
        icon={<span key={String(muted)} className="sis-icon-motion flex">{muted ? <MicOffIcon /> : <MicIcon />}</span>}
        optionsLabel={t('audio.micOptions')}
        onToggle={toggleMute}
        options={<MicOptions />}
      />
      <AudioToggle
        variant={variant}
        on={deafened}
        label={voice.serverDeafened ? t('state.serverDeafened') : deafened ? t('panel.undeafen') : t('panel.deafen')}
        disabled={voice.serverDeafened}
        icon={<span key={String(deafened)} className="sis-icon-motion flex">{deafened ? <HeadphonesOffIcon /> : <HeadphonesIcon />}</span>}
        optionsLabel={t('audio.outputOptions')}
        onToggle={toggleDeafen}
        options={<OutputOptions />}
      />
    </>
  );
}
