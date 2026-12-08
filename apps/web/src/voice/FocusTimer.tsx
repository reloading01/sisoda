import type { FocusTimer } from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { focusKey, socket } from '../socket';
import { FormError, ghostButton, inputClass, optionCard, primaryButton, secondaryButton } from '../ui';
import { playCue } from './cues';
import { SkipIcon, StopIcon } from './icons';

export function useFocus(channelId: string) {
  return useQuery({
    queryKey: focusKey(channelId),
    queryFn: () => api<{ focus: FocusTimer | null }>(`/api/voice/${channelId}/focus`).then((res) => res.focus),
  });
}

type Ack = (err: Error | null, error: string | null) => void;

// Resolves to the server's error code, null on success, or 'timeout' when no ack came back.
export function withAck(send: (ack: Ack) => void) {
  return new Promise<string | null>((resolve) => send((err, error) => resolve(err ? 'timeout' : error)));
}

// The cue marks phase changes for everyone in the room, whichever page they are on.
export function useFocusCue(channelId: string) {
  const focus = useFocus(channelId).data;
  const phase = focus?.phase ?? null;
  const previous = useRef(phase);
  useEffect(() => {
    if (previous.current && phase && previous.current !== phase) playCue(phase === 'work' ? 'focusWork' : 'focusBreak');
    previous.current = phase;
  }, [phase]);
}

function useSecondsLeft(endsAt: string) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [endsAt]);
  return Math.max(0, Math.ceil((Date.parse(endsAt) - now) / 1000));
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

// The running timer; `canControl` is false for viewers who are not connected to the channel.
export function FocusTimerCard({ focus, canControl }: { focus: FocusTimer; canControl: boolean }) {
  const { t } = useTranslation('comfort');
  const seconds = useSecondsLeft(focus.endsAt);
  const [error, setError] = useState<string | null>(null);
  const phase = t(`focus.${focus.phase}`);
  const round = focus.phase === 'work' ? focus.round + 1 : focus.round;

  async function act(event: 'focus:skip' | 'focus:stop') {
    setError(null);
    const code = await withAck((ack) => socket.timeout(5000).emit(event, { channelId: focus.channelId }, ack));
    if (code) setError(t(`focus.errors.${code}`, { defaultValue: t('focus.errors.INTERNAL') }));
  }

  return (
    <section
      aria-label={t('focus.label')}
      className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-border bg-surface px-3 py-2"
    >
      <p role="status" className="sr-only">
        {t('focus.phaseNow', { phase })}
      </p>
      <div className="flex min-w-0 items-baseline gap-3">
        <span className={`text-sm font-semibold ${focus.phase === 'work' ? 'text-accent' : 'text-success'}`}>{phase}</span>
        <span role="timer" aria-label={t('focus.remaining')} className="font-mono text-xl tabular-nums">
          {clock(seconds)}
        </span>
        <span className="truncate text-sm text-muted">
          {t('focus.round', { count: round })} · {t('focus.plan', { work: focus.workMinutes, break: focus.breakMinutes })}
        </span>
      </div>
      {canControl && (
        <div className="ml-auto flex items-center gap-1">
          <button type="button" className={`${ghostButton} gap-1.5`} onClick={() => void act('focus:skip')}>
            <SkipIcon />
            {focus.phase === 'work' ? t('focus.skipToBreak') : t('focus.skipToWork')}
          </button>
          <button type="button" className={`${ghostButton} gap-1.5`} onClick={() => void act('focus:stop')}>
            <StopIcon />
            {t('focus.stop')}
          </button>
        </div>
      )}
      {error && (
        <div className="basis-full">
          <FormError message={error} />
        </div>
      )}
    </section>
  );
}

const presets = [
  { id: 'short', work: 25, break: 5 },
  { id: 'long', work: 50, break: 10 },
] as const;

type PresetId = (typeof presets)[number]['id'] | 'custom';

// Starting replaces a running timer, so the same form restarts it with other durations.
export function FocusStartForm({ channelId, running, onClose }: { channelId: string; running: boolean; onClose: () => void }) {
  const { t } = useTranslation('comfort');
  const [preset, setPreset] = useState<PresetId>('short');
  const [work, setWork] = useState('25');
  const [rest, setRest] = useState('5');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const titleId = useId();

  async function submit(e: FormEvent) {
    e.preventDefault();
    const chosen = presets.find((p) => p.id === preset);
    const workMinutes = chosen ? chosen.work : Number(work);
    const breakMinutes = chosen ? chosen.break : Number(rest);
    setPending(true);
    setError(null);
    const code = await withAck((ack) => socket.timeout(5000).emit('focus:start', { channelId, workMinutes, breakMinutes }, ack));
    setPending(false);
    if (code) setError(t(`focus.errors.${code}`, { defaultValue: t('focus.errors.INTERNAL') }));
    else onClose();
  }

  return (
    <form
      aria-labelledby={titleId}
      onSubmit={(e) => void submit(e)}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
      className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3"
    >
      <h2 id={titleId} className="text-sm font-semibold">
        {running ? t('focus.restartTitle') : t('focus.startTitle')}
      </h2>
      <fieldset className="flex flex-wrap gap-2">
        <legend className="sr-only">{t('focus.presets')}</legend>
        {presets.map((p, index) => (
          <label key={p.id} className={optionCard}>
            <input
              type="radio"
              name="focus-preset"
              checked={preset === p.id}
              autoFocus={index === 0}
              onChange={() => setPreset(p.id)}
              className="accent-accent"
            />
            {t('focus.preset', { work: p.work, break: p.break })}
          </label>
        ))}
        <label className={optionCard}>
          <input
            type="radio"
            name="focus-preset"
            checked={preset === 'custom'}
            onChange={() => setPreset('custom')}
            className="accent-accent"
          />
          {t('focus.custom')}
        </label>
      </fieldset>
      {preset === 'custom' && (
        <div className="flex flex-wrap gap-3">
          <label className="flex flex-col gap-1 text-sm text-muted">
            {t('focus.workMinutes')}
            <input
              type="number"
              required
              min={5}
              max={120}
              value={work}
              onChange={(e) => setWork(e.target.value)}
              className={`${inputClass} w-24`}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm text-muted">
            {t('focus.breakMinutes')}
            <input
              type="number"
              required
              min={1}
              max={60}
              value={rest}
              onChange={(e) => setRest(e.target.value)}
              className={`${inputClass} w-24`}
            />
          </label>
        </div>
      )}
      <FormError message={error} />
      <div className="flex justify-end gap-2">
        <button type="button" className={secondaryButton} onClick={onClose}>
          {t('focus.cancel')}
        </button>
        <button type="submit" className={`${primaryButton} h-8 text-sm`} disabled={pending}>
          {t('focus.start')}
        </button>
      </div>
    </form>
  );
}
