import {
  ADMIN_PAGE_SIZE,
  adminServerFilters,
  adminServerSorts,
  adminUserFilters,
  adminUserSorts,
  type AdminOverview,
  type AdminServer,
  type FeedbackListResponse,
  type AdminServersResponse,
  type AdminUser,
  type AdminUsersResponse,
  type SuspendUserInput,
} from '@sisoda/shared';
import { keepPreviousData, useMutation, useQuery, type UseQueryResult } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { api, meKey, queryClient, useCurrentUser } from '../api';
import { formatBytes, formatDateTime } from '../format';
import { Avatar, BotBadge, ConfirmDialog, Dialog, DialogActions, Field, FormError, Menu, SelectField, ServerIcon, TextareaField, dangerButton, dangerGhostButton, ghostButton, secondaryButton, type MenuItem } from '../ui';
import { MoreIcon, BanIcon, EyeIcon, LockIcon, LogoutIcon, ShieldIcon } from '../icons';
import { TrashIcon, UndoIcon } from '../voice/icons';
import { OpenSettings, Section } from './settings';
import { hidesPersonal, useStreamerMode } from '../streamer';

const adminKey = ['admin'];

const refreshAdmin = () => queryClient.invalidateQueries({ queryKey: adminKey });

function AdminOnly({ children }: { children: ReactNode }) {
  const me = useCurrentUser();
  return me.isAdmin ? children : <OpenSettings section="profile" />;
}

