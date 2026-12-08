import { displayNameOf, isForumType, type Channel, type Activity, type CustomStatus, type Presence, type PublicUser, type ServerDetail } from '@sisoda/shared';
import { useMutation } from '@tanstack/react-query';
import { Suspense, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, Outlet, useLocation, useNavigate, useOutletContext, useParams } from 'react-router';
import { api, ApiError, queryClient } from '../api';
import { activeCustomStatus } from '../profile';
import {
  byRoleRank,
  displayName,
  firstTextChannel,
  lastChannel,
  rememberChannel,
  gradientText,
  memberColors,
  memberLooks,
  serverKeys,
  useMembers,
  useServer,
  type Member,
  type RoleLook,
} from '../servers';
import { BotBadge, Avatar, RoleIcon, ServerTagBadge, Dialog, DialogActions, escapeHandledElsewhere, FormError, lazyNamed, Menu, primaryButton, secondaryButton } from '../ui';
import { BellIcon, BookmarkIcon, ChannelTypeIcon, CrownIcon, MoreIcon, UsersIcon } from '../icons';
import { VoiceChannelView } from '../voice/VoiceChannelView';
import { MessagePane, PinIcon, PinsButton, useServerChatContext } from '../components/messages';
import { ChatContext, InlineMarkdown, MessageMarkdown } from '../components/messageContent';
import { NotificationSettingsDialog } from '../components/dialogs';
import { useLazyUserMenu } from '../components/userMenu';
import { AtIcon, CountBadge, InboxButtons, UnreadsIcon } from '../components/inbox';
import { RightPanel, isWide, useRightPanel, wideQuery } from '../components/rightPanel';
import { useUnreadsCount } from '../unread';
import { useAppearance } from '../appearance';
import { useKeybind } from '../keybinds';
import { ActivityStatus } from './activity';
import { MessageSearch } from '../components/search';
import { EventsPage } from '../components/events';
import { ThreadIcon, ThreadPanel, ThreadsButton } from '../components/threads';
import { ForumPostPanel, ForumView } from '../components/forums';
import { FollowButton, FollowDialog, FollowIcon } from '../components/announcements';
import { MenuButton, type ShellContext } from './shell';
import { UserCard } from '../components/userCard';
import { OnboardingDialog } from './onboarding';
import { AgeGate, RaidAlert } from './safety';

// Board and stage channels load when one is first opened. Forums stay eager: a post's right panel must
// register within a tick of opening (rightPanel.tsx), which a suspended panel would miss.
const StageChannelView = lazyNamed(() => import('../voice/StageChannelView'), 'StageChannelView');
const BoardView = lazyNamed(() => import('../components/boards'), 'BoardView');
const loading = <div className="h-full" aria-busy="true" />;

export type ServerOutletContext = ShellContext & { showRules: () => void; showOnboarding: () => void };

function useServerParam() {
  const { serverId = '' } = useParams();
  return serverId;
}

function PageHeader({ children }: { children?: ReactNode }) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
      <MenuButton />
      {children}
    </header>
  );
}

function RulesDialog({ server, onClose }: { server: ServerDetail; onClose: () => void }) {
  const { t } = useTranslation();
  const context = useServerChatContext(server.id);
  const accept = useMutation({
    mutationFn: () => api<void>(`/api/servers/${server.id}/accept-rules`, { method: 'POST' }),
    onSuccess: () => {
      queryClient.setQueryData<ServerDetail>(serverKeys.detail(server.id), (detail) => detail && { ...detail, rulesAccepted: true });
      onClose();
    },
  });
  return (
    <Dialog onClose={onClose} title={t('rules.title')} wide>
      {/* Focus starts on the rules so keyboard users can scroll them before the buttons. */}
      <div
        role="region"
        aria-label={t('rules.region')}
        tabIndex={0}
        autoFocus
        className="max-h-[55dvh] overflow-y-auto rounded-md border border-border bg-canvas px-3 py-2"
      >
        <ChatContext value={context}>
          <MessageMarkdown content={server.rulesText ?? ''} />
        </ChatContext>
      </div>
      <FormError message={accept.error?.message} />
      <DialogActions>
        <button type="button" className={secondaryButton} onClick={onClose}>
          {t('rules.later')}
        </button>
        <button type="button" className={primaryButton} disabled={accept.isPending} onClick={() => accept.mutate()}>
          {t('rules.accept')}
        </button>
      </DialogActions>
    </Dialog>
  );
}

