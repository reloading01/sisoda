import {
  createPollSchema,
  hasPermission,
  Permission,
  type Channel,
  type Message,
  type MessageResponse,
  type MessagesResponse,
  type PollView,
  type ServerEventView,
} from '@sisoda/shared';
import { useMutation, type InfiniteData } from '@tanstack/react-query';
import { useId, useState, useSyncExternalStore, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { api, ApiError, queryClient } from '../api';
import { messagesKey, patchMessage, upsertMessage } from '../chat';
import { formatFullDateTime, formatRemaining, formatSlot, toLocalInput, useNow } from '../format';
import { useServer } from '../servers';
import { socket } from '../socket';
import { noteOwnMessage } from '../unread';
import { CheckboxField, Dialog, DialogActions, Field, FormError, ghostButton, inputClass, issuesToFields, primaryButton, secondaryButton, SelectField, type FieldErrors } from '../ui';
import { CloseIcon } from '../icons';
import { eventsPath } from './events';
import { useChat } from './messageContent';

const MIN_OPTIONS = 2;
const MAX_OPTIONS = 10;
const durations = [
  { hours: 1, key: '1h' },
  { hours: 4, key: '4h' },
  { hours: 24, key: '1d' },
  { hours: 72, key: '3d' },
  { hours: 168, key: '1w' },
  { hours: null, key: 'none' },
] as const;

function cachedPoll(channelId: string, messageId: string) {
  const pages = queryClient.getQueryData<InfiniteData<MessagesResponse>>(messagesKey(channelId));
  return pages?.pages.flatMap((page) => page.messages).find((m) => m.id === messageId)?.poll;
}

// Other members get counts with empty myVotes; the voter's own user room gets the real choice.
socket.on('poll:updated', ({ channelId, messageId, poll }) => {
  const current = cachedPoll(channelId, messageId);
  const myVotes = poll.myVotes.length > 0 ? poll.myVotes : (current?.myVotes ?? []);
  patchMessage(channelId, messageId, { poll: { ...poll, myVotes } });
});

export function PollIcon() {
  return (
    <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4 20V10" />
      <path d="M10 20V4" />
      <path d="M16 20v-7" />
      <path d="M22 20H2" />
    </svg>
  );
}

const sameChoice = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));

export function PollCard({ message }: { message: Message }) {
  return message.poll && <Poll channelId={message.channelId} messageId={message.id} poll={message.poll} />;
}