function QueryState({ query }: { query: UseQueryResult }) {
  const { t } = useTranslation();
  if (query.isPending) return <p className="text-sm text-muted">{t('common.loading')}</p>;
  if (!query.isError) return null;
  return (
    <div className="flex items-center gap-3">
      <FormError message={query.error.message} />
      <button type="button" className={secondaryButton} onClick={() => query.refetch()}>
        {t('actions.retry')}
      </button>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-md border border-border bg-surface px-3 py-2">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="text-lg font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

function OverviewContent() {
  const { t, i18n } = useTranslation('admin');
  const overview = useQuery({
    queryKey: [...adminKey, 'overview'],
    queryFn: () => api<AdminOverview>('/api/admin/overview'),
  });
  const number = (value: number) => new Intl.NumberFormat(i18n.language).format(value);
  const data = overview.data;
  return (
    <Section title={t('nav.overview')} description={t('overview.description')}>
      <QueryState query={overview} />
      {data && (
        <>
          <div className="flex flex-col gap-2">
            <h3 className="text-sm font-medium text-muted">{t('overview.users')}</h3>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <Stat label={t('overview.totalUsers')} value={number(data.users.total)} />
              <Stat label={t('overview.active7d')} value={number(data.users.activeLast7Days)} />
              <Stat label={t('overview.connectedNow')} value={number(data.users.connectedNow)} />
              <Stat label={t('overview.bots')} value={number(data.users.bots)} />
              <Stat label={t('overview.suspended')} value={number(data.users.suspended)} />
            </dl>
          </div>
          <div className="flex flex-col gap-2">
            <h3 className="text-sm font-medium text-muted">{t('overview.content')}</h3>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <Stat label={t('overview.servers')} value={number(data.servers)} />
              <Stat label={t('overview.messages')} value={number(data.messages.total)} />
              <Stat label={t('overview.messages24h')} value={number(data.messages.last24Hours)} />
              <Stat
                label={t('overview.attachments')}
                value={t('overview.attachmentsValue', { size: formatBytes(data.attachments.bytes), count: data.attachments.count })}
              />
            </dl>
          </div>
          <div className="flex flex-col gap-2">
            <h3 className="text-sm font-medium text-muted">{t('overview.queues')}</h3>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <Stat label={t('overview.openReports')} value={number(data.openReports)} />
              <Stat label={t('overview.activeCodes')} value={number(data.activeRegistrationCodes)} />
              <Stat label={t('overview.feedback')} value={number(data.feedback)} />
            </dl>
          </div>
          <p className="text-xs text-faint">{t('overview.activityNote')}</p>
        </>
      )}
    </Section>
  );
}

export function AdminOverviewSettings() {
  return (
    <AdminOnly>
      <OverviewContent />
    </AdminOnly>
  );
}

// Search, filter and sort values, the current page of results and paging for one admin list.
function useAdminList<R extends { total: number }>(kind: 'users' | 'servers' | 'feedback', initial: Record<string, string> = {}) {
  const [params, setParams] = useState({ q: '', ...initial });
  const [page, setPage] = useState(1);
  const query = useQuery({
    queryKey: [...adminKey, kind, params, page],
    queryFn: () => api<R>(`/api/admin/${kind}?${new URLSearchParams({ ...params, page: String(page) })}`),
    placeholderData: keepPreviousData,
  });
  const set = (name: string, value: string) => {
    setParams((current) => ({ ...current, [name]: value }));
    setPage(1);
  };
  return { params, set, page, setPage, query };
}

interface ToolbarList {
  params: Record<string, string>;
  set: (name: string, value: string) => void;
  query: { data?: { total: number } | undefined };
}

// Search box plus one select per filter or sort, and the result count under them.
function ListToolbar({
  list,
  placeholder,
  selects = [],
}: {
  list: ToolbarList;
  placeholder: string;
  selects?: { name: string; label: string; options: { value: string; label: string }[] }[];
}) {
  const { t } = useTranslation('admin');
  const total = list.query.data?.total;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-full sm:w-auto sm:min-w-48 sm:flex-1">
          <Field
            label={t('list.search')}
            type="search"
            placeholder={placeholder}
            value={list.params.q}
            onChange={(e) => list.set('q', e.target.value)}
          />
        </div>
        {selects.map((select) => (
          <div key={select.name} className="min-w-0 flex-1 sm:flex-none">
            <SelectField label={select.label} value={list.params[select.name]} onChange={(e) => list.set(select.name, e.target.value)}>
              {select.options.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </SelectField>
          </div>
        ))}
      </div>
      {!!total && <p className="text-xs text-faint tabular-nums">{t('list.results', { count: total })}</p>}
    </div>
  );
}

function Pager({ page, total, onPage }: { page: number; total: number; onPage: (page: number) => void }) {
  const { t } = useTranslation('admin');
  if (total <= ADMIN_PAGE_SIZE) return null;
  const range = t('list.range', { from: (page - 1) * ADMIN_PAGE_SIZE + 1, to: Math.min(page * ADMIN_PAGE_SIZE, total), total });
  return (
    <nav aria-label={range} className="flex items-center justify-end gap-2 text-sm">
      <span className="text-muted tabular-nums">{range}</span>
      <button type="button" className={secondaryButton} disabled={page === 1} onClick={() => onPage(page - 1)}>
        {t('list.previous')}
      </button>
      <button type="button" className={secondaryButton} disabled={page * ADMIN_PAGE_SIZE >= total} onClick={() => onPage(page + 1)}>
        {t('list.next')}
      </button>
    </nav>
  );
}

function Tag({ danger, children }: { danger?: boolean; children: ReactNode }) {
  return (
    <span
      className={`inline-flex h-4 shrink-0 items-center rounded-sm border px-1 text-[10px] font-semibold ${
        danger ? 'border-danger text-danger' : 'border-border text-muted'
      }`}
    >
      {children}
    </span>
  );
}

const suspensionDurations = [
  { key: '1h', hours: 1 },
  { key: '1d', hours: 24 },
  { key: '7d', hours: 24 * 7 },
  { key: '30d', hours: 24 * 30 },
  { key: 'forever', hours: null },
] as const;

type UserAction = 'grantAdmin' | 'revokeAdmin' | 'suspend' | 'unsuspend' | 'endSessions' | 'resetTwoFactor' | 'delete';

const userRequests: Record<UserAction, (user: AdminUser) => [string, 'PUT' | 'DELETE', unknown?]> = {
  grantAdmin: (u) => [`/api/admin/users/${u.id}/admin`, 'PUT', { isAdmin: true }],
  revokeAdmin: (u) => [`/api/admin/users/${u.id}/admin`, 'PUT', { isAdmin: false }],
  suspend: (u) => [`/api/admin/users/${u.id}/suspension`, 'PUT'],
  unsuspend: (u) => [`/api/admin/users/${u.id}/suspension`, 'DELETE'],
  endSessions: (u) => [`/api/admin/users/${u.id}/sessions`, 'DELETE'],
  resetTwoFactor: (u) => [`/api/admin/users/${u.id}/two-factor`, 'DELETE'],
  delete: (u) => [`/api/admin/users/${u.id}`, 'DELETE'],
};

function UserActionDialog({ user, action, onClose }: { user: AdminUser; action: UserAction; onClose: () => void }) {
  const { t } = useTranslation(['admin', 'common', 'security']);
  const me = useCurrentUser();
  const mutation = useMutation({
    mutationFn: (body: unknown) => {
      const [path, method, fixedBody] = userRequests[action](user);
      return api<void>(path, { method, body: fixedBody ?? body });
    },
    onSuccess: async () => {
      if (user.id === me.id) await queryClient.invalidateQueries({ queryKey: meKey });
      await refreshAdmin();
      onClose();
    },
  });
  const name = user.username;

  if (action === 'suspend') {
    return (
      <Dialog onClose={onClose} title={t('users.suspendTitle', { name })}>
        <form
          noValidate
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const hours = suspensionDurations[Number(data.get('duration'))]?.hours ?? null;
            mutation.mutate({ reason: String(data.get('reason') ?? ''), durationHours: hours } satisfies SuspendUserInput);
          }}
        >
          <p className="text-muted">{t('users.suspendMessage')}</p>
          <TextareaField label={t('users.suspendReason')} hint={t('users.suspendReasonHint')} name="reason" maxLength={500} rows={2} />
          <SelectField label={t('security:adminSuspend.duration')} name="duration" defaultValue={String(suspensionDurations.length - 1)}>
            {suspensionDurations.map((d, i) => (
              <option key={d.key} value={i}>
                {t(`security:adminSuspend.durations.${d.key}`)}
              </option>
            ))}
          </SelectField>
          <FormError message={mutation.error?.message} />
          <DialogActions>
            <button type="button" className={secondaryButton} onClick={onClose}>
              {t('common:actions.cancel')}
            </button>
            <button type="submit" className={dangerButton} disabled={mutation.isPending}>
              {t('users.suspend')}
            </button>
          </DialogActions>
        </form>
      </Dialog>
    );
  }

  const texts: Record<Exclude<UserAction, 'suspend'>, { title: string; message: string; confirm: string }> = {
    grantAdmin: { title: t('users.makeAdmin'), message: t('users.makeAdminMessage', { name }), confirm: t('users.makeAdmin') },
    revokeAdmin: {
      title: t('users.removeAdmin'),
      message: user.id === me.id ? t('users.removeSelfMessage') : t('users.removeAdminMessage', { name }),
      confirm: t('users.removeAdmin'),
    },
    unsuspend: { title: t('users.unsuspendTitle'), message: t('users.unsuspendMessage', { name }), confirm: t('users.unsuspend') },
    endSessions: { title: t('users.endSessionsTitle'), message: t('users.endSessionsMessage', { name }), confirm: t('users.endSessions') },
    resetTwoFactor: {
      title: t('users.resetTwoFactorTitle'),
      message: t('users.resetTwoFactorMessage', { name }),
      confirm: t('users.resetTwoFactor'),
    },
    delete: { title: t('users.deleteTitle', { name }), message: t('users.deleteMessage'), confirm: t('users.delete') },
  };
  const text = texts[action];
  return (
    <ConfirmDialog
      title={text.title}
      message={text.message}
      confirmLabel={text.confirm}
      pending={mutation.isPending}
      error={mutation.error?.message}
      onConfirm={() => mutation.mutate(undefined)}
      onClose={onClose}
    />
  );
}