export function ServerLayout() {
  const { t } = useTranslation();
  const serverId = useServerParam();
  const server = useServer(serverId);
  const shell = useOutletContext<ShellContext>();
  // Rules text the viewer chose to read later; the dialog comes back when the rules change.
  const [postponed, setPostponed] = useState<string | null>(null);
  // Onboarding closed for now; the composer offers it again.
  const [onboardingLater, setOnboardingLater] = useState(false);

  if (server.isError) {
    const gone = server.error instanceof ApiError && [400, 404].includes(server.error.status);
    if (gone) return <Navigate to="/app" replace state={{ notice: t('notices.serverGone') }} />;
    return (
      <>
        <PageHeader />
        <div className="flex flex-col items-start gap-3 px-4 py-6">
          <FormError message={server.error.message} />
          <button type="button" className={secondaryButton} onClick={() => server.refetch()}>
            {t('actions.retry')}
          </button>
        </div>
      </>
    );
  }
  if (!server.data) return <PageHeader />;
  const rules = server.data.rulesText;
  const rulesPending = !!rules && !server.data.rulesAccepted;
  const context: ServerOutletContext = {
    ...shell,
    showRules: () => setPostponed(null),
    showOnboarding: () => setOnboardingLater(false),
  };
  return (
    <>
      <RaidAlert server={server.data} />
      <Outlet context={context} />
      {rulesPending && postponed !== rules && <RulesDialog server={server.data} onClose={() => setPostponed(rules)} />}
      {!rulesPending && server.data.onboarding.pending && !onboardingLater && (
        <OnboardingDialog server={server.data} onClose={() => setOnboardingLater(true)} />
      )}
    </>
  );
}

// One person in a member list; clicking opens their card, a right click (or the server list's "..."
// button) their menu.
export function PersonRow({
  user,
  serverId,
  presence,
  customStatus,
  activities,
  badge,
  color,
  look,
  name,
  actions,
}: {
  user: PublicUser;
  activities?: Activity[] | undefined;
  // Set in a server's member list, which also shows the menu button.
  serverId?: string;
  presence: Presence | undefined;
  customStatus?: CustomStatus | null | undefined;
  badge?: string | undefined;
  color?: string | undefined;
  look?: RoleLook | undefined;
  // Server nickname; defaults to the username.
  name?: string | undefined;
  actions?: ReactNode;
}) {
  const { t } = useTranslation();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const offline = presence === 'OFFLINE';
  const status = activeCustomStatus(customStatus);
  const menu = useLazyUserMenu(user, serverId);
  return (
    <li
      className="group flex h-11 items-center gap-1 rounded-md transition-colors duration-(--sis-duration-fast) ease-sis hover:bg-hover has-[[aria-expanded=true]]:bg-hover"
      {...menu.handlers}
    >
      {menu.menu}
      <button
        type="button"
        aria-expanded={!!anchor}
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}
        className={`flex h-full min-w-0 flex-1 items-center gap-3 rounded-md px-2 text-left ${offline ? 'opacity-45 group-hover:opacity-100' : ''}`}
      >
        <Avatar user={user} presence={presence} />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5 text-[15px] leading-5 font-medium">
            <span className="truncate" style={look?.gradient ? gradientText(look.gradient) : { color }}>
              {name ?? displayNameOf(user)}
            </span>
            {badge && (
              <span className="flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-accent [&_svg]:size-3">
                <CrownIcon />
                {badge}
              </span>
            )}
            <RoleIcon icon={look?.icon} />
            {user.bot && <BotBadge />}
            <ServerTagBadge tag={user.tag} />
          </span>
          {status ? <span className="block truncate text-xs text-muted">{status.text}</span> : !offline && <ActivityStatus activities={activities} />}
        </span>
      </button>
      {actions}
      {serverId && (
        <Menu
          label={t('moderation.actionsFor', { name: displayNameOf(user) })}
          items={menu.items}
          className={`mr-1 ${rowActions}`}
          buttonClassName={memberMenuButton}
        >
          <MoreIcon />
        </Menu>
      )}
      {anchor && <UserCard user={user} presence={presence} anchor={anchor} onClose={() => setAnchor(null)} />}
    </li>
  );
}

