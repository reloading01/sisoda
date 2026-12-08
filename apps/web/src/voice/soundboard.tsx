import {
  hasPermission,
  Permission,
  SOUND_COOLDOWN_SECONDS,
  SOUND_MAX_BYTES,
  SOUND_MAX_SECONDS,
  soundFieldsSchema,
  SOUNDS_PER_SERVER,
  type Channel,
  type PublicUser,
  type SoundboardSound,
} from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ChangeEvent, type CSSProperties, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { createPortal } from 'react-dom';
import { Link } from 'react-router';
import { api, ApiError, queryClient } from '../api';
import { formatPercent, useNow } from '../format';
import { EmojiField } from '../pages/stickers';
import { Gate, Section } from '../pages/settings';
import { serverKeys, useDisplayName, useServer } from '../servers';
import { socket } from '../socket';
import { ConfirmDialog, dangerGhostButton, Dialog, DialogActions, escapeHandledElsewhere, Field, FormError, ghostButton, inputClass, issuesToFields, primaryButton, secondaryButton, type FieldErrors } from '../ui';
import { UploadIcon } from '../icons';
import { getPrefs, storedVolume, usePrefs } from './audio';
import { getVoice, isIn, useChannelParticipants, useVoice } from './connection';
import { playClip } from './cues';
import { PillButton } from './VoicePanel';

const soundTypes = ['audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/mp4', 'audio/x-m4a', 'audio/m4a'];
const soundExtensions = /\.(mp3|ogg|oga|opus|wav|m4a)$/i;
const activityMs = 3000;

const soundsQuery = (serverId: string) => ({
  queryKey: serverKeys.sounds(serverId),
  queryFn: async () => (await api<{ sounds: SoundboardSound[] }>(`/api/servers/${serverId}/soundboard`)).sounds,
});

const defaultSoundsQuery = (language: string) => ({
  queryKey: ['soundboard', 'defaults', language],
  queryFn: async () => (await api<{ sounds: SoundboardSound[] }>('/api/soundboard/defaults')).sounds,
  staleTime: Infinity,
});

// Who played what in which channel during the last few seconds, for the line above the controls.
interface Played {
  key: number;
  channelId: string;
  userId: string;
  sound: SoundboardSound;
}
let played: Played[] = [];
let playedKey = 0;
const playedListeners = new Set<() => void>();
const setPlayed = (next: Played[]) => {
  played = next;
  for (const listener of playedListeners) listener();
};
const subscribePlayed = (listener: () => void) => {
  playedListeners.add(listener);
  return () => void playedListeners.delete(listener);
};

// Played here rather than mixed into the room, so the listener's deafen, the per-person volume
// of whoever played it and the "mute soundboard" switch all apply.
socket.on('soundboard:played', ({ channelId, userId, sound }) => {
  const voice = getVoice();
  if (!isIn(voice, channelId)) return;
  const prefs = getPrefs();
  if (!voice.deafened && !voice.serverDeafened && !prefs.soundboardMuted) {
    playClip(sound.url, sound.volume * prefs.outputVolume * storedVolume(userId), SOUND_MAX_SECONDS);
  }
  const entry = { key: ++playedKey, channelId, userId, sound };
  setPlayed([...played, entry]);
  setTimeout(() => setPlayed(played.filter((p) => p !== entry)), activityMs);
});

function SoundButton({ sound, disabled, onPlay }: { sound: SoundboardSound; disabled: boolean; onPlay: () => void }) {
  const { t } = useTranslation('expressions');
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={t('soundboard.play', { name: sound.name })}
      onClick={onPlay}
      className="flex h-10 w-full min-w-0 items-center gap-2 rounded-md bg-surface px-2.5 text-left text-sm text-text hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50"
    >
      {sound.emoji && (
        <span aria-hidden className="shrink-0 text-base leading-none">
          {sound.emoji}
        </span>
      )}
      <span className="min-w-0 truncate">{sound.name}</span>
    </button>
  );
}

