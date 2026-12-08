import {
  isBirthdayOn,
  isTextChannelType,
  questionLanguages,
  suggestQuestionSchema,
  type Birthday,
  type DailyQuestionResponse,
  type DailyQuestionsResponse,
  type GreetResponse,
  type Newcomer,
  type NewcomersResponse,
  type QuestionLanguage,
  type Role,
  type ServerDetail,
  type ServerRituals,
  type ServerRitualsResponse,
} from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { api, queryClient } from '../api';
import { formatDateTime } from '../format';
import { issueMessage } from '../i18n';
import { displayName, useMembers } from '../servers';
import { unhideDm } from '../social';
import {
  Avatar,
  Dialog,
  DialogActions,
  FormError,
  SaveBar,
  secondaryButton,
  primaryButton,
  SelectField,
  Switch,
  TextareaField,
  ghostButton,
  dangerGhostButton,
  Field,
} from '../ui';
import { Gate, Section } from './settings';

export function CakeIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M10 3.2c.9.8 1.2 1.6.6 2.3-.3.4-1 .4-1.3 0-.6-.7-.2-1.5.7-2.3ZM10 6.5v2.5" />
      <path d="M4 12.5V10a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v2.5M3 17h14M4 12.5v4.5M16 12.5v4.5" />
      <path d="M4 12.5c1 1 2 1 3 0s2-1 3 0 2 1 3 0 2-1 3 0" />
    </svg>
  );
}

// In the viewer's own local date, like the birthday channel uses the server's.
function birthdayToday(birthday: Birthday | null, now = new Date()) {
  return !!birthday && isBirthdayOn(birthday, now.getDate(), now.getMonth() + 1, now.getFullYear());
}

const ritualsKey = (serverId: string) => ['rituals', serverId];
const questionsKey = (serverId: string) => ['dailyQuestions', serverId];
const newcomersKey = (serverId: string) => ['newcomers', serverId];

const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const toTime = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
const fromTime = (value: string) => {
  const [hours, minutes] = value.split(':').map(Number);
  return (hours ?? 0) * 60 + (minutes ?? 0);
};

export function SuggestQuestionDialog({ serverId, onClose }: { serverId: string; onClose: () => void }) {
  const { t } = useTranslation('rituals');
  const { t: tc } = useTranslation();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | undefined>();
  const send = useMutation({
    mutationFn: (body: { text: string }) => api<DailyQuestionResponse>(`/api/servers/${serverId}/questions`, { method: 'POST', body }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: questionsKey(serverId) }),
  });
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const parsed = suggestQuestionSchema.safeParse({ text });
    setError(parsed.success ? undefined : issueMessage(parsed.error.issues[0]?.message));
    if (parsed.success) send.mutate(parsed.data);
  }
  return (
    <Dialog title={t('suggest.title')} onClose={onClose}>
      {send.isSuccess ? (
        <>
          <p role="status" className="text-sm text-muted">
            {send.data.question.status === 'APPROVED' ? t('suggest.added') : t('suggest.sent')}
          </p>
          <DialogActions>
            <button type="button" className={secondaryButton} autoFocus onClick={onClose}>
              {tc('actions.close')}
            </button>
          </DialogActions>
        </>
      ) : (
        <form noValidate onSubmit={submit} className="flex flex-col gap-4">
          <TextareaField
            label={t('suggest.label')}
            hint={t('suggest.hint')}
            rows={3}
            maxLength={200}
            autoFocus
            value={text}
            error={error}
            onChange={(e) => setText(e.target.value)}
          />
          <FormError message={send.error?.message} />
          <DialogActions>
            <button type="button" className={ghostButton} onClick={onClose}>
              {tc('actions.cancel')}
            </button>
            <button type="submit" className={primaryButton} disabled={send.isPending}>
              {t('suggest.send')}
            </button>
          </DialogActions>
        </form>
      )}
    </Dialog>
  );
}

export function ServerRitualSettings() {
  return <Gate path="rituals">{(server) => <RitualSettings server={server} />}</Gate>;
}

function RitualSettings({ server }: { server: ServerDetail }) {
  const rituals = useQuery({
    queryKey: ritualsKey(server.id),
    queryFn: async () => (await api<ServerRitualsResponse>(`/api/servers/${server.id}/rituals`)).rituals,
  });
  if (rituals.isError) return <FormError message={rituals.error.message} />;
  if (!rituals.data) return <div aria-busy="true" />;
  return (
    <div className="flex flex-col gap-8">
      <RitualForm server={server} rituals={rituals.data} />
      <QuestionQueue serverId={server.id} />
    </div>
  );
}