const rowActions =
  'opacity-0 group-hover:opacity-100 focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100 pointer-coarse:opacity-100';
const memberMenuButton =
  'flex size-8 shrink-0 items-center justify-center rounded-full text-muted transition-colors duration-(--sis-duration-fast) ease-sis hover:bg-text/7 hover:text-text aria-expanded:bg-text/7 aria-expanded:text-text pointer-coarse:size-10';

// Online members under their highest hoisted role (highest role first), the rest as online/offline.
function memberGroups(server: ServerDetail, members: Member[], language: string) {
  const sorted = [...members].sort((a, b) => displayName(a).localeCompare(displayName(b), language));
  const hoisted = server.roles.filter((r) => r.hoist && !r.isDefault).sort(byRoleRank);
  const online = sorted.filter((m) => m.presence !== 'OFFLINE');
  const groupOf = (m: Member) => hoisted.find((r) => m.roleIds.includes(r.id))?.id ?? 'online';
  return [
    ...hoisted.map((role) => ({ key: role.id, title: role.name, members: online.filter((m) => groupOf(m) === role.id) })),
    { key: 'online', title: null, members: online.filter((m) => groupOf(m) === 'online') },
    { key: 'offline', title: null, members: sorted.filter((m) => m.presence === 'OFFLINE') },
  ];
}

function MemberList({ server, id }: { server: ServerDetail; id: string }) {
  const { t, i18n } = useTranslation();
  const members = useMembers(server.id);
  // Read so a role color setting change repaints the list.
  useAppearance();
  const colors = memberColors(members.data, server.roles);
  const looks = memberLooks(members.data, server.roles);
  const groups = memberGroups(server, members.data ?? [], i18n.language);
  return (
    <aside
      id={id}
      aria-label={t('members.title')}
      tabIndex={-1}
      className="sis-layer flex h-full w-68 flex-col gap-5 overflow-y-auto bg-surface px-2 pt-4 pb-3"
    >
      {members.isError && (
        <div className="px-2">
          <FormError message={members.error.message} />
        </div>
      )}
      {groups.map(
        (group) =>
          group.members.length > 0 && (
            <section key={group.key} aria-labelledby={`${id}-${group.key}`}>
              <h2 id={`${id}-${group.key}`} className="truncate px-2 pb-1.5 text-xs font-semibold text-faint">
                {group.title ?? t(`members.${group.key as 'online' | 'offline'}`)} — {group.members.length}
              </h2>
              <ul className="flex flex-col gap-px">
                {group.members.map((member) => (
                  <PersonRow
                    key={member.user.id}
                    user={member.avatarUrl ? { ...member.user, avatarUrl: member.avatarUrl } : member.user}
                    presence={member.presence}
                    customStatus={member.customStatus}
                    activities={member.activities}
                    name={displayName(member)}
                    color={colors.get(member.user.id)}
                    look={looks.get(member.user.id)}
                    badge={member.user.id === server.ownerId ? t('roles.owner') : undefined}
                    serverId={server.id}
                  />
                ))}
              </ul>
            </section>
          ),
      )}
    </aside>
  );
}