function UserRow({ user, onAction }: { user: AdminUser; onAction: (action: UserAction) => void }) {
  const { t } = useTranslation(['admin', 'common', 'security']);
  const me = useCurrentUser();
  const hideEmail = hidesPersonal(useStreamerMode());
  const self = user.id === me.id;
  const items: MenuItem[] = [];
  if (!user.bot) {
    items.push(
      user.isAdmin
        ? { label: t('users.removeAdmin'), icon: <ShieldIcon />, onSelect: () => onAction('revokeAdmin') }
        : { label: t('users.makeAdmin'), icon: <ShieldIcon />, onSelect: () => onAction('grantAdmin') },
    );
  }
  if (!self) {
    items.push(
      user.suspendedAt
        ? { label: t('users.unsuspend'), icon: <UndoIcon />, onSelect: () => onAction('unsuspend') }
        : { label: t('users.suspend'), icon: <BanIcon />, danger: true, onSelect: () => onAction('suspend') },
    );
    if (!user.bot) items.push({ label: t('users.endSessions'), icon: <LogoutIcon />, onSelect: () => onAction('endSessions') });
    if (user.twoFactorEnabled) items.push({ label: t('users.resetTwoFactor'), icon: <LockIcon />, onSelect: () => onAction('resetTwoFactor') });
    items.push({ label: t('users.delete'), icon: <TrashIcon />, danger: true, separatorBefore: true, onSelect: () => onAction('delete') });
  }

  return (
    <li className="flex items-start gap-3 border-b border-border py-2.5 last:border-b-0">
      <Avatar user={user} presence={user.presence} />
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-1.5">
          <span className="truncate font-medium">{user.username}</span>
          {self && <span className="text-xs text-faint">({t('users.you')})</span>}
          {user.bot && <BotBadge />}
          {user.isAdmin && <Tag>{t('common:roles.admin')}</Tag>}
          {user.twoFactorEnabled && <Tag>{t('users.twoFactorBadge')}</Tag>}
          {user.suspendedAt && <Tag danger>{t('users.suspendedBadge')}</Tag>}
        </p>
        <p className="truncate text-sm text-muted">
          {user.botOwner ? t('users.botOwner', { name: user.botOwner.username }) : hideEmail ? '•••' : user.email}
        </p>
        <p className="flex flex-wrap gap-x-3 text-xs text-faint">
          <span>{t('users.joined', { date: formatDateTime(user.createdAt) })}</span>
          {!user.bot && (
            <span>{user.lastSeenAt ? t('users.lastSeen', { date: formatDateTime(user.lastSeenAt) }) : t('users.noSession')}</span>
          )}
          {user.ownedServers > 0 && <span>{t('users.ownsServers', { count: user.ownedServers })}</span>}
        </p>
        {user.suspendedAt && (
          <p className="text-xs break-words text-danger">
            {t('users.suspendedSince', { date: formatDateTime(user.suspendedAt) })}
            {user.suspendedUntil && ` · ${t('security:adminSuspend.until', { date: formatDateTime(user.suspendedUntil) })}`}
            {user.suspensionReason && ` · ${t('users.reason', { reason: user.suspensionReason })}`}
          </p>
        )}
      </div>
      {items.length > 0 && (
        <Menu label={t('list.actions')} items={items} buttonClassName={ghostButton}>
          <MoreIcon />
        </Menu>
      )}
    </li>
  );
}

