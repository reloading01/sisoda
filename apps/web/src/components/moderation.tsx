import {
  createReportSchema,
  displayNameOf,
  hasPermission,
  Permission,
  type PublicUser,
  type Report,
  type ReportCategory,
  type ReportsResponse,
  type ServerDetail,
} from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { api, queryClient, useCurrentUser } from '../api';
import { plainSnippet } from '../chat';
import { formatDateTime } from '../format';
import { byRoleRank, serverKeys, upsertMember, useHierarchy, useMembers, useServer, type Member } from '../servers';
import { Avatar, CheckboxField, ConfirmDialog, dangerButton, Dialog, DialogActions, ErrorDialog, FormError, ghostButton, Menu, primaryButton, secondaryButton, SelectField, tabListKeyDown, optionCard, TextareaField, type MenuItem, EmptyState } from '../ui';
import { LogoutIcon, MoreIcon, PencilIcon, ShieldIcon, SpeakerIcon, FlagIcon, BanIcon } from '../icons';
import { HeadphonesOffIcon, MicOffIcon, SwapIcon, TimerIcon } from '../voice/icons';
import { useVoiceStates } from '../voice/connection';
import { NicknameDialog } from './dialogs';
import { RoleDot } from './roles';
import { issueMessage } from '../i18n';

export const timeoutMinutes = [1, 5, 10, 60, 1440, 10080] as const;
const deleteMessageHours = [0, 1, 24, 168] as const;

function useServerAction(onDone: () => void) {
  return useMutation({
    mutationFn: ({ path, method, body }: { path: string; method: 'PUT' | 'POST' | 'DELETE'; body?: unknown }) =>
      api<unknown>(path, { method, body }),
    onSuccess: onDone,
  });
}

function ReasonField() {
  const { t } = useTranslation();
  return (
    <TextareaField label={t('moderation.reason')} placeholder={t('moderation.reasonOptional')} name="reason" maxLength={512} rows={2} />
  );
}

const reasonOf = (form: HTMLFormElement) => String(new FormData(form).get('reason') ?? '').trim() || null;

