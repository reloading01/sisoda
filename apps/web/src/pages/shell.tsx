import { isTextChannelType, displayNameOf } from '@sisoda/shared';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { matchPath, Navigate, Outlet, useLocation, useMatch, useNavigate, useOutletContext, useRoutes, type RouteObject } from 'react-router';
import { CurrentUserContext, useAuthStatus, useCurrentUser, useMe, useRateLimited } from '../api';
import { isDesktop, syncTitleBar } from '../desktop';
import { DownloadIcon } from '../voice/icons';
import { DownloadDialog } from '../components/downloads';
import { SettingsLayout, SettingsLink, settingsOf, useOpenSettings } from './settings';
import { activeCustomStatus, presenceOf, useUpdateProfile } from '../profile';
import { useServer, useServerRail, useServers } from '../servers';
import { dmName, isOrphanDm, otherRecipients, useDms, useVisibleDms } from '../social';
import { useConnectionLost, useIdleReporting, useRealtime } from '../socket';
import { isUnread, useEffectiveUnread } from '../unread';
import { Avatar, ErrorDialog, escapeHandledElsewhere, FormError, keepsNativeMenu, PresenceDot, primaryButton, useContextMenu, useCopy, type MenuItem } from '../ui';
import { ChatIcon, CloseIcon, GearIcon, IdIcon, MenuIcon, PencilIcon, PlusIcon, SmileIcon, UserIcon, UsersIcon } from '../icons';
import { AudioToggles } from '../voice/AudioControls';
import { prefetchDenoiser } from '../voice/audio';
import { rejoinAfterReload, toggleDeafen, toggleMute } from '../voice/connection';
import { VoicePanel } from '../voice/VoicePanel';
import { RoomWatchPlayer } from '../voice/WatchTogether';
import { CameraPrompt } from '../voice/CameraPrompt';
import { DesktopOverlaySync } from '../voice/DesktopOverlay';
import { DesktopNavButtons } from './desktopSettings';
import { StreamerModeBar } from './streamerSettings';
import { IncomingCall } from '../voice/IncomingCall';
import { TermsGate, VerifyEmailGate } from './account';
import { ServerSidebar } from '../components/channels';
import { DmContextMenu, HomeSidebar, useHomeBadge } from './dms';
import { AddServerDialog } from '../components/createServer';
import { FeedbackDialog } from '../components/dialogs';
import { EventReminders, NoticeStack } from '../components/events';
import { MessageNotices } from '../components/reminders';
import { StageNotifications } from '../voice/stage';
import { QuickSwitcher } from '../components/quickSwitcher';
import { ShortcutsDialog } from './keybinds';
import { useAppearance } from '../appearance';
import { actionFor, keybindGroups, runKeybind, walkTarget } from '../keybinds';
import { KeybindListeners } from '../components/keybindListeners';
import { InteractionModalHost } from '../components/messageComponents';
import { CreatePollDialogHost } from '../components/polls';
import { CustomStatusDialog, UserCard, userStatuses } from '../components/userCard';
import { RailLink, RailServers, useRailTip } from '../components/serverRail';
import { CompassIcon } from './discovery';
import { CreateThreadDialogHost } from '../components/threads';
import { RightPanelHost } from '../components/rightPanel';

// Where you are: `area` names the server or page (the window bar), `place` adds the channel (the tab title).
function usePlace() {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const serverId = useMatch('/app/servers/:serverId/*')?.params.serverId;
  const channelId = useMatch('/app/servers/:serverId/:channelId/*')?.params.channelId;
  const dmId = useMatch('/app/dm/:channelId')?.params.channelId;
  const inSettings = !!useMatch('/app/settings/*');
  const onInvite = !!useMatch('/invite/:code');
  const onDiscover = !!useMatch('/app/discover');
  const onUnreads = !!useMatch('/app/unreads');
  const onTemplate = !!useMatch('/template/:code');
  const server = useServer(serverId ?? '', serverId !== undefined).data;
  const dm = useDms(dmId !== undefined).data?.find((c) => c.id === dmId);
  const channel = server?.channels.find((c) => c.id === channelId);
  if (serverId) {
    const area = server?.name ?? '';
    return { area, place: channel ? `${isTextChannelType(channel.type) ? '#' : ''}${channel.name} | ${area}` : area };
  }
  let area = t('friends.title');
  if (dmId) area = dm ? dmName(dm, me.id) : '';
  else if (inSettings) area = t('settings.title');
  else if (onInvite) area = t('invitePage.title');
  else if (onDiscover) area = t('page.title', { ns: 'discovery' });
  else if (onUnreads) area = t('unreads.title', { ns: 'reading' });
  else if (onTemplate) area = t('template.pageTitle', { ns: 'discovery' });
  return { area, place: area };
}

