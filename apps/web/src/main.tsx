import './zodConfig';
import './i18n';
import './index.css';
import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, Suspense, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Navigate, Outlet, useLocation, type RouteObject } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { queryClient, useMe } from './api';
import { adoptDeviceAppearance, applyAppearance, currentAppearance } from './appearance';
import { CookieConsent } from './consent';
import { desktop, isDesktop } from './desktop';
import { ForgotPassword, ResetPassword, VerifyEmail } from './pages/account';
import { AccountSettings, ConfirmEmailChange, DevicesSettings, PrivacySettings } from './pages/security';
import { AuthLayout, Login, PublicAuthLayout, Register } from './pages/auth';
import { DmView } from './pages/dms';
import { FriendsPage } from './pages/friends';
import { AdminReportSettings, OpenSettings, RegistrationCodeSettings, setSettingsPages } from './pages/settings';
import { KeybindSettings } from './pages/keybinds';
import { AccessibilitySettings, AppearanceSettings, MediaSettings } from './pages/looks';
import { ActivitySettings } from './pages/activity';
import { NotificationSettings, ProfileSettings } from './pages/profile';
import { VoiceSettings } from './voice/VoiceSettings';
import { DesktopSettings, DesktopUpdateNotice } from './pages/desktopSettings';
import { StreamerSettings } from './pages/streamerSettings';
import { ChannelView, EventsRoute, ServerIndex, ServerLayout } from './pages/server';
import { MyBansSettings, ServerAppealSettings, ServerSafetySettings } from './pages/safety';
import { ChannelsRolesRoute, ServerGuideRoute, ServerOnboardingSettings } from './pages/onboarding';
import { WikiRoute } from './pages/wiki';
import { ServerRitualSettings } from './pages/rituals';
import { DiscoveryPage, ServerDiscoverySettings } from './pages/discovery';
import { ServerStickerSettings } from './pages/stickers';
import { ServerSoundboardSettings } from './voice/soundboard';
import { AppShell, LoadError, RateLimitNotice, RequireAuth, setSettingsBackgroundRoutes } from './pages/shell';
import { registerServiceWorker, UpdateNotice } from './pwa';
import { lazyNamed } from './ui';