function UsersContent() {
  const { t } = useTranslation('admin');
  const list = useAdminList<AdminUsersResponse>('users', { filter: 'all', sort: 'newest' });
  const users = list.query.data?.users;
  const [pending, setPending] = useState<{ user: AdminUser; action: UserAction } | null>(null);
  return (
    <Section title={t('nav.users')} description={t('users.description')}>
      <ListToolbar
        list={list}
        placeholder={t('users.searchPlaceholder')}
        selects={[
          { name: 'filter', label: t('list.filter'), options: adminUserFilters.map((o) => ({ value: o, label: t(`users.filters.${o}`) })) },
          { name: 'sort', label: t('list.sort'), options: adminUserSorts.map((o) => ({ value: o, label: t(`users.sorts.${o}`) })) },
        ]}
      />
      <QueryState query={list.query} />
      {users?.length === 0 && <p className="text-sm text-muted">{t('users.empty')}</p>}
      {users && users.length > 0 && (
        <ul aria-label={t('nav.users')} className="flex flex-col">
          {users.map((user) => (
            <UserRow key={user.id} user={user} onAction={(action) => setPending({ user, action })} />
          ))}
        </ul>
      )}
      <Pager page={list.page} total={list.query.data?.total ?? 0} onPage={list.setPage} />
      {pending && <UserActionDialog user={pending.user} action={pending.action} onClose={() => setPending(null)} />}
    </Section>
  );
}