function Poll({ channelId, messageId, poll }: { channelId: string; messageId: string; poll: PollView }) {
  const { t } = useTranslation('community');
  const groupName = useId();
  const questionId = useId();
  const expiresAt = poll.expiresAt ? Date.parse(poll.expiresAt) : null;
  const now = useNow(expiresAt !== null && expiresAt > Date.now());
  const [selected, setSelected] = useState<string[] | null>(null);
  // "Show results" before voting; as on Discord, results stay hidden until you vote or the poll ends.
  const [peeking, setPeeking] = useState(false);
  const vote = useMutation({
    mutationFn: (optionIds: string[]) => api<unknown>(`/api/polls/${poll.id}/votes`, { method: 'POST', body: { optionIds } }),
    onSuccess: (_result, optionIds) => {
      const current = cachedPoll(channelId, messageId);
      if (current) patchMessage(channelId, messageId, { poll: { ...current, myVotes: optionIds } });
      setSelected(null);
      setPeeking(false);
    },
  });

  const closed = expiresAt !== null && expiresAt <= now;
  const choice = selected ?? poll.myVotes;
  const voted = poll.myVotes.length > 0;
  const results = voted || closed || peeking;
  const voting = !closed && !peeking;
  const topVotes = Math.max(...poll.options.map((o) => o.votes));
  const leads = (option: PollView['options'][number]) => option.votes > 0 && option.votes === topVotes;
  const scheduling = poll.options.some((o) => o.startsAt !== null);
  const isPast = (option: PollView['options'][number]) => option.startsAt !== null && Date.parse(option.startsAt) <= now;
  const { serverId } = useChat();
  const server = useServer(serverId ?? '', scheduling && !!serverId).data;
  const canSchedule =
    scheduling && !poll.eventId && !!server && hasPermission(server.permissions, Permission.MANAGE_EVENTS) && poll.options.some((o) => !isPast(o));
  const [scheduleOpen, setScheduleOpen] = useState(false);

  function toggle(optionId: string, checked: boolean) {
    if (!poll.multiple) return setSelected([optionId]);
    setSelected(checked ? [...choice, optionId] : choice.filter((id) => id !== optionId));
  }

  let status: string;
  if (closed) status = t('polls.closed');
  else if (expiresAt === null) status = t('polls.noEnd');
  else status = t('polls.timeLeft', { time: formatRemaining(expiresAt - now) });

  return (
    <section
      aria-label={t('polls.label', { question: poll.question })}
      className="mt-1 flex w-full max-w-md flex-col gap-2 rounded-md border border-border bg-surface p-3"
    >
      <div className="flex flex-col">
        <h3 id={questionId} className="font-semibold break-words">
          {poll.question}
        </h3>
        <p className="text-xs text-faint">
          {scheduling ? t('polls.timesHint') : poll.multiple ? t('polls.multipleHint') : t('polls.singleHint')}
        </p>
      </div>
      <fieldset aria-labelledby={questionId} className="flex flex-col gap-1.5" disabled={!voting || vote.isPending}>
        {poll.options.map((option) => {
          const share = poll.totalVoters > 0 ? option.votes / poll.totalVoters : 0;
          const mine = poll.myVotes.includes(option.id);
          // A scheduling poll marks its leading times as soon as results show; a text poll once it ended.
          const winner = (scheduling ? results : closed) && leads(option);
          const past = isPast(option);
          return (
            <label
              key={option.id}
              className={`relative flex min-h-9 items-center gap-2 overflow-hidden rounded-md border px-2 py-1.5 ${
                winner || mine ? 'border-accent' : 'border-border'
              } ${voting ? 'cursor-pointer hover:border-muted' : ''} ${past ? 'opacity-50' : ''}`}
            >
              {results && (
                <span
                  aria-hidden
                  className={`absolute inset-y-0 left-0 ${winner ? 'bg-accent-soft' : 'bg-hover'}`}
                  style={{ width: `${Math.round(share * 100)}%` }}
                />
              )}
              {voting && (
                <input
                  type={poll.multiple ? 'checkbox' : 'radio'}
                  name={groupName}
                  checked={choice.includes(option.id)}
                  disabled={past}
                  onChange={(e) => toggle(option.id, e.target.checked)}
                  className="relative size-4 shrink-0 accent-accent"
                />
              )}
              <span className="relative min-w-0 flex-1 break-words">
                {option.startsAt ? (
                  <time dateTime={option.startsAt} title={formatFullDateTime(option.startsAt)}>
                    {formatSlot(option.startsAt)}
                  </time>
                ) : (
                  option.text
                )}
                {scheduling && winner && <span className="ml-1.5 text-xs font-medium text-accent"> {t('polls.leading')}</span>}
                {past && <span className="ml-1.5 text-xs text-muted"> {t('polls.slotPassed')}</span>}
                {mine && <span className="ml-1.5 text-xs text-muted"> {t('polls.yourVote')}</span>}
              </span>
              {results && (
                <span className="relative shrink-0 text-sm text-muted tabular-nums">
                  {t('polls.optionVotes', { count: option.votes, percent: Math.round(share * 100) })}
                </span>
              )}
            </label>
          );
        })}
      </fieldset>
      <FormError message={vote.error?.message} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
        <span className="text-muted">
          {t('polls.voters', { count: poll.totalVoters })}
          {' · '}
          {expiresAt === null ? status : <time dateTime={poll.expiresAt!} title={formatFullDateTime(poll.expiresAt!)}>{status}</time>}
        </span>
        {voting && voted && (
          <button type="button" className={`${ghostButton} ml-auto`} disabled={vote.isPending} onClick={() => vote.mutate([])}>
            {t('polls.removeVote')}
          </button>
        )}
        {!closed && !voted && (
          <button type="button" className={`${ghostButton} ml-auto`} onClick={() => setPeeking(!peeking)}>
            {peeking ? t('polls.backToVote') : t('polls.showResults')}
          </button>
        )}
        {voting && (
          <button
            type="button"
            className={secondaryButton}
            disabled={vote.isPending || sameChoice(choice, poll.myVotes) || (!voted && choice.length === 0)}
            onClick={() => vote.mutate(choice)}
          >
            {voted ? t('polls.changeVote') : t('polls.vote')}
          </button>
        )}
      </div>
      {poll.eventId && serverId && (
        <Link to={eventsPath(serverId)} className="self-start text-sm font-medium text-accent hover:underline">
          {t('polls.eventCreated')}
        </Link>
      )}
      {canSchedule && (
        <button type="button" className={`${secondaryButton} self-start`} onClick={() => setScheduleOpen(true)}>
          {t('polls.createEvent')}
        </button>
      )}
      {scheduleOpen && canSchedule && (
        <ScheduleDialog
          poll={poll}
          choices={poll.options.filter((o) => !isPast(o))}
          onScheduled={(eventId) => {
            const current = cachedPoll(channelId, messageId);
            if (current) patchMessage(channelId, messageId, { poll: { ...current, eventId } });
            setScheduleOpen(false);
          }}
          onClose={() => setScheduleOpen(false)}
        />
      )}
    </section>
  );
}

