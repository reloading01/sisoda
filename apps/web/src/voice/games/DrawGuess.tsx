import { DRAW_CHOOSE_SECONDS, DRAW_GUESS_MAX_LENGTH, DRAW_REVEAL_SECONDS, DRAW_STROKES_MAX, DRAW_TURN_SECONDS, type DrawActivity } from '@sisoda/shared';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { queryClient, useCurrentUser } from '../../api';
import { useNow } from '../../format';
import { activityKey, applyDrawOp, socket, type ActivityData } from '../../socket';
import { Avatar, ghostButton, inputClass, primaryButton, secondaryButton } from '../../ui';
import { PencilIcon } from '../../icons';
import { act, usePeople, type Person, type Run } from '../activity';
import { DrawCanvas, DrawTools, usePen, type CanvasOp } from '../DrawCanvas';
import { ActivityMark, CheckIcon } from '../icons';

const phaseSeconds: Partial<Record<DrawActivity['phase'], number>> = {
  choosing: DRAW_CHOOSE_SECONDS,
  drawing: DRAW_TURN_SECONDS,
  reveal: DRAW_REVEAL_SECONDS,
};
// Sent a little after each deadline so this clock running slightly ahead isn't ignored, then again while the phase stays.
const advanceMargin = 300;
const resendMs = 3000;

// Sends `advance` at the phase deadline and at the drawing turn's hint marks (half and three quarters through).
// Returns the API's current time.
export function useDrawDeadlines(data: ActivityData | undefined, enabled: boolean) {
  const draw = data?.activity?.kind === 'draw' ? data.activity : null;
  const ends = draw?.phaseEndsAt ? Date.parse(draw.phaseEndsAt) : null;
  const now = useNow(ends !== null) + (data?.skew ?? 0);
  const sent = useRef(new Map<string, number>());
  useEffect(() => {
    if (!enabled || !draw || ends === null) return;
    const turn = DRAW_TURN_SECONDS * 1000;
    const marks = draw.phase === 'drawing' ? [ends, ends - turn / 2, ends - turn / 4] : [ends];
    for (const mark of marks) {
      const id = `${draw.phaseEndsAt}:${mark}`;
      const last = sent.current.get(id);
      if (now < mark + advanceMargin) continue;
      if (last !== undefined && (mark !== ends || now - last < resendMs)) continue;
      sent.current.set(id, now);
      // The API ignores an early or repeated advance, so the answer needs no handling.
      socket.emit('activity:action', { channelId: draw.channelId, type: 'advance' }, () => undefined);
    }
  }, [now, enabled, draw, ends]);
  return now;
}

function Letters({ text, label }: { text: string; label: string }) {
  return (
    <p className="min-w-0">
      <span className="sr-only">{label}</span>
      <span aria-hidden className="flex flex-wrap justify-center gap-1 font-mono text-lg leading-none font-semibold text-text">
        {[...text].map((char, index) =>
          char === ' ' ? (
            <span key={index} className="w-2" />
          ) : (
            <span key={index} className="flex h-7 w-[1.15em] items-end justify-center border-b-2 border-muted pb-0.5 uppercase">
              {char === '_' ? '' : char}
            </span>
          ),
        )}
      </span>
    </p>
  );
}

const overlay = 'absolute inset-0 flex flex-col items-center justify-center gap-3 overflow-y-auto bg-surface p-4 text-center';

function PersonChip({ person, fallback }: { person: Person | null; fallback: string }) {
  return (
    <li className="flex min-w-0 items-center gap-1.5 rounded-full bg-raised py-0.5 pr-2.5 pl-0.5 text-sm text-text">
      {person && <Avatar user={person.user} size="sm" />}
      <span className="truncate">{person?.name ?? fallback}</span>
    </li>
  );
}

