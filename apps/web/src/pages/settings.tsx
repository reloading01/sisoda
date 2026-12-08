import {
  createRegistrationCodeSchema,
  displayNameOf,
  type CreateRegistrationCodeInput,
  type RegistrationCode,
  type RegistrationCodeResponse,
  type InstanceSettings,
  type RegistrationCodesResponse,
  type ServerDetail,
} from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Suspense, useEffect, useRef, useState, type ComponentType, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, NavLink, useLocation, useNavigate, useParams, type LinkProps } from 'react-router';
import { api, queryClient, useCurrentUser, useLogout } from '../api';
import { formatDateTime } from '../format';
import { presenceOf } from '../profile';
import { canAny, canManageIntegrations, settingsSections, useServer } from '../servers';
import { settingsReturn } from './shell';
import { FeedbackDialog } from '../components/dialogs';
import { ReportsList } from '../components/moderation';
import { isDesktop } from '../desktop';
import { hidesInvites, useStreamerMode } from '../streamer';
import { MicIcon } from '../voice/icons';
import { Avatar, ConfirmDialog, FormError, Menu, SelectField, Switch, dangerGhostButton, escapeHandledElsewhere, ghostButton, inputClass, primaryButton, groupRow, roundIconButton, secondaryButton, useCopy } from '../ui';
import { ArrowUpRightIcon, BellIcon, ChatIcon, ChevronLeftIcon, CloseIcon, CodeIcon, FlagIcon, ImageIcon, InboxIcon, LinkIcon, EyeIcon, KeyboardIcon, GamepadIcon, ListIcon, LockIcon, LogoutIcon, MonitorIcon, MoreIcon, PaletteIcon, PencilIcon, ShieldIcon, TicketIcon, UserIcon, UsersIcon, BanIcon } from '../icons';

export function navItemClass({ isActive }: { isActive: boolean }) {
  return `flex h-10 w-full items-center gap-2.5 rounded-md px-2.5 text-left font-medium whitespace-nowrap transition-colors duration-(--sis-duration-fast) ease-sis md:h-8 md:text-sm [&>svg]:shrink-0 ${
    isActive ? 'bg-hover text-text' : 'text-muted hover:bg-hover/60 hover:text-text'
  }`;
}

export const dangerNavItemClass =
  'flex h-10 w-full items-center gap-2.5 rounded-md px-2.5 text-left font-medium whitespace-nowrap text-danger transition-colors duration-(--sis-duration-fast) ease-sis hover:bg-danger/10 disabled:opacity-60 md:h-8 md:text-sm';

// A `groupCard` row holding a Switch, so the switch sits at the row's right edge.
export const switchRow = `${groupRow} *:flex-1`;

// A `groupCard` row with a title and hint on the left and its buttons on the right (below them on phones).
export const settingRow = `${groupRow} py-3.5 max-sm:flex-col max-sm:items-stretch`;

export interface SettingsNavGroup {
  label: string;
  // external: the link leaves the settings window.
  items: { to: string; end?: boolean; external?: boolean; label: string; icon: ReactNode }[];
}