// The control bar's soundboard: a grid of this server's sounds above the button.
// triggerClassName: a plain button in the sidebar's connection panel instead of the room's pill.
export function SoundboardButton({ serverId, channel, triggerClassName }: { serverId: string; channel: Channel; triggerClassName?: string }) {
  const { t, i18n } = useTranslation('expressions');
  const voice = useVoice();
  const prefs = usePrefs();
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<{ left: number; bottom: number } | null>(null);
  const [filter, setFilter] = useState('');
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const now = useNow(cooldownUntil > Date.now());
  const sounds = useQuery({ ...soundsQuery(serverId), enabled: open });
  const defaults = useQuery({ ...defaultSoundsQuery(i18n.language), enabled: open });
  const server = useServer(serverId).data;
  const canManage = !!server && hasPermission(server.permissions, Permission.MANAGE_EMOJIS);
  const panel = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const deafened = voice.deafened || voice.serverDeafened;
  const play = useMutation({
    mutationFn: (sound: SoundboardSound) =>
      api<void>(`/api/voice/${channel.id}/soundboard`, { method: 'POST', body: { soundId: sound.id } }),
    onSuccess: () => setCooldownUntil(Date.now() + SOUND_COOLDOWN_SECONDS * 1000),
  });

  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: PointerEvent) {
      const target = e.target as Node;
      if (!panel.current?.contains(target) && !button.current?.contains(target)) setOpen(false);
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape' || escapeHandledElsewhere(e)) return;
      e.preventDefault();
      setOpen(false);
      button.current?.focus();
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (!hasPermission(channel.permissions, Permission.SPEAK) || voice.serverMuted) return null;
  const query = filter.trim().toLocaleLowerCase('tr-TR');
  const list = [...(sounds.data ?? []), ...(defaults.data ?? [])].filter((s) => !query || s.name.toLocaleLowerCase('tr-TR').includes(query) || s.emoji === query);
  const coolingDown = cooldownUntil > now;

  // From the sidebar the grid goes to the body: the sidebar's layer sits under the main column.
  const grid = (
    <div
      ref={panel}
      role="dialog"
      aria-label={t('soundboard.title')}
      style={
        {
          '--sis-pop-origin': 'bottom',
          ...(anchor && { '--anchor-left': `${anchor.left}px`, '--anchor-bottom': `${anchor.bottom}px` }),
        } as CSSProperties
      }
      className={`sis-pop-in fixed inset-x-2 bottom-2 z-30 flex max-h-[min(24rem,60dvh)] flex-col gap-2 rounded-lg border border-border bg-raised p-2 shadow-pop sm:inset-x-auto sm:w-[22rem] ${
        triggerClassName ? 'sm:bottom-(--anchor-bottom) sm:left-(--anchor-left)' : 'sm:absolute sm:bottom-full sm:left-1/2 sm:mb-2 sm:-translate-x-1/2'
      }`}
    >
      <div className="flex items-center gap-2">
        <input
          type="search"
          autoFocus
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder={t('soundboard.search')}
          aria-label={t('soundboard.search')}
          className={`${inputClass} min-w-0 flex-1`}
        />
        {canManage && (
          <Link to={`/app/servers/${serverId}/settings/soundboard`} className={`${ghostButton} shrink-0`}>
            {t('soundboard.manage')}
          </Link>
        )}
      </div>
      {deafened && <p className="text-xs text-muted">{t('soundboard.deafened')}</p>}
      {prefs.soundboardMuted && <p className="text-xs text-muted">{t('soundboard.muted')}</p>}
      <FormError message={sounds.error?.message ?? defaults.error?.message ?? play.error?.message} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {sounds.isPending && <p className="text-sm text-muted">{t('common.loading', { ns: 'common' })}</p>}
        {sounds.data && list.length === 0 && (
          <p className="text-sm text-muted">{query ? t('soundboard.noMatch') : t('soundboard.empty')}</p>
        )}
        <ul className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
          {list.map((sound) => (
            <li key={sound.id} className="min-w-0">
              <SoundButton
                sound={sound}
                disabled={deafened || coolingDown || play.isPending}
                onPlay={() => {
                  play.reset();
                  play.mutate(sound);
                }}
              />
            </li>
          ))}
        </ul>
      </div>
    </div>
  );

  return (
    <div className={triggerClassName ? 'relative flex w-full' : 'relative flex'}>
      {triggerClassName ? (
        <button
          ref={button}
          type="button"
          aria-label={t('soundboard.button')}
          title={t('soundboard.button')}
          aria-expanded={open}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            setAnchor({ left: rect.left, bottom: window.innerHeight - rect.top + 8 });
            setOpen((o) => !o);
          }}
          className={triggerClassName}
        >
          <SoundboardIcon />
        </button>
      ) : (
        <PillButton buttonRef={button} label={t('soundboard.button')} active={open} onClick={() => setOpen((o) => !o)}>
          <SoundboardIcon />
        </PillButton>
      )}
      {open && (triggerClassName ? createPortal(grid, document.body) : grid)}
    </div>
  );
}