// Pages away from the chat load on first visit. React.lazy rather than the route `lazy` option: the
// settings overlay renders the app routes again through useRoutes, which ignores `lazy`.
const adminPages = () => import('./pages/admin');
const AdminFeedbackSettings = lazyNamed(adminPages, 'AdminFeedbackSettings');
const AdminOverviewSettings = lazyNamed(adminPages, 'AdminOverviewSettings');
const AdminServerSettings = lazyNamed(adminPages, 'AdminServerSettings');
const AdminUserSettings = lazyNamed(adminPages, 'AdminUserSettings');
const AuthorizePage = lazyNamed(() => import('./pages/authorize'), 'AuthorizePage');
const developerPages = () => import('./pages/developer');
const ApplicationBot = lazyNamed(developerPages, 'ApplicationBot');
const ApplicationCommands = lazyNamed(developerPages, 'ApplicationCommands');
const ApplicationGeneral = lazyNamed(developerPages, 'ApplicationGeneral');
const ApplicationInstall = lazyNamed(developerPages, 'ApplicationInstall');
const ApplicationOAuth = lazyNamed(developerPages, 'ApplicationOAuth');
const ApplicationLayout = lazyNamed(developerPages, 'ApplicationLayout');
const ApplicationList = lazyNamed(developerPages, 'ApplicationList');
const ApplicationServers = lazyNamed(developerPages, 'ApplicationServers');
const DeveloperPortal = lazyNamed(developerPages, 'DeveloperPortal');
const DeveloperDocs = lazyNamed(() => import('./pages/developerDocs'), 'DeveloperDocs');
const legalPages = () => import('./pages/legal');
const ArchivedLegalPage = lazyNamed(legalPages, 'ArchivedLegalPage');
const LegalPage = lazyNamed(legalPages, 'LegalPage');
const PoliciesPage = lazyNamed(legalPages, 'PoliciesPage');
const connectionPages = () => import('./pages/connections');
const ConnectionCallback = lazyNamed(connectionPages, 'ConnectionCallback');
const ConnectionSettings = lazyNamed(connectionPages, 'ConnectionSettings');
const InvitePage = lazyNamed(() => import('./pages/invite'), 'InvitePage');
const channelSettingsPages = () => import('./pages/channelSettings');
const CategoryGeneralSettings = lazyNamed(channelSettingsPages, 'CategoryGeneralSettings');
const CategoryPermissionSettings = lazyNamed(channelSettingsPages, 'CategoryPermissionSettings');
const ChannelGeneralSettings = lazyNamed(channelSettingsPages, 'ChannelGeneralSettings');
const ChannelPermissionSettings = lazyNamed(channelSettingsPages, 'ChannelPermissionSettings');
const ChannelWebhookSettings = lazyNamed(channelSettingsPages, 'ChannelWebhookSettings');
const ChannelForumSettings = lazyNamed(channelSettingsPages, 'ChannelForumSettings');
const ChannelFollowSettingsRoute = lazyNamed(channelSettingsPages, 'ChannelFollowSettingsRoute');
const ScopeSettingsLayout = lazyNamed(channelSettingsPages, 'ScopeSettingsLayout');
const serverSettingsPages = () => import('./pages/serverSettings');
const ServerAuditLog = lazyNamed(serverSettingsPages, 'ServerAuditLog');
const ServerBanSettings = lazyNamed(serverSettingsPages, 'ServerBanSettings');
const ServerEmojiSettings = lazyNamed(serverSettingsPages, 'ServerEmojiSettings');
const ServerGeneralSettings = lazyNamed(serverSettingsPages, 'ServerGeneralSettings');
const ServerInviteSettings = lazyNamed(serverSettingsPages, 'ServerInviteSettings');
const ServerMemberSettings = lazyNamed(serverSettingsPages, 'ServerMemberSettings');
const ServerOwnershipSettings = lazyNamed(serverSettingsPages, 'ServerOwnershipSettings');
const ServerReportSettings = lazyNamed(serverSettingsPages, 'ServerReportSettings');
const ServerRoleSettings = lazyNamed(serverSettingsPages, 'ServerRoleSettings');
const ServerSettingsLayout = lazyNamed(serverSettingsPages, 'ServerSettingsLayout');
const ServerIntegrationSettings = lazyNamed(() => import('./pages/webhooks'), 'ServerIntegrationSettings');
const ServerExportSettings = lazyNamed(() => import('./pages/serverExport'), 'ServerExportSettings');
const ServerDiscordImportSettings = lazyNamed(() => import('./pages/discordHistory'), 'ServerDiscordImportSettings');
const ServerInsightsSettings = lazyNamed(() => import('./pages/insights'), 'ServerInsightsSettings');
const ServerAutoModSettings = lazyNamed(() => import('./pages/automod'), 'ServerAutoModSettings');
const UnreadsPage = lazyNamed(() => import('./pages/unreads'), 'UnreadsPage');
const templatePages = () => import('./pages/templates');
const ServerTemplateSettings = lazyNamed(templatePages, 'ServerTemplateSettings');
const TemplatePage = lazyNamed(templatePages, 'TemplatePage');

applyAppearance(currentAppearance());

function SessionGate() {
  const me = useMe();
  useEffect(() => {
    if (!me.isPending) desktop?.ready();
  }, [me.isPending]);
  const user = me.data;
  const appearance = user?.preferences.appearance;
  useEffect(() => {
    if (appearance) applyAppearance(appearance);
  }, [appearance]);
  // Only acts while the old per-device keys exist, so this runs its course once.
  useEffect(() => {
    if (user) adoptDeviceAppearance(user);
  }, [user]);
  if (me.isPending) {
    return (
      <div className="h-full" aria-busy="true">
        <RateLimitNotice />
      </div>
    );
  }
  if (me.isError) return <LoadError message={me.error.message} pending={me.isFetching} onRetry={() => void me.refetch()} />;
  return <Outlet />;
}

// Addresses from before the routes were English; links to them were shared and emailed.
const legacyRoots: Record<string, string> = {
  giris: '/login',
  kayit: '/register',
  'sifremi-unuttum': '/forgot-password',
  'eposta-dogrula': '/verify-email',
  'sifre-sifirla': '/reset-password',
  gizlilik: '/privacy',
  'kullanim-sartlari': '/terms',
  gelistirici: '/developers/docs',
  davet: '/invite',
  arkadaslar: '/app/friends',
  dm: '/app/dm',
  sunucu: '/app/servers',
  ayarlar: '/app/settings',
};
const legacySegments: Record<string, string> = {
  kanal: 'channels',
  kategori: 'categories',
  ayarlar: 'settings',
  konu: 'threads',
  etkinlikler: 'events',
  izinler: 'permissions',
  webhooklar: 'webhooks',
  davetler: 'invites',
  roller: 'roles',
  uyeler: 'members',
  yasaklar: 'bans',
  'denetim-kaydi': 'audit-log',
  emojiler: 'emojis',
  raporlar: 'reports',
  entegrasyonlar: 'integrations',
  sahiplik: 'ownership',
  profil: 'profile',
  hesap: 'account',
  bildirimler: 'notifications',
  ses: 'voice',
  'kayit-kodlari': 'registration-codes',
};