// Rendered from inside the AppShell outlet, which marks the app behind it inert while a settings route is open.
export function SettingsFrame({
  title,
  closeTo,
  activeTo,
  header,
  groups,
  footer,
  children,
}: {
  title: string;
  closeTo: string;
  // The nav item to mark when the address doesn't name the page (the user settings window).
  activeTo?: string;
  header?: ReactNode;
  groups?: SettingsNavGroup[];
  footer?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const panelRef = useRef<HTMLDivElement>(null);
  const pressedBackdrop = useRef(false);
  // Below md the nav is its own screen; a page shows first so deep links land on it.
  const [showNav, setShowNav] = useState(false);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      // Text fields keep Esc for themselves; switches and checkboxes don't.
      const ignored =
        e.target instanceof HTMLElement && e.target.closest('textarea, select, input:not([type=checkbox]):not([type=radio]):not([type=range])');
      if (e.key === 'Escape' && !ignored && !escapeHandledElsewhere(e)) navigate(closeTo, { replace: true });
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [navigate, closeTo]);

  useEffect(() => {
    if (!panelRef.current?.contains(document.activeElement)) panelRef.current?.focus();
  }, []);

  return createPortal(
    <div
      className="sis-backdrop-in fixed inset-0 z-30 flex items-center justify-center bg-sunken/70"
      // Only a press that starts and ends on the backdrop closes, so drag-selecting text inside never does.
      onPointerDown={(e) => {
        pressedBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (pressedBackdrop.current && e.target === e.currentTarget) navigate(closeTo, { replace: true });
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className="sis-settings-panel sis-pop-in relative flex size-full overflow-clip bg-canvas md:h-[calc(100dvh-4rem)] md:w-[min(1200px,calc(100vw-4rem))] md:rounded-xl md:border md:border-border md:shadow-pop"
      >
        {groups && (
          <aside
            className={`${showNav ? 'flex' : 'hidden'} w-full shrink-0 flex-col overflow-y-auto bg-surface md:flex md:w-60 md:border-r md:border-border`}
            onClick={(e) => {
              if (e.target instanceof Element && e.target.closest('a')) setShowNav(false);
            }}
          >
            <p className="flex h-12 shrink-0 items-center px-4 font-semibold md:hidden">{title}</p>
            <div className="flex flex-col gap-5 px-3 pt-2 pb-4 md:pt-6">
              {header}
              <nav aria-label={title} className="flex flex-col gap-5">
                {groups.map((group) => (
                  <div key={group.label} role="group" aria-label={group.label} className="flex flex-col gap-0.5">
                    <p aria-hidden className="px-2.5 pb-1 text-xs font-semibold text-faint">
                      {group.label}
                    </p>
                    {group.items.map((item) => {
                      const content = (
                        <>
                          {item.icon}
                          {item.label}
                          {item.external && (
                            <span className="ml-auto text-faint">
                              <ArrowUpRightIcon />
                            </span>
                          )}
                        </>
                      );
                      // Tabs replace the history entry, so back closes the window instead of walking them.
                      return activeTo === undefined || item.external ? (
                        <NavLink key={item.to} to={item.to} end={item.end} replace={!item.external} target={item.external ? '_blank' : undefined} className={navItemClass}>
                          {content}
                        </NavLink>
                      ) : (
                        <SettingsLink
                          key={item.to}
                          section={item.to.slice(settingsBase.length)}
                          replace
                          aria-current={item.to === activeTo ? 'page' : undefined}
                          className={navItemClass({ isActive: item.to === activeTo })}
                        >
                          {content}
                        </SettingsLink>
                      );
                    })}
                  </div>
                ))}
              </nav>
              {footer && <div className="flex flex-col gap-0.5 border-t border-border pt-3">{footer}</div>}
            </div>
          </aside>
        )}
        <main className={`${groups && showNav ? 'hidden' : 'flex'} min-w-0 flex-1 flex-col md:flex`}>
          {groups && (
            <div className="flex h-12 shrink-0 items-center border-b border-border px-2 md:hidden">
              <button
                type="button"
                className="flex h-8 items-center gap-1 rounded-md pr-2.5 pl-1 font-semibold text-muted hover:bg-hover hover:text-text"
                onClick={() => setShowNav(true)}
              >
                <ChevronLeftIcon />
                {title}
              </button>
            </div>
          )}
          <div className="@container min-h-0 flex-1 overflow-y-auto px-4 py-6 md:px-10 md:py-14">
            <div key={activeTo ?? pathname} className="sis-fade-in mx-auto max-w-[740px]">
              {children}
            </div>
          </div>
        </main>
        <Link
          to={closeTo}
          replace
          aria-label={t('actions.close')}
          title={t('settings.closeHint')}
          className={`${roundIconButton} absolute top-2 right-2 max-md:size-8 max-md:bg-transparent md:top-4 md:right-4`}
        >
          <CloseIcon />
        </Link>
      </div>
    </div>,
    document.body,
  );
}

// The user settings window is kept in the history entry's state, so the address stays on the page
// behind it, as in Discord. /app/settings/<section> links still open it.
export interface SettingsState {
  settings: string;
  // The page load that opened it: a reload keeps history state, but closes the window as Discord does.
  load: string;
  // The query string the opening link carried (connections' ?linked=).
  settingsQuery?: string;
}

const settingsBase = '/app/settings/';

const load = crypto.randomUUID();

export function settingsOf(state: unknown) {
  const open = state as Partial<SettingsState> | null;
  return open?.load === load ? (open.settings ?? null) : null;
}

let settingsPages: Record<string, ComponentType> = {};
export function setSettingsPages(pages: Record<string, ComponentType>) {
  settingsPages = pages;
}

// Opens the window from a /app/settings/<section> address, or `section` from inside it.
export function OpenSettings({ section: fixed }: { section?: string }) {
  const { section = 'profile' } = useParams();
  const { search } = useLocation();
  return <Navigate to={settingsReturn()} replace state={{ settings: fixed ?? section, settingsQuery: search, load } satisfies SettingsState} />;
}

// In-app links open the window over the current page without touching the address, so the page
// behind stays mounted.
export function SettingsLink({ section, ...props }: Omit<LinkProps, 'to' | 'state'> & { section: string }) {
  const { pathname, search } = useLocation();
  return <Link {...props} to={{ pathname, search }} state={{ settings: section, load } satisfies SettingsState} />;
}

export function useOpenSettings() {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  return (section: string) => navigate({ pathname, search }, { state: { settings: section, load } satisfies SettingsState });
}

export function SettingsLayout({ section }: { section: string }) {
  const { t } = useTranslation();
  const { t: security } = useTranslation('security');
  const { t: looks } = useTranslation('looks');
  const me = useCurrentUser();
  const logout = useLogout();
  const navigate = useNavigate();
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const Page = settingsPages[section];

  const groups: SettingsNavGroup[] = [
    {
      label: t('settings.groups.user'),
      items: [
        { to: '/app/settings/profile', label: t('settings.nav.profile'), icon: <UserIcon /> },
        { to: '/app/settings/account', label: t('settings.nav.account'), icon: <LockIcon /> },
        { to: '/app/settings/privacy', label: security('nav.privacy'), icon: <ShieldIcon /> },
        { to: '/app/settings/devices', label: security('nav.devices'), icon: <MonitorIcon /> },
        { to: '/app/settings/connections', label: looks('nav.connections'), icon: <LinkIcon /> },
        { to: '/app/settings/notifications', label: t('settings.nav.notifications'), icon: <BellIcon /> },
        { to: '/app/settings/bans', label: t('myBans.nav', { ns: 'serverAdmin' }), icon: <BanIcon /> },
      ],
    },
    {
      label: t('settings.groups.app'),
      items: [
        { to: '/app/settings/appearance', label: t('settings.nav.appearance'), icon: <PaletteIcon /> },
        { to: '/app/settings/accessibility', label: looks('nav.accessibility'), icon: <EyeIcon /> },
        { to: '/app/settings/media', label: looks('nav.media'), icon: <ImageIcon /> },
        { to: '/app/settings/voice', label: t('settings.nav.voice'), icon: <MicIcon /> },
        { to: '/app/settings/streamer', label: t('streamer.title'), icon: <MonitorIcon /> },
        // Keyboard shortcuts mean nothing on a touch screen.
        ...(window.matchMedia('(pointer: fine)').matches ? [{ to: '/app/settings/keybinds', label: looks('nav.keybinds'), icon: <KeyboardIcon /> }] : []),
        { to: '/app/settings/activity', label: looks('nav.activity'), icon: <GamepadIcon /> },
        ...(isDesktop ? [{ to: '/app/settings/desktop', label: t('settings.nav.desktop'), icon: <MonitorIcon /> }] : []),
        { to: '/developers', external: true, label: t('nav.developer', { ns: 'integrations' }), icon: <CodeIcon /> },
      ],
    },
  ];
  if (me.isAdmin) {
    groups.push({
      label: t('settings.groups.admin'),
      items: [
        { to: '/app/settings/overview', label: t('nav.overview', { ns: 'admin' }), icon: <ListIcon /> },
        { to: '/app/settings/users', label: t('nav.users', { ns: 'admin' }), icon: <UsersIcon /> },
        { to: '/app/settings/servers', label: t('nav.servers', { ns: 'admin' }), icon: <ChatIcon /> },
        { to: '/app/settings/registration-codes', label: t('settings.nav.registrationCodes'), icon: <TicketIcon /> },
        { to: '/app/settings/reports', label: t('settings.nav.reports'), icon: <FlagIcon /> },
        { to: '/app/settings/feedback', label: t('nav.feedback', { ns: 'admin' }), icon: <InboxIcon /> },
      ],
    });
  }

  return (
    <SettingsFrame
      title={t('settings.title')}
      closeTo={settingsReturn()}
      activeTo={`/app/settings/${section}`}
      header={
        <div className="flex items-center gap-3 px-2.5">
          <Avatar user={me} presence={presenceOf(me.status)} ring="surface" />
          <div className="min-w-0">
            <p className="truncate font-semibold">{displayNameOf(me)}</p>
            <SettingsLink section="profile" replace className="text-xs text-muted hover:text-text hover:underline">
              {t('status.editProfile')}
            </SettingsLink>
          </div>
        </div>
      }
      groups={groups}
      footer={
        <>
          <button type="button" className={navItemClass({ isActive: false })} onClick={() => setFeedbackOpen(true)}>
            <PencilIcon />
            {t('feedback.open')}
          </button>
          {feedbackOpen && <FeedbackDialog onClose={() => setFeedbackOpen(false)} />}
          <button
            type="button"
            className={dangerNavItemClass}
            disabled={logout.isPending}
            // Without this the sign-in page would send the next login back to settings.
            onClick={() => logout.mutate(undefined, { onSuccess: () => navigate('/login', { replace: true }) })}
          >
            <LogoutIcon />
            {t('actions.logout')}
          </button>
          {logout.error && (
            <div className="px-2.5">
              <FormError message={logout.error.message} />
            </div>
          )}
          <nav aria-label={t('landing.footer.label')} className="flex flex-wrap gap-x-3 gap-y-1 px-2.5 pt-2 text-xs">
            {(['privacy', 'terms', 'guidelines'] as const).map((doc) => (
              <Link key={doc} to={`/${doc}`} className="text-faint hover:text-text hover:underline">
                {t(`landing.footer.${doc}`)}
              </Link>
            ))}
          </nav>
        </>
      }
    >
      {Page ? (
        <Suspense fallback={<div aria-busy="true" />}>
          <Page />
        </Suspense>
      ) : (
        <OpenSettings section="profile" />
      )}
    </SettingsFrame>
  );
}

export function useSettingsServer() {
  const { serverId = '' } = useParams();
  const server = useServer(serverId);
  return { serverId, server };
}

// Renders a section only for viewers with its permission; others go to a section they can open.
export function Gate({ path, children }: { path: (typeof settingsSections)[number]['path']; children: (server: ServerDetail) => ReactNode }) {
  const { serverId, server } = useSettingsServer();
  if (!server.data) return null;
  const section = settingsSections.find((s) => s.path === path);
  if (section && !canAny(server.data.permissions, section.bit)) {
    const first = settingsSections.find((s) => canAny(server.data.permissions, s.bit));
    const fallback = canManageIntegrations(server.data) ? `/app/servers/${serverId}/settings/integrations` : `/app/servers/${serverId}`;
    return <Navigate to={first ? `/app/servers/${serverId}/settings/${first.path}` : fallback} replace />;
  }
  return children(server.data);
}

// `sub` is a part of a page that already has its own title; without a title the page's tabs name it.
export function Section({
  title,
  description,
  sub,
  children,
}: {
  title?: string;
  description?: string;
  sub?: boolean;
  children: ReactNode;
}) {
  const Heading = sub ? 'h3' : 'h2';
  return (
    <section className={`flex flex-col gap-5 border-t border-border first:border-t-0 first:pt-0 ${sub ? 'pt-6' : 'pt-8'}`}>
      {(title || description) && (
        <div className="flex flex-col gap-1">
          {title && <Heading className={`${sub ? 'text-lg' : 'text-xl'} font-semibold`}>{title}</Heading>}
          {description && <p className="text-sm text-muted">{description}</p>}
        </div>
      )}
      {children}
    </section>
  );
}


const durations = [
  { key: '1h', hours: 1 },
  { key: '1d', hours: 24 },
  { key: '7d', hours: 24 * 7 },
  { key: '30d', hours: 24 * 30 },
  { key: 'forever', hours: null },
] as const;

const codesKey = ['registration-codes'];

function codeStatus(code: RegistrationCode, now: number) {
  if (code.revokedAt) return 'revoked';
  if (code.expiresAt && Date.parse(code.expiresAt) <= now) return 'expired';
  if (code.maxUses !== null && code.uses >= code.maxUses) return 'usedUp';
  return 'active';
}

function inviteUrl(code: string) {
  return `${location.origin}/register?code=${encodeURIComponent(code)}`;
}

function CreateCodeForm() {
  const { t } = useTranslation();
  const [maxUsesInvalid, setMaxUsesInvalid] = useState(false);
  const create = useMutation({
    mutationFn: (input: CreateRegistrationCodeInput) =>
      api<RegistrationCodeResponse>('/api/admin/registration-codes', { method: 'POST', body: input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: codesKey }),
  });

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    create.reset();
    const data = new FormData(e.currentTarget);
    const maxUses = String(data.get('maxUses')).trim();
    const duration = durations[Number(data.get('duration'))];
    const parsed = createRegistrationCodeSchema.safeParse({
      maxUses: maxUses === '' ? null : Number(maxUses),
      expiresInHours: duration?.hours ?? null,
    });
    setMaxUsesInvalid(!parsed.success);
    if (parsed.success) create.mutate(parsed.data);
  }

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-medium text-muted">{t('invites.maxUses')}</span>
          <input
            name="maxUses"
            type="number"
            min={1}
            max={1000}
            inputMode="numeric"
            placeholder={t('invites.unlimited')}
            aria-invalid={maxUsesInvalid || undefined}
            className={`${inputClass} w-32`}
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-medium text-muted">{t('invites.validity')}</span>
          <select name="duration" defaultValue="2" className={`${inputClass} w-32`}>
            {durations.map((d, i) => (
              <option key={d.key} value={i}>
                {t(`durations.${d.key}`)}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className={primaryButton} disabled={create.isPending}>
          {t('registrationCodes.create')}
        </button>
      </div>
      <FormError message={maxUsesInvalid ? t('registrationCodes.maxUsesInvalid') : null} />
      <FormError message={create.error?.message} />
    </form>
  );
}

const instanceSettingsKey = ['admin', 'settings'];

function RegistrationMode() {
  const { t } = useTranslation();
  const settings = useQuery({
    queryKey: instanceSettingsKey,
    queryFn: () => api<InstanceSettings>('/api/admin/settings'),
  });
  const save = useMutation({
    mutationFn: (body: InstanceSettings) => api<InstanceSettings>('/api/admin/settings', { method: 'PUT', body }),
    // The box follows the click at once; a failed save puts the stored value back.
    onMutate: (body) => queryClient.setQueryData(instanceSettingsKey, body),
    onSettled: () => queryClient.invalidateQueries({ queryKey: instanceSettingsKey }),
  });
  return (
    <div className="flex max-w-md flex-col gap-1">
      <Switch
        label={t('registrationCodes.open')}
        description={t('registrationCodes.openHint')}
        checked={settings.data?.registrationOpen ?? false}
        disabled={!settings.data}
        onChange={(e) => save.mutate({ registrationOpen: e.target.checked })}
      />
      <FormError message={settings.error?.message ?? save.error?.message} />
    </div>
  );
}

export function RegistrationCodeSettings() {
  const { t } = useTranslation();
  const { t: ta } = useTranslation('admin');
  const me = useCurrentUser();
  const clipboard = useCopy();
  const [filter, setFilter] = useState<'all' | 'active' | 'ended'>('all');
  const hideCodes = hidesInvites(useStreamerMode());
  const [revoking, setRevoking] = useState<RegistrationCode | null>(null);
  const codes = useQuery({
    queryKey: codesKey,
    queryFn: async () => (await api<RegistrationCodesResponse>('/api/admin/registration-codes')).codes,
    enabled: me.isAdmin,
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api<void>(`/api/admin/registration-codes/${id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: codesKey });
      setRevoking(null);
    },
  });

  if (!me.isAdmin) return <OpenSettings section="profile" />;

  const now = Date.now();
  const shown = codes.data?.filter((code) => filter === 'all' || (codeStatus(code, now) === 'active') === (filter === 'active'));

  return (
    <Section title={t('settings.nav.registrationCodes')} description={t('registrationCodes.description')}>
      <RegistrationMode />
      <CreateCodeForm />
      <FormError message={clipboard.error} />
      {codes.isPending && <p className="text-sm text-muted">{t('common.loading')}</p>}
      {codes.isError && (
        <div className="flex items-center gap-3">
          <FormError message={codes.error.message} />
          <button type="button" className={secondaryButton} onClick={() => codes.refetch()}>
            {t('actions.retry')}
          </button>
        </div>
      )}
      {codes.data && codes.data.length > 0 && (
        <div className="flex items-end justify-between gap-3">
          <p className="text-xs text-faint tabular-nums">{ta('codes.results', { count: shown?.length ?? 0 })}</p>
          <div className="w-40">
            <SelectField label={ta('list.filter')} value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
              {(['all', 'active', 'ended'] as const).map((option) => (
                <option key={option} value={option}>
                  {ta(`codes.filter.${option}`)}
                </option>
              ))}
            </SelectField>
          </div>
        </div>
      )}
      {codes.data?.length === 0 && <p className="text-sm text-muted">{t('registrationCodes.empty')}</p>}
      {codes.data && codes.data.length > 0 && shown?.length === 0 && <p className="text-sm text-muted">{ta('codes.none')}</p>}
      {shown && shown.length > 0 && (
        <div className="overflow-x-auto rounded-md border border-border">
          <table className="w-full text-sm">
            <thead className="bg-surface text-left text-xs text-faint">
              <tr>
                <th className="h-8 px-3 font-medium">{t('invites.code')}</th>
                <th className="hidden px-3 font-medium sm:table-cell">{t('invites.uses')}</th>
                <th className="hidden px-3 font-medium sm:table-cell">{t('invites.expires')}</th>
                <th className="hidden px-3 font-medium sm:table-cell">{t('invites.status')}</th>
                <th className="px-3">
                  <span className="sr-only">{t('invites.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((code) => {
                const status = codeStatus(code, now);
                const active = status === 'active';
                const uses = `${code.uses} / ${code.maxUses ?? t('invites.unlimitedLower')}`;
                const expires = code.expiresAt ? formatDateTime(code.expiresAt) : t('durations.forever');
                const statusCell = `whitespace-nowrap ${active ? 'text-success' : 'text-faint'}`;
                const copy = () => clipboard.copy(code.id, inviteUrl(code.code));
                const startRevoke = () => {
                  revoke.reset();
                  setRevoking(code);
                };
                return (
                  <tr key={code.id} className="border-t border-border">
                    <td className="h-10 px-3 py-2 sm:py-0">
                      <span className={`font-mono ${active ? '' : 'text-faint line-through'}`}>{hideCodes ? '••••••' : code.code}</span>
                      <span className={`ml-2 text-xs sm:hidden ${statusCell}`}>{t(`invites.statuses.${status}`)}</span>
                      <span className="block text-xs text-faint sm:hidden">
                        {uses} · {expires}
                      </span>
                    </td>
                    <td className="hidden px-3 whitespace-nowrap text-muted sm:table-cell">{uses}</td>
                    <td className="hidden px-3 whitespace-nowrap text-muted sm:table-cell">{expires}</td>
                    <td className={`hidden px-3 sm:table-cell ${statusCell}`}>{t(`invites.statuses.${status}`)}</td>
                    <td className="px-2 text-right whitespace-nowrap">
                      {active && (
                        <>
                          <span className="hidden sm:inline">
                            <button type="button" className={ghostButton} onClick={copy}>
                              {clipboard.copied === code.id ? t('actions.copied') : t('invites.copyLink')}
                            </button>
                            <button type="button" className={dangerGhostButton} onClick={startRevoke}>
                              {t('registrationCodes.revoke')}
                            </button>
                          </span>
                          <Menu
                            label={t('invites.actions')}
                            className="sm:hidden"
                            buttonClassName={`${ghostButton} pointer-coarse:size-9`}
                            items={[
                              { label: t('invites.copyLink'), icon: <LinkIcon />, onSelect: copy },
                              { label: t('registrationCodes.revoke'), icon: <BanIcon />, danger: true, separatorBefore: true, onSelect: startRevoke },
                            ]}
                          >
                            <MoreIcon />
                          </Menu>
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {revoking && (
        <ConfirmDialog
          title={t('registrationCodes.revokeTitle')}
          message={t('registrationCodes.revokeMessage', { code: revoking.code })}
          confirmLabel={t('registrationCodes.revoke')}
          pending={revoke.isPending}
          error={revoke.error?.message}
          onConfirm={() => revoke.mutate(revoking.id)}
          onClose={() => setRevoking(null)}
        />
      )}
    </Section>
  );
}

export function AdminReportSettings() {
  const { t } = useTranslation();
  const me = useCurrentUser();
  if (!me.isAdmin) return <OpenSettings section="profile" />;
  return (
    <Section title={t('settings.nav.reports')} description={t('reports.adminDescription')}>
      <ReportsList />
    </Section>
  );
}