// Page with a header and an optional side panel (member list or a DM profile): inline at lg, a
// drawer below. Another right panel (search, a thread...) takes its place while open. Below md,
// `secondary` actions and the inbox buttons move into the `info` sheet, which the title opens.
export function SidePanelPage({
  title,
  actions,
  secondary,
  search,
  panel,
  panelToggle,
  info,
  children,
}: {
  title: ReactNode;
  actions?: ReactNode;
  secondary?: ReactNode;
  // Sits at the far right, after the member list toggle, as in Discord.
  search?: ReactNode;
  panel?: ((id: string) => ReactNode) | undefined;
  panelToggle?: { label: string; icon: ReactNode } | undefined;
  info?: { title: ReactNode; body: ReactNode } | undefined;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [membersOpen, setMembersOpen] = useState(isWide);
  const [wide, setWide] = useState(isWide);
  const membersId = useId();
  const drawerRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const infoPanel = useRightPanel('info');
  const otherPanel = !!infoPanel.current;
  const showMembers = membersOpen && !(wide && otherPanel);

  useEffect(() => {
    const query = window.matchMedia(wideQuery);
    const onChange = () => {
      setWide(query.matches);
      setMembersOpen(query.matches);
    };
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  // Below lg the list is a drawer: focus moves into it and back to the toggle when it closes.
  useEffect(() => {
    if (!membersOpen || isWide()) return;
    drawerRef.current?.querySelector<HTMLElement>('aside')?.focus();
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !escapeHandledElsewhere(e)) setMembersOpen(false);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      const focusLost = document.activeElement === document.body || drawerRef.current?.contains(document.activeElement);
      if (focusLost) toggleRef.current?.focus();
    };
  }, [membersOpen]);

  const toggle = panelToggle ?? { label: t('members.toggle'), icon: <UsersIcon /> };
  function toggleMembers() {
    if (wide && otherPanel) {
      infoPanel.close();
      setMembersOpen(true);
    } else setMembersOpen((open) => !open);
  }
  useKeybind('toggleMembers', () => {
    if (!panel) return false;
    toggleMembers();
  });
  return (
    <>
      <PageHeader>
        {title}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {actions}
          {secondary && <div className="contents max-md:hidden">{secondary}</div>}
          <div className={info ? 'contents max-md:hidden' : 'contents'}>
            <InboxButtons />
          </div>
          {panel && <button
            ref={toggleRef}
            type="button"
            aria-label={toggle.label}
            title={toggle.label}
            aria-expanded={showMembers}
            aria-controls={membersId}
            onClick={toggleMembers}
            // A custom panel (a DM profile) is also in the info sheet, so phones skip its button.
            className={`flex size-8 items-center justify-center rounded-md transition-colors duration-(--sis-duration-fast) ease-sis hover:bg-hover hover:text-text ${
              showMembers ? 'text-text' : 'text-muted'
            } ${info && panelToggle ? 'max-md:hidden' : ''}`}
          >
            {toggle.icon}
          </button>}
          {search}
        </div>
      </PageHeader>
      <div className="flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
        {panel && showMembers && (
          <>
            <button
              type="button"
              aria-label={t('members.close')}
              className="fixed inset-0 z-10 bg-sunken/70 lg:hidden"
              onClick={() => setMembersOpen(false)}
            />
            <div
              ref={drawerRef}
              className="fixed inset-y-0 right-0 z-20 max-w-[85vw] border-l border-border lg:static lg:z-auto lg:border-l-0"
            >
              {panel(membersId)}
            </div>
          </>
        )}
      </div>
      {info && infoPanel.isOpen && (
        <RightPanel id="info" label={t('sidePanel.info')} title={info.title}>
          <div className="min-h-0 flex-1 overflow-y-auto pb-[env(safe-area-inset-bottom)]">{info.body}</div>
        </RightPanel>
      )}
    </>
  );
}

// A page title that, below md, opens the info sheet where the header's other buttons live.
export function InfoTitle({ name, desktop }: { name: string; desktop?: ReactNode }) {
  const { t } = useTranslation();
  const info = useRightPanel('info');
  return (
    <h1 className="flex min-w-0 font-semibold">
      <button
        type="button"
        aria-expanded={info.isOpen}
        title={t('sidePanel.infoFor', { name })}
        onClick={info.toggle}
        className="min-w-0 truncate rounded-sm text-left md:hidden"
      >
        {name}
      </button>
      <span className="min-w-0 truncate max-md:hidden">{desktop || name}</span>
    </h1>
  );
}

// A row in an info sheet; it opens another panel (whose Back returns here), a page or a dialog.
export function InfoRow({ icon, label, detail, onSelect }: { icon: ReactNode; label: string; detail?: ReactNode; onSelect: () => void }) {
  return (
    <li>
      <button
        type="button"
        className="flex h-12 w-full min-w-0 items-center gap-3 px-3 text-left hover:bg-hover"
        onClick={onSelect}
      >
        <span className="shrink-0 text-muted">{icon}</span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {detail}
      </button>
    </li>
  );
}

export function InfoGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-1">
      <h3 className="px-4 text-xs font-semibold text-faint">{title}</h3>
      <ul className="mx-3 flex flex-col overflow-hidden rounded-lg bg-surface">{children}</ul>
    </section>
  );
}

