import { CHESS_MINUTES, OKEY101_ROUNDS, type VoiceActivity } from '@sisoda/shared';
import { Suspense, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { socket } from '../socket';
import { Dialog, DialogActions, FormError, inputClass, lazyNamed, optionCard, primaryButton, secondaryButton } from '../ui';
import { act, useActivity, useActivityError, usePeople } from './activity';
import { tileButton, type Layout, type StageActivity } from './CallStage';
import { useVoice } from './connection';
import { DrawGuess, useDrawDeadlines } from './games/DrawGuess';
import { ActivityMark, StopIcon, SwapIcon } from './icons';
import { WatchSlot, WatchTogether, youtubeIdOf, youtubePlaceholder } from './WatchTogether';

// Each game loads when it is first played.
const Chess = lazyNamed(() => import('./games/Chess'), 'Chess');
const ConnectFour = lazyNamed(() => import('./games/ConnectFour'), 'ConnectFour');
const Dama = lazyNamed(() => import('./games/Dama'), 'Dama');
const Okey = lazyNamed(() => import('./games/Okey'), 'Okey');
const Okey101 = lazyNamed(() => import('./games/Okey101'), 'Okey101');
const Pisti = lazyNamed(() => import('./games/Pisti'), 'Pisti');
const Tavla = lazyNamed(() => import('./games/Tavla'), 'Tavla');
const Telephone = lazyNamed(() => import('./games/Telephone'), 'Telephone');
const Whiteboard = lazyNamed(() => import('./Whiteboard'), 'Whiteboard');
const Words = lazyNamed(() => import('./games/Words'), 'Words');

type Kind = VoiceActivity['kind'];
const kinds: Kind[] = ['watch', 'connect4', 'draw', 'telephone', 'whiteboard', 'tavla', 'pisti', 'okey', 'okey101', 'chess', 'dama', 'words'];

// Starting replaces whatever runs in the channel.
export function ActivityPicker({ channelId, running, onClose }: { channelId: string; running: boolean; onClose: () => void }) {
  const { t, i18n } = useTranslation('voice');
  const [kind, setKind] = useState<Kind>('watch');
  const [url, setUrl] = useState('');
  const [language, setLanguage] = useState<'tr' | 'en'>(i18n.language.startsWith('en') ? 'en' : 'tr');
  const [invalid, setInvalid] = useState(false);
  const [minutes, setMinutes] = useState<(typeof CHESS_MINUTES)[number]>(10);
  const [rounds, setRounds] = useState<(typeof OKEY101_ROUNDS)[number]>(11);
  const { error, run } = useActivityError();

  async function submit(e: FormEvent) {
    e.preventDefault();
    const videoId = kind === 'watch' ? youtubeIdOf(url) : null;
    if (kind === 'watch' && !videoId) return setInvalid(true);
    const payload =
      kind === 'watch'
        ? { channelId, kind, videoId: videoId! }
        : kind === 'draw'
          ? { channelId, kind, language }
          : kind === 'chess'
            ? { channelId, kind, minutes }
            : kind === 'okey101'
              ? { channelId, kind, rounds }
              : { channelId, kind };
    if (!(await run((ack) => socket.timeout(5000).emit('activity:start', payload, ack)))) onClose();
  }

  return (
    <Dialog title={t('activity.title')} onClose={onClose}>
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
        <fieldset className="flex flex-col gap-2">
          <legend className="sr-only">{t('activity.title')}</legend>
          <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
            {kinds.map((option, index) => (
              <label key={option} className={`${optionCard} flex-col justify-center gap-1.5 px-1.5 py-2.5 text-center`}>
                <input
                  type="radio"
                  name="activity-kind"
                  checked={kind === option}
                  autoFocus={index === 0}
                  aria-describedby={kind === option ? 'activity-hint' : undefined}
                  onChange={() => setKind(option)}
                  className="sr-only"
                />
                <span className="flex size-10 items-center justify-center rounded-md bg-sunken">
                  <ActivityMark kind={option} />
                </span>
                <span className="text-xs font-semibold text-text">{t(`activity.${option}`)}</span>
              </label>
            ))}
          </div>
          <p id="activity-hint" className="min-h-10 text-sm text-muted">
            {t(`activity.${kind}Hint`)}
          </p>
        </fieldset>
        {kind === 'watch' && (
          <label className="flex flex-col gap-1 text-sm text-muted">
            {t('activity.watchUrl')}
            <input
              type="url"
              required
              value={url}
              placeholder={youtubePlaceholder}
              aria-invalid={invalid}
              onChange={(e) => {
                setUrl(e.target.value);
                setInvalid(false);
              }}
              className={inputClass}
            />
          </label>
        )}
        {kind === 'draw' && (
          <fieldset className="flex flex-col gap-1.5">
            <legend className="pb-1 text-sm text-muted">{t('activity.language')}</legend>
            <div className="grid grid-cols-2 gap-1.5">
              {(['tr', 'en'] as const).map((option) => (
                <label key={option} className={optionCard}>
                  <input
                    type="radio"
                    name="draw-language"
                    checked={language === option}
                    onChange={() => setLanguage(option)}
                    className="shrink-0 accent-accent"
                  />
                  {t(`activity.languages.${option}`)}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {kind === 'chess' && (
          <label className="flex flex-col gap-1 text-sm text-muted">
            {t('activity.clock')}
            <select value={minutes} onChange={(e) => setMinutes(Number(e.target.value) as typeof minutes)} className={inputClass}>
              {CHESS_MINUTES.map((m) => (
                <option key={m} value={m}>
                  {m === 0 ? t('activity.noClock') : t('activity.minutes', { count: m })}
                </option>
              ))}
            </select>
          </label>
        )}
        {kind === 'okey101' && (
          <>
            <label className="flex flex-col gap-1 text-sm text-muted">
              {t('activity.okey101Rounds')}
              <select value={rounds} onChange={(e) => setRounds(Number(e.target.value) as typeof rounds)} className={inputClass}>
                {OKEY101_ROUNDS.map((n) => (
                  <option key={n} value={n}>
                    {t('activity.hands', { count: n })}
                  </option>
                ))}
              </select>
            </label>
            <ul aria-label={t('activity.okey101')} className="flex list-disc flex-col gap-1 pl-4 text-xs text-muted">
              {(['deal', 'open', 'after', 'taken', 'penalty', 'score'] as const).map((rule) => (
                <li key={rule}>{t(`activity.okey101Rules.${rule}`)}</li>
              ))}
            </ul>
          </>
        )}
        <FormError message={invalid ? t('activity.watchInvalid') : error} />
        {running && <p className="text-xs text-faint">{t('activity.replaces')}</p>}
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t('activity.cancel')}
          </button>
          <button type="submit" className={primaryButton}>
            {t('activity.start')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

// The running activity as a stage tile; `canControl`: connected to the channel with USE_ACTIVITIES.
export function useStageActivity(serverId: string, channelId: string, canControl: boolean, onChange: () => void): StageActivity | null {
  const { t } = useTranslation('voice');
  const data = useActivity(channelId).data;
  const { error, run } = useActivityError();
  const person = usePeople(serverId, channelId);
  const voice = useVoice();
  // Runs here rather than in the tile, which shows no game while it sits in the strip.
  const now = useDrawDeadlines(data, canControl);
  const activity = data?.activity;
  if (!data || !activity) return null;

  const label =
    activity.kind === 'watch' ? t('activity.watchLabel', { name: person(activity.startedBy)?.name ?? t('activity.someone') }) : t(`activity.${activity.kind}`);
  const actions = canControl && (
    <>
      <button type="button" className={tileButton} aria-label={t('activity.change')} title={t('activity.change')} onClick={onChange}>
        <SwapIcon />
      </button>
      <button
        type="button"
        className={tileButton}
        aria-label={t('activity.stop')}
        title={t('activity.stop')}
        onClick={() => void act({ channelId, type: 'stop' }, run)}
      >
        <StopIcon />
      </button>
    </>
  );
  const game = (layout: Layout) => {
    // The room we are in plays in the shell's player, which keeps going on other pages.
    if (activity.kind === 'watch')
      return voice.channelId === channelId ? <WatchSlot layout={layout} /> : <WatchTogether activity={activity} at={data.at} canControl={canControl} run={run} layout={layout} />;
    if (layout === 'strip')
      return (
        <span className="m-auto pb-4">
          <ActivityMark kind={activity.kind} size={36} />
        </span>
      );
    if (activity.kind === 'connect4') return <ConnectFour serverId={serverId} activity={activity} canControl={canControl} run={run} />;
    if (activity.kind === 'tavla') return <Tavla serverId={serverId} activity={activity} canControl={canControl} run={run} />;
    if (activity.kind === 'whiteboard') return <Whiteboard data={data} activity={activity} canControl={canControl} run={run} />;
    if (activity.kind === 'telephone')
      return (
        <Telephone
          serverId={serverId}
          activity={activity}
          prompt={data.private?.kind === 'telephone' ? data.private.prompt : null}
          skew={data.skew}
          canControl={canControl}
          run={run}
        />
      );
    if (activity.kind === 'words')
      return <Words serverId={serverId} activity={activity} rack={data.private?.kind === 'words' ? data.private.hand : null} canControl={canControl} run={run} />;
    if (activity.kind === 'okey') return <Okey serverId={serverId} activity={activity} hand={data.private?.kind === 'okey' ? data.private.hand : null} canControl={canControl} run={run} />;
    if (activity.kind === 'okey101')
      return <Okey101 serverId={serverId} activity={activity} hand={data.private?.kind === 'okey101' ? data.private.hand : null} canControl={canControl} run={run} />;
    if (activity.kind === 'dama') return <Dama serverId={serverId} activity={activity} canControl={canControl} run={run} />;
    if (activity.kind === 'chess') return <Chess serverId={serverId} activity={activity} skew={data.skew} canControl={canControl} run={run} />;
    if (activity.kind === 'pisti') return <Pisti serverId={serverId} activity={activity} hand={data.private?.kind === 'pisti' ? data.private.hand : null} canControl={canControl} run={run} />;
    return <DrawGuess serverId={serverId} data={data} activity={activity} now={now} canControl={canControl} run={run} />;
  };
  const render = (layout: Layout) => <Suspense fallback={<div className="m-auto" aria-busy="true" />}>{game(layout)}</Suspense>;
  return { key: `activity:${activity.kind}`, label, fill: activity.kind === 'watch', render, actions, error };
}