function RitualForm({ server, rituals }: { server: ServerDetail; rituals: ServerRituals }) {
  const { t } = useTranslation('rituals');
  const zone = rituals.questionChannelId || rituals.birthdayChannelId ? rituals.timeZone : browserZone();
  const initial = {
    questionChannelId: rituals.questionChannelId ?? '',
    time: toTime(rituals.questionMinute),
    questionLanguage: rituals.questionLanguage,
    birthdayChannelId: rituals.birthdayChannelId ?? '',
  };
  const [values, setValues] = useState(initial);
  const [saved, setSaved] = useState(false);
  const dirty = (Object.keys(values) as (keyof typeof values)[]).some((key) => values[key] !== initial[key]);
  const textChannels = server.channels.filter((c) => isTextChannelType(c.type)).sort((a, b) => a.position - b.position);
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => api<ServerRitualsResponse>(`/api/servers/${server.id}/rituals`, { method: 'PATCH', body }),
    onSuccess: ({ rituals: updated }) => {
      queryClient.setQueryData(ritualsKey(server.id), updated);
      setSaved(true);
    },
  });
  function edit<K extends keyof typeof values>(key: K, value: (typeof values)[K]) {
    setSaved(false);
    setValues((current) => ({ ...current, [key]: value }));
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    save.reset();
    save.mutate({
      questionChannelId: values.questionChannelId || null,
      questionMinute: fromTime(values.time),
      questionLanguage: values.questionLanguage,
      birthdayChannelId: values.birthdayChannelId || null,
      // Times follow the zone of whoever last set them up, so "09:00" means their 09:00.
      timeZone: browserZone(),
    });
  }
  const channelOptions = (
    <>
      <option value="">{t('settings.off')}</option>
      {textChannels.map((channel) => (
        <option key={channel.id} value={channel.id}>
          #{channel.name}
        </option>
      ))}
    </>
  );
  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-8">
      <Section title={t('settings.questionTitle')} description={t('settings.questionHint')}>
        <div className="flex max-w-md flex-col gap-3">
          <SelectField label={t('settings.channel')} value={values.questionChannelId} onChange={(e) => edit('questionChannelId', e.target.value)}>
            {channelOptions}
          </SelectField>
          <div className="grid grid-cols-2 gap-3">
            <Field
              label={t('settings.time')}
              type="time"
              required
              disabled={!values.questionChannelId}
              value={values.time}
              onChange={(e) => e.target.value && edit('time', e.target.value)}
            />
            <SelectField
              label={t('settings.language')}
              disabled={!values.questionChannelId}
              value={values.questionLanguage}
              onChange={(e) => edit('questionLanguage', e.target.value as QuestionLanguage)}
            >
              {questionLanguages.map((language) => (
                <option key={language} value={language}>
                  {language === 'tr' ? 'Türkçe' : 'English'}
                </option>
              ))}
            </SelectField>
          </div>
          <p className="text-xs text-faint">{t('settings.timeZone', { zone: dirty ? browserZone() : zone })}</p>
        </div>
      </Section>
      <Section title={t('settings.birthdayTitle')} description={t('settings.birthdayHint')}>
        <div className="flex max-w-md flex-col gap-3">
          <SelectField label={t('settings.channel')} value={values.birthdayChannelId} onChange={(e) => edit('birthdayChannelId', e.target.value)}>
            {channelOptions}
          </SelectField>
        </div>
      </Section>
      <SaveBar dirty={dirty} saved={saved} pending={save.isPending} error={save.error?.message} onReset={() => setValues(initial)} />
    </form>
  );
}