// Tab title: where you are, then the app name; "(3) " in front with mentions, "• " with only unread messages.
function useDocumentTitle() {
  const { t } = useTranslation();
  const states = useEffectiveUnread();
  const mentions = states?.reduce((sum, s) => sum + s.mentionCount, 0) ?? 0;
  const unread = states?.some(isUnread) ?? false;
  const { place } = usePlace();
  const prefix = mentions > 0 ? `(${mentions}) ` : unread ? '• ' : '';
  const title = `${prefix}${place ? `${place} | ` : ''}${t('common.appName')}`;
  useEffect(() => {
    document.title = title;
  }, [title]);
}

function Session() {
  const me = useCurrentUser();
  useRealtime(me);
  useIdleReporting();
  useDocumentTitle();
  useEffect(rejoinAfterReload, []);
  useEffect(prefetchDenoiser, []);
  return null;
}

export function RateLimitNotice() {
  const { t } = useTranslation();
  if (!useRateLimited()) return null;
  return (
    <p role="status" className="shrink-0 border-b border-border bg-raised px-4 py-1 text-center text-sm text-muted">
      {t('shell.rateLimited')}
    </p>
  );
}

// Replaces the whole app when the session can't be loaded (API down, or still rate-limited after retries).
export function LoadError({ message, pending, onRetry }: { message: string; pending: boolean; onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <main className="flex h-full items-center justify-center bg-canvas px-4">
      <div className="flex w-full max-w-sm flex-col items-center gap-4 rounded-lg border border-border bg-surface px-6 py-8 text-center">
        <span aria-hidden className="sis-logo sis-logo-mark block size-10 text-accent" />
        <div role="alert">
          <h1 className="text-lg font-semibold">{t('shell.loadFailed')}</h1>
          <p className="mt-1 text-sm text-muted">{message}</p>
        </div>
        <button type="button" className={primaryButton} disabled={pending} onClick={onRetry}>
          {t('actions.retry')}
        </button>
      </div>
    </main>
  );
}

export function RequireAuth() {
  const me = useMe().data;
  const status = useAuthStatus();
  const { pathname, search } = useLocation();
  if (!me) {
    const next = pathname === '/app' ? '' : `?next=${encodeURIComponent(pathname + search)}`;
    return <Navigate to={`/login${next}`} replace />;
  }
  if (status.isPending) return <div className="h-full" aria-busy="true" />;
  // The API refuses everything else until the address is verified and the terms accepted.
  const gate = status.data?.emailEnabled && !me.emailVerified ? <VerifyEmailGate /> : !me.termsAccepted ? <TermsGate /> : null;
  return (
    <CurrentUserContext value={me}>
      {gate ?? (
        <>
          <Session />
          <IncomingCall />
          <CameraPrompt />
          <CreateThreadDialogHost />
          <CreatePollDialogHost />
          <InteractionModalHost />
          <NoticeStack>
            <EventReminders />
            <MessageNotices />
          </NoticeStack>
          <StageNotifications />
          <Outlet />
        </>
      )}
    </CurrentUserContext>
  );
}

const iconButton =
  'flex size-8 items-center justify-center rounded-md text-muted transition-colors duration-(--sis-duration-fast) hover:bg-text/7 hover:text-text disabled:opacity-60';