// The inbox buttons and the unreads link, as info sheet rows.
export function InboxRows() {
  const { t } = useTranslation('reading');
  const navigate = useNavigate();
  const inbox = useRightPanel('inbox');
  const unreads = useUnreadsCount();
  return (
    <>
      <InfoRow
        icon={<UnreadsIcon />}
        label={t('unreads.title')}
        detail={unreads > 0 ? <CountBadge count={unreads} /> : undefined}
        onSelect={() => navigate('/app/unreads')}
      />
      <InfoRow icon={<AtIcon />} label={t('inbox.title')} onSelect={() => inbox.open({ back: 'info', detail: 'unread' })} />
      <InfoRow icon={<BookmarkIcon />} label={t('saved.open')} onSelect={() => inbox.open({ back: 'info', detail: 'saved' })} />
    </>
  );
}

// Channel info sheet: the full name and topic, then what the header shows only from md up.
function ChannelInfo({ channel, children }: { channel: Channel; children?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-4 py-4">
      <div className="flex flex-col gap-1 px-4">
        <span className="mb-1 flex size-12 items-center justify-center rounded-full bg-raised text-muted">
          <ChannelTypeIcon type={channel.type} />
        </span>
        <p className="text-xl font-semibold break-words">{channel.name}</p>
        {channel.topic && <p className="text-sm break-words whitespace-pre-wrap text-muted">{channel.topic}</p>}
      </div>
      <InfoGroup title={t('sidePanel.channelGroup')}>{children}</InfoGroup>
      <InfoGroup title={t('sidePanel.yoursGroup')}>
        <InboxRows />
      </InfoGroup>
    </div>
  );
}

export function ServerIndex() {
  const { t } = useTranslation();
  const serverId = useServerParam();
  const server = useServer(serverId).data;
  const { state } = useLocation();
  if (!server) return null;
  const first = lastChannel(serverId, server) ?? firstTextChannel(server);
  if (first) return <Navigate to={`/app/servers/${serverId}/${first.id}`} replace state={state} />;
  return (
    <SidePanelPage
      title={<h1 className="min-w-0 truncate font-semibold">{server.name}</h1>}
      panel={(id) => <MemberList server={server} id={id} />}
    >
      <div className="flex flex-col gap-1 px-4 py-6">
        <p>{t('server.noTextChannels')}</p>
        <p className="text-muted">{t('server.noTextChannelsHint')}</p>
      </div>
    </SidePanelPage>
  );
}