function PlayedLine({ serverId, user, sound }: { serverId: string; user: PublicUser; sound: SoundboardSound }) {
  const { t } = useTranslation('expressions');
  const name = useDisplayName(serverId, user);
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-raised px-2.5 py-0.5 text-xs text-muted">
      {sound.emoji && <span aria-hidden>{sound.emoji}</span>}
      {t('soundboard.played', { user: name, sound: sound.name })}
    </span>
  );
}

// Who just played a sound, shown briefly to everyone connected to the channel.
export function SoundboardActivity({ serverId, channelId }: { serverId: string; channelId: string }) {
  const entries = useSyncExternalStore(subscribePlayed, () => played).filter((p) => p.channelId === channelId);
  const participants = useChannelParticipants(serverId, channelId);
  return (
    <div role="status" aria-live="polite" className="flex min-h-0 flex-wrap justify-center gap-1.5 empty:hidden">
      {entries.map((entry) => {
        const user = participants.find((p) => p.user.id === entry.userId)?.user;
        return user && <PlayedLine key={entry.key} serverId={serverId} user={user} sound={entry.sound} />;
      })}
    </div>
  );
}

export function SoundboardIcon() {
  return (
    <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="3" y="3" width="7.5" height="7.5" rx="1.5" />
      <rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5" />
      <rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5" />
      <path d="M14.5 15.5v3M17.25 14v6M20 16v2" />
    </svg>
  );
}

function setSounds(serverId: string, update: (sounds: SoundboardSound[]) => SoundboardSound[]) {
  queryClient.setQueryData<SoundboardSound[]>(serverKeys.sounds(serverId), (sounds) => sounds && update(sounds));
}

// Read from the file's metadata in the browser for a quick answer; the API decides.
function audioSeconds(file: File) {
  return new Promise<number | null>((resolve) => {
    const url = URL.createObjectURL(file);
    const audio = new Audio();
    const done = (seconds: number | null) => {
      URL.revokeObjectURL(url);
      resolve(seconds);
    };
    audio.preload = 'metadata';
    audio.onloadedmetadata = () => done(Number.isFinite(audio.duration) ? audio.duration : null);
    audio.onerror = () => done(null);
    audio.src = url;
  });
}

interface SoundValues {
  name: string;
  emoji: string | null;
  volume: number;
}

function SoundFields({ values, errors, onChange }: {
  values: SoundValues;
  errors: FieldErrors;
  onChange: (patch: Partial<SoundValues>) => void;
}) {
  const { t } = useTranslation('expressions');
  const volumeId = useId();
  return (
    <>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <Field
            label={t('soundSettings.name')}
            autoComplete="off"
            maxLength={32}
            value={values.name}
            error={errors.name}
            onChange={(e) => onChange({ name: e.target.value })}
          />
        </div>
        <div className="flex items-end gap-1">
          <EmojiField
            label={t('soundSettings.emoji')}
            value={values.emoji}
            placeholder={t('soundSettings.pickEmoji')}
            error={errors.emoji}
            onChange={(emoji) => onChange({ emoji })}
          />
          {values.emoji && (
            <button type="button" className={`${ghostButton} mb-1`} onClick={() => onChange({ emoji: null })}>
              {t('soundSettings.clearEmoji')}
            </button>
          )}
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={volumeId} className="text-sm font-medium text-muted">
            {t('soundSettings.volume')}
          </label>
          <span className="font-mono text-xs text-muted">{formatPercent(values.volume)}</span>
        </div>
        <input
          id={volumeId}
          type="range"
          min={0}
          max={100}
          step={5}
          value={Math.round(values.volume * 100)}
          onChange={(e) => onChange({ volume: Number(e.target.value) / 100 })}
          className="w-full"
        />
      </div>
    </>
  );
}

function validateSound(values: SoundValues) {
  const parsed = soundFieldsSchema.safeParse(values);
  return { parsed, errors: parsed.success ? {} : issuesToFields(parsed.error.issues) };
}

