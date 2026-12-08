import type { Activity } from '@sisoda/shared';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useCurrentUser } from '../api';
import { desktop, type CustomGame, type GameState, type SpotifyState } from '../desktop';
import { updatePreferences } from '../favorites';
import { formatRemaining, useNow } from '../format';
import { FormError, ghostButton, inputClass, primaryButton, secondaryButton, Switch } from '../ui';
import { GamepadIcon, MusicIcon } from '../icons';
import { Section } from './settings';

// One line under a name in the member and DM lists; Spotify wins over a game like on Discord.
export function ActivityStatus({ activities }: { activities: Activity[] | undefined }) {
  const { t } = useTranslation('looks');
  const activity = activities?.find((a) => a.type === 'LISTENING') ?? activities?.[0];
  if (!activity) return null;
  return (
    <span className="flex min-w-0 items-center gap-1 text-xs text-muted">
      <span aria-hidden className="shrink-0 [&_svg]:size-3">
        {activity.type === 'PLAYING' ? <GamepadIcon /> : <MusicIcon />}
      </span>
      <span className="truncate">
        {activity.type === 'PLAYING' ? t('activity.playingName', { name: activity.name }) : t('activity.listeningTrack', { track: activity.track })}
      </span>
    </span>
  );
}

function ListeningProgress({ startedAt, endsAt }: { startedAt: string; endsAt: string }) {
  const now = useNow(true);
  const start = Date.parse(startedAt);
  const total = Math.max(1, Date.parse(endsAt) - start);
  const elapsed = Math.min(total, Math.max(0, now - start));
  const clock = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')}`;
  return (
    <div className="flex items-center gap-2 text-[11px] text-faint">
      <span className="font-mono">{clock(elapsed)}</span>
      <span aria-hidden className="h-1 flex-1 overflow-hidden rounded-full bg-border">
        <span className="block h-full bg-muted" style={{ width: `${(elapsed / total) * 100}%` }} />
      </span>
      <span className="font-mono">{clock(total)}</span>
    </div>
  );
}

function PlayingSince({ startedAt }: { startedAt: string }) {
  const { t } = useTranslation('looks');
  const now = useNow(true);
  return <p className="text-xs text-muted">{t('activity.since', { time: formatRemaining(now - Date.parse(startedAt)) })}</p>;
}