// "#name" in a topic links to that channel of the server, like a pasted channel link does.
function ChannelTitle({ channel }: { channel: Channel }) {
  const server = useServer(useServerParam()).data;
  const topic = channel.topic?.replace(/(^|\s)#([\p{L}\p{N}_-]+)/gu, (match, before: string, name: string) => {
    const target = server?.channels.find((c) => c.name.toLowerCase() === name.toLowerCase());
    return target ? `${before}${window.location.origin}/app/servers/${server!.id}/${target.id}` : match;
  });
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="shrink-0 text-faint">
        <ChannelTypeIcon type={channel.type} />
      </span>
      <InfoTitle name={channel.name} />
      {channel.topic && (
        <p className="ml-1 hidden min-w-0 truncate border-l border-field-border/40 pl-3 text-sm text-muted md:block" title={channel.topic}>
          <InlineMarkdown content={topic!} links />
        </p>
      )}
    </div>
  );
}

function ChannelNotificationsButton({ channel, row = false }: { channel: Channel; row?: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      {row ? (
        <InfoRow icon={<BellIcon />} label={t('notificationSettings.channel')} onSelect={() => setOpen(true)} />
      ) : (
        <button
          type="button"
          aria-label={t('notificationSettings.channel')}
          title={t('notificationSettings.channel')}
          onClick={() => setOpen(true)}
          className="flex size-8 items-center justify-center rounded-md text-muted transition-colors duration-(--sis-duration-fast) ease-sis hover:bg-hover hover:text-text"
        >
          <BellIcon />
        </button>
      )}
      {open && (
        <NotificationSettingsDialog
          scopeId={channel.id}
          title={t('notificationSettings.channelTitle', { name: channel.name })}
          inherits
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function FollowRow({ channel, server }: { channel: Channel; server: ServerDetail }) {
  const { t } = useTranslation('announcements');
  const [open, setOpen] = useState(false);
  return (
    <>
      <InfoRow icon={<FollowIcon />} label={t('follow.button')} onSelect={() => setOpen(true)} />
      {open && <FollowDialog channel={channel} sourceServer={server} onClose={() => setOpen(false)} />}
    </>
  );
}

function PanelRow({ id, icon, label }: { id: string; icon: ReactNode; label: string }) {
  const panel = useRightPanel(id);
  return <InfoRow icon={icon} label={label} onSelect={() => panel.open({ back: 'info' })} />;
}

export function ChannelView() {
  const { t } = useTranslation();
  const { t: tc } = useTranslation('community');
  const serverId = useServerParam();
  const { channelId, threadId } = useParams();
  const server = useServer(serverId).data;
  const channel = server?.channels.find((c) => c.id === channelId);
  const chatContext = useServerChatContext(serverId, channel);
  const notice = (useLocation().state as { notice?: string } | null)?.notice;
  const rememberedId = channel && channel.type !== 'VOICE' && channel.type !== 'STAGE' ? channel.id : null;
  useEffect(() => {
    if (rememberedId) rememberChannel(serverId, rememberedId);
  }, [serverId, rememberedId]);
  if (!server) return null;
  if (!channel) return <Navigate to={`/app/servers/${serverId}`} replace />;
  if (channel.type === 'VOICE') return <VoiceChannelView key={channel.id} serverId={serverId} channel={channel} />;
  if (channel.type === 'STAGE')
    return (
      <Suspense fallback={loading}>
        <StageChannelView key={channel.id} serverId={serverId} channel={channel} />
      </Suspense>
    );
  // A card's discussion opens on its board, with the card's panel.
  if (channel.type === 'BOARD') return <BoardChannelView key={channel.id} serverId={serverId} channel={channel} threadId={threadId} />;
  const forum = isForumType(channel.type);
  const noticeBar = notice && (
    <p role="status" className="mx-4 mt-3 rounded-md border border-border bg-surface px-3 py-2 text-sm">
      {notice}
    </p>
  );

  return (
    <SidePanelPage
      panel={(id) => <MemberList server={server} id={id} />}
      title={<ChannelTitle channel={channel} />}
      search={<MessageSearch scope={forum ? { kind: 'server', serverId } : { kind: 'server', serverId, channelId: channel.id }} />}
      actions={!forum && channel.type === 'ANNOUNCEMENT' && <span className="max-md:hidden"><FollowButton channel={channel} server={server} /></span>}
      secondary={
        <>
          {!forum && <ThreadsButton channel={channel} canCreate={chatContext.canCreateThreads} />}
          <ChannelNotificationsButton channel={channel} />
          {!forum && <PinsButton key={channel.id} channelId={channel.id} context={chatContext} />}
        </>
      }
      info={{
        title: channel.name,
        body: (
          <ChannelInfo channel={channel}>
            {!forum && channel.type === 'ANNOUNCEMENT' && <FollowRow channel={channel} server={server} />}
            {!forum && <PanelRow id="threads" icon={<ThreadIcon />} label={tc('threads.title')} />}
            {!forum && <PanelRow id="pins" icon={<PinIcon />} label={t('chat.pins')} />}
            <ChannelNotificationsButton channel={channel} row />
          </ChannelInfo>
        ),
      }}
    >
      {noticeBar}
      <AgeGate channel={channel} serverId={serverId}>
        {forum ? (
          <ForumView key={channel.id} serverId={serverId} channel={channel} />
        ) : (
          <MessagePane key={channel.id} serverId={serverId} channel={channel} />
        )}
        {threadId && <ThreadPanelRoute serverId={serverId} parent={channel} threadId={threadId} />}
      </AgeGate>
    </SidePanelPage>
  );
}

// A thread or forum post in the URL opens in the right panel beside its channel. Opening another
// panel, or closing this one, goes back to the channel's own address.
function ThreadPanelRoute({ serverId, parent, threadId }: { serverId: string; parent: Channel; threadId: string }) {
  const navigate = useNavigate();
  const panel = useRightPanel('thread');
  const shown = useRef(false);
  const currentId = panel.current?.id;
  const { openOther } = panel;
  const channelPath = `/app/servers/${serverId}/${parent.id}`;

  useLayoutEffect(() => {
    if (currentId === 'thread') {
      shown.current = true;
    } else if (!shown.current) {
      // Back from the thread returns to the list it was picked from.
      openOther('thread', { back: currentId === 'info' ? undefined : currentId });
    } else {
      shown.current = false;
      navigate(channelPath);
    }
  }, [currentId, openOther, navigate, channelPath]);

  if (!panel.isOpen) return null;
  if (isForumType(parent.type)) return <ForumPostPanel key={threadId} serverId={serverId} forum={parent} postId={threadId} />;
  return <ThreadPanel key={threadId} serverId={serverId} parent={parent} threadId={threadId} />;
}

// A board takes the whole width; its card panel opens where the member list would be.
function BoardChannelView({ serverId, channel, threadId }: { serverId: string; channel: Channel; threadId?: string | undefined }) {
  return (
    <SidePanelPage
      title={<ChannelTitle channel={channel} />}
      secondary={<ChannelNotificationsButton channel={channel} />}
      info={{ title: channel.name, body: <ChannelInfo channel={channel}><ChannelNotificationsButton channel={channel} row /></ChannelInfo> }}
    >
      <AgeGate channel={channel} serverId={serverId}>
        <Suspense fallback={loading}>
          <BoardView serverId={serverId} channel={channel} {...(threadId && { threadId })} />
        </Suspense>
      </AgeGate>
    </SidePanelPage>
  );
}

export function EventsRoute() {
  return <EventsPage serverId={useServerParam()} />;
}