function EditSoundDialog({ serverId, sound, onClose }: { serverId: string; sound: SoundboardSound; onClose: () => void }) {
  const { t } = useTranslation('expressions');
  const [values, setValues] = useState<SoundValues>({ name: sound.name, emoji: sound.emoji, volume: sound.volume });
  const [errors, setErrors] = useState<FieldErrors>({});
  const save = useMutation({
    mutationFn: (body: SoundValues) =>
      api<{ sound: SoundboardSound }>(`/api/servers/${serverId}/soundboard/${sound.id}`, { method: 'PATCH', body }),
    onSuccess: ({ sound: saved }) => {
      setSounds(serverId, (list) => list.map((s) => (s.id === saved.id ? saved : s)));
      onClose();
    },
    onError: (err) => setErrors(err instanceof ApiError ? (err.fields ?? {}) : {}),
  });
  return (
    <Dialog onClose={onClose} title={t('soundSettings.editTitle')}>
      <form
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.reset();
          const { parsed, errors: next } = validateSound(values);
          setErrors(next);
          if (parsed.success) save.mutate(values);
        }}
      >
        <SoundFields values={values} errors={errors} onChange={(patch) => setValues((v) => ({ ...v, ...patch }))} />
        <FormError message={save.error && Object.keys(errors).length === 0 ? save.error.message : null} />
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t('actions.cancel', { ns: 'common' })}
          </button>
          <button type="submit" className={primaryButton} disabled={save.isPending}>
            {t('actions.save', { ns: 'common' })}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function PreviewButton({ sound }: { sound: SoundboardSound }) {
  const { t } = useTranslation('expressions');
  const label = t('soundSettings.preview', { name: sound.name });
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => playClip(sound.url, sound.volume * getPrefs().outputVolume, SOUND_MAX_SECONDS)}
      className="flex size-8 shrink-0 items-center justify-center rounded-md bg-surface text-muted hover:bg-hover hover:text-text"
    >
      <svg width={14} height={14} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
        <path d="M7 4.5v15l12-7.5z" />
      </svg>
    </button>
  );
}

const emptySound: SoundValues = { name: '', emoji: null, volume: 1 };