// Picks which of the poll's upcoming times becomes the event; the most voted one is preselected.
function ScheduleDialog({
  poll,
  choices,
  onScheduled,
  onClose,
}: {
  poll: PollView;
  choices: PollView['options'];
  onScheduled: (eventId: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation(['community', 'common']);
  const groupName = useId();
  const [optionId, setOptionId] = useState(() => choices.reduce((best, o) => (o.votes > best.votes ? o : best), choices[0]!).id);
  const schedule = useMutation({
    mutationFn: () => api<{ event: ServerEventView }>(`/api/polls/${poll.id}/event`, { method: 'POST', body: { optionId } }),
    onSuccess: ({ event }) => onScheduled(event.id),
  });

  return (
    <Dialog onClose={onClose} title={t('polls.createEvent')}>
      <p className="text-sm text-muted">{t('polls.createEventMessage', { question: poll.question })}</p>
      <div role="radiogroup" aria-label={t('polls.times')} className="flex flex-col gap-1.5">
        {choices.map((option) => (
          <label
            key={option.id}
            className="flex min-h-9 cursor-pointer items-center gap-2 rounded-md border border-border px-2 py-1.5 hover:border-muted has-checked:border-accent"
          >
            <input
              type="radio"
              name={groupName}
              checked={optionId === option.id}
              onChange={() => setOptionId(option.id)}
              className="size-4 shrink-0 accent-accent"
            />
            <span className="min-w-0 flex-1">{formatSlot(option.startsAt!)}</span>
            <span className="shrink-0 text-sm text-muted tabular-nums">{t('polls.slotVotes', { count: option.votes })}</span>
          </label>
        ))}
      </div>
      <FormError message={schedule.error?.message} />
      <DialogActions>
        <button type="button" className={secondaryButton} onClick={onClose}>
          {t('common:actions.cancel')}
        </button>
        <button type="button" className={primaryButton} disabled={schedule.isPending} onClick={() => schedule.mutate()}>
          {t('polls.createEvent')}
        </button>
      </DialogActions>
    </Dialog>
  );
}

let pollChannelId: string | null = null;
const pollListeners = new Set<() => void>();

function setPollChannel(channelId: string | null) {
  pollChannelId = channelId;
  for (const listener of pollListeners) listener();
}

export function openCreatePoll(channel: Pick<Channel, 'id'>) {
  setPollChannel(channel.id);
}

export function CreatePollDialogHost() {
  const channelId = useSyncExternalStore(
    (listener) => {
      pollListeners.add(listener);
      return () => pollListeners.delete(listener);
    },
    () => pollChannelId,
  );
  if (!channelId) return null;
  return <CreatePollDialog key={channelId} channelId={channelId} onClose={() => setPollChannel(null)} />;
}

interface OptionDraft {
  key: string;
  text: string;
}

const newOption = (): OptionDraft => ({ key: crypto.randomUUID(), text: '' });

interface SlotDraft {
  key: string;
  date: string;
  time: string;
}

// Starts a day after the previous time (or tomorrow), at 20:00 local time.
function newSlot(after?: SlotDraft): SlotDraft {
  const start = after ? new Date(`${after.date}T${after.time}`) : new Date();
  if (Number.isNaN(start.getTime())) start.setTime(Date.now());
  start.setDate(start.getDate() + 1);
  if (!after) start.setHours(20, 0, 0, 0);
  const [date = '', time = ''] = toLocalInput(start).split('T');
  return { key: crypto.randomUUID(), date, time };
}

const pollModes = ['options', 'times'] as const;
type PollMode = (typeof pollModes)[number];

function CreatePollDialog({ channelId, onClose }: { channelId: string; onClose: () => void }) {
  const { t } = useTranslation('community');
  const [mode, setMode] = useState<PollMode>('options');
  const [options, setOptions] = useState<OptionDraft[]>(() => [newOption(), newOption()]);
  const [slots, setSlots] = useState<SlotDraft[]>(() => {
    const first = newSlot();
    return [first, newSlot(first)];
  });
  const [slotErrors, setSlotErrors] = useState<Record<number, string>>({});
  const modeName = useId();
  const [errors, setErrors] = useState<FieldErrors>({});
  const [optionErrors, setOptionErrors] = useState<Record<number, string>>({});
  const create = useMutation({
    mutationFn: (body: unknown) => api<MessageResponse>(`/api/channels/${channelId}/polls`, { method: 'POST', body }),
    onSuccess: ({ message }) => {
      upsertMessage(message);
      noteOwnMessage(message.channelId, message.id);
      onClose();
    },
  });
  const serverFields = create.error instanceof ApiError ? (create.error.fields ?? {}) : {};
  const serverFieldError = Object.keys(serverFields).length > 0;

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    create.reset();
    const form = new FormData(e.currentTarget);
    const duration = String(form.get('duration'));
    const durationHours = duration === '' ? null : Number(duration);
    if (mode === 'times') {
      const perSlot: Record<number, string> = {};
      const times = slots.map((slot, i) => {
        const date = new Date(`${slot.date}T${slot.time}`);
        if (!slot.date || !slot.time || Number.isNaN(date.getTime())) perSlot[i] = t('polls.slotInvalid');
        else if (date.getTime() <= Date.now()) perSlot[i] = t('polls.slotPast');
        return Number.isNaN(date.getTime()) ? '' : date.toISOString();
      });
      const question = String(form.get('question')).trim() || t('polls.timesQuestion');
      const parsed = createPollSchema.safeParse({ question, slots: times, multiple: true, durationHours });
      setSlotErrors(perSlot);
      setErrors(parsed.success ? {} : issuesToFields(parsed.error.issues.filter((issue) => issue.path.length === 1)));
      if (parsed.success && Object.keys(perSlot).length === 0) create.mutate(parsed.data);
      return;
    }
    const parsed = createPollSchema.safeParse({
      question: form.get('question'),
      options: options.map((o) => o.text),
      multiple: form.get('multiple') === 'on',
      durationHours,
    });
    if (parsed.success) {
      setErrors({});
      setOptionErrors({});
      create.mutate(parsed.data);
      return;
    }
    const perOption: Record<number, string> = {};
    for (const issue of parsed.error.issues) {
      const index = issue.path[1];
      if (issue.path[0] === 'options' && typeof index === 'number') perOption[index] ??= t('polls.optionEmpty');
    }
    setOptionErrors(perOption);
    setErrors(issuesToFields(parsed.error.issues.filter((issue) => issue.path.length === 1)));
  }

  return (
    <Dialog onClose={onClose} title={t('polls.create')}>
      <form noValidate onSubmit={submit} className="flex flex-col gap-3">
        <div role="radiogroup" aria-label={t('polls.kind')} className="flex self-start rounded-md bg-sunken p-0.5">
          {pollModes.map((option) => (
            <label
              key={option}
              className="flex h-8 cursor-pointer items-center rounded-sm px-2.5 text-sm whitespace-nowrap text-muted hover:text-text has-checked:bg-raised has-checked:text-text has-focus-visible:outline-2 has-focus-visible:outline-focus"
            >
              <input type="radio" name={modeName} checked={mode === option} onChange={() => setMode(option)} className="sr-only" />
              {t(`polls.modes.${option}`)}
            </label>
          ))}
        </div>
        <Field
          label={t('polls.question')}
          name="question"
          autoComplete="off"
          autoFocus
          maxLength={300}
          placeholder={mode === 'times' ? t('polls.timesQuestion') : undefined}
          error={errors.question ?? serverFields.question}
        />
        {mode === 'times' && (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1.5 text-sm font-medium text-muted">{t('polls.times')}</legend>
            {slots.map((slot, i) => (
              <div key={slot.key} className="flex flex-col gap-1">
                <div className="flex items-center gap-1">
                  <input
                    type="date"
                    aria-label={t('polls.slotDate', { number: i + 1 })}
                    aria-invalid={slotErrors[i] ? true : undefined}
                    value={slot.date}
                    className={`${inputClass} min-w-0 flex-[3] pointer-coarse:h-10`}
                    onChange={(e) => {
                      const date = e.target.value;
                      setSlots((current) => current.map((s) => (s.key === slot.key ? { ...s, date } : s)));
                    }}
                  />
                  <input
                    type="time"
                    aria-label={t('polls.slotTime', { number: i + 1 })}
                    aria-invalid={slotErrors[i] ? true : undefined}
                    value={slot.time}
                    className={`${inputClass} min-w-0 flex-[2] pointer-coarse:h-10`}
                    onChange={(e) => {
                      const time = e.target.value;
                      setSlots((current) => current.map((s) => (s.key === slot.key ? { ...s, time } : s)));
                    }}
                  />
                  {slots.length > MIN_OPTIONS && (
                    <button
                      type="button"
                      aria-label={t('polls.removeSlot', { number: i + 1 })}
                      title={t('polls.removeSlot', { number: i + 1 })}
                      className="flex size-9 shrink-0 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-danger"
                      onClick={() => {
                        setSlots((current) => current.filter((s) => s.key !== slot.key));
                        setSlotErrors({});
                      }}
                    >
                      <CloseIcon />
                    </button>
                  )}
                </div>
                {slotErrors[i] && <p className="text-sm text-danger">{slotErrors[i]}</p>}
              </div>
            ))}
            <FormError message={errors.slots ?? serverFields.slots} />
            {slots.length < MAX_OPTIONS && (
              <button
                type="button"
                className={`${secondaryButton} self-start`}
                onClick={() => setSlots((current) => [...current, newSlot(current.at(-1))])}
              >
                {t('polls.addSlot')}
              </button>
            )}
          </fieldset>
        )}
        <fieldset className={`flex flex-col gap-2 ${mode === 'times' ? 'hidden' : ''}`}>
          <legend className="mb-1.5 text-sm font-medium text-muted">{t('polls.options')}</legend>
          {options.map((option, i) => (
            <div key={option.key} className="flex items-start gap-1">
              <div className="min-w-0 flex-1">
                <Field
                  label={t('polls.option', { number: i + 1 })}
                  className="pointer-coarse:h-10"
                  value={option.text}
                  maxLength={100}
                  autoComplete="off"
                  error={optionErrors[i]}
                  onChange={(e) => {
                    const text = e.target.value;
                    setOptions((current) => current.map((o) => (o.key === option.key ? { ...o, text } : o)));
                  }}
                />
              </div>
              {options.length > MIN_OPTIONS && (
                <button
                  type="button"
                  aria-label={t('polls.removeOption', { number: i + 1 })}
                  title={t('polls.removeOption', { number: i + 1 })}
                  className="mt-6 flex size-9 shrink-0 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-danger"
                  onClick={() => {
                    setOptions((current) => current.filter((o) => o.key !== option.key));
                    setOptionErrors({});
                  }}
                >
                  <CloseIcon />
                </button>
              )}
            </div>
          ))}
          <FormError message={errors.options ?? serverFields.options} />
          {options.length < MAX_OPTIONS && (
            <button
              type="button"
              className={`${secondaryButton} self-start`}
              onClick={() => setOptions((current) => [...current, newOption()])}
            >
              {t('polls.addOption')}
            </button>
          )}
        </fieldset>
        <div className={mode === 'times' ? 'hidden' : ''}>
          <CheckboxField label={t('polls.multiple')} name="multiple" />
        </div>
        <SelectField label={t('polls.duration')} name="duration" defaultValue="24">
          {durations.map((d) => (
            <option key={d.key} value={d.hours ?? ''}>
              {t(`polls.durations.${d.key}`)}
            </option>
          ))}
        </SelectField>
        <FormError message={serverFieldError ? null : create.error?.message} />
        <DialogActions>
          <button type="submit" className={primaryButton} disabled={create.isPending}>
            {t('polls.send')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