function UserPanel() {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const openSettings = useOpenSettings();
  const update = useUpdateProfile();
  const customStatus = activeCustomStatus(me.customStatus);
  const error = update.error;
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  const [cardAnchor, setCardAnchor] = useState<HTMLElement | null>(null);
  const clipboard = useCopy();
  const items: MenuItem[] = [
    ...userStatuses.map((status) => ({
      label: t(`status.${status}`),
      icon: <PresenceDot presence={presenceOf(status)} />,
      checked: me.status === status,
      onSelect: () => update.mutate({ status }),
    })),
    {
      label: customStatus ? t('status.editCustom') : t('status.setCustom'),
      icon: <SmileIcon />,
      separatorBefore: true,
      onSelect: () => setCustomOpen(true),
    },
    ...(customStatus
      ? [{ label: t('status.clearCustom'), icon: <CloseIcon />, onSelect: () => update.mutate({ customStatus: null }) }]
      : []),
    {
      label: t('status.editProfile'),
      icon: <UserIcon />,
      separatorBefore: true,
      onSelect: () => openSettings('profile'),
    },
    { label: t('feedback.open'), icon: <PencilIcon />, onSelect: () => setFeedbackOpen(true) },
    { label: t('copyId', { ns: 'profiles' }), icon: <IdIcon />, separatorBefore: true, onSelect: () => void clipboard.copy('id', me.id) },
  ];
  const contextMenu = useContextMenu(t('status.menu'), () => items);

  return (
    <section aria-label={t('shell.userPanel')}>
      {contextMenu.menu}
      {clipboard.error && <ErrorDialog message={clipboard.error} onClose={clipboard.reset} />}
      {error && (
        <div className="px-3 pt-2">
          <FormError message={error.message} />
        </div>
      )}
      <div className="flex h-13 items-center gap-0.5 px-1.5">
        <div className="min-w-0 flex-1" {...contextMenu.handlers}>
          <button
            type="button"
            aria-haspopup="dialog"
            aria-expanded={!!cardAnchor}
            onClick={(e) => setCardAnchor(cardAnchor ? null : e.currentTarget)}
            className="flex w-full min-w-0 items-center gap-2 rounded-md px-1 py-1 text-left transition-colors duration-(--sis-duration-fast) hover:bg-text/7 aria-expanded:bg-text/7"
          >
            <Avatar user={me} presence={presenceOf(me.status)} ring="raised" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm leading-tight font-semibold">{displayNameOf(me)}</span>
              <span className="block truncate text-xs text-faint">{customStatus?.text ?? t(`status.${me.status}`)}</span>
            </span>
          </button>
          {cardAnchor && <UserCard user={me} anchor={cardAnchor} side="up" onClose={() => setCardAnchor(null)} />}
        </div>
        <span className="flex items-center gap-0.5">
          <AudioToggles variant="panel" />
        </span>
        <SettingsLink section="profile" className={iconButton} aria-label={t('settings.title')} title={t('settings.title')}>
          <GearIcon />
        </SettingsLink>
      </div>
      {feedbackOpen && <FeedbackDialog onClose={() => setFeedbackOpen(false)} />}
      {customOpen && <CustomStatusDialog onClose={() => setCustomOpen(false)} />}
    </section>
  );
}

export interface ShellContext {
  openNav: () => void;
  openAddServer: () => void;
}

// Below md the server rail and channel column live in a drawer; page headers render this to open it.
export function MenuButton() {
  const { t } = useTranslation();
  const { openNav } = useOutletContext<ShellContext>();
  return (
    <button type="button" className={`${iconButton} -ml-2 md:hidden`} aria-label={t('shell.openMenu')} onClick={openNav}>
      <MenuIcon />
    </button>
  );
}

const railDmLimit = 5;

// DMs with unread messages sit under the home button, newest first, so new messages show from anywhere.
function UnreadDmLinks() {
  const me = useCurrentUser();
  const dms = useVisibleDms(useDms().data);
  const states = useEffectiveUnread();
  const unread = (dms ?? [])
    .filter((channel) => !isOrphanDm(channel, me.id))
    .flatMap((channel) => {
      const state = states?.find((s) => s.channelId === channel.id);
      return state && isUnread(state) ? [{ channel, state }] : [];
    })
    .sort((a, b) => (b.state.lastMessageId ?? '').localeCompare(a.state.lastMessageId ?? ''))
    .slice(0, railDmLimit);
  return unread.map(({ channel, state }) => {
    const [other] = otherRecipients(channel, me.id);
    return (
      <DmContextMenu key={channel.id} channel={channel}>
        <RailLink to={`/app/dm/${channel.id}`} label={dmName(channel, me.id)} unread mentions={state.mentionCount}>
          {channel.type === 'DM' && other ? (
            <span className="flex size-12 items-center justify-center [&>span]:size-12">
              <Avatar user={other} size="chat" />
            </span>
          ) : (
            <span className="flex size-12 items-center justify-center bg-raised">
              <UsersIcon />
            </span>
          )}
        </RailLink>
      </DmContextMenu>
    );
  });
}

