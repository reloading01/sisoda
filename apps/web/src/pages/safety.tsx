import {
  hasPermission,
  Permission,
  PRUNE_DAY_OPTIONS,
  SAFETY_PAUSE_HOURS,
  VERIFICATION_ACCOUNT_AGE_MINUTES,
  VERIFICATION_MEMBER_AGE_MINUTES,
  verificationLevels,
  type BanAppeal,
  type BanAppealsResponse,
  type Channel,
  type MediaFilter,
  type MyBansResponse,
  type PruneResponse,
  type ServerDetail,
  type ServerResponse,
  type VerificationGate,
} from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { api, meKey, queryClient, useCurrentUser } from '../api';
import { formatDateTime, formatRemaining, useNow } from '../format';
import { serverKeys, upsertServer } from '../servers';
import { Avatar, ConfirmDialog, Dialog, DialogActions, FormError, optionCard, primaryButton, secondaryButton, ServerIcon, Switch, TextareaField } from '../ui';
import { LockIcon } from '../icons';
import { Gate, Section } from './settings';

const safetyKey = (serverId: string) => ['appeals', serverId] as const;
const myBansKey = ['myBans'] as const;

export function useServerPatch(serverId: string) {
  return useMutation({
    mutationFn: (body: Record<string, unknown>) => api<ServerResponse>(`/api/servers/${serverId}`, { method: 'PATCH', body }),
    onSuccess: ({ server }) => {
      upsertServer(server);
      return queryClient.invalidateQueries({ queryKey: serverKeys.detail(serverId) });
    },
  });
}

function usePauseAction(serverId: string) {
  return useMutation({
    mutationFn: (body: { invitesPausedHours?: number; dmsPausedHours?: number }) =>
      api<void>(`/api/servers/${serverId}/safety`, { method: 'PUT', body }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: serverKeys.detail(serverId) }),
  });
}