function TimeoutDialog({
  serverId,
  user,
  timeoutUntil,
  onClose,
}: {
  serverId: string;
  user: PublicUser;
  timeoutUntil: string | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [minutes, setMinutes] = useState<number>(timeoutMinutes[1]);
  const action = useServerAction(onClose);
  const path = `/api/servers/${serverId}/members/${user.id}/timeout`;
  const active = !!timeoutUntil && Date.parse(timeoutUntil) > Date.now();

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    action.mutate({ path, method: 'PUT', body: { minutes, reason: reasonOf(e.currentTarget) } });
  }

  return (
    <Dialog onClose={onClose} title={t('moderation.timeout')}>
      <form noValidate onSubmit={submit} className="flex flex-col gap-3">
        <p className="text-sm text-muted">{t('moderation.timeoutHint')}</p>
        {active && timeoutUntil && (
          <p className="text-sm">{t('moderation.timedOutUntil', { date: formatDateTime(timeoutUntil) })}</p>
        )}
        <fieldset className="flex flex-col gap-1.5">
          <legend className="pb-1.5 text-sm font-medium text-muted">{t('moderation.duration')}</legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {timeoutMinutes.map((value) => (
              <label
                key={value}
                className={optionCard}
              >
                <input
                  type="radio"
                  name="minutes"
                  checked={minutes === value}
                  onChange={() => setMinutes(value)}
                  className="accent-accent"
                />
                {t(`moderation.durations.${value}`)}
              </label>
            ))}
          </div>
        </fieldset>
        <ReasonField />
        <FormError message={action.error?.message} />
        <DialogActions>
          {active && (
            <button
              type="button"
              className={`${secondaryButton} mr-auto`}
              disabled={action.isPending}
              onClick={() => action.mutate({ path, method: 'PUT', body: { minutes: null, reason: null } })}
            >
              {t('moderation.removeTimeout')}
            </button>
          )}
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t('actions.cancel')}
          </button>
          <button type="submit" className={primaryButton} disabled={action.isPending}>
            {t('moderation.apply')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function KickDialog({ serverId, user, onClose }: { serverId: string; user: PublicUser; onClose: () => void }) {
  const { t } = useTranslation();
  const action = useServerAction(onClose);
  return (
    <Dialog onClose={onClose} title={t('moderation.kick')}>
      <form
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          action.mutate({
            path: `/api/servers/${serverId}/members/${user.id}`,
            method: 'DELETE',
            body: { reason: reasonOf(e.currentTarget) },
          });
        }}
      >
        <p className="text-muted">{t('moderation.kickMessage', { name: displayNameOf(user) })}</p>
        <ReasonField />
        <FormError message={action.error?.message} />
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t('actions.cancel')}
          </button>
          <button type="submit" className={dangerButton} disabled={action.isPending}>
            {t('moderation.kick')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function BanDialog({ serverId, user, onClose }: { serverId: string; user: PublicUser; onClose: () => void }) {
  const { t } = useTranslation();
  const action = useServerAction(() => {
    void queryClient.invalidateQueries({ queryKey: serverKeys.bans(serverId) });
    onClose();
  });
  return (
    <Dialog onClose={onClose} title={t('moderation.ban')}>
      <form
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          action.mutate({
            path: `/api/servers/${serverId}/bans/${user.id}`,
            method: 'PUT',
            body: {
              reason: reasonOf(e.currentTarget),
              deleteMessagesHours: Number(new FormData(e.currentTarget).get('deleteMessagesHours')),
            },
          });
        }}
      >
        <p className="text-muted">{t('moderation.banMessage', { name: displayNameOf(user) })}</p>
        <ReasonField />
        <SelectField label={t('moderation.deleteMessages')} name="deleteMessagesHours" defaultValue="0">
          {deleteMessageHours.map((hours) => (
            <option key={hours} value={hours}>
              {t(`moderation.deleteOptions.${hours}`)}
            </option>
          ))}
        </SelectField>
        <FormError message={action.error?.message} />
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t('actions.cancel')}
          </button>
          <button type="submit" className={dangerButton} disabled={action.isPending}>
            {t('moderation.ban')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

// `member` is undefined while the member list loads; nothing offers the toggle until then.
export function useMemberRoleToggle(serverId: string, member: Member | undefined) {
  return useMutation({
    mutationFn: ({ roleId, add }: { roleId: string; add: boolean }) => {
      if (!member) throw new Error('Role toggled before the member loaded');
      return api<unknown>(`/api/servers/${serverId}/members/${member.user.id}/roles/${roleId}`, { method: add ? 'PUT' : 'DELETE' });
    },
    onSuccess: (_data, { roleId, add }) =>
      member &&
      upsertMember(serverId, {
        ...member,
        roleIds: add ? [...new Set([...member.roleIds, roleId])] : member.roleIds.filter((id) => id !== roleId),
      }),
  });
}

const reportCategories = ['spam', 'harassment', 'inappropriate', 'other'] as const;
const reportKinds = ['GENERAL', 'CHILD_SAFETY'] as const satisfies readonly ReportCategory[];

export function ReportDialog({
  target,
  serverId,
  subject,
  onClose,
}: {
  // A message report shows the author's name as the chat shows it and a plain-text excerpt.
  target: { messageId: string; author: PublicUser; name: string; excerpt: string } | { user: PublicUser };
  serverId: string | null;
  // What the report is about when it isn't the person themselves (a discovery listing); leads the reason.
  subject?: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<ReportCategory>('GENERAL');
  const [category, setCategory] = useState<(typeof reportCategories)[number] | null>(null);
  const [categoryError, setCategoryError] = useState<string | undefined>();
  const [detailsError, setDetailsError] = useState<string | undefined>();
  const send = useMutation({
    mutationFn: (body: unknown) => api<unknown>('/api/reports', { method: 'POST', body }),
  });

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    send.reset();
    const details = String(new FormData(e.currentTarget).get('details') ?? '').trim();
    const childSafety = kind === 'CHILD_SAFETY';
    setCategoryError(category || childSafety ? undefined : t('moderation.reportPickCategory'));
    setDetailsError(category === 'other' && !childSafety && !details ? t('moderation.reportExplainOther') : undefined);
    if (!childSafety && (!category || (category === 'other' && !details))) return;
    const label = childSafety ? t('moderation.reportKinds.CHILD_SAFETY') : t(`moderation.reportCategories.${category!}`);
    // The API keeps one free-text reason; the category leads it so moderators can scan the queue.
    const parsed = createReportSchema.safeParse({
      ...('user' in target ? { userId: target.user.id } : { messageId: target.messageId }),
      // Message reports carry their server through the message itself.
      ...('user' in target && serverId ? { serverId } : {}),
      reason: [subject, details ? `${label}: ${details}` : label].filter(Boolean).join(' · '),
      category: kind,
    });
    setDetailsError(parsed.success ? undefined : issueMessage(parsed.error.issues[0]?.message));
    if (parsed.success) send.mutate(parsed.data);
  }

  const person = 'user' in target ? target.user : target.author;

  return (
    <Dialog onClose={onClose} title={t('moderation.report')}>
      {send.isSuccess ? (
        <>
          <p role="status" className="text-success">
            {t('moderation.reportSent')}
          </p>
          <DialogActions>
            <button type="button" className={secondaryButton} autoFocus onClick={onClose}>
              {t('actions.close')}
            </button>
          </DialogActions>
        </>
      ) : (
        <form noValidate onSubmit={submit} className="flex flex-col gap-3">
          <figure
            aria-label={'user' in target ? t('moderation.reportedUser') : t('moderation.reportedMessage')}
            className="flex min-w-0 gap-2.5 rounded-md border border-border bg-canvas px-3 py-2"
          >
            <Avatar user={person} size="sm" />
            <div className="min-w-0 flex-1">
              <figcaption className="truncate text-sm font-semibold">
                {'user' in target ? displayNameOf(person) : target.name}
              </figcaption>
              {subject && <p className="truncate text-xs text-muted">{subject}</p>}
              {'user' in target ? (
                displayNameOf(person) !== person.username && <p className="truncate text-xs text-muted">{person.username}</p>
              ) : (
                <p className="line-clamp-3 text-sm break-words whitespace-pre-wrap text-muted">
                  {target.excerpt || t('chat.attachmentOnly')}
                </p>
              )}
            </div>
          </figure>
          <fieldset className="flex flex-col gap-1.5">
            <legend className="pb-1.5 text-sm font-medium text-muted">{t('moderation.reportKind')}</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {reportKinds.map((value) => (
                <label key={value} className={`${optionCard} items-start`}>
                  <input
                    type="radio"
                    name="kind"
                    checked={kind === value}
                    onChange={() => {
                      setKind(value);
                      setCategoryError(undefined);
                    }}
                    className="mt-0.5 accent-accent"
                  />
                  <span className="flex flex-col gap-0.5">
                    <span>{t(`moderation.reportKinds.${value}`)}</span>
                    {value === 'CHILD_SAFETY' && <span className="text-xs text-faint">{t('moderation.reportChildSafetyHint')}</span>}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className={`flex flex-col gap-1.5 ${kind === 'CHILD_SAFETY' ? 'hidden' : ''}`}>
            <legend className="pb-1.5 text-sm font-medium text-muted">{t('moderation.reportWhy')}</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {reportCategories.map((value, i) => (
                <label key={value} className={optionCard}>
                  <input
                    type="radio"
                    name="category"
                    checked={category === value}
                    autoFocus={i === 0}
                    onChange={() => {
                      setCategory(value);
                      setCategoryError(undefined);
                    }}
                    className="accent-accent"
                  />
                  {t(`moderation.reportCategories.${value}`)}
                </label>
              ))}
            </div>
            <FormError message={categoryError} />
          </fieldset>
          <TextareaField
            label={t('moderation.reportDetails')}
            placeholder={category === 'other' ? t('moderation.reportExplainOther') : t('moderation.reasonOptional')}
            hint={t('moderation.reportHint')}
            name="details"
            maxLength={900}
            rows={2}
            error={detailsError}
          />
          <FormError message={send.error?.message} />
          <DialogActions>
            <button type="button" className={secondaryButton} onClick={onClose}>
              {t('actions.cancel')}
            </button>
            <button type="submit" className={primaryButton} disabled={send.isPending}>
              {t('moderation.send')}
            </button>
          </DialogActions>
        </form>
      )}
    </Dialog>
  );
}

type ActionDialog = 'nickname' | 'timeout' | 'kick' | 'ban' | 'report';

const actionsButton =
  'flex size-8 shrink-0 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-text aria-expanded:bg-hover aria-expanded:text-text pointer-coarse:size-10';

// What the viewer may do to someone as a member of this server, as menu items: nickname, roles,
// voice moderation, timeout, kick, ban and reporting. Empty outside a server or for non-members.
export function useMemberActions(serverId: string | undefined, user: PublicUser) {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const server = useServer(serverId ?? '', !!serverId).data;
  const member = useMembers(serverId ?? '', !!serverId).data?.find((m) => m.user.id === user.id);
  const voiceStates = useVoiceStates(serverId ?? '', !!serverId).data;
  const [dialog, setDialog] = useState<ActionDialog | null>(null);
  const hierarchy = useHierarchy(server, me.id);
  const roleToggle = useMemberRoleToggle(serverId ?? '', member);
  const voiceMod = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: unknown }) => api<unknown>(`/api/voice/${path}`, { method: 'POST', body }),
  });

  function items(): MenuItem[] {
    if (!server || !member) return [];
    const self = user.id === me.id;
    const can = (bit: bigint) => hasPermission(server.permissions, bit);
    const actionable = hierarchy.outranksMember(member);
    const voice = voiceStates?.flatMap((state) =>
      state.participants.filter((p) => p.user.id === user.id).map((participant) => ({ channelId: state.channelId, participant })),
    )[0];
    const voicePerms = (voice && server.channels.find((c) => c.id === voice.channelId)?.permissions) ?? '0';
    const canInVoice = (bit: bigint) => actionable && !!voice && hasPermission(voicePerms, bit);
    const participantPath = voice && `${voice.channelId}/participants/${user.id}`;
    const list: MenuItem[] = [];
    const section = () => list.length;

    const profileStart = section();
    if (self ? can(Permission.CHANGE_NICKNAME) : actionable && can(Permission.MANAGE_NICKNAMES)) {
      list.push({ label: t(self ? 'nickname.changeOwn' : 'nickname.change'), icon: <PencilIcon />, onSelect: () => setDialog('nickname') });
    }
    const assignable = can(Permission.MANAGE_ROLES) && (actionable || self)
      ? server.roles.filter((r) => !r.isDefault && !r.botId && hierarchy.outranksRole(r)).sort(byRoleRank)
      : [];
    if (assignable.length > 0) {
      list.push({
        label: t('moderation.roles'),
        icon: <ShieldIcon />,
        submenu: assignable.map((role) => {
          const has = member.roleIds.includes(role.id);
          return {
            label: role.name,
            toggle: true,
            checked: has,
            icon: <RoleDot color={role.color} />,
            onSelect: () => roleToggle.mutate({ roleId: role.id, add: !has }),
          };
        }),
      });
    }

    const voiceStart = section();
    if (voice && participantPath && canInVoice(Permission.MUTE_MEMBERS)) {
      const muted = voice.participant.serverMuted;
      list.push({
        label: t('moderation.serverMute'),
        icon: <MicOffIcon />,
        toggle: true,
        checked: muted,
        onSelect: () => voiceMod.mutate({ path: participantPath, body: { muted: !muted } }),
      });
    }
    if (voice && participantPath && canInVoice(Permission.DEAFEN_MEMBERS)) {
      const deafened = voice.participant.serverDeafened;
      list.push({
        label: t('moderation.serverDeafen'),
        icon: <HeadphonesOffIcon />,
        toggle: true,
        checked: deafened,
        onSelect: () => voiceMod.mutate({ path: participantPath, body: { deafened: !deafened } }),
      });
    }
    if (voice && participantPath && canInVoice(Permission.MOVE_MEMBERS)) {
      const targets = server.channels.filter((c) => c.type === 'VOICE' && c.id !== voice.channelId);
      if (targets.length > 0) {
        list.push({
          label: t('moderation.move'),
          icon: <SwapIcon />,
          submenu: targets.map((channel) => ({
            label: channel.name,
            icon: <SpeakerIcon />,
            onSelect: () => voiceMod.mutate({ path: `${participantPath}/move`, body: { channelId: channel.id } }),
          })),
        });
      }
      list.push({ label: t('moderation.disconnect'), icon: <LogoutIcon />, danger: true, onSelect: () => voiceMod.mutate({ path: `${participantPath}/disconnect` }) });
    }

    const moderationStart = section();
    if (actionable && can(Permission.MODERATE_MEMBERS)) list.push({ label: t('moderation.timeout'), icon: <TimerIcon />, danger: true, onSelect: () => setDialog('timeout') });
    if (actionable && can(Permission.KICK_MEMBERS)) list.push({ label: t('moderation.kick'), icon: <LogoutIcon />, danger: true, onSelect: () => setDialog('kick') });
    if (actionable && can(Permission.BAN_MEMBERS)) list.push({ label: t('moderation.ban'), icon: <BanIcon />, danger: true, onSelect: () => setDialog('ban') });
    if (!self) list.push({ label: t('moderation.report'), icon: <FlagIcon />, onSelect: () => setDialog('report') });

    for (const start of [profileStart, voiceStart, moderationStart]) {
      const first = list[start];
      if (first) list[start] = { ...first, separatorBefore: true };
    }
    return list;
  }

  const close = () => setDialog(null);
  const error = voiceMod.error?.message ?? roleToggle.error?.message;
  const dialogs = server && member && (
    <>
      {error && (
        <ErrorDialog
          message={error}
          onClose={() => {
            voiceMod.reset();
            roleToggle.reset();
          }}
        />
      )}
      {dialog === 'nickname' && (
        <NicknameDialog serverId={server.id} userId={user.id} current={member.nickname} own={user.id === me.id} onClose={close} />
      )}
      {dialog === 'timeout' && <TimeoutDialog serverId={server.id} user={user} timeoutUntil={member.timeoutUntil} onClose={close} />}
      {dialog === 'kick' && <KickDialog serverId={server.id} user={user} onClose={close} />}
      {dialog === 'ban' && <BanDialog serverId={server.id} user={user} onClose={close} />}
      {dialog === 'report' && <ReportDialog target={{ user }} serverId={server.id} onClose={close} />}
    </>
  );
  return { items, dialogs, isMember: !!member };
}

// The moderation "..." button of a row in the server settings' member list.
export function MemberActions({ serverId, member }: { serverId: string; member: Member }) {
  const { t } = useTranslation();
  const actions = useMemberActions(serverId, member.user);
  const items = actions.items();
  if (items.length === 0) return null;
  return (
    <>
      <Menu label={t('moderation.actionsFor', { name: displayNameOf(member.user) })} items={items} buttonClassName={actionsButton}>
        <MoreIcon />
      </Menu>
      {actions.dialogs}
    </>
  );
}

const reportStatuses = ['OPEN', 'RESOLVED', 'DISMISSED'] as const;

function ReportItem({ report, server }: { report: Report; server: ServerDetail | undefined }) {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const hierarchy = useHierarchy(server, me.id);
  const members = useMembers(server?.id ?? '', !!server).data;
  const [dialog, setDialog] = useState<'timeout' | 'ban' | 'deleteMessage' | null>(null);
  const users = new Map<string, PublicUser>(members?.map((m) => [m.user.id, m.user]));
  const update = useMutation({
    mutationFn: (status: 'RESOLVED' | 'DISMISSED') =>
      api<unknown>(`/api/reports/${report.id}`, { method: 'PATCH', body: { status } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['reports'] }),
  });
  const deleteMessage = useMutation({
    mutationFn: (message: NonNullable<Report['message']>) =>
      api<void>(`/api/channels/${message.channelId}/messages/${message.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setDialog(null);
      void queryClient.invalidateQueries({ queryKey: ['reports'] });
    },
  });

  const message = report.message;
  const channel = message && server?.channels.find((c) => c.id === message.channelId);
  const target = report.targetUser;
  const targetMember = target && members?.find((m) => m.user.id === target.id);
  const open = report.status === 'OPEN';
  // Someone who already left can still be banned unless they own the server.
  const actionable = targetMember
    ? hierarchy.outranksMember(targetMember)
    : !!target && target.id !== me.id && target.id !== server?.ownerId;
  const snippet = (text: string) => plainSnippet(text, users, t('chat.unknownUser'));

  const quickActions: ReactNode[] = [];
  if (open && server) {
    if (message && channel && hasPermission(channel.permissions, Permission.MANAGE_MESSAGES)) {
      quickActions.push(
        <button key="delete" type="button" className={ghostButton} onClick={() => setDialog('deleteMessage')}>
          {t('reports.deleteMessage')}
        </button>,
      );
    }
    if (targetMember && actionable && hasPermission(server.permissions, Permission.MODERATE_MEMBERS)) {
      quickActions.push(
        <button key="timeout" type="button" className={ghostButton} onClick={() => setDialog('timeout')}>
          {t('moderation.timeout')}
        </button>,
      );
    }
    if (target && actionable && hasPermission(server.permissions, Permission.BAN_MEMBERS)) {
      quickActions.push(
        <button key="ban" type="button" className={ghostButton} onClick={() => setDialog('ban')}>
          {t('moderation.ban')}
        </button>,
      );
    }
  }

  return (
    <li className="flex flex-col gap-2 border-b border-border py-3 last:border-b-0">
      <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
        <span className="font-medium">
          {t('reports.reportedBy', { name: report.reporter ? displayNameOf(report.reporter) : t('dm.deletedUser') })}
        </span>
        <time dateTime={report.createdAt} className="text-xs text-faint">
          {formatDateTime(report.createdAt)}
        </time>
        {report.category === 'CHILD_SAFETY' ? (
          <span className="rounded-sm bg-danger/15 px-1.5 py-0.5 text-xs font-semibold text-danger">{t('reports.childSafety')}</span>
        ) : (
          !report.serverId && <span className="text-xs text-faint">{t('reports.dm')}</span>
        )}
      </div>
      <p className="text-sm break-words">
        <span className="text-muted">{t('reports.reason')}</span> {report.reason}
      </p>
      {target && (
        <p className="flex items-center gap-2 text-sm">
          <span className="text-muted">{t('reports.target')}</span>
          <Avatar user={target} size="sm" />
          <span className="truncate">{displayNameOf(target)}</span>
        </p>
      )}
      {report.messageContent !== null && (
        <div className="flex flex-col gap-1">
          <p className="text-xs text-faint">{t('reports.snapshot')}</p>
          <blockquote className="border-l-4 border-border pl-2 text-sm whitespace-pre-wrap break-words">
            {snippet(report.messageContent)}
          </blockquote>
          <p className="flex flex-wrap gap-x-3 text-xs text-faint">
            {!message && <span>{t('reports.messageGone')}</span>}
            {message && message.content !== report.messageContent && <span>{t('reports.messageEdited')}</span>}
            {message && report.serverId && (
              <Link
                to={`/app/servers/${report.serverId}/${message.channelId}`}
                className="text-muted underline underline-offset-2 hover:text-text"
              >
                {t('reports.openMessage')}
              </Link>
            )}
          </p>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {open ? (
          <>
            <button type="button" className={secondaryButton} disabled={update.isPending} onClick={() => update.mutate('RESOLVED')}>
              {t('reports.resolve')}
            </button>
            <button type="button" className={secondaryButton} disabled={update.isPending} onClick={() => update.mutate('DISMISSED')}>
              {t('reports.dismiss')}
            </button>
            {quickActions}
          </>
        ) : (
          report.resolvedAt && (
            <p className="text-xs text-faint">
              {t('reports.closedBy', {
                name: report.resolvedBy ? displayNameOf(report.resolvedBy) : t('dm.deletedUser'),
                date: formatDateTime(report.resolvedAt),
              })}
            </p>
          )
        )}
      </div>
      <FormError message={update.error?.message} />
      {dialog === 'timeout' && server && target && (
        <TimeoutDialog
          serverId={server.id}
          user={target}
          timeoutUntil={targetMember?.timeoutUntil ?? null}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'ban' && server && target && <BanDialog serverId={server.id} user={target} onClose={() => setDialog(null)} />}
      {dialog === 'deleteMessage' && message && (
        <ConfirmDialog
          title={t('chat.deleteTitle')}
          message={t('chat.deleteMessage')}
          confirmLabel={t('actions.delete')}
          pending={deleteMessage.isPending}
          error={deleteMessage.error?.message}
          onConfirm={() => deleteMessage.mutate(message)}
          onClose={() => setDialog(null)}
        />
      )}
    </li>
  );
}

// Server reports (with quick moderation actions) or, without a server, the instance-wide list for admins.
export function ReportsList({ serverId }: { serverId?: string }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<(typeof reportStatuses)[number]>('OPEN');
  // Admin queue only: server queues never hold child-safety reports.
  const [childSafetyOnly, setChildSafetyOnly] = useState(false);
  const server = useServer(serverId ?? '', !!serverId).data;
  const tabsId = useId();
  const path = serverId ? `/api/servers/${serverId}/reports` : '/api/admin/reports';
  const category = !serverId && childSafetyOnly ? '&category=CHILD_SAFETY' : '';
  const reports = useQuery({
    queryKey: ['reports', serverId ?? 'admin', status, category],
    queryFn: async () => (await api<ReportsResponse>(`${path}?status=${status}${category}`)).reports,
  });

  return (
    <div className="flex flex-col gap-3">
      <div
        role="tablist"
        aria-label={t('reports.filter')}
        onKeyDown={(e) => tabListKeyDown(e, reportStatuses, status, setStatus, (option) => `${tabsId}-${option}`)}
        className="flex gap-1 overflow-x-auto border-b border-border"
      >
        {reportStatuses.map((option) => (
          <button
            key={option}
            type="button"
            role="tab"
            id={`${tabsId}-${option}`}
            aria-selected={status === option}
            aria-controls={`${tabsId}-panel`}
            tabIndex={status === option ? 0 : -1}
            onClick={() => setStatus(option)}
            className="-mb-px h-9 shrink-0 border-b-2 border-transparent px-3 text-sm text-muted hover:text-text aria-selected:border-accent aria-selected:font-medium aria-selected:text-text"
          >
            {t(`reports.statuses.${option}`)}
          </button>
        ))}
      </div>
      {!serverId && (
        <CheckboxField label={t('reports.childSafetyOnly')} checked={childSafetyOnly} onChange={(e) => setChildSafetyOnly(e.target.checked)} />
      )}
      <div role="tabpanel" id={`${tabsId}-panel`} aria-labelledby={`${tabsId}-${status}`}>
        {reports.isPending && <p className="text-sm text-muted">{t('common.loading')}</p>}
        {reports.isError && (
          <div className="flex items-center gap-3">
            <FormError message={reports.error.message} />
            <button type="button" className={secondaryButton} onClick={() => reports.refetch()}>
              {t('actions.retry')}
            </button>
          </div>
        )}
        {reports.data?.length === 0 && <EmptyState icon={<FlagIcon />} title={t(`reports.empty.${status}`)} />}
        {reports.data && reports.data.length > 0 && (
          <ul className="flex flex-col">
            {reports.data.map((report) => (
              <ReportItem key={report.id} report={report} server={server} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
