import { advanceDue, TELEPHONE_PLAYERS_MAX, TELEPHONE_PLAYERS_MIN, TELEPHONE_POINTS_MAX, TELEPHONE_SECONDS, TELEPHONE_TEXT_MAX, type DrawStroke, type TelephoneActivity, type TelephoneEntry } from '@sisoda/shared';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useCurrentUser } from '../../api';
import { useNow } from '../../format';
import { Avatar, ghostButton, inputClass, primaryButton, secondaryButton } from '../../ui';
import { act, usePeople, type Run } from '../activity';
import { DrawCanvas, DrawTools, usePen, type CanvasOp } from '../DrawCanvas';

function Picture({ strokes, label }: { strokes: DrawStroke[]; label: string }) {
  const pen = usePen('view');
  return (
    <div className="relative mx-auto aspect-[4/3] w-full max-w-md overflow-hidden rounded-lg ring-1 ring-border">
      <DrawCanvas strokes={strokes} pen={pen} enabled={false} onOp={() => undefined} label={label} />
    </div>
  );
}

function Entry({ entry, label }: { entry: TelephoneEntry; label: string }) {
  const { t } = useTranslation('voice');
  if (entry.strokes) return <Picture strokes={entry.strokes} label={label} />;
  return <p className="text-center text-lg font-semibold break-words text-text">{entry.text || <span className="text-faint">{t('telephone.blank')}</span>}</p>;
}

