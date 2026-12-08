import {
  displayNameOf,
  FRIEND_REQUEST_NOTE_MAX,
  DM_GROUP_MAX_MEMBERS,
  friendRequestSchema,
  hasPermission,
  Permission,
  type CustomStatus,
  type FriendActivity,
  type FriendActivityResponse,
  type Relationship,
} from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityStatus } from './activity';
import { useLocation, useNavigate, useOutletContext } from 'react-router';
import { api, ApiError, queryClient, useCurrentUser } from '../api';
import { activeCustomStatus } from '../profile';
import { useServer, useServers } from '../servers';
import { dmName, useDms, useOpenDm, useRelationshipActions, useRelationships } from '../social';
import { socket } from '../socket';
import { Avatar, Dialog, roundIconButton, ServerIcon, DialogActions, Field, FormError, inputClass, issuesToFields, Menu, primaryButton, secondaryButton, tabListKeyDown, useContextMenu, EmptyState } from '../ui';
import { ChatIcon, CloseIcon, GamepadIcon, MusicIcon, StageIcon, MoreIcon, SpeakerIcon, UsersIcon } from '../icons';
import { CheckIcon } from '../voice/icons';
import { join } from '../voice/connection';
import { InboxButtons } from '../components/inbox';
import { useRightPanel } from '../components/rightPanel';
import { SearchIcon } from '../components/search';
import { MenuButton, type ShellContext } from './shell';
import { useUserMenu } from '../components/userMenu';

type Tab = 'online' | 'all' | 'pending' | 'blocked' | 'add';
const tabs: Tab[] = ['online', 'all', 'pending', 'blocked', 'add'];

const friendActivityKey = ['friend-activity'];

// Voice events only reach people who may see the channel, so each one is a cue to refetch. A busy
// voice channel sends bursts of them, so one refetch follows the last event of a burst.
function useFriendActivity() {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refetch = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void queryClient.invalidateQueries({ queryKey: friendActivityKey }), 1500);
    };
    const events = ['voice:state', 'relationship:upserted', 'relationship:removed', 'connect'] as const;
    for (const event of events) socket.on(event, refetch);
    return () => {
      clearTimeout(timer);
      for (const event of events) socket.off(event, refetch);
    };
  }, []);
  return useQuery({
    queryKey: friendActivityKey,
    queryFn: async () => (await api<FriendActivityResponse>('/api/friends/activity')).activities,
  });
}

function RelationshipRow({ relationship, actions }: { relationship: Relationship; actions: ReactNode }) {
  const { t } = useTranslation();
  const openDm = useOpenDm();
  const menu = useUserMenu(relationship.user, undefined);
  const contextMenu = useContextMenu(t('friends.personMenu'), menu.items);
  const friend = relationship.type === 'FRIEND';
  const presence = relationship.presence?.presence;
  const custom = activeCustomStatus(relationship.presence?.customStatus);
  const { t: looks } = useTranslation('looks');
  const subtitle = friend ? (custom?.text ?? t(`presence.${presence ?? 'OFFLINE'}`)) : t(`friends.types.${relationship.type}`);
  const activities = relationship.presence?.activities;
  const name = relationship.nickname ?? displayNameOf(relationship.user);
  const identity = (
    <>
      <Avatar user={relationship.user} presence={friend ? (presence ?? 'OFFLINE') : undefined} ring="base" />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span className="truncate font-semibold">{name}</span>
          {name !== relationship.user.username && (
            <span className="hidden truncate text-sm text-muted group-focus-within:inline group-hover:inline">{relationship.user.username}</span>
          )}
        </span>
        {friend && !custom && activities?.length ? (
          <ActivityStatus activities={activities} />
        ) : (
          <span className="block truncate text-xs text-muted">{subtitle}</span>
        )}
        {relationship.note && (
          <span className="block truncate text-xs text-faint">{looks('requestNote.shown', { note: relationship.note })}</span>
        )}
      </span>
    </>
  );
  const error = openDm.error?.message;
  return (
    <li
      aria-label={relationship.user.username}
      {...contextMenu.handlers}
      className="group border-t border-field-border/30 first:border-t-0 hover:border-transparent [&:hover+li]:border-transparent"
    >
      <div className="-mx-2.5 flex min-h-15 items-center gap-2 rounded-lg px-2.5 transition-colors duration-(--sis-duration-fast) group-hover:bg-hover">
        {friend ? (
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-3 self-stretch text-left"
            disabled={openDm.isPending}
            onClick={() => openDm.mutate([relationship.user.id])}
          >
            {identity}
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-3">{identity}</div>
        )}
        <div className="flex shrink-0 items-center gap-2.5">
          {friend && (
            <button
              type="button"
              className={roundIconButton}
              aria-label={t('friends.message')}
              title={t('friends.message')}
              disabled={openDm.isPending}
              onClick={() => openDm.mutate([relationship.user.id])}
            >
              <ChatIcon />
            </button>
          )}
          {actions}
          <Menu label={t('chat.more')} items={menu.items()} buttonClassName={roundIconButton}>
            <MoreIcon />
          </Menu>
        </div>
      </div>
      {error && (
        <div className="pb-2">
          <FormError message={error} />
        </div>
      )}
      {contextMenu.menu}
      {menu.dialogs}
    </li>
  );
}