function SoundSettings({ serverId }: { serverId: string }) {
  const { t, i18n } = useTranslation('expressions');
  const sounds = useQuery(soundsQuery(serverId));
  const [file, setFile] = useState<File | null>(null);
  const [values, setValues] = useState(emptySound);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [editing, setEditing] = useState<SoundboardSound | null>(null);
  const [deleting, setDeleting] = useState<SoundboardSound | null>(null);
  const mb = SOUND_MAX_BYTES / 1024 / 1024;
  const upload = useMutation({
    mutationFn: (clip: File) => {
      const body = new FormData();
      body.append('name', values.name.trim());
      body.append('emoji', values.emoji ?? '');
      body.append('volume', String(values.volume));
      body.append('sound', clip);
      return api<{ sound: SoundboardSound }>(`/api/servers/${serverId}/soundboard`, { method: 'POST', body });
    },
    onSuccess: ({ sound }) => {
      setSounds(serverId, (list) => (list.some((s) => s.id === sound.id) ? list : [...list, sound]));
      setFile(null);
      setValues(emptySound);
    },
    onError: (err) => setErrors(err instanceof ApiError ? (err.fields ?? {}) : {}),
  });
  const remove = useMutation({
    mutationFn: (sound: SoundboardSound) => api<void>(`/api/servers/${serverId}/soundboard/${sound.id}`, { method: 'DELETE' }),
    onSuccess: (_data, sound) => {
      setSounds(serverId, (list) => list.filter((s) => s.id !== sound.id));
      setDeleting(null);
    },
  });

  async function pick(e: ChangeEvent<HTMLInputElement>) {
    const picked = e.target.files?.[0];
    e.target.value = '';
    if (!picked) return;
    upload.reset();
    let problem: string | null = null;
    if (!soundTypes.includes(picked.type) && !soundExtensions.test(picked.name)) problem = t('soundSettings.fileType');
    else if (picked.size > SOUND_MAX_BYTES) problem = t('soundSettings.fileTooLarge', { mb });
    else if (((await audioSeconds(picked)) ?? 0) > SOUND_MAX_SECONDS + 0.05) problem = t('soundSettings.tooLong', { seconds: SOUND_MAX_SECONDS });
    setFile(problem ? null : picked);
    setErrors(problem ? { sound: problem } : {});
    if (!problem && !values.name) setValues((v) => ({ ...v, name: picked.name.replace(/\.[^.]+$/, '').slice(0, 32) }));
  }

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    upload.reset();
    const { parsed, errors: next } = validateSound(values);
    if (!file) next.sound = t('soundSettings.fileRequired');
    setErrors(next);
    if (file && parsed.success) upload.mutate(file);
  }

  const count = sounds.data?.length ?? 0;
  const seconds = (ms: number) => t('soundSettings.seconds', { value: (ms / 1000).toLocaleString(i18n.language, { maximumFractionDigits: 1 }) });
  return (
    <Section title={t('serverSettings.soundboard', { ns: 'common' })} description={t('soundSettings.description')}>
      <form noValidate onSubmit={submit} className="flex max-w-xl flex-col gap-3">
        <label className="flex h-12 cursor-pointer items-center gap-3 rounded-md border border-dashed border-field-border bg-field px-3 text-sm text-muted hover:border-muted hover:text-text has-focus-visible:outline-2 has-focus-visible:outline-focus">
          <UploadIcon />
          <span className="min-w-0 truncate">{file ? file.name : t('soundSettings.upload')}</span>
          <input
            type="file"
            accept={[...soundTypes, '.mp3', '.ogg', '.wav', '.m4a'].join(',')}
            className="sr-only"
            aria-label={t('soundSettings.upload')}
            onChange={(e) => void pick(e)}
          />
        </label>
        <SoundFields values={values} errors={errors} onChange={(patch) => setValues((v) => ({ ...v, ...patch }))} />
        <FormError message={errors.sound ?? (upload.error && Object.keys(errors).length === 0 ? upload.error.message : null)} />
        <div className="flex items-center gap-3">
          <button type="submit" className={primaryButton} disabled={upload.isPending || count >= SOUNDS_PER_SERVER}>
            {t('soundSettings.add')}
          </button>
          <p className="text-xs text-faint">{t('soundSettings.fileHint', { mb, seconds: SOUND_MAX_SECONDS, max: SOUNDS_PER_SERVER })}</p>
        </div>
      </form>
      {sounds.isPending && <p className="text-sm text-muted">{t('common.loading', { ns: 'common' })}</p>}
      <FormError message={sounds.error?.message ?? remove.error?.message} />
      {sounds.data?.length === 0 && <p className="text-sm text-muted">{t('soundSettings.empty')}</p>}
      {count > 0 && <h3 className="-mb-3 text-xs font-semibold text-faint">{t('soundSettings.count', { count, max: SOUNDS_PER_SERVER })}</h3>}
      <ul className="flex flex-col">
        {[...(sounds.data ?? [])]
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((sound) => (
            <li key={sound.id} className="flex items-center gap-3 border-b border-border py-2 last:border-b-0">
              <PreviewButton sound={sound} />
              <span aria-hidden className="w-5 shrink-0 text-center text-base">
                {sound.emoji}
              </span>
              <span className="min-w-0 flex-1 truncate text-sm">{sound.name}</span>
              <span className="shrink-0 font-mono text-xs text-faint max-sm:hidden">
                {seconds(sound.durationMs)} · {formatPercent(sound.volume)}
              </span>
              <button type="button" className={ghostButton} onClick={() => setEditing(sound)}>
                {t('soundSettings.edit')}
              </button>
              <button
                type="button"
                className={dangerGhostButton}
                onClick={() => {
                  remove.reset();
                  setDeleting(sound);
                }}
              >
                {t('actions.delete', { ns: 'common' })}
              </button>
            </li>
          ))}
      </ul>
      {editing && <EditSoundDialog serverId={serverId} sound={editing} onClose={() => setEditing(null)} />}
      {deleting && (
        <ConfirmDialog
          title={t('soundSettings.deleteTitle')}
          message={t('soundSettings.deleteMessage', { name: deleting.name })}
          confirmLabel={t('actions.delete', { ns: 'common' })}
          pending={remove.isPending}
          error={remove.error?.message}
          onConfirm={() => remove.mutate(deleting)}
          onClose={() => setDeleting(null)}
        />
      )}
    </Section>
  );
}

export function ServerSoundboardSettings() {
  return <Gate path="soundboard">{(server) => <SoundSettings serverId={server.id} />}</Gate>;
}