export function ProfileActivities({ activities }: { activities: Activity[] }) {
  const { t } = useTranslation('looks');
  if (activities.length === 0) return null;
  return (
    <>
      {activities.map((activity) => (
        <section key={activity.type} className="flex flex-col gap-2 rounded-lg bg-raised p-3">
          <h3 className="text-xs font-semibold text-muted">{t(activity.type === 'PLAYING' ? 'activity.playing' : 'activity.listening')}</h3>
          <div className="flex gap-3">
            <span aria-hidden className="flex size-14 shrink-0 items-center justify-center rounded-lg bg-text/7 text-muted [&_svg]:size-6">
              {activity.type === 'PLAYING' ? <GamepadIcon /> : <MusicIcon />}
            </span>
            <div className="flex min-w-0 flex-1 flex-col justify-center gap-0.5">
              {activity.type === 'PLAYING' ? (
                <>
                  <p className="truncate text-sm font-semibold">{activity.name}</p>
                  <PlayingSince startedAt={activity.startedAt} />
                </>
              ) : (
                <>
                  <p className="truncate text-sm font-semibold">
                    {activity.url ? (
                      <a
                        href={activity.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="hover:underline"
                        title={t(`activity.openTrackOn.${activity.source}`)}
                      >
                        {activity.track}
                      </a>
                    ) : (
                      activity.track
                    )}
                  </p>
                  <p className="truncate text-xs text-muted">{activity.artists}</p>
                  {activity.album && <p className="truncate text-xs text-faint">{t('activity.onAlbum', { album: activity.album })}</p>}
                  {activity.endsAt ? (
                    <ListeningProgress startedAt={activity.startedAt} endsAt={activity.endsAt} />
                  ) : (
                    <p className="text-[11px] text-faint">{t(`connections.providers.${activity.source}`)}</p>
                  )}
                </>
              )}
            </div>
          </div>
        </section>
      ))}
    </>
  );
}

function RegisteredGames() {
  const { t } = useTranslation('looks');
  const [state, setState] = useState<GameState | null>(null);
  const [processes, setProcesses] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const processId = useId();
  const nameId = useId();
  const fail = (err: unknown) => setError(err instanceof Error ? err.message : String(err));

  const loadProcesses = () => desktop?.listProcesses?.().then(setProcesses, fail);
  useEffect(() => {
    desktop?.getGameState?.().then(setState, fail);
    loadProcesses();
    return desktop?.onGame?.((current) => setState((s) => s && { ...s, current }));
  }, []);

  if (!desktop?.getGameState) return <p className="text-sm text-muted">{t('activity.desktopOnly')}</p>;

  const save = (custom: CustomGame[]) => desktop?.setCustomGames?.(custom).then(setState, fail);

  function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const process = String(data.get('process') ?? '').trim();
    const name = String(data.get('name') ?? '').trim().slice(0, 64);
    if (!process || !name || !state) return;
    e.currentTarget.reset();
    save([...state.custom.filter((g) => g.process.toLowerCase() !== process.toLowerCase()), { process, name }]);
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted">{t('activity.gamesHint')}</p>
      <p className="rounded-md border border-border bg-surface px-3 py-2 text-sm">
        {state?.current ? t('activity.detected', { name: state.current }) : t('activity.noneDetected')}
      </p>
      {state && state.custom.length > 0 && (
        <div className="flex flex-col gap-1">
          <p className="text-xs font-semibold text-faint">{t('activity.custom')}</p>
          <ul className="divide-y divide-border rounded-lg border border-border bg-surface px-3">
            {state.custom.map((game) => (
              <li key={game.process} className="flex items-center justify-between gap-3 py-2">
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{game.name}</span>
                  <span className="block truncate font-mono text-xs text-faint">{game.process}</span>
                </span>
                <button type="button" className={ghostButton} onClick={() => save(state.custom.filter((g) => g !== game))}>
                  {t('activity.remove')}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <form onSubmit={add} className="flex flex-col gap-2" aria-label={t('activity.addGameTitle')}>
        <p className="text-sm font-medium">{t('activity.addGameTitle')}</p>
        <div className="flex flex-wrap items-end gap-2">
          <label htmlFor={processId} className="flex min-w-48 flex-1 flex-col gap-1.5">
            <span className="text-sm text-muted">{t('activity.process')}</span>
            <input id={processId} name="process" list={`${processId}-list`} required placeholder={t('activity.processPlaceholder')} className={inputClass} />
            <datalist id={`${processId}-list`}>
              {processes.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </label>
          <label htmlFor={nameId} className="flex min-w-40 flex-1 flex-col gap-1.5">
            <span className="text-sm text-muted">{t('activity.gameName')}</span>
            <input id={nameId} name="name" required maxLength={64} className={inputClass} />
          </label>
          <button type="submit" className={primaryButton}>
            {t('activity.save')}
          </button>
          <button type="button" className={secondaryButton} onClick={loadProcesses}>
            {t('activity.refresh')}
          </button>
        </div>
      </form>
      <FormError message={error} />
    </div>
  );
}

function SpotifyAppSettings() {
  const { t } = useTranslation('looks');
  const [state, setState] = useState<SpotifyState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fail = (err: unknown) => setError(err instanceof Error ? err.message : String(err));
  useEffect(() => {
    desktop?.getSpotifyState?.().then(setState, fail);
    return desktop?.onSpotify?.((current) => setState((s) => s && { ...s, current }));
  }, []);

  if (!desktop?.getSpotifyState) return <p className="text-sm text-muted">{t('activity.spotifyDesktopOnly')}</p>;
  return (
    <div className="flex max-w-md flex-col gap-3">
      <Switch
        label={t('activity.spotifyShare')}
        description={t('activity.spotifyShareHint')}
        checked={state?.enabled ?? true}
        disabled={!state}
        onChange={(e) => {
          setError(null);
          desktop?.setSpotifyEnabled?.(e.target.checked).then(setState, fail);
        }}
      />
      {state?.enabled && (
        <p className="rounded-md border border-border bg-surface px-3 py-2 text-sm">
          {state.current ? t('activity.spotifyDetected', { track: state.current.track, artists: state.current.artists }) : t('activity.spotifyNone')}
        </p>
      )}
      <FormError message={error} />
    </div>
  );
}

export function ActivitySettings() {
  const { t } = useTranslation('looks');
  const me = useCurrentUser();
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<boolean | null>(null);
  return (
    <Section title={t('nav.activity')}>
      <div className="max-w-md">
        <Switch
          label={t('activity.share')}
          description={t('activity.shareHint')}
          checked={draft ?? me.preferences.shareActivity}
          onChange={(e) => {
            setError(null);
            setDraft(e.target.checked);
            updatePreferences({ shareActivity: e.target.checked }).then(
              () => setDraft(null),
              (err: unknown) => {
                setDraft(null);
                setError(err instanceof Error ? err.message : String(err));
              },
            );
          }}
        />
        <FormError message={error} />
      </div>
      <Section title={t('activity.games')} sub>
        <RegisteredGames />
      </Section>
      <Section title={t('activity.spotifyApp')} sub>
        <SpotifyAppSettings />
      </Section>
    </Section>
  );
}