function PauseRow({
  label,
  hint,
  until,
  pending,
  onPause,
  onResume,
}: {
  label: string;
  hint: string;
  until: string | null;
  pending: boolean;
  onPause: (hours: number) => void;
  onResume: () => void;
}) {
  const { t } = useTranslation('serverAdmin');
  const [hours, setHours] = useState<number>(SAFETY_PAUSE_HOURS[0]);
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border bg-surface px-4 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-medium">{label}</p>
          <p className="text-xs text-faint">{until ? t('safety.pausedUntil', { date: formatDateTime(until) }) : hint}</p>
        </div>
        {until ? (
          <button type="button" className={secondaryButton} disabled={pending} onClick={onResume}>
            {t('safety.resume')}
          </button>
        ) : (
          <div className="flex items-center gap-2">
            <select
              aria-label={t('safety.duration')}
              className="h-9 rounded-md border border-field-border bg-field px-2 text-sm"
              value={hours}
              onChange={(e) => setHours(Number(e.target.value))}
            >
              {SAFETY_PAUSE_HOURS.map((h) => (
                <option key={h} value={h}>
                  {t('safety.hours', { count: h })}
                </option>
              ))}
            </select>
            <button type="button" className={secondaryButton} disabled={pending} onClick={() => onPause(hours)}>
              {t('safety.pause')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function ServerSafetySettings() {
  return <Gate path="safety">{(server) => <SafetySettings server={server} />}</Gate>;
}

function SafetySettings({ server }: { server: ServerDetail }) {
  const { t } = useTranslation('serverAdmin');
  const patch = useServerPatch(server.id);
  const pause = usePauseAction(server.id);
  const radio = (name: string, checked: boolean, onChange: () => void, title: string, hint: string) => (
    <label key={title} className={`${optionCard} items-start`}>
      <input type="radio" name={name} className="mt-0.5 accent-accent" checked={checked} disabled={patch.isPending} onChange={onChange} />
      <span className="flex flex-col gap-0.5">
        <span className="font-medium text-text">{title}</span>
        <span className="text-xs text-faint">{hint}</span>
      </span>
    </label>
  );
  return (
    <div className="flex flex-col gap-8">
      <Section title={t('safety.title')} description={t('safety.intro')}>
        {server.raidDetectedAt && <RaidAlert server={server} inline />}
        <PauseRow
          label={t('safety.pauseInvites')}
          hint={t('safety.pauseInvitesHint')}
          until={server.invitesPausedUntil}
          pending={pause.isPending}
          onPause={(hours) => pause.mutate({ invitesPausedHours: hours })}
          onResume={() => pause.mutate({ invitesPausedHours: 0 })}
        />
        <PauseRow
          label={t('safety.pauseDms')}
          hint={t('safety.pauseDmsHint')}
          until={server.dmsPausedUntil}
          pending={pause.isPending}
          onPause={(hours) => pause.mutate({ dmsPausedHours: hours })}
          onResume={() => pause.mutate({ dmsPausedHours: 0 })}
        />
        <FormError message={pause.error?.message} />
      </Section>
      <Section title={t('verification.title')} description={t('verification.intro')}>
        <fieldset className="flex flex-col gap-2">
          <legend className="sr-only">{t('verification.title')}</legend>
          {verificationLevels.map((level) =>
            radio(
              'verification',
              server.verificationLevel === level,
              () => patch.mutate({ verificationLevel: level }),
              t(`verification.levels.${level}.title`),
              t(`verification.levels.${level}.hint`, { account: VERIFICATION_ACCOUNT_AGE_MINUTES, member: VERIFICATION_MEMBER_AGE_MINUTES }),
            ),
          )}
        </fieldset>
        <p className="text-xs text-faint">{t('verification.phone')}</p>
      </Section>
      <Section title={t('media.title')} description={t('media.intro')}>
        <fieldset className="flex flex-col gap-2">
          <legend className="sr-only">{t('media.title')}</legend>
          {(['OFF', 'NO_ROLES', 'ALL'] as MediaFilter[]).map((filter) =>
            radio(
              'media',
              server.mediaFilter === filter,
              () => patch.mutate({ mediaFilter: filter }),
              t(`media.filters.${filter}.title`),
              t(`media.filters.${filter}.hint`),
            ),
          )}
        </fieldset>
        <p className="text-xs text-faint">{t('media.limits')}</p>
      </Section>
      <Section title={t('appeals.title')} description={t('appeals.settingsIntro')}>
        <Switch
          label={t('appeals.enable')}
          description={t('appeals.enableHint')}
          checked={server.banAppeals}
          disabled={patch.isPending}
          onChange={(e) => patch.mutate({ banAppeals: e.target.checked })}
        />
      </Section>
      <FormError message={patch.error?.message} />
    </div>
  );
}

// Shown to members who can pause invites, in the server and in the safety settings.
export function RaidAlert({ server, inline }: { server: ServerDetail; inline?: boolean }) {
  const { t } = useTranslation('serverAdmin');
  const pause = usePauseAction(server.id);
  const dismiss = useMutation({
    mutationFn: () => api<void>(`/api/servers/${server.id}/safety/raid`, { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: serverKeys.detail(server.id) }),
  });
  if (!server.raidDetectedAt) return null;
  return (
    <div role="alert" className={`flex flex-wrap items-center gap-3 border-warning/60 bg-surface px-4 py-2.5 text-sm ${inline ? 'rounded-lg border' : 'border-b'}`}>
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-warning" />
      <p className="min-w-0 flex-1">
        <span className="font-semibold">{t('raid.title')}</span> <span className="text-muted">{t('raid.body', { date: formatDateTime(server.raidDetectedAt) })}</span>
      </p>
      <div className="flex gap-2">
        <button type="button" className={primaryButton} disabled={pause.isPending} onClick={() => pause.mutate({ invitesPausedHours: 6, dmsPausedHours: 6 })}>
          {t('raid.pause')}
        </button>
        <button type="button" className={secondaryButton} disabled={dismiss.isPending} onClick={() => dismiss.mutate()}>
          {t('raid.dismiss')}
        </button>
      </div>
      <FormError message={pause.error?.message ?? dismiss.error?.message} />
    </div>
  );
}

// Time left on an ACCOUNT_AGE / MEMBER_AGE gate; the server detail is refetched when it runs out.
function useGateLeft(serverId: string, gate: VerificationGate | null) {
  const end = gate?.until ? Date.parse(gate.until) : 0;
  const now = useNow(end > Date.now());
  const left = end > now ? end - now : 0;
  useEffect(() => {
    if (end && left === 0) void queryClient.invalidateQueries({ queryKey: serverKeys.detail(serverId) });
  }, [end, left, serverId]);
  return left;
}

export function VerificationNotice({ server }: { server: ServerDetail }) {
  const { t } = useTranslation('serverAdmin');
  const left = useGateLeft(server.id, server.verificationGate);
  const gate = server.verificationGate;
  if (!gate) return null;
  return (
    <p className="min-w-0 flex-1 text-muted">
      {gate.reason === 'EMAIL' ? t('verification.gate.EMAIL') : t(`verification.gate.${gate.reason}`, { time: formatRemaining(left) })}
    </p>
  );
}

// Age-restricted channels ask once per account before showing anything.
export function AgeGate({ channel, serverId, children }: { channel: Channel; serverId: string; children: ReactNode }) {
  const { t } = useTranslation('serverAdmin');
  const me = useCurrentUser();
  const navigate = useNavigate();
  const confirm = useMutation({
    mutationFn: () => api<{ user: typeof me }>('/api/users/me/age-confirm', { method: 'POST' }),
    onSuccess: ({ user }) => queryClient.setQueryData(meKey, user),
  });
  if (!channel.nsfw || me.ageConfirmed) return children;
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center px-4 py-10">
      <div className="flex max-w-sm flex-col items-center gap-3 text-center">
        <span className="flex size-12 items-center justify-center rounded-full bg-raised text-muted [&_svg]:size-5">
          <LockIcon />
        </span>
        <h2 className="text-lg font-semibold">{t('ageGate.title')}</h2>
        <p className="text-sm text-muted">{me.minor ? t('ageGate.minor') : t('ageGate.body')}</p>
        <FormError message={confirm.error?.message} />
        <div className="flex gap-2 pt-1">
          <button type="button" className={secondaryButton} onClick={() => navigate(`/app/servers/${serverId}`)}>
            {t('ageGate.back')}
          </button>
          {!me.minor && (
            <button type="button" className={primaryButton} disabled={confirm.isPending} onClick={() => confirm.mutate()}>
              {t('ageGate.confirm')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// Moderators: kick members without a role who have been silent for N days.
function PruneDialog({ server, onClose }: { server: ServerDetail; onClose: () => void }) {
  const { t } = useTranslation('serverAdmin');
  const [days, setDays] = useState<number>(30);
  const [confirming, setConfirming] = useState(false);
  const preview = useQuery({
    queryKey: ['prune', server.id, days],
    queryFn: () => api<PruneResponse>(`/api/servers/${server.id}/prune?days=${days}`),
  });
  const prune = useMutation({
    mutationFn: () => api<PruneResponse>(`/api/servers/${server.id}/prune`, { method: 'POST', body: { days } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: serverKeys.members(server.id) }),
  });
  if (prune.data) {
    return (
      <Dialog onClose={onClose} title={t('prune.title')}>
        <p role="status" className="text-muted">
          {t('prune.done', { count: prune.data.count })}
        </p>
        <DialogActions>
          <button type="button" className={primaryButton} onClick={onClose}>
            {t('prune.close')}
          </button>
        </DialogActions>
      </Dialog>
    );
  }
  if (confirming) {
    return (
      <ConfirmDialog
        title={t('prune.confirmTitle')}
        message={t('prune.confirm', { count: preview.data?.count ?? 0, days })}
        confirmLabel={t('prune.action', { count: preview.data?.count ?? 0 })}
        pending={prune.isPending}
        error={prune.error?.message}
        onConfirm={() => prune.mutate()}
        onClose={() => setConfirming(false)}
      />
    );
  }
  return (
    <Dialog onClose={onClose} title={t('prune.title')}>
      <p className="text-sm text-muted">{t('prune.intro')}</p>
      <fieldset className="flex flex-wrap gap-2">
        <legend className="mb-1.5 text-sm font-medium text-muted">{t('prune.inactive')}</legend>
        {PRUNE_DAY_OPTIONS.map((option) => (
          <label key={option} className={optionCard}>
            <input type="radio" name="prune-days" className="sr-only" checked={days === option} onChange={() => setDays(option)} />
            {t('prune.days', { count: option })}
          </label>
        ))}
      </fieldset>
      <p role="status" className="text-sm">
        {preview.data ? t('prune.preview', { count: preview.data.count }) : t('prune.counting')}
      </p>
      <FormError message={preview.error?.message} />
      <DialogActions>
        <button type="button" className={secondaryButton} onClick={onClose}>
          {t('prune.cancel')}
        </button>
        <button type="button" className={primaryButton} disabled={!preview.data?.count} onClick={() => setConfirming(true)}>
          {t('prune.next')}
        </button>
      </DialogActions>
    </Dialog>
  );
}

export function PruneButton({ server }: { server: ServerDetail }) {
  const { t } = useTranslation('serverAdmin');
  const [open, setOpen] = useState(false);
  if (!hasPermission(server.permissions, Permission.KICK_MEMBERS)) return null;
  return (
    <>
      <button type="button" className={secondaryButton} onClick={() => setOpen(true)}>
        {t('prune.open')}
      </button>
      {open && <PruneDialog server={server} onClose={() => setOpen(false)} />}
    </>
  );
}

// Moderators review appeals next to reports.
export function ServerAppealSettings() {
  return <Gate path="appeals">{(server) => <AppealSettings server={server} />}</Gate>;
}

function AppealSettings({ server }: { server: ServerDetail }) {
  const { t } = useTranslation('serverAdmin');
  const [status, setStatus] = useState<'OPEN' | 'ACCEPTED' | 'REJECTED'>('OPEN');
  const appeals = useQuery({
    queryKey: [...safetyKey(server.id), status],
    queryFn: async () => (await api<BanAppealsResponse>(`/api/servers/${server.id}/appeals?status=${status}`)).appeals,
  });
  const [answering, setAnswering] = useState<{ appeal: BanAppeal; status: 'ACCEPTED' | 'REJECTED' } | null>(null);
  return (
    <Section title={t('appeals.title')} description={server.banAppeals ? t('appeals.reviewIntro') : t('appeals.offIntro')}>
      <div role="tablist" aria-label={t('appeals.title')} className="flex gap-1">
        {(['OPEN', 'ACCEPTED', 'REJECTED'] as const).map((s) => (
          <button
            key={s}
            type="button"
            role="tab"
            aria-selected={status === s}
            className={`h-8 rounded-md px-3 text-sm ${status === s ? 'bg-accent-soft font-medium text-text' : 'text-muted hover:bg-hover hover:text-text'}`}
            onClick={() => setStatus(s)}
          >
            {t(`appeals.status.${s}`)}
          </button>
        ))}
      </div>
      <FormError message={appeals.error?.message} />
      {appeals.data?.length === 0 && <p className="text-sm text-muted">{t('appeals.empty')}</p>}
      <ul className="flex flex-col divide-y divide-border border-y border-border">
        {appeals.data?.map((appeal) => (
          <li key={appeal.id} className="flex flex-col gap-2 py-3">
            <div className="flex items-center gap-2">
              <Avatar user={appeal.user} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{appeal.user.username}</p>
                <p className="text-xs text-faint">{formatDateTime(appeal.createdAt)}</p>
              </div>
            </div>
            {appeal.banReason && <p className="text-xs text-faint">{t('appeals.banReason', { reason: appeal.banReason })}</p>}
            <p className="text-sm whitespace-pre-line">{appeal.text}</p>
            {appeal.response && <p className="border-l-2 border-border pl-2 text-sm text-muted">{appeal.response}</p>}
            {appeal.status === 'OPEN' ? (
              <div className="flex gap-2">
                <button type="button" className={primaryButton} onClick={() => setAnswering({ appeal, status: 'ACCEPTED' })}>
                  {t('appeals.accept')}
                </button>
                <button type="button" className={secondaryButton} onClick={() => setAnswering({ appeal, status: 'REJECTED' })}>
                  {t('appeals.reject')}
                </button>
              </div>
            ) : (
              appeal.resolvedBy && (
                <p className="text-xs text-faint">
                  {t('appeals.resolvedBy', { name: appeal.resolvedBy.username, date: formatDateTime(appeal.resolvedAt ?? appeal.createdAt) })}
                </p>
              )
            )}
          </li>
        ))}
      </ul>
      {answering && <AnswerAppealDialog serverId={server.id} {...answering} onClose={() => setAnswering(null)} />}
    </Section>
  );
}

function AnswerAppealDialog({
  serverId,
  appeal,
  status,
  onClose,
}: {
  serverId: string;
  appeal: BanAppeal;
  status: 'ACCEPTED' | 'REJECTED';
  onClose: () => void;
}) {
  const { t } = useTranslation('serverAdmin');
  const [response, setResponse] = useState('');
  const answer = useMutation({
    mutationFn: () => api<{ appeal: BanAppeal }>(`/api/servers/${serverId}/appeals/${appeal.id}`, { method: 'PATCH', body: { status, response } }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: safetyKey(serverId) });
      await queryClient.invalidateQueries({ queryKey: serverKeys.bans(serverId) });
      onClose();
    },
  });
  return (
    <Dialog onClose={onClose} title={t(status === 'ACCEPTED' ? 'appeals.acceptTitle' : 'appeals.rejectTitle', { name: appeal.user.username })}>
      <p className="text-sm text-muted">{t(status === 'ACCEPTED' ? 'appeals.acceptHint' : 'appeals.rejectHint')}</p>
      <TextareaField label={t('appeals.response')} rows={3} maxLength={500} value={response} onChange={(e) => setResponse(e.target.value)} />
      <FormError message={answer.error?.message} />
      <DialogActions>
        <button type="button" className={secondaryButton} onClick={onClose}>
          {t('prune.cancel')}
        </button>
        <button type="button" className={primaryButton} disabled={answer.isPending} onClick={() => answer.mutate()}>
          {t(status === 'ACCEPTED' ? 'appeals.accept' : 'appeals.reject')}
        </button>
      </DialogActions>
    </Dialog>
  );
}

// User settings: servers the user is banned from, with the appeal form where the server allows it.
export function MyBansSettings() {
  const { t } = useTranslation('serverAdmin');
  const bans = useQuery({ queryKey: myBansKey, queryFn: () => api<MyBansResponse>('/api/users/me/bans') });
  const [appealing, setAppealing] = useState<MyBansResponse['bans'][number] | null>(null);
  return (
    <Section title={t('myBans.title')} description={t('myBans.intro')}>
      <FormError message={bans.error?.message} />
      {bans.data && bans.data.bans.length === 0 && bans.data.accepted.length === 0 && <p className="text-sm text-muted">{t('myBans.empty')}</p>}
      <ul className="flex flex-col gap-2">
        {bans.data?.accepted.map((a) => (
          <li key={a.id} className="flex items-start gap-3 rounded-lg border border-success/50 bg-surface px-3 py-2.5">
            <ServerIcon server={a.server} />
            <div className="min-w-0 flex-1">
              <p className="font-medium">{a.server.name}</p>
              <p className="text-sm text-success">{t('myBans.accepted')}</p>
              {a.response && <p className="text-sm text-muted">{a.response}</p>}
            </div>
          </li>
        ))}
        {bans.data?.bans.map((ban) => (
          <li key={ban.server.id} className="flex items-start gap-3 rounded-lg border border-border bg-surface px-3 py-2.5">
            <ServerIcon server={ban.server} />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <p className="font-medium">{ban.server.name}</p>
              <p className="text-xs text-faint">
                {t('myBans.bannedAt', { date: formatDateTime(ban.bannedAt) })}
                {ban.reason && ` · ${t('myBans.reason', { reason: ban.reason })}`}
              </p>
              {ban.appeal ? (
                <>
                  <p className={`text-sm ${ban.appeal.status === 'REJECTED' ? 'text-danger' : 'text-muted'}`}>{t(`myBans.appeal.${ban.appeal.status}`)}</p>
                  {ban.appeal.response && <p className="border-l-2 border-border pl-2 text-sm text-muted">{ban.appeal.response}</p>}
                </>
              ) : ban.appealsEnabled ? (
                <button type="button" className={`${secondaryButton} self-start`} onClick={() => setAppealing(ban)}>
                  {t('myBans.appealAction')}
                </button>
              ) : (
                <p className="text-sm text-faint">{t('myBans.noAppeals')}</p>
              )}
            </div>
          </li>
        ))}
      </ul>
      {appealing && <AppealDialog ban={appealing} onClose={() => setAppealing(null)} />}
    </Section>
  );
}

function AppealDialog({ ban, onClose }: { ban: MyBansResponse['bans'][number]; onClose: () => void }) {
  const { t } = useTranslation('serverAdmin');
  const [text, setText] = useState('');
  const send = useMutation({
    mutationFn: () => api<void>(`/api/servers/${ban.server.id}/appeal`, { method: 'POST', body: { text } }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: myBansKey });
      onClose();
    },
  });
  return (
    <Dialog onClose={onClose} title={t('myBans.appealTitle', { name: ban.server.name })}>
      <p className="text-sm text-muted">{t('myBans.appealHint')}</p>
      <TextareaField label={t('myBans.appealText')} rows={5} maxLength={1000} value={text} autoFocus onChange={(e) => setText(e.target.value)} />
      <FormError message={send.error?.message} />
      <DialogActions>
        <button type="button" className={secondaryButton} onClick={onClose}>
          {t('prune.cancel')}
        </button>
        <button type="button" className={primaryButton} disabled={send.isPending || text.trim().length < 10} onClick={() => send.mutate()}>
          {t('myBans.send')}
        </button>
      </DialogActions>
    </Dialog>
  );
}