const railButton =
  'flex size-12 shrink-0 items-center justify-center rounded-squircle bg-raised text-muted transition-colors duration-(--sis-duration-fast) hover:bg-hover hover:text-accent';

function ServerRail({ onAdd }: { onAdd: () => void }) {
  const { t } = useTranslation();
  const servers = useServers();
  const rail = useServerRail();
  const home = useHomeBadge();
  const inServer = !!useMatch('/app/servers/*');
  const discovering = !!useMatch('/app/discover');
  const addTip = useRailTip(t('shell.addServer'));
  const downloadTip = useRailTip(t('landing.download.title'));
  const [downloading, setDownloading] = useState(false);
  return (
    <nav aria-label={t('shell.servers')} className="sis-layer flex w-18 shrink-0 flex-col items-center gap-2 overflow-y-auto bg-surface pt-3 pb-3">
      {/* Unread DMs sit right below with their own counts; the button counts only friend requests. */}
      <RailLink to="/app" active={!inServer && !discovering} label={t('shell.home')} unread={home.unread} mentions={home.requests} fill>
        <ChatIcon />
      </RailLink>
      <UnreadDmLinks />
      <div className="h-px w-8 shrink-0 bg-field-border/40" />
      <RailServers />
      {(servers.isError || rail.isError) && (
        <button
          type="button"
          title={(servers.error ?? rail.error)?.message}
          aria-label={t('shell.serversFailed')}
          onClick={() => {
            void servers.refetch();
            void rail.refetch();
          }}
          className="flex size-12 shrink-0 items-center justify-center rounded-squircle border border-danger text-danger"
        >
          !
        </button>
      )}
      <button
        type="button"
        aria-label={t('shell.addServer')}
        {...addTip.handlers}
        onClick={onAdd}
        className={railButton}
      >
        <PlusIcon />
        {addTip.tip}
      </button>
      <RailLink to="/app/discover" label={t('page.title', { ns: 'discovery' })} fill>
        <CompassIcon />
      </RailLink>
      {!isDesktop && (
        <button
          type="button"
          aria-label={t('landing.download.title')}
          {...downloadTip.handlers}
          onClick={() => setDownloading(true)}
          className={railButton}
        >
          <DownloadIcon />
          {downloadTip.tip}
        </button>
      )}
      {downloading && <DownloadDialog onClose={() => setDownloading(false)} />}
    </nav>
  );
}

// Where closing the user settings goes back to: the last app page opened before them.
let settingsReturnPath = '/app';
export const settingsReturn = () => settingsReturnPath;

const voiceActions: readonly string[] = keybindGroups.voice;

const settingsPatterns = [
  '/app/settings/*',
  '/app/servers/:serverId/settings/*',
  '/app/servers/:serverId/channels/:channelId/settings/*',
  '/app/servers/:serverId/categories/:categoryId/settings/*',
];
const isSettingsPath = (pathname: string) => settingsPatterns.some((pattern) => matchPath(pattern, pathname));

// The app's pages without the settings routes (main.tsx); a settings overlay keeps the page it was
// opened from rendered behind it, as Discord does.
let settingsBackgroundRoutes: RouteObject[] = [];
export function setSettingsBackgroundRoutes(routes: RouteObject[]) {
  settingsBackgroundRoutes = routes;
}