function LegacyRedirect() {
  const { pathname, search, hash } = useLocation();
  const [root = '', ...rest] = pathname.split('/').filter(Boolean);
  // Only server and settings paths have translated segments; invite codes and ids stay as they are.
  const segments = root === 'sunucu' || root === 'ayarlar' ? rest.map((segment) => legacySegments[segment] ?? segment) : rest;
  const query = new URLSearchParams(search);
  const code = query.get('kod');
  if (code !== null) {
    query.delete('kod');
    query.set('code', code);
  }
  const queryString = query.toString();
  const to = [legacyRoots[root], ...segments].join('/') + (queryString ? `?${queryString}` : '') + hash;
  return <Navigate to={to} replace />;
}

const routes: RouteObject[] = [
  isDesktop
    ? { path: '/', element: <Navigate to="/app" replace /> }
    : { path: '/', lazy: async () => ({ Component: (await import('./pages/landing')).Landing }) },
  // Legal pages stay readable even when the API is down.
  { path: 'download', lazy: async () => ({ Component: (await import('./pages/landing')).Landing }) },
  { path: 'privacy', element: <LegalPage doc="privacy" /> },
  { path: 'terms', element: <LegalPage doc="terms" /> },
  { path: 'cookies', element: <LegalPage doc="cookies" /> },
  { path: 'support', element: <LegalPage doc="support" /> },
  { path: 'guidelines', element: <LegalPage doc="guidelines" /> },
  { path: 'developers/policy', element: <LegalPage doc="developers-policy" /> },
  { path: 'licenses', element: <LegalPage doc="licenses" /> },
  { path: 'policies', Component: PoliciesPage },
  { path: 'policies/:doc/:date', Component: ArchivedLegalPage },
  { path: 'developers/docs', Component: DeveloperDocs },
  { path: 'ayarlar/gelistirici', element: <Navigate to="/developers" replace /> },
  ...Object.keys(legacyRoots).map((root) => ({ path: `${root}/*`, Component: LegacyRedirect })),
  {
    Component: SessionGate,
    children: [
      {
        Component: AuthLayout,
        children: [
          { path: 'login', Component: Login },
          { path: 'register', Component: Register },
          { path: 'forgot-password', Component: ForgotPassword },
        ],
      },
      {
        Component: PublicAuthLayout,
        children: [
          { path: 'verify-email', Component: VerifyEmail },
          { path: 'confirm-email', Component: ConfirmEmailChange },
          { path: 'reset-password', Component: ResetPassword },
        ],
      },
      {
        Component: RequireAuth,
        children: [
          {
            path: 'developers',
            Component: DeveloperPortal,
            children: [
              { index: true, element: <Navigate to="applications" replace /> },
              { path: 'applications', Component: ApplicationList },
              {
                path: 'applications/:botId',
                Component: ApplicationLayout,
                children: [
                  { index: true, Component: ApplicationGeneral },
                  { path: 'bot', Component: ApplicationBot },
                  { path: 'commands', Component: ApplicationCommands },
                  { path: 'oauth2', Component: ApplicationOAuth },
                  { path: 'install', Component: ApplicationInstall },
                  { path: 'servers', Component: ApplicationServers },
                ],
              },
            ],
          },
          { path: 'oauth2/authorize', Component: AuthorizePage },
          {
            Component: AppShell,
            children: [
              { path: 'invite/:code', Component: InvitePage },
              { path: 'template/:code', Component: TemplatePage },
              {
                path: 'app',
                children: [
                  { index: true, Component: FriendsPage },
                  { path: 'friends', Component: FriendsPage },
                  { path: 'discover', Component: DiscoveryPage },
                  { path: 'unreads', Component: UnreadsPage },
                  { path: 'dm/:channelId', Component: DmView },
                  {
                    path: 'servers/:serverId',
                    Component: ServerLayout,
                    children: [
                      { index: true, Component: ServerIndex },
                      { path: 'events', Component: EventsRoute },
                      { path: 'guide', Component: ServerGuideRoute },
                      { path: 'wiki', Component: WikiRoute },
                      { path: 'wiki/:slug', Component: WikiRoute },
                      { path: 'channels-roles', Component: ChannelsRolesRoute },
                      { path: ':channelId', Component: ChannelView },
                      { path: ':channelId/threads/:threadId', Component: ChannelView },
                    ],
                  },
                  {
                    path: 'servers/:serverId/settings',
                    Component: ServerSettingsLayout,
                    children: [
                      { index: true, Component: ServerGeneralSettings },
                      { path: 'invites', Component: ServerInviteSettings },
                      { path: 'roles', Component: ServerRoleSettings },
                      { path: 'members', Component: ServerMemberSettings },
                      { path: 'bans', Component: ServerBanSettings },
                      { path: 'audit-log', Component: ServerAuditLog },
                      { path: 'emojis', Component: ServerEmojiSettings },
                      { path: 'stickers', Component: ServerStickerSettings },
                      { path: 'soundboard', Component: ServerSoundboardSettings },
                      { path: 'reports', Component: ServerReportSettings },
                      { path: 'automod', Component: ServerAutoModSettings },
                      { path: 'template', Component: ServerTemplateSettings },
                      { path: 'discord-import', Component: ServerDiscordImportSettings },
                      { path: 'discovery', Component: ServerDiscoverySettings },
                      { path: 'onboarding', Component: ServerOnboardingSettings },
                      { path: 'rituals', Component: ServerRitualSettings },
                      { path: 'safety', Component: ServerSafetySettings },
                      { path: 'insights', Component: ServerInsightsSettings },
                      { path: 'appeals', Component: ServerAppealSettings },
                      { path: 'integrations', Component: ServerIntegrationSettings },
                      { path: 'ownership', Component: ServerOwnershipSettings },
                      { path: 'export', Component: ServerExportSettings },
                    ],
                  },
                  {
                    path: 'servers/:serverId/channels/:channelId/settings',
                    element: <ScopeSettingsLayout kind="channel" />,
                    children: [
                      { index: true, Component: ChannelGeneralSettings },
                      { path: 'permissions', Component: ChannelPermissionSettings },
                      { path: 'webhooks', Component: ChannelWebhookSettings },
                      { path: 'forum', Component: ChannelForumSettings },
                      { path: 'follows', Component: ChannelFollowSettingsRoute },
                    ],
                  },
                  {
                    path: 'servers/:serverId/categories/:categoryId/settings',
                    element: <ScopeSettingsLayout kind="category" />,
                    children: [
                      { index: true, Component: CategoryGeneralSettings },
                      { path: 'permissions', Component: CategoryPermissionSettings },
                    ],
                  },
                  {
                    // Settings open as a window over the page (shell.tsx); these paths only open it.
                    path: 'settings',
                    children: [
                      { path: 'connections/callback/:provider', Component: ConnectionCallback },
                      { path: ':section?', Component: OpenSettings },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
];

// The app's pages without the settings overlays, so a settings page can keep the page it was opened
// from rendered behind it.
function findAppRoute(list: RouteObject[]): RouteObject | undefined {
  for (const route of list) {
    if (route.path === 'app') return route;
    const found = route.children && findAppRoute(route.children);
    if (found) return found;
  }
}
const appRoute = findAppRoute(routes)!;
setSettingsBackgroundRoutes([
  { path: 'app', children: appRoute.children!.filter((child) => !child.path?.endsWith('settings')) },
]);

setSettingsPages({
  appearance: AppearanceSettings,
  accessibility: AccessibilitySettings,
  media: MediaSettings,
  keybinds: KeybindSettings,
  activity: ActivitySettings,
  connections: ConnectionSettings,
  profile: ProfileSettings,
  notifications: NotificationSettings,
  voice: VoiceSettings,
  desktop: DesktopSettings,
  streamer: StreamerSettings,
  account: AccountSettings,
  privacy: PrivacySettings,
  devices: DevicesSettings,
  bans: MyBansSettings,
  'registration-codes': RegistrationCodeSettings,
  reports: AdminReportSettings,
  overview: AdminOverviewSettings,
  users: AdminUserSettings,
  servers: AdminServerSettings,
  feedback: AdminFeedbackSettings,
});

const router = createBrowserRouter(routes);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <Suspense fallback={<div className="h-full" aria-busy="true" />}>
        <RouterProvider router={router} />
      </Suspense>
    </QueryClientProvider>
    <UpdateNotice />
    <CookieConsent />
    {isDesktop && (
      <>
        <DesktopUpdateNotice />
        <div aria-hidden className="sis-drag-strip" />
      </>
    )}
  </StrictMode>,
);

desktop?.onOpenSettings(() => void router.navigate('/app/settings/desktop'));

registerServiceWorker();