function QuestionQueue({ serverId }: { serverId: string }) {
  const { t } = useTranslation('rituals');
  const [text, setText] = useState('');
  const [error, setError] = useState<string | undefined>();
  const questions = useQuery({
    queryKey: questionsKey(serverId),
    queryFn: async () => (await api<DailyQuestionsResponse>(`/api/servers/${serverId}/questions`)).questions,
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: questionsKey(serverId) });
  const add = useMutation({
    mutationFn: (body: { text: string }) => api<DailyQuestionResponse>(`/api/servers/${serverId}/questions`, { method: 'POST', body }),
    onSuccess: () => {
      setText('');
      return refresh();
    },
  });
  const approve = useMutation({
    mutationFn: (id: string) => api<DailyQuestionResponse>(`/api/servers/${serverId}/questions/${id}/approve`, { method: 'POST' }),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api<void>(`/api/servers/${serverId}/questions/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const parsed = suggestQuestionSchema.safeParse({ text });
    setError(parsed.success ? undefined : issueMessage(parsed.error.issues[0]?.message));
    if (parsed.success) add.mutate(parsed.data);
  }
  const busy = approve.isPending || remove.isPending;
  return (
    <Section title={t('settings.suggestionsTitle')} description={t('settings.suggestionsHint')} sub>
      <form noValidate onSubmit={submit} className="flex max-w-xl items-end gap-2">
        <div className="min-w-0 flex-1">
          <Field
            label={t('settings.add')}
            placeholder={t('settings.addPlaceholder')}
            maxLength={200}
            value={text}
            error={error}
            onChange={(e) => setText(e.target.value)}
          />
        </div>
        <button type="submit" className={secondaryButton} disabled={add.isPending || !text.trim()}>
          {t('settings.add')}
        </button>
      </form>
      <FormError message={add.error?.message ?? approve.error?.message ?? remove.error?.message ?? questions.error?.message} />
      {questions.data && questions.data.length === 0 && <p className="text-sm text-muted">{t('settings.suggestionsEmpty')}</p>}
      {questions.data && questions.data.length > 0 && (
        <ul className="flex flex-col divide-y divide-border border-y border-border">
          {questions.data.map((question) => (
            <li key={question.id} data-question-id={question.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
              <div className="min-w-0 flex-1 basis-60">
                <p className="text-sm break-words text-text">{question.text}</p>
                <p className="text-xs text-faint">
                  <span className={question.status === 'PENDING' ? 'text-warning' : 'text-muted'}>
                    {question.status === 'PENDING' ? t('settings.pending') : t('settings.approved')}
                  </span>
                  {question.author && ` · ${t('settings.suggestedBy', { name: question.author.displayName ?? question.author.username })}`}
                </p>
              </div>
              <div className="flex gap-1">
                {question.status === 'PENDING' && (
                  <button type="button" className={secondaryButton} disabled={busy} onClick={() => approve.mutate(question.id)}>
                    {t('settings.approve')}
                  </button>
                )}
                <button type="button" className={dangerGhostButton} disabled={busy} onClick={() => remove.mutate(question.id)}>
                  {t('settings.remove')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

// Whether the viewer holds a greeter role in the server; the API checks the same.
export const isGreeterIn = (roles: Role[], myRoleIds: string[]) => roles.some((role) => role.greeter && myRoleIds.includes(role.id));

export function NewcomersDialog({ serverId, onClose }: { serverId: string; onClose: () => void }) {
  const { t } = useTranslation('rituals');
  const { t: tc } = useTranslation();
  const navigate = useNavigate();
  const members = useMembers(serverId).data;
  const newcomers = useQuery({
    queryKey: newcomersKey(serverId),
    queryFn: () => api<NewcomersResponse>(`/api/servers/${serverId}/newcomers`),
  });
  const [sentTo, setSentTo] = useState<string | null>(null);
  const greet = useMutation({
    mutationFn: (userId: string) => api<GreetResponse>(`/api/servers/${serverId}/newcomers/${userId}/greet`, { method: 'POST' }),
    onSuccess: (result) => {
      queryClient.setQueryData<NewcomersResponse>(newcomersKey(serverId), (current) =>
        current && { ...current, newcomers: current.newcomers.map((n) => (n.user.id === result.newcomer.user.id ? result.newcomer : n)) },
      );
      if (result.dmChannelId) {
        unhideDm(result.dmChannelId);
        onClose();
        navigate(`/app/dm/${result.dmChannelId}`);
      } else {
        setSentTo(result.newcomer.user.id);
      }
    },
  });
  const nameFor = (newcomer: Newcomer) => {
    const member = members?.find((m) => m.user.id === newcomer.user.id);
    return member ? displayName(member) : (newcomer.user.displayName ?? newcomer.user.username);
  };
  const data = newcomers.data;
  return (
    <Dialog title={t('newcomers.title')} onClose={onClose} wide>
      <p className="text-sm text-muted">{t('newcomers.hint')}</p>
      <FormError message={newcomers.error?.message ?? greet.error?.message} />
      {data && !data.greetChannelId && data.newcomers.some((n) => !n.friend) && <p className="text-xs text-faint">{t('newcomers.noChannel')}</p>}
      {data && data.newcomers.length === 0 && <p className="py-4 text-sm text-muted">{t('newcomers.empty')}</p>}
      {data && data.newcomers.length > 0 && (
        <ul className="-mx-1 flex max-h-[60vh] flex-col overflow-y-auto">
          {data.newcomers.map((newcomer) => {
            const canGreet = newcomer.friend || !!data.greetChannelId;
            return (
              <li key={newcomer.user.id} data-newcomer={newcomer.user.username} className="flex items-center gap-3 rounded-md px-1 py-2 hover:bg-hover/40">
                <Avatar user={newcomer.user} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-text">{nameFor(newcomer)}</p>
                  <p className="truncate text-xs text-faint">
                    {sentTo === newcomer.user.id
                      ? t('newcomers.sent')
                      : newcomer.greetedBy
                        ? t('newcomers.greeted', { name: newcomer.greetedBy.displayName ?? newcomer.greetedBy.username })
                        : t('newcomers.joined', { time: formatDateTime(newcomer.joinedAt) })}
                  </p>
                </div>
                {canGreet && (
                  <button
                    type="button"
                    className={newcomer.greetedBy ? secondaryButton : primaryButton}
                    disabled={greet.isPending}
                    onClick={() => greet.mutate(newcomer.user.id)}
                  >
                    {newcomer.friend ? t('newcomers.greetFriend') : t('newcomers.greet')}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <DialogActions>
        <button type="button" className={secondaryButton} onClick={onClose}>
          {tc('actions.close')}
        </button>
      </DialogActions>
    </Dialog>
  );
}

const MONTHS = Array.from({ length: 12 }, (_, index) => index + 1);
const DAYS = Array.from({ length: 31 }, (_, index) => index + 1);

export interface BirthdayValue {
  // 0 = not picked.
  day: number;
  month: number;
  visible: boolean;
}

// Profile settings: day and month (never the year) and whether to show it.
export function BirthdayFields({ value, onChange }: { value: BirthdayValue; onChange: (next: BirthdayValue) => void }) {
  const { t, i18n } = useTranslation('rituals');
  const monthName = new Intl.DateTimeFormat(i18n.language, { month: 'long' });
  const complete = value.day > 0 && value.month > 0;
  return (
    <div className="flex max-w-md flex-col gap-3">
      <div className="grid grid-cols-2 gap-3">
        <SelectField label={t('birthday.day')} value={value.day} onChange={(e) => onChange({ ...value, day: Number(e.target.value) })}>
          <option value={0}>{t('birthday.none')}</option>
          {DAYS.map((day) => (
            <option key={day} value={day}>
              {day}
            </option>
          ))}
        </SelectField>
        <SelectField label={t('birthday.month')} value={value.month} onChange={(e) => onChange({ ...value, month: Number(e.target.value) })}>
          <option value={0}>{t('birthday.none')}</option>
          {MONTHS.map((month) => (
            <option key={month} value={month}>
              {monthName.format(new Date(2000, month - 1, 1))}
            </option>
          ))}
        </SelectField>
      </div>
      <Switch
        label={t('birthday.visible')}
        description={t('birthday.visibleHint')}
        checked={complete && value.visible}
        disabled={!complete}
        onChange={(e) => onChange({ ...value, visible: e.target.checked })}
      />
    </div>
  );
}

// The birthday line of a profile card; on the day itself it carries the cake.
export function ProfileBirthday({ birthday }: { birthday: Birthday | null }) {
  const { t, i18n } = useTranslation('rituals');
  if (!birthday) return null;
  if (birthdayToday(birthday)) {
    return (
      <p data-birthday-today className="flex items-center gap-1 font-medium text-accent">
        <CakeIcon size={14} />
        {t('birthday.today')}
      </p>
    );
  }
  const date = new Intl.DateTimeFormat(i18n.language, { day: 'numeric', month: 'long' }).format(new Date(2000, birthday.month - 1, birthday.day));
  return <p>{t('birthday.on', { date })}</p>;
}