function AddFriend({ intro }: { intro?: ReactNode }) {
  const { t } = useTranslation();
  const { request } = useRelationshipActions();
  const [error, setError] = useState<string | undefined>();
  const [noteError, setNoteError] = useState<string | undefined>();
  const [success, setSuccess] = useState<string | null>(null);
  const { t: looks } = useTranslation('looks');

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    request.reset();
    setSuccess(null);
    const form = e.currentTarget;
    const parsed = friendRequestSchema.safeParse(Object.fromEntries(new FormData(form)));
    const fields = parsed.success ? {} : issuesToFields(parsed.error.issues);
    setError(fields.username);
    setNoteError(fields.note);
    if (!parsed.success) return;
    request.mutate({ username: parsed.data.username, note: parsed.data.note ?? '' }, {
      onSuccess: ({ relationship }) => {
        form.reset();
        setSuccess(
          relationship.type === 'FRIEND'
            ? t('friends.nowFriends', { name: relationship.user.username })
            : t('friends.requestSentTo', { name: relationship.user.username }),
        );
      },
      onError: (err) => setError(err instanceof ApiError ? err.fields?.username : undefined),
    });
  }

  return (
    <form noValidate onSubmit={submit} className="flex max-w-xl flex-col gap-3">
      {intro ?? (
        <div>
          <h2 className="font-semibold">{t('friends.tabs.add')}</h2>
          <p className="text-sm text-muted">{t('friends.addHint')}</p>
        </div>
      )}
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <Field label={t('auth.username')} name="username" autoComplete="off" autoCapitalize="none" spellCheck={false} autoFocus={!intro} error={error} />
        </div>
        <button type="submit" className={`${primaryButton} mt-6`} disabled={request.isPending}>
          {t('friends.sendRequest')}
        </button>
      </div>
      <Field
        label={looks('requestNote.label')}
        name="note"
        autoComplete="off"
        maxLength={FRIEND_REQUEST_NOTE_MAX}
        placeholder={looks('requestNote.placeholder')}
        error={noteError}
      />
      {success && (
        <p role="status" className="text-sm text-success">
          {success}
        </p>
      )}
      <FormError message={request.error && !error ? request.error.message : null} />
    </form>
  );
}