export function AdminUserSettings() {
  return (
    <AdminOnly>
      <UsersContent />
    </AdminOnly>
  );
}

function ServersContent() {
  const { t } = useTranslation('admin');
  const list = useAdminList<AdminServersResponse>('servers', { filter: 'all', sort: 'newest' });
  const servers = list.query.data?.servers;
  const { t: td } = useTranslation('discovery');
  const [deleting, setDeleting] = useState<AdminServer | null>(null);
  const [delisting, setDelisting] = useState<AdminServer | null>(null);
  const relist = useMutation({
    mutationFn: (id: string) => api<void>(`/api/admin/servers/${id}/delist`, { method: 'DELETE' }),
    onSuccess: refreshAdmin,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api<void>(`/api/admin/servers/${id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await refreshAdmin();
      setDeleting(null);
    },
  });
  return (
    <Section title={t('nav.servers')} description={t('servers.description')}>
      <ListToolbar
        list={list}
        placeholder={t('servers.searchPlaceholder')}
        selects={[
          { name: 'filter', label: t('list.filter'), options: adminServerFilters.map((o) => ({ value: o, label: t(`servers.filters.${o}`) })) },
          { name: 'sort', label: t('list.sort'), options: adminServerSorts.map((o) => ({ value: o, label: t(`servers.sorts.${o}`) })) },
        ]}
      />
      <QueryState query={list.query} />
      {servers?.length === 0 && <p className="text-sm text-muted">{t('servers.empty')}</p>}
      {servers && servers.length > 0 && (
        <ul aria-label={t('nav.servers')} className="flex flex-col">
          {servers.map((server) => (
            <li key={server.id} className="flex items-start gap-3 border-b border-border py-2.5 last:border-b-0">
              <ServerIcon server={server} />
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate font-medium">{server.name}</span>
                  {server.discovery?.delisted ? (
                    <Tag danger>{t('servers.delisted')}</Tag>
                  ) : (
                    server.discovery?.enabled && <Tag>{t('servers.listed')}</Tag>
                  )}
                </p>
                <p className="flex flex-wrap items-center gap-x-3 text-sm text-muted">
                  <span className="truncate">{t('servers.owner', { name: server.owner.username })}</span>
                  <span>{t('servers.members', { count: server.memberCount })}</span>
                </p>
                <p className="text-xs text-faint">{t('servers.created', { date: formatDateTime(server.createdAt) })}</p>
              </div>
              <Menu
                label={t('list.actions')}
                buttonClassName={ghostButton}
                items={[
                  server.discovery?.delisted
                    ? { label: td('admin.relist'), icon: <EyeIcon />, onSelect: () => relist.mutate(server.id) }
                    : { label: td('admin.delist'), icon: <EyeIcon />, onSelect: () => setDelisting(server) },
                  {
                    label: t('servers.delete'),
                    icon: <TrashIcon />,
                    separatorBefore: true,
                    danger: true,
                    onSelect: () => {
                      remove.reset();
                      setDeleting(server);
                    },
                  },
                ]}
              >
                <MoreIcon />
              </Menu>
            </li>
          ))}
        </ul>
      )}
      <FormError message={relist.error?.message} />
      <Pager page={list.page} total={list.query.data?.total ?? 0} onPage={list.setPage} />
      {delisting && <DelistDialog server={delisting} onClose={() => setDelisting(null)} />}
      {deleting && (
        <ConfirmDialog
          title={t('servers.deleteTitle', { name: deleting.name })}
          message={t('servers.deleteMessage')}
          confirmLabel={t('servers.delete')}
          pending={remove.isPending}
          error={remove.error?.message}
          onConfirm={() => remove.mutate(deleting.id)}
          onClose={() => setDeleting(null)}
        />
      )}
    </Section>
  );
}

function DelistDialog({ server, onClose }: { server: AdminServer; onClose: () => void }) {
  const { t } = useTranslation('discovery');
  const { t: tc } = useTranslation();
  const [reason, setReason] = useState('');
  const delist = useMutation({
    mutationFn: () => api<void>(`/api/admin/servers/${server.id}/delist`, { method: 'PUT', body: { reason } }),
    onSuccess: async () => {
      await refreshAdmin();
      onClose();
    },
  });
  return (
    <Dialog onClose={onClose} title={t('admin.delistTitle', { name: server.name })}>
      <form
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          delist.mutate();
        }}
      >
        <p className="text-sm text-muted">{t('admin.delistMessage')}</p>
        <TextareaField label={t('admin.reason')} rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
        <FormError message={delist.error?.message} />
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {tc('actions.cancel')}
          </button>
          <button type="submit" className={dangerButton} disabled={delist.isPending}>
            {t('admin.delist')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function FeedbackContent() {
  const { t } = useTranslation('admin');
  const list = useAdminList<FeedbackListResponse>('feedback');
  const entries = list.query.data?.feedback;
  const remove = useMutation({
    mutationFn: (id: string) => api<void>(`/api/admin/feedback/${id}`, { method: 'DELETE' }),
    onSuccess: refreshAdmin,
  });
  return (
    <Section title={t('nav.feedback')} description={t('feedback.description')}>
      <ListToolbar list={list} placeholder={t('feedback.searchPlaceholder')} />
      <QueryState query={list.query} />
      <FormError message={remove.error?.message} />
      {entries?.length === 0 && <p className="text-sm text-muted">{t('feedback.empty')}</p>}
      {entries && entries.length > 0 && (
        <ul aria-label={t('nav.feedback')} className="flex flex-col">
          {entries.map((entry) => (
            <li key={entry.id} className="flex items-start gap-3 border-b border-border py-3 last:border-b-0">
              <Avatar user={entry.user} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
                  <span className="font-medium">{entry.user.username}</span>
                  <span className="text-xs text-faint">{formatDateTime(entry.createdAt)}</span>
                  {entry.page && <span className="truncate font-mono text-xs text-faint">{entry.page}</span>}
                </p>
                <p className="mt-0.5 break-words whitespace-pre-wrap">{entry.message}</p>
              </div>
              <button
                type="button"
                className={dangerGhostButton}
                disabled={remove.isPending}
                onClick={() => remove.mutate(entry.id)}
              >
                {t('feedback.delete')}
              </button>
            </li>
          ))}
        </ul>
      )}
      <Pager page={list.page} total={list.query.data?.total ?? 0} onPage={list.setPage} />
    </Section>
  );
}

export function AdminFeedbackSettings() {
  return (
    <AdminOnly>
      <FeedbackContent />
    </AdminOnly>
  );
}

export function AdminServerSettings() {
  return (
    <AdminOnly>
      <ServersContent />
    </AdminOnly>
  );
}