export function Telephone({
  serverId,
  activity,
  prompt,
  skew,
  canControl,
  run,
}: {
  serverId: string;
  activity: TelephoneActivity;
  prompt: TelephoneEntry | null;
  skew: number;
  canControl: boolean;
  run: Run;
}) {
  const { t } = useTranslation('voice');
  const me = useCurrentUser();
  const person = usePeople(serverId, activity.channelId);
  const { channelId, players, phase, step, phaseEndsAt, done, reveal, shown } = activity;
  const [text, setText] = useState('');
  const [strokes, setStrokes] = useState<DrawStroke[]>([]);
  const pen = usePen(`${step}:${phaseEndsAt}`);
  const now = useNow(phaseEndsAt !== null) + skew;
  const nameOf = (id: string | null) => person(id)?.name ?? t('activity.someone');
  const isPlayer = players.includes(me.id);
  const working = phase === 'write' || phase === 'draw' || phase === 'guess';
  const handedIn = done.includes(me.id);
  const left = phaseEndsAt ? Math.max(0, Math.ceil((Date.parse(phaseEndsAt) - now) / 1000)) : 0;
  const points = strokes.reduce((sum, s) => sum + s.points.length, 0);

  useEffect(() => {
    setText('');
    setStrokes([]);
  }, [step, phase]);

  // Anyone in the game may report the deadline; the API checks the time itself.
  const sent = useRef<{ key: string; at: number } | null>(null);
  useEffect(() => {
    if (!canControl || !working || left > 0 || !phaseEndsAt || !advanceDue(sent.current, phaseEndsAt, now)) return;
    sent.current = { key: phaseEndsAt, at: now };
    void act({ channelId, type: 'advance' }, run);
  }, [canControl, working, left, phaseEndsAt, now, channelId, run]);

  function onOp(op: CanvasOp) {
    setStrokes((current) => (op.op === 'stroke' ? [...current, op.stroke] : op.op === 'undo' ? current.slice(0, -1) : []));
  }

  function submitText(e: FormEvent) {
    e.preventDefault();
    void act({ channelId, type: 'telephone', move: { do: 'write', text: text.trim() } }, run);
  }

  const join = canControl && (phase === 'lobby' || phase === 'over') && (
    <button
      type="button"
      className={`${isPlayer ? ghostButton : secondaryButton} h-8 px-3`}
      disabled={!isPlayer && players.length >= TELEPHONE_PLAYERS_MAX}
      onClick={() => void act({ channelId, type: 'seat', take: !isPlayer }, run)}
    >
      {isPlayer ? t('telephone.leave') : t('telephone.join')}
    </button>
  );

  return (
    <div className="absolute inset-0 flex flex-col gap-3 overflow-y-auto p-3 pb-12">
      <div className="flex flex-wrap items-center gap-2">
        <ul aria-label={t('telephone.players')} className="flex flex-wrap gap-1.5">
          {players.map((id) => (
            <li key={id} className="flex items-center gap-1.5 rounded-full bg-raised py-0.5 pr-2.5 pl-0.5 text-sm">
              {person(id) && <Avatar user={person(id)!.user} size="sm" />}
              <span className="max-w-28 truncate">{nameOf(id)}</span>
              {working && done.includes(id) && <span className="text-xs text-success">{t('telephone.ready')}</span>}
            </li>
          ))}
        </ul>
        {join}
      </div>

      {working && (
        <div className="flex items-center gap-3 text-sm">
          <span className="font-semibold text-text">{t(`telephone.steps.${phase}`)}</span>
          <span className="text-muted">{t('telephone.stepOf', { step: step + 1, steps: players.length })}</span>
          <span className="ml-auto font-mono text-text tabular-nums" aria-label={t('telephone.secondsLeft', { count: left })}>
            {left}
          </span>
          <span className="h-1 w-24 overflow-hidden rounded-full bg-raised" aria-hidden>
            <span className="block h-full bg-muted" style={{ width: `${(left / TELEPHONE_SECONDS[phase]) * 100}%` }} />
          </span>
        </div>
      )}

      {(phase === 'lobby' || phase === 'over') && (
        <div className="m-auto flex max-w-sm flex-col items-center gap-2 text-center">
          <p className="text-sm text-muted">{phase === 'over' ? t('telephone.over') : t('telephone.about')}</p>
          {players.length < TELEPHONE_PLAYERS_MIN && <p className="text-xs text-faint">{t('telephone.needPlayers', { count: TELEPHONE_PLAYERS_MIN })}</p>}
          {canControl && isPlayer && (
            <button type="button" className={primaryButton} disabled={players.length < TELEPHONE_PLAYERS_MIN} onClick={() => void act({ channelId, type: 'begin' }, run)}>
              {phase === 'over' ? t('telephone.again') : t('telephone.begin')}
            </button>
          )}
        </div>
      )}

      {working && !isPlayer && <p className="m-auto text-sm text-muted">{t('telephone.watching')}</p>}

      {working && isPlayer && handedIn && (
        <p role="status" className="m-auto text-sm text-muted">
          {t('telephone.waiting', { done: done.length, total: players.length })}
        </p>
      )}

      {working && isPlayer && !handedIn && phase !== 'draw' && (
        <form onSubmit={submitText} className="mx-auto flex w-full max-w-md flex-col gap-2">
          {phase === 'guess' && prompt?.strokes && <Picture strokes={prompt.strokes} label={t('telephone.theirDrawing')} />}
          <label className="flex flex-col gap-1 text-sm text-muted">
            {phase === 'write' ? t('telephone.writeLabel') : t('telephone.guessLabel')}
            <input
              value={text}
              maxLength={TELEPHONE_TEXT_MAX}
              autoFocus
              onChange={(e) => setText(e.target.value)}
              placeholder={phase === 'write' ? t('telephone.writePlaceholder') : ''}
              className={inputClass}
            />
          </label>
          <button type="submit" className={`${primaryButton} self-end`} disabled={!text.trim() || !canControl}>
            {t('telephone.handIn')}
          </button>
        </form>
      )}

      {working && isPlayer && !handedIn && phase === 'draw' && (
        <div className="flex min-h-0 flex-1 flex-col gap-2">
          <p className="text-center text-sm">
            <span className="text-muted">{t('telephone.drawThis')} </span>
            <span className="font-semibold break-words text-text">{prompt?.text || t('telephone.blank')}</span>
          </p>
          <div className="relative min-h-40 flex-1" style={{ containerType: 'size' }}>
            <div
              className="absolute top-1/2 left-1/2 aspect-[4/3] -translate-1/2 overflow-hidden rounded-lg ring-1 ring-border"
              style={{ width: 'min(100cqw, 100cqh * 4 / 3)' }}
            >
              <DrawCanvas strokes={strokes} pen={pen} enabled={canControl && points < TELEPHONE_POINTS_MAX} onOp={onOp} label={t('draw.canvas')} />
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <DrawTools pen={pen} canUndo={strokes.length > 0} canClear={strokes.length > 0} full={points >= TELEPHONE_POINTS_MAX} onOp={onOp} />
            <button
              type="button"
              className={primaryButton}
              disabled={!canControl}
              onClick={() => void act({ channelId, type: 'telephone', move: { do: 'draw', strokes } }, run)}
            >
              {t('telephone.handIn')}
            </button>
          </div>
        </div>
      )}

      {phase === 'reveal' && reveal && shown && (
        <div className="mx-auto flex w-full max-w-md flex-col items-center gap-3">
          <p className="text-xs text-muted">
            {t('telephone.chainOf', { name: nameOf(players[reveal.chain] ?? null), entry: reveal.entry + 1, entries: players.length })}
          </p>
          <p className="text-sm font-semibold text-text">
            {t(shown.strokes ? 'telephone.drew' : reveal.entry === 0 ? 'telephone.wrote' : 'telephone.guessed', { name: nameOf(shown.by) })}
          </p>
          <Entry entry={shown} label={t('telephone.drawingBy', { name: nameOf(shown.by) })} />
          {canControl && isPlayer && (
            <button type="button" className={primaryButton} onClick={() => void act({ channelId, type: 'telephone', move: { do: 'next' } }, run)}>
              {t('telephone.next')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