export function AppShell() {
  const { t } = useTranslation();
  const location = useLocation();
  const settingsPage = isSettingsPath(location.pathname);
  if (!settingsPage) settingsReturnPath = location.pathname + location.search;
  const [navOpen, setNavOpen] = useState(false);
  const [addingServer, setAddingServer] = useState(false);
  const [switching, setSwitching] = useState(false);
  const connectionLost = useConnectionLost();

  // Over the app only Sisoda's own menus open; text fields and selected text keep the browser's.
  useEffect(() => {
    function onContextMenu(e: MouseEvent) {
      if (!keepsNativeMenu(e.target)) e.preventDefault();
    }
    document.addEventListener('contextmenu', onContextMenu);
    return () => document.removeEventListener('contextmenu', onContextMenu);
  }, []);

  const navigate = useNavigate();
  const drawerRef = useRef<HTMLDivElement>(null);
  // Rebindable shortcuts (keybinds.ts): the switcher, mute and deafen, walking channels and servers.
  const appearance = useAppearance();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  useEffect(() => {
    function walk(servers: boolean, step: 1 | -1, e: KeyboardEvent) {
      const scope = drawerRef.current?.querySelector(servers ? 'nav' : 'aside');
      const links = [...(scope?.querySelectorAll<HTMLAnchorElement>(servers ? 'a[href^="/app/servers/"], a[href="/app"]' : 'a[data-nav-item]') ?? [])];
      const next = walkTarget(
        links.map((link) => link.getAttribute('href') ?? ''),
        window.location.pathname,
        step,
      );
      if (!next) return;
      e.preventDefault();
      navigate(next);
    }
    function onKeyDown(e: KeyboardEvent) {
      const action = actionFor(appearance, e);
      if (!action) return;
      if (action === 'previousChannel' || action === 'nextChannel') return walk(false, action === 'nextChannel' ? 1 : -1, e);
      if (action === 'previousServer' || action === 'nextServer') return walk(true, action === 'nextServer' ? 1 : -1, e);
      if (action === 'quickSwitcher') setSwitching((open) => !open);
      else if (action === 'shortcuts') setShortcutsOpen((open) => !open);
      else if (action === 'toggleMute') toggleMute();
      else if (action === 'toggleDeafen') toggleDeafen();
      else if (action === 'inbox') navigate({ search: '?inbox=unread' });
      else {
        // Behind a dialog or the settings window only the voice shortcuts still apply.
        const overlay = !!document.querySelector('dialog[open]') || !!drawerRef.current?.inert;
        if (e.repeat || (overlay && !voiceActions.includes(action)) || !runKeybind(action)) return;
      }
      e.preventDefault();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [navigate, appearance]);
  const backgroundPath = settingsReturnPath.split('?')[0]!;
  const serverId =
    useMatch('/app/servers/:serverId/*')?.params.serverId ??
    (settingsPage ? matchPath('/app/servers/:serverId/*', backgroundPath)?.params.serverId : undefined);
  // Settings render as an overlay panel from the outlet; the app behind stays visible but unreachable.
  // All match hooks run on every render; `||` between the calls would skip some and change the hook order.
  const userSettings = useMatch('/app/settings/*');
  const serverSettings = useMatch('/app/servers/:serverId/settings/*');
  const channelSettings = useMatch('/app/servers/:serverId/channels/:channelId/settings/*');
  const categorySettings = useMatch('/app/servers/:serverId/categories/:categoryId/settings/*');
  // A /app/settings/<section> link opens the window through OpenSettings; keeping it up meanwhile
  // stops it from closing and reopening on every tab.
  const linkedSection = userSettings?.params['*'];
  const settingsSection =
    settingsOf(location.state) ?? (linkedSection !== undefined && !linkedSection.includes('/') ? linkedSection || 'profile' : null);
  const settingsOpen = !!settingsSection || !!userSettings || !!serverSettings || !!channelSettings || !!categorySettings;
  const drawerOpen = navOpen && !settingsOpen;

  // A switched page fades in instead of snapping; reduced motion keeps the snap.
  const mainRef = useRef<HTMLElement>(null);
  const pagePath = settingsPage ? null : location.pathname;
  useEffect(() => {
    if (!pagePath || document.documentElement.hasAttribute('data-reduced-motion')) return;
    mainRef.current?.animate([{ opacity: 0.55 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' });
  }, [pagePath]);

  const navTrigger = useRef<Element | null>(null);

  useEffect(() => {
    if (!navOpen) return;
    navTrigger.current = document.activeElement;
    drawerRef.current?.querySelector<HTMLElement>('[aria-current="page"], a, button')?.focus();
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !escapeHandledElsewhere(e)) setNavOpen(false);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      const focusLost = document.activeElement === document.body || drawerRef.current?.contains(document.activeElement);
      if (focusLost && navTrigger.current instanceof HTMLElement && navTrigger.current.isConnected) {
        navTrigger.current.focus();
      }
    };
  }, [navOpen]);

  const context: ShellContext = { openNav: () => setNavOpen(true), openAddServer: () => setAddingServer(true) };
  // "/" matches only the catch-all, so nothing renders behind when no settings page is open.
  const background = useRoutes(
    [
      ...settingsBackgroundRoutes.map((route) => ({ ...route, element: <Outlet context={context} /> })),
      { path: '*', element: null },
    ],
    settingsPage ? settingsReturnPath : '/',
  );

  const serverName = useServers().data?.find((server) => server.id === serverId)?.name;
  const { area } = usePlace();

  useEffect(() => {
    syncTitleBar();
    return syncTitleBar;
  }, []);

  return (
    <div className="sis-layer flex h-full flex-col bg-surface">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-accent focus:px-3 focus:py-2 focus:text-accent-fg"
      >
        {t('shell.skipToContent')}
      </a>
      {/* The window's title bar in the desktop app; page headers name the place for screen readers. */}
      <div className="sis-titlebar relative hidden h-8 shrink-0 items-center justify-center px-4 text-xs font-medium text-muted desktop:flex">
        <span aria-hidden className="sis-logo sis-logo-mark absolute top-1.5 left-5 size-6 text-accent" />
        <DesktopNavButtons />
        <span aria-hidden className="truncate">{area}</span>
      </div>
      <StreamerModeBar />
      <DesktopOverlaySync />
      <KeybindListeners channelColumn={() => drawerRef.current?.querySelector('aside') ?? null} />
      {connectionLost && (
        <p role="alert" className="shrink-0 bg-warning px-4 py-1 text-center text-sm font-medium text-accent-fg">
          {t('shell.connectionLost')}
        </p>
      )}
      {!connectionLost && <RateLimitNotice />}
      <div className="flex min-h-0 flex-1">
        {drawerOpen && (
          <button
            type="button"
            aria-label={t('shell.closeMenu')}
            className="fixed inset-0 z-10 bg-sunken/70 md:hidden"
            onClick={() => setNavOpen(false)}
          />
        )}
        <div
          ref={drawerRef}
          inert={settingsOpen}
          className={`sis-layer fixed inset-y-0 left-0 z-20 flex max-w-[85vw] flex-col bg-surface transition-transform duration-150 md:static md:z-auto md:max-w-none md:translate-x-0 md:transition-none ${
            drawerOpen ? 'translate-x-0' : 'invisible -translate-x-full md:visible'
          }`}
        >
          <div className="flex min-h-0 flex-1">
            <ServerRail onAdd={context.openAddServer} />
            {/* Picking a channel (even the current one) closes the drawer; switching servers keeps it open. */}
            <aside
              aria-label={serverName ?? t('shell.channelColumn')}
              className="sis-layer flex w-75 min-w-0 flex-col bg-surface md:shrink-0 md:rounded-tl-xl md:border-t md:border-l md:border-border"
              onClick={(e) => {
                if (e.target instanceof Element && e.target.closest('a')) setNavOpen(false);
              }}
            >
              {serverId ? (
                <ServerSidebar key={serverId} serverId={serverId} />
              ) : (
                <HomeSidebar
                  onFind={() => {
                    setNavOpen(false);
                    setSwitching(true);
                  }}
                />
              )}
            </aside>
          </div>
          {/* One floating card under the server rail and the channel column: the call on top, you below. */}
          <div className="w-0 min-w-full shrink-0 p-2 pt-0">
            <div className="flex flex-col rounded-lg border border-border bg-raised">
              <VoicePanel />
              <UserPanel />
            </div>
          </div>
        </div>

        <main ref={mainRef} id="main" tabIndex={-1} className="sis-layer relative flex min-w-0 flex-1 flex-col bg-canvas outline-none md:border-t md:border-l md:border-border" inert={drawerOpen || settingsOpen}>
          <RoomWatchPlayer />
          <RightPanelHost>
            {background}
            <Outlet context={context} />
            {settingsSection && <SettingsLayout section={settingsSection} />}
          </RightPanelHost>
        </main>
      </div>
      {addingServer && <AddServerDialog onClose={() => setAddingServer(false)} />}
      {switching && <QuickSwitcher onClose={() => setSwitching(false)} />}
      {shortcutsOpen && <ShortcutsDialog onClose={() => setShortcutsOpen(false)} />}
    </div>
  );
}