// A friend in voice: the card joins their room and opens it, like the channel's row in the list.
function ActiveCard({ relationship, voice, status }: { relationship: Relationship; voice: FriendActivity | undefined; status: CustomStatus | null }) {
  const { t } = useTranslation();
  const { t: looks } = useTranslation('looks');
  const me = useCurrentUser();
  const navigate = useNavigate();
  const openDm = useOpenDm();
  const serverId = voice?.serverId ?? null;
  const server = useServers().data?.find((s) => s.id === serverId);
  const channel = useServer(serverId ?? '', !!serverId).data?.channels.find((c) => c.id === voice?.channelId);
  const dm = useDms().data?.find((c) => c.id === voice?.channelId);
  const name = relationship.nickname ?? displayNameOf(relationship.user);
  const activities = relationship.presence?.activities ?? [];
  const activity = activities.find((a) => a.type === 'LISTENING') ?? activities[0];
  const place = voice
    ? serverId
      ? (voice.channelName ?? channel?.name ?? '')
      : dm
        ? t('friends.activity.inCallWith', { name: dmName(dm, me.id) })
        : t('friends.activity.inCall')
    : null;

  function open() {
    if (!voice) return openDm.mutate([relationship.user.id]);
    if (!serverId) return navigate(`/app/dm/${voice.channelId}`);
    if (channel && hasPermission(channel.permissions, Permission.CONNECT)) void join(serverId, voice.channelId);
    navigate(`/app/servers/${serverId}/${voice.channelId}`);
  }

  const detail = voice ? (
    <>
      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-text/7 text-success">
        {voice.stage ? <StageIcon /> : <SpeakerIcon />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold">{place}</span>
        <span className="block truncate text-xs text-muted">
          {server?.name ?? t(voice.stage ? 'friends.activity.onStage' : 'friends.activity.inVoice')}
        </span>
      </span>
    </>
  ) : activity ? (
    <>
      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-text/7 text-muted">
        {activity.type === 'PLAYING' ? <GamepadIcon /> : <MusicIcon />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold">{activity.type === 'PLAYING' ? activity.name : activity.track}</span>
        <span className="block truncate text-xs text-muted">
          {activity.type === 'PLAYING' ? looks('activity.playing') : activity.artists}
        </span>
      </span>
    </>
  ) : null;

  return (
    <li>
      <button
        type="button"
        aria-label={voice && serverId ? t('friends.activity.join', { name, channel: place }) : undefined}
        className="flex w-full flex-col overflow-hidden rounded-lg border border-field-border/30 bg-raised text-left transition-colors duration-(--sis-duration-fast) hover:bg-hover disabled:opacity-60"
        disabled={openDm.isPending}
        onClick={open}
      >
        <span className="flex w-full items-center gap-3 px-3 py-2.5">
          <Avatar user={relationship.user} presence={relationship.presence?.presence ?? 'OFFLINE'} ring="raised" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold">{name}</span>
            <span className="block truncate text-xs text-muted">
              {status?.text ??
                (voice
                  ? t(voice.stage ? 'friends.activity.onStage' : 'friends.activity.inVoice')
                  : activity && (activity.type === 'PLAYING' ? looks('activity.playingName', { name: activity.name }) : looks('activity.listeningTrack', { track: activity.track })))}
            </span>
          </span>
          {server && <ServerIcon server={server} small />}
        </span>
        {detail && <span className="flex w-full items-center gap-3 border-t border-field-border/30 px-3 py-2.5">{detail}</span>}
      </button>
      <FormError message={openDm.error?.message} />
    </li>
  );
}

function ActiveNow({ friends }: { friends: Relationship[] }) {
  const { t } = useTranslation();
  const activity = useFriendActivity();
  const byUser = new Map(activity.data?.map((a) => [a.userId, a]));
  const active = friends
    .map((r) => ({ relationship: r, voice: byUser.get(r.user.id), status: activeCustomStatus(r.presence?.customStatus) }))
    .filter((a) => a.voice || a.status || a.relationship.presence?.activities.length)
    .sort((a, b) => Number(!!b.voice) - Number(!!a.voice));

  return (
    <aside aria-labelledby="active-now" className="hidden w-88 shrink-0 flex-col gap-4 overflow-y-auto border-l border-border px-4 py-5 lg:flex">
      <h2 id="active-now" className="text-xl font-bold">
        {t('friends.activity.title')}
      </h2>
      <FormError message={activity.error?.message} />
      {activity.data && active.length === 0 && (
        <div className="flex flex-col gap-1 px-2 pt-2 text-center">
          <p className="font-semibold">{t('friends.activity.emptyTitle')}</p>
          <p className="text-sm text-muted">{t('friends.activity.empty')}</p>
        </div>
      )}
      {active.length > 0 && (
        <ul aria-labelledby="active-now" className="flex flex-col gap-2.5">
          {active.map(({ relationship, voice, status }) => (
            <ActiveCard key={relationship.user.id} relationship={relationship} voice={voice} status={status} />
          ))}
        </ul>
      )}
    </aside>
  );
}

export function FriendsPage() {
  const { t, i18n } = useTranslation();
  const [tab, setTab] = useState<Tab>('online');
  const [query, setQuery] = useState('');
  const relationships = useRelationships();
  const actions = useRelationshipActions();
  const notice = (useLocation().state as { notice?: string } | null)?.notice;
  const noServers = useServers().data?.length === 0;
  const { openAddServer } = useOutletContext<ShellContext>();
  // An open side panel (the inbox) takes the room the column would use.
  const sidePanelOpen = !!useRightPanel('inbox').current;
  const list = relationships.data ?? [];
  const friends = list.filter((r) => r.type === 'FRIEND').sort((a, b) => a.user.username.localeCompare(b.user.username));
  const incoming = list.filter((r) => r.type === 'INCOMING');
  const outgoing = list.filter((r) => r.type === 'OUTGOING');
  const blocked = list.filter((r) => r.type === 'BLOCKED');
  const actionError = actions.accept.error ?? actions.remove.error ?? actions.unblock.error;

  const inTab =
    tab === 'online'
      ? friends.filter((r) => r.presence && r.presence.presence !== 'OFFLINE')
      : tab === 'all'
        ? friends
        : tab === 'pending'
          ? [...incoming, ...outgoing]
          : tab === 'blocked'
            ? blocked
            : [];
  const q = query.trim().toLocaleLowerCase(i18n.language);
  const shown = q
    ? inTab.filter((r) => [r.user.username, displayNameOf(r.user)].some((name) => name.toLocaleLowerCase(i18n.language).includes(q)))
    : inTab;
  const noFriendsYet = relationships.data && friends.length === 0 && (tab === 'online' || tab === 'all');

  function rowActions(relationship: Relationship) {
    const id = relationship.user.id;
    switch (relationship.type) {
      case 'FRIEND':
        return null;
      case 'INCOMING':
        return (
          <>
            <button
              type="button"
              className={`${roundIconButton} hover:text-success!`}
              aria-label={t('friends.accept')}
              title={t('friends.accept')}
              disabled={actions.accept.isPending}
              onClick={() => actions.accept.mutate(id)}
            >
              <CheckIcon size={18} />
            </button>
            <button
              type="button"
              className={`${roundIconButton} hover:text-danger!`}
              aria-label={t('friends.decline')}
              title={t('friends.decline')}
              disabled={actions.remove.isPending}
              onClick={() => actions.remove.mutate(id)}
            >
              <CloseIcon />
            </button>
          </>
        );
      case 'OUTGOING':
        return (
          <button
            type="button"
            className={`${roundIconButton} hover:text-danger!`}
            aria-label={t('friends.cancelRequest')}
            title={t('friends.cancelRequest')}
            disabled={actions.remove.isPending}
            onClick={() => actions.remove.mutate(id)}
          >
            <CloseIcon />
          </button>
        );
      case 'BLOCKED':
        return (
          <button type="button" className={secondaryButton} disabled={actions.unblock.isPending} onClick={() => actions.unblock.mutate(id)}>
            {t('friends.unblock')}
          </button>
        );
    }
  }

  return (
    <>
      <header className="relative flex shrink-0 flex-col border-b border-border md:h-12 md:flex-row md:items-center md:gap-3 md:px-4">
        <div className="flex h-12 shrink-0 items-center gap-2 px-4 md:px-0">
          <MenuButton />
          <span className="text-muted">
            <UsersIcon />
          </span>
          <h1 className="font-semibold">{t('friends.title')}</h1>
        </div>
        <span aria-hidden className="hidden size-1 rounded-full bg-faint md:block" />
        <div
          role="tablist"
          aria-label={t('friends.title')}
          onKeyDown={(e) => tabListKeyDown(e, tabs, tab, setTab, (key) => `friends-tab-${key}`)}
          className="flex min-w-0 items-center gap-0.5 overflow-x-auto px-3 pb-2 md:flex-1 md:gap-1 md:px-0 md:pb-0"
        >
          {tabs.map((key) => (
            <button
              key={key}
              type="button"
              role="tab"
              id={`friends-tab-${key}`}
              aria-selected={tab === key}
              aria-controls="friends-panel"
              tabIndex={tab === key ? 0 : -1}
              onClick={() => setTab(key)}
              className={`flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[0.9375rem] font-medium whitespace-nowrap transition-colors duration-(--sis-duration-fast) md:px-3 ${
                key === 'add'
                  ? `ml-auto md:ml-1 ${tab === key ? 'bg-accent-soft text-accent' : 'bg-accent text-accent-fg hover:bg-accent-hover'}`
                  : tab === key
                    ? 'bg-text/12 text-text'
                    : 'text-muted hover:bg-hover hover:text-text'
              }`}
            >
              {t(`friends.tabs.${key}`)}
              {key === 'pending' && incoming.length > 0 && (
                <span className="sis-badge-in flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-bold text-accent-fg tabular-nums">
                  {incoming.length}
                </span>
              )}
            </button>
          ))}
        </div>
        <div className="absolute top-2 right-4 md:static">
          <InboxButtons />
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <div id="friends-panel" role="tabpanel" aria-labelledby={`friends-tab-${tab}`} className="min-w-0 flex-1 overflow-y-auto px-5 py-4 md:px-7">
          {notice && (
            <p role="status" className="mb-3 rounded-md border border-border bg-surface px-3 py-2 text-sm">
              {notice}
            </p>
          )}
          {noServers && (
            <div className="mb-4 flex flex-wrap items-center gap-3 rounded-md border border-border bg-surface px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{t('home.noServers')}</p>
                <p className="text-sm text-muted">{t('home.noServersHint')}</p>
              </div>
              <button type="button" className={primaryButton} onClick={openAddServer}>
                {t('home.addFirstServer')}
              </button>
            </div>
          )}
          <FormError message={relationships.error?.message ?? actionError?.message} />
          {tab === 'add' ? (
            <AddFriend />
          ) : noFriendsYet ? (
            <AddFriend
              intro={
                <div>
                  <h2 className="font-semibold">{t('friends.noFriendsTitle')}</h2>
                  <p className="text-sm text-muted">{t('friends.noFriendsHint')}</p>
                </div>
              }
            />
          ) : (
            <>
              {relationships.isPending && <p className="text-sm text-muted">{t('common.loading')}</p>}
              {inTab.length > 0 && (
                <div className="relative mb-5">
                  <input
                    type="search"
                    aria-label={t('friends.search')}
                    placeholder={t('friends.search')}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    className="h-9 w-full rounded-lg border border-field-border/40 bg-sunken pr-3 pl-9 text-base text-text placeholder:text-faint hover:border-field-border"
                  />
                  <span aria-hidden className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint">
                    <SearchIcon />
                  </span>
                </div>
              )}
              {relationships.data && inTab.length === 0 && (
                <EmptyState
                  icon={<UsersIcon />}
                  title={t(`friends.empty.${tab}`)}
                  action={
                    tab === 'online' && (
                      <button type="button" className={secondaryButton} onClick={() => setTab('all')}>
                        {t('friends.showAll')}
                      </button>
                    )
                  }
                />
              )}
              {inTab.length > 0 && shown.length === 0 && <p className="text-sm text-muted">{t('friends.noMatch')}</p>}
              {shown.length > 0 && (
                <>
                  <h2 className="pb-2 text-xs font-semibold text-muted">
                    {t('friends.countHeader', { label: t(`friends.tabs.${tab}`), count: shown.length })}
                  </h2>
                  <ul className="flex flex-col">
                    {shown.map((relationship) => (
                      <RelationshipRow
                        key={relationship.user.id}
                        relationship={relationship}
                        actions={rowActions(relationship)}
                      />
                    ))}
                  </ul>
                </>
              )}
            </>
          )}
        </div>
        {!sidePanelOpen && <ActiveNow friends={friends} />}
      </div>
    </>
  );
}

export function CreateGroupDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const openDm = useOpenDm();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const friends = (useRelationships().data ?? [])
    .filter((r) => r.type === 'FRIEND')
    .sort((a, b) => a.user.username.localeCompare(b.user.username));
  const max = DM_GROUP_MAX_MEMBERS - 1;
  const visible = friends.filter((r) => r.user.username.includes(query.trim().toLowerCase()));

  return (
    <Dialog onClose={onClose} title={t('dm.createGroup')}>
      <form
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (selected.length > 0) openDm.mutate(selected, { onSuccess: onClose });
        }}
      >
        {friends.length === 0 ? (
          <p className="text-sm text-muted">{t('dm.noFriends')}</p>
        ) : (
          <>
            <input
              type="search"
              aria-label={t('dm.searchFriends')}
              placeholder={t('dm.searchFriends')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className={inputClass}
            />
            <p className="text-xs text-faint">{t('dm.selected', { count: selected.length, max })}</p>
            <ul className="flex max-h-64 flex-col overflow-y-auto">
              {visible.map((r) => {
                const checked = selected.includes(r.user.id);
                return (
                  <li key={r.user.id}>
                    <label className="flex h-10 cursor-pointer items-center gap-3 rounded-md px-2 hover:bg-hover">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!checked && selected.length >= max}
                        onChange={() =>
                          setSelected((current) =>
                            checked ? current.filter((id) => id !== r.user.id) : [...current, r.user.id],
                          )
                        }
                        className="size-4 accent-accent"
                      />
                      <Avatar user={r.user} size="sm" />
                      <span className="truncate text-sm">{displayNameOf(r.user)}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </>
        )}
        <FormError message={openDm.error?.message} />
        <DialogActions>
          <button type="submit" className={primaryButton} disabled={selected.length === 0 || openDm.isPending}>
            {t('actions.create')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