export function DrawGuess({
  serverId,
  data,
  activity,
  now,
  canControl,
  run,
}: {
  serverId: string;
  data: ActivityData;
  activity: DrawActivity;
  now: number;
  canControl: boolean;
  run: Run;
}) {
  const { t } = useTranslation('voice');
  const me = useCurrentUser();
  const person = usePeople(serverId, activity.channelId);
  const { channelId, players, scores, round, rounds, drawer, phase, phaseEndsAt, hint, guessed, word, language } = activity;
  const pen = usePen(`${round}:${drawer}:${phaseEndsAt}`);
  const [guess, setGuess] = useState('');
  const log = useRef<HTMLOListElement>(null);

  // A refused op (a full canvas, a turn that just ended) leaves this canvas ahead of the API's, so it is reloaded.
  function send(op: CanvasOp) {
    const full = { channelId, ...op };
    applyDrawOp(full);
    void run((ack) => socket.timeout(5000).emit('activity:draw', full, ack)).then((code) => {
      if (code) void queryClient.invalidateQueries({ queryKey: activityKey(channelId) });
    });
  }

  const isPlayer = players.includes(me.id);
  const isDrawer = drawer === me.id;
  const someone = t('activity.someone');
  const nameOf = (userId: string | null) => person(userId)?.name ?? someone;
  const ends = phaseEndsAt ? Date.parse(phaseEndsAt) : null;
  const total = phaseSeconds[phase];
  const left = ends === null ? 0 : Math.max(0, Math.ceil((ends - now) / 1000));
  const fraction = total && ends !== null ? Math.min(1, Math.max(0, (ends - now) / (total * 1000))) : 0;
  const myWord = isDrawer && phase === 'drawing' ? (data.secret?.word ?? null) : null;
  const choices = isDrawer && phase === 'choosing' ? (data.secret?.choices ?? null) : null;
  const canDraw = canControl && isDrawer && phase === 'drawing';
  const canvasFull = data.strokes.length >= DRAW_STROKES_MAX;
  const hasGuessed = guessed.includes(me.id);
  const canGuess = canControl && isPlayer && !isDrawer && !hasGuessed && phase === 'drawing';
  const scoreOf = (userId: string) => scores[userId] ?? 0;
  const ranked = [...players].sort((a, b) => scoreOf(b) - scoreOf(a));
  const rankOf = (userId: string) => 1 + players.filter((other) => scoreOf(other) > scoreOf(userId)).length;
  const gains = data.turnScores
    ? ranked.map((id) => ({ id, gain: scoreOf(id) - (data.turnScores?.[id] ?? 0) })).filter((g) => g.gain > 0)
    : [...guessed, ...(drawer ? [drawer] : [])].map((id) => ({ id, gain: null }));

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [data.chat.length]);

  const seatButton = (take: boolean) => (
    <button
      type="button"
      className={take ? `${secondaryButton} h-8 px-3` : `${ghostButton} h-8`}
      onClick={() => void act({ channelId, type: 'seat', take }, run)}
    >
      {take ? t('draw.join') : t('draw.leave')}
    </button>
  );
  const beginButton = (label: string) => (
    <button type="button" className={primaryButton} disabled={players.length < 2} onClick={() => void act({ channelId, type: 'begin' }, run)}>
      {label}
    </button>
  );

  const letters = hint.replace(/ /g, '').length;
  const header =
    phase === 'lobby' ? (
      <p className="text-sm font-medium text-muted">{t('draw.gathering')}</p>
    ) : phase === 'choosing' ? (
      <p className="text-sm font-medium text-muted">{t('draw.picking')}</p>
    ) : phase === 'over' ? (
      <p className="text-sm font-medium text-muted">{t('draw.over')}</p>
    ) : phase === 'reveal' && word ? (
      <Letters text={word} label={t('draw.wordWas', { word })} />
    ) : myWord ? (
      <Letters text={myWord} label={t('draw.yourWord', { word: myWord })} />
    ) : (
      <Letters text={hint} label={t('draw.hint', { count: letters, hint: hint.replace(/_/g, '?') })} />
    );

  const guessPlaceholder = isDrawer
    ? t('draw.drawerCantGuess')
    : hasGuessed
      ? t('draw.alreadyGuessed')
      : !isPlayer
        ? t('draw.joinToGuess')
        : phase !== 'drawing'
          ? t('draw.guessesOpenLater')
          : t('draw.guessPlaceholder');

  return (
    <div className="absolute inset-0 flex flex-col gap-3 overflow-y-auto p-3 pb-12 @2xl:flex-row @2xl:overflow-hidden">
      <div className="flex min-w-0 shrink-0 flex-col gap-2 @2xl:min-h-0 @2xl:flex-1 @2xl:shrink">
        <div className="flex flex-col gap-1.5">
          <div className="flex min-h-7 items-center gap-3">
            <span className="w-16 shrink-0 text-xs font-medium text-faint">{phase === 'lobby' ? t('draw.lobby') : t('draw.round', { round, rounds })}</span>
            <div className="flex min-w-0 flex-1 justify-center">{header}</div>
            <span className="w-16 shrink-0 text-right font-mono text-sm text-muted tabular-nums">
              {ends !== null && (
                <>
                  <span className="sr-only">{t('draw.timeLeft')} </span>
                  {left}
                </>
              )}
            </span>
          </div>
          <div aria-hidden className="h-1 overflow-hidden rounded-full bg-raised">
            {ends !== null && (
              <div
                className={`h-full rounded-full transition-[width] duration-1000 ease-linear ${left <= 10 && phase === 'drawing' ? 'bg-danger' : 'bg-accent'}`}
                style={{ width: `${fraction * 100}%` }}
              />
            )}
          </div>
        </div>
        <div className="relative aspect-[4/3] w-full @2xl:aspect-auto @2xl:min-h-0 @2xl:flex-1" style={{ containerType: 'size' }}>
          <div
            className="absolute top-1/2 left-1/2 aspect-[4/3] -translate-1/2 overflow-hidden rounded-lg ring-1 ring-border"
            style={{ width: 'min(100cqw, 100cqh * 4 / 3)' }}
          >
            <DrawCanvas strokes={data.strokes} pen={pen} enabled={canDraw && !canvasFull} onOp={send} label={t('draw.canvas')} />
            {phase === 'drawing' && !isDrawer && drawer && (
              <span className="absolute top-2 left-2 flex items-center gap-1.5 rounded-full bg-sunken/75 px-2 py-0.5 text-xs text-text">
                <PencilIcon />
                {t('draw.drawing', { name: nameOf(drawer) })}
              </span>
            )}
            {phase === 'lobby' && (
              <div className={overlay}>
                <ActivityMark kind="draw" size={56} />
                <div>
                  <p className="text-base font-semibold text-text">{t('draw.lobbyTitle')}</p>
                  <p className="text-xs text-muted">{t('draw.wordsIn', { language: t(`activity.languages.${language}`) })}</p>
                </div>
                {players.length > 0 && (
                  <ul aria-label={t('draw.players')} className="flex max-w-md flex-wrap justify-center gap-1.5">
                    {players.map((id) => (
                      <PersonChip key={id} person={person(id)} fallback={someone} />
                    ))}
                  </ul>
                )}
                {players.length < 2 && <p className="text-xs text-faint">{t('draw.needPlayers')}</p>}
                {canControl && (
                  <div className="flex flex-wrap justify-center gap-2">
                    {seatButton(!isPlayer)}
                    {isPlayer && beginButton(t('draw.begin'))}
                  </div>
                )}
              </div>
            )}
            {phase === 'choosing' && (
              <div className={overlay}>
                {isDrawer ? (
                  <>
                    <p className="text-base font-semibold text-text">{t('draw.choose')}</p>
                    <div role="group" aria-label={t('draw.choose')} className="flex flex-wrap justify-center gap-2">
                      {(choices ?? []).map((choice, index) => (
                        <button
                          key={choice}
                          type="button"
                          className={`${secondaryButton} h-11 px-5 text-base`}
                          onClick={() => void act({ channelId, type: 'choose', index }, run)}
                        >
                          {choice}
                        </button>
                      ))}
                    </div>
                  </>
                ) : (
                  <>
                    {person(drawer) && <Avatar user={person(drawer)!.user} size="chat" />}
                    <p className="text-sm font-medium text-text">{t('draw.choosing', { name: nameOf(drawer) })}</p>
                  </>
                )}
              </div>
            )}
            {phase === 'reveal' && (
              <div className="absolute inset-0 flex items-center justify-center overflow-y-auto bg-sunken/40 p-4">
                <div className="flex min-w-48 flex-col items-center gap-3 rounded-xl border border-border bg-surface px-6 py-4 text-center shadow-pop">
                <div>
                  <p className="text-xs text-muted">{t('draw.theWord')}</p>
                  <p className="text-2xl font-semibold break-words text-text">{word}</p>
                </div>
                {gains.length > 0 ? (
                  <ul aria-label={t('draw.gains')} className="flex w-full max-w-60 flex-col gap-1">
                    {gains.map(({ id, gain }) => (
                      <li key={id} className="flex items-center gap-2 text-sm text-text">
                        {person(id) && <Avatar user={person(id)!.user} size="sm" />}
                        <span className="min-w-0 flex-1 truncate text-left">{nameOf(id)}</span>
                        {gain !== null && <span className="font-mono text-success tabular-nums">+{gain}</span>}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted">{t('draw.nobody')}</p>
                )}
                </div>
              </div>
            )}
            {phase === 'over' && (
              <div className={overlay}>
                <p className="text-lg font-semibold text-text">{t('draw.over')}</p>
                <ol aria-label={t('draw.ranking')} className="flex w-full max-w-72 flex-col gap-1">
                  {ranked.map((id) => {
                    const rank = rankOf(id);
                    const podium = rank <= 3;
                    const someonePerson = person(id);
                    return (
                      <li key={id} className={`flex items-center gap-2.5 rounded-lg px-2.5 text-left ${podium ? 'bg-raised py-2' : 'py-1'}`}>
                        <span
                          className={`flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                            rank === 1 ? 'bg-accent text-accent-fg' : podium ? 'bg-hover text-text' : 'text-faint'
                          }`}
                        >
                          {rank}
                        </span>
                        {someonePerson && <Avatar user={someonePerson.user} size={podium ? 'md' : 'sm'} />}
                        <span className={`min-w-0 flex-1 truncate ${rank === 1 ? 'text-base font-semibold text-text' : podium ? 'text-sm font-medium text-text' : 'text-sm text-muted'}`}>
                          {nameOf(id)}
                        </span>
                        <span className="font-mono text-sm text-muted tabular-nums">{t('draw.points', { count: scoreOf(id) })}</span>
                      </li>
                    );
                  })}
                </ol>
                {canControl && isPlayer && beginButton(t('draw.playAgain'))}
              </div>
            )}
          </div>
        </div>
        {canDraw && <DrawTools pen={pen} canUndo={data.strokes.length > 0} canClear={data.strokes.length > 0} full={canvasFull} onOp={send} />}
      </div>
      <div className="flex shrink-0 flex-col gap-2 @2xl:min-h-0 @2xl:w-64">
        {phase !== 'lobby' && (
          <ol aria-label={t('draw.scoreboard')} className="flex flex-col gap-px">
            {ranked.map((id) => {
              const entry = person(id);
              const correct = guessed.includes(id);
              return (
                <li
                  key={id}
                  className={`flex h-8 shrink-0 items-center gap-2 rounded-md px-2 text-sm ${correct ? 'bg-success/10' : ''} ${
                    id === me.id ? 'font-semibold text-text' : 'text-muted'
                  }`}
                >
                  <span className="w-4 shrink-0 text-xs text-faint tabular-nums">{rankOf(id)}</span>
                  {entry && <Avatar user={entry.user} size="sm" />}
                  <span className="min-w-0 flex-1 truncate">{nameOf(id)}</span>
                  {id === drawer && phase !== 'over' && (
                    <span role="img" aria-label={t('draw.isDrawing')} title={t('draw.isDrawing')} className="shrink-0 text-accent">
                      <PencilIcon />
                    </span>
                  )}
                  {correct && (
                    <span role="img" aria-label={t('draw.guessed')} title={t('draw.guessed')} className="shrink-0 text-success">
                      <CheckIcon size={14} />
                    </span>
                  )}
                  <span className="w-8 shrink-0 text-right font-mono text-xs tabular-nums">{scoreOf(id)}</span>
                </li>
              );
            })}
          </ol>
        )}
        {canControl && !isPlayer && phase !== 'lobby' && phase !== 'over' && <div className="flex justify-center">{seatButton(true)}</div>}
        <div className="flex h-44 min-h-0 flex-col overflow-hidden rounded-lg bg-sunken @2xl:h-auto @2xl:flex-1">
          <ol ref={log} role="log" aria-label={t('draw.chat')} className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2.5 py-2 text-sm">
            {data.chat.length === 0 && <li className="text-xs text-faint">{t('draw.chatEmpty')}</li>}
            {data.chat.map((line) =>
              'correct' in line ? (
                <li key={line.id} className="font-semibold text-success">
                  {t('draw.correct', { name: nameOf(line.userId) })}
                </li>
              ) : (
                <li key={line.id} className="break-words text-muted">
                  <span className="font-semibold text-text">{nameOf(line.userId)}</span> {line.text}
                </li>
              ),
            )}
          </ol>
          <form
            className="border-t border-border p-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              const text = guess.trim();
              if (!text || !canGuess) return;
              void act({ channelId, type: 'guess', text }, run).then((code) => {
                if (!code) setGuess('');
              });
            }}
          >
            <input
              aria-label={t('draw.guessLabel')}
              value={guess}
              maxLength={DRAW_GUESS_MAX_LENGTH}
              disabled={!canGuess}
              placeholder={guessPlaceholder}
              autoComplete="off"
              onChange={(e) => setGuess(e.target.value)}
              className={`${inputClass} h-8 text-sm`}
            />
          </form>
        </div>
      </div>
    </div>
  );
}
