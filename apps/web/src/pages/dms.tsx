import { displayNameOf, DM_GROUP_MAX_MEMBERS, GROUP_DM_ICON_MAX_BYTES, updateGroupDmSchema, type DmChannel, type DmChannelResponse, type PublicUser } from '@sisoda/shared';
import { useMutation } from '@tanstack/react-query';
import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, NavLink, useMatch, useNavigate, useParams } from 'react-router';
import { api, queryClient, useCurrentUser } from '../api';
import {
  dmName,
  friendName,
  dmsKey,
  hideDm,
  otherRecipients,
  removeDm,
  upsertDm,
  useDms,
  useRelationshipActions,
  useRelationships,
  isOrphanDm,
  useVisibleDms,
} from '../social';
import { activeCustomStatus, useProfile } from '../profile';
import { isUnread, markRead, serverUnread, useEffectiveUnread } from '../unread';
import { Avatar, ConfirmDialog, dangerOutlineButton, Dialog, DialogActions, Field, ErrorDialog, FormError, groupCard, groupRow, issuesToFields, Menu, primaryButton, secondaryButton, ServerIcon, useContextMenu, useCopy, type MenuItem } from '../ui';
import { ChevronIcon, CloseIcon, IdIcon, ImageIcon, LogoutIcon, MoreIcon, PencilIcon, PlusIcon, StarIcon, UserIcon, UsersIcon } from '../icons';
import { useKeybind } from '../keybinds';
import { startCall } from '../voice/calls';
import { CheckIcon, TrashIcon } from '../voice/icons';
import { getVoice, isIn } from '../voice/connection';
import { DmCallButtons } from '../voice/DmCallButtons';
import { DmCallPanel } from '../voice/DmCallPanel';
import { useNotificationMenu } from '../components/dialogs';
import { CreateGroupDialog } from './friends';
import { useUserMenu } from '../components/userMenu';
import { FullProfileDialog, NoteField } from '../components/fullProfile';
import {
  bannerColorOf,
  ProfileBadges,
  ProfileHeader,
  ProfileInfo,
  profileOverlayButton,
  profileThemeStyle,
  useProfileContext,
} from '../components/userCard';
import { ProfileNotices } from './security';
import { useRightPanel } from '../components/rightPanel';
import { ChannelStart, ChatPane, PinIcon, PinsButton, useDmChatContext } from '../components/messages';
import { FavoritesSection } from '../components/favorites';
import { setDmPinned, setFavorite, useFavorites } from '../favorites';
import { MessageSearch } from '../components/search';
import { InboxRows, InfoGroup, InfoRow, InfoTitle, PersonRow, SidePanelPage } from './server';
import { ActivityStatus, ProfileActivities } from './activity';
import { VoiceMessageButton } from '../components/voiceMessage';
import { cropField, useImageCrop, type Crop } from '../components/imageCrop';

const rowButton =
  'flex size-6 shrink-0 items-center justify-center rounded-sm text-faint opacity-0 transition-colors duration-(--sis-duration-fast) group-hover:opacity-100 hover:bg-text/7 hover:text-text focus-visible:opacity-100 pointer-coarse:size-9 pointer-coarse:opacity-100';

function usePresenceOf() {
  const relationships = useRelationships().data;
  return (userId: string) => relationships?.find((r) => r.user.id === userId)?.presence ?? undefined;
}

function DmAvatar({ channel, meId }: { channel: DmChannel; meId: string }) {
  const presenceOf = usePresenceOf();
  const [other] = otherRecipients(channel, meId);
  if (channel.type === 'DM' && other) {
    return <Avatar user={other} presence={presenceOf(other.id)?.presence} />;
  }
  if (channel.iconUrl) return <img src={channel.iconUrl} alt="" className="size-8 shrink-0 rounded-md object-cover" />;
  return (
    <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-md bg-raised text-muted">
      <UsersIcon />
    </span>
  );
}

// Leaving a group, or deleting a 1:1 conversation whose other side deleted their account.
function useLeaveDm(channel: DmChannel) {
  const me = useCurrentUser();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: () =>
      api<void>(channel.type === 'GROUP_DM' ? `/api/dms/${channel.id}/recipients/${me.id}` : `/api/dms/${channel.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      if (window.location.pathname === `/app/dm/${channel.id}`) navigate('/app/friends', { replace: true });
      removeDm(channel.id);
    },
  });
}

function DirectDmEntry({ channel, other }: { channel: DmChannel; other: PublicUser }) {
  const person = useUserMenu(other, undefined, { withMessage: false });
  return <DmEntry channel={channel} person={person} />;
}

// A conversation's menu, in the DM list and on its unread icon in the server rail. `person` is the
// other person's menu in a 1:1 DM.
function useDmMenu(channel: DmChannel, person: ReturnType<typeof useUserMenu> | undefined) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const me = useCurrentUser();
  const clipboard = useCopy();
  const unread = useEffectiveUnread()?.find((s) => s.channelId === channel.id);
  const leave = useLeaveDm(channel);
  const notifications = useNotificationMenu(channel.id, false);
  const [dialog, setDialog] = useState<'leave' | 'delete' | 'rename' | null>(null);
  const isGroup = channel.type === 'GROUP_DM';
  const orphaned = !isGroup && otherRecipients(channel, me.id).length === 0;
  const { t: looks } = useTranslation('looks');
  const iconInput = useRef<HTMLInputElement>(null);
  const [crop, cropDialog] = useImageCrop('circle');
  const icon = useMutation({
    mutationFn: (picked: { file: File; area: Crop } | null) => {
      if (!picked) return api<DmChannelResponse>(`/api/dms/${channel.id}/icon`, { method: 'DELETE' });
      if (picked.file.size > GROUP_DM_ICON_MAX_BYTES) throw new Error(looks('groupIcon.tooLarge'));
      const body = new FormData();
      body.append('crop', cropField(picked.area));
      body.append('icon', picked.file);
      return api<DmChannelResponse>(`/api/dms/${channel.id}/icon`, { method: 'PUT', body });
    },
    onSuccess: ({ channel: updated }) => upsertDm(updated),
  });
  const { t: tRead } = useTranslation('reading');
  const favorites = useFavorites().data;
  const pinned = !!favorites?.pinnedDmIds.includes(channel.id);
  const favorite = !!favorites?.channels.some((c) => c.id === channel.id);
  const [listError, setListError] = useState<string | null>(null);
  const failed = (err: unknown) => setListError(err instanceof Error ? err.message : String(err));

  function close() {
    if (isGroup) return setDialog('leave');
    hideDm(channel);
    if (window.location.pathname === `/app/dm/${channel.id}`) navigate('/app/friends', { replace: true });
  }

  const items = (): MenuItem[] => [
    ...(isUnread(unread) && unread?.lastMessageId
      ? [{ label: t('contextMenu.markRead'), icon: <CheckIcon />, onSelect: () => void markRead(channel.id, unread.lastMessageId!) }]
      : []),
    ...(person?.items() ?? []).map((item, i) => (i === 0 ? { ...item, separatorBefore: true } : item)),
    {
      label: pinned ? tRead('favorites.unpinDm') : tRead('favorites.pinDm'),
      icon: <PinIcon />,
      separatorBefore: true,
      onSelect: () => void setDmPinned(channel.id, !pinned).catch(failed),
    },
    { label: favorite ? tRead('favorites.remove') : tRead('favorites.add'), icon: <StarIcon />, onSelect: () => void setFavorite(channel.id, !favorite).catch(failed) },
    { ...notifications.muteItem(t('contextMenu.muteDm'), t('contextMenu.unmuteDm')), separatorBefore: true },
    notifications.levelItem(),
    ...(isGroup
      ? [
          { label: t('dm.rename'), icon: <PencilIcon />, onSelect: () => setDialog('rename') },
          { label: looks('groupIcon.change'), icon: <ImageIcon />, onSelect: () => iconInput.current?.click() },
          ...(channel.iconUrl ? [{ label: looks('groupIcon.remove'), icon: <TrashIcon />, onSelect: () => icon.mutate(null) }] : []),
        ]
      : []),
    { label: t('contextMenu.copyChannelId'), icon: <IdIcon />, separatorBefore: true, onSelect: () => void clipboard.copy('id', channel.id) },
    { label: isGroup ? t('dm.leaveGroup') : t('dm.close'), icon: isGroup ? <LogoutIcon /> : <CloseIcon />, danger: isGroup, separatorBefore: true, onSelect: close },
    ...(orphaned ? [{ label: t('dm.delete'), icon: <TrashIcon />, danger: true, onSelect: () => setDialog('delete') }] : []),
  ];
  const name = dmName(channel, me.id);
  const dialogs = (
    <>
      {person?.dialogs}
      {cropDialog}
      {isGroup && (
        <input
          ref={iconInput}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void crop(file).then((area) => area && icon.mutate({ file, area }));
          }}
        />
      )}
      {clipboard.copied && (
        <p role="status" className="sr-only">
          {t('actions.copied')}
        </p>
      )}
      {dialog === 'leave' && (
        <ConfirmDialog
          title={t('dm.leaveGroup')}
          message={t('dm.leaveGroupMessage', { name })}
          confirmLabel={t('dm.leave')}
          pending={leave.isPending}
          error={leave.error?.message}
          onConfirm={() => leave.mutate(undefined, { onSuccess: () => setDialog(null) })}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'delete' && (
        <ConfirmDialog
          title={t('dm.delete')}
          message={t('dm.deleteMessage')}
          confirmLabel={t('actions.delete')}
          pending={leave.isPending}
          error={leave.error?.message}
          onConfirm={() => leave.mutate(undefined, { onSuccess: () => setDialog(null) })}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'rename' && <RenameGroupDialog channel={channel} onClose={() => setDialog(null)} />}
    </>
  );
  const reset = () => {
    clipboard.reset();
    notifications.reset();
    setListError(null);
    icon.reset();
  };
  return {
    items,
    dialogs,
    close,
    closing: leave.isPending,
    error: clipboard.error ?? notifications.error ?? listError ?? icon.error?.message ?? null,
    reset,
    pinned,
  };
}

function DmMenuArea({ channel, person, children }: { channel: DmChannel; person?: ReturnType<typeof useUserMenu>; children: ReactNode }) {
  const { t } = useTranslation();
  const menu = useDmMenu(channel, person);
  const contextMenu = useContextMenu(t('dm.menu'), menu.items);
  return (
    <div {...contextMenu.handlers}>
      {children}
      {contextMenu.menu}
      {menu.dialogs}
      {menu.error && <ErrorDialog message={menu.error} onClose={menu.reset} />}
    </div>
  );
}

function DirectDmMenuArea({ channel, other, children }: { channel: DmChannel; other: PublicUser; children: ReactNode }) {
  const person = useUserMenu(other, undefined, { withMessage: false });
  return (
    <DmMenuArea channel={channel} person={person}>
      {children}
    </DmMenuArea>
  );
}

// Gives a link to a conversation (the server rail's unread DM icons) the conversation's right-click menu.
export function DmContextMenu({ channel, children }: { channel: DmChannel; children: ReactNode }) {
  const me = useCurrentUser();
  const [other] = otherRecipients(channel, me.id);
  return channel.type === 'DM' && other ? (
    <DirectDmMenuArea channel={channel} other={other}>
      {children}
    </DirectDmMenuArea>
  ) : (
    <DmMenuArea channel={channel}>{children}</DmMenuArea>
  );
}

function DmEntry({ channel, person }: { channel: DmChannel; person?: ReturnType<typeof useUserMenu> }) {
  const { t } = useTranslation();
  const { t: tRead } = useTranslation('reading');
  const me = useCurrentUser();
  const unread = useEffectiveUnread()?.find((s) => s.channelId === channel.id);
  const menu = useDmMenu(channel, person);
  const name = dmName(channel, me.id);
  const isGroup = channel.type === 'GROUP_DM';
  const orphan = isOrphanDm(channel, me.id);
  const [other] = otherRecipients(channel, me.id);
  const presence = usePresenceOf()(other?.id ?? '');
  const status = activeCustomStatus(presence?.customStatus);
  const contextMenu = useContextMenu(t('dm.menu'), menu.items);
  const error = menu.error;

  return (
    <li className="group relative" {...contextMenu.handlers}>
      <NavLink
        to={`/app/dm/${channel.id}`}
        data-nav-item
        className={({ isActive }) =>
          `flex h-11 items-center gap-3 rounded-md pr-14 pl-2 transition-colors duration-(--sis-duration-fast) pointer-coarse:pr-11 ${
            isActive ? 'bg-accent-soft text-text' : isUnread(unread) ? 'text-text hover:bg-hover' : 'text-muted hover:bg-hover hover:text-text'
          }`
        }
      >
        {({ isActive }) => (
          <>
            <DmAvatar channel={channel} meId={me.id} />
            <span className="min-w-0 flex-1">
              <span className={`flex items-center gap-1 text-[0.9375rem] leading-5 ${!isActive && isUnread(unread) ? 'font-semibold' : 'font-medium'}`}>
                <span className="truncate">{name}</span>
                {menu.pinned && (
                  <span role="img" aria-label={tRead('favorites.pinned')} title={tRead('favorites.pinned')} className="shrink-0 text-faint">
                    <PinIcon />
                  </span>
                )}
              </span>
              {isGroup ? (
                <span className="block truncate text-xs text-faint">
                  {t('dm.memberCount', { count: channel.recipients.length })}
                </span>
              ) : status ? (
                <span className="block truncate text-xs text-faint">{status.text}</span>
              ) : (
                <ActivityStatus activities={presence?.activities} />
              )}
            </span>
            {!isActive && !orphan && !!unread?.mentionCount && (
              <span
                role="img"
                aria-label={t('channels.mentions', { count: unread.mentionCount })}
                className="sis-badge-in flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-bold text-accent-fg tabular-nums"
              >
                {unread.mentionCount}
              </span>
            )}
          </>
        )}
      </NavLink>
      <Menu
        label={t('dm.menu')}
        items={menu.items()}
        buttonClassName={rowButton}
        className="absolute top-1/2 right-7 -translate-y-1/2 pointer-coarse:right-1"
      >
        <MoreIcon />
      </Menu>
      <button
        type="button"
        // On touch screens closing lives in the row's menu only, so a stray tap can't hide the conversation.
        className={`${rowButton} absolute top-1/2 right-1 -translate-y-1/2 pointer-coarse:hidden`}
        aria-label={isGroup ? t('dm.leaveGroup') : t('dm.close')}
        title={isGroup ? t('dm.leaveGroup') : t('dm.close')}
        disabled={menu.closing}
        onClick={menu.close}
      >
        <CloseIcon />
      </button>
      {error && (
        <div className="px-2">
          <FormError message={error} />
        </div>
      )}
      {contextMenu.menu}
      {menu.dialogs}
    </li>
  );
}

export function HomeSidebar({ onFind }: { onFind: () => void }) {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const dms = useDms();
  const pinnedIds = useFavorites().data?.pinnedDmIds;
  const shown = useVisibleDms(dms.data);
  // Pinned conversations first, in the order they were pinned; the rest keep their recent-first order.
  const visible = pinnedIds && shown && [...shown.filter((c) => pinnedIds.includes(c.id)).sort((a, b) => pinnedIds.indexOf(a.id) - pinnedIds.indexOf(b.id)), ...shown.filter((c) => !pinnedIds.includes(c.id))];
  const incoming = useRelationships().data?.filter((r) => r.type === 'INCOMING').length ?? 0;
  const [creating, setCreating] = useState(false);
  const atHome = !!useMatch({ path: '/app', end: true });
  return (
    <>
      <header className="flex h-12 shrink-0 items-center border-b border-border px-2.5">
        <h2 className="sr-only">{t('shell.home')}</h2>
        <button
          type="button"
          onClick={onFind}
          className="flex h-8 w-full items-center justify-center rounded-md bg-sunken px-2.5 text-sm font-medium text-faint transition-colors duration-(--sis-duration-fast) hover:text-muted"
        >
          {t('dm.find')}
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        <NavLink
          to="/app/friends"
          data-nav-item
          className={({ isActive }) =>
            `flex h-10 items-center gap-3 rounded-md px-2.5 font-medium transition-colors duration-(--sis-duration-fast) ${
              isActive || atHome ? 'bg-accent-soft text-text' : 'text-muted hover:bg-hover hover:text-text'
            }`
          }
        >
          <UsersIcon />
          <span className="flex-1">{t('friends.title')}</span>
          {incoming > 0 && (
            <span
              role="img"
              aria-label={t('friends.incomingCount', { count: incoming })}
              className="sis-badge-in flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-bold text-accent-fg tabular-nums"
            >
              {incoming}
            </span>
          )}
        </NavLink>
        <div className="pt-2">
          <FavoritesSection />
        </div>
        <div className="flex items-center justify-between pt-2 pr-1 pb-1 pl-2">
          <h3 className="text-xs font-semibold text-faint">{t('dm.title')}</h3>
          <button
            type="button"
            aria-label={t('dm.createGroup')}
            title={t('dm.createGroup')}
            onClick={() => setCreating(true)}
            className="flex size-6 items-center justify-center rounded-sm text-faint transition-colors duration-(--sis-duration-fast) hover:text-text pointer-coarse:size-9"
          >
            <PlusIcon />
          </button>
        </div>
        <FormError message={dms.error?.message} />
        {visible?.length === 0 && <p className="px-2 py-1 text-sm text-faint">{t('dm.empty')}</p>}
        <ul aria-label={t('dm.title')} className="flex flex-col gap-px">
          {visible?.map((channel) => {
            const [other] = otherRecipients(channel, me.id);
            return channel.type === 'DM' && other ? (
              <DirectDmEntry key={channel.id} channel={channel} other={other} />
            ) : (
              <DmEntry key={channel.id} channel={channel} />
            );
          })}
        </ul>
      </div>
      {creating && <CreateGroupDialog onClose={() => setCreating(false)} />}
    </>
  );
}

// Badge count for the home button: incoming friend requests plus unread DM messages.
// Hidden conversations and those with a deleted account don't count: their badge couldn't be cleared.
export function useHomeBadge() {
  const me = useCurrentUser();
  const incoming = useRelationships().data?.filter((r) => r.type === 'INCOMING').length ?? 0;
  const counted = new Set(useVisibleDms(useDms().data)?.filter((c) => !isOrphanDm(c, me.id)).map((c) => c.id));
  const states = useEffectiveUnread()?.filter((s) => s.serverId === null && counted.has(s.channelId));
  const dm = serverUnread(states, null);
  return { requests: incoming, unread: dm.unread };
}

function RenameGroupDialog({ channel, onClose }: { channel: DmChannel; onClose: () => void }) {
  const { t } = useTranslation();
  const [error, setError] = useState<string | undefined>();
  const rename = useMutation({
    mutationFn: (name: string | null) =>
      api<DmChannelResponse>(`/api/dms/${channel.id}`, { method: 'PATCH', body: { name } }),
    onSuccess: ({ channel: saved }) => {
      upsertDm(saved);
      onClose();
    },
  });

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const parsed = updateGroupDmSchema.safeParse(Object.fromEntries(new FormData(e.currentTarget)));
    setError(parsed.success ? undefined : issuesToFields(parsed.error.issues).name);
    if (parsed.success) rename.mutate(parsed.data.name);
  }

  return (
    <Dialog onClose={onClose} title={t('dm.rename')}>
      <form noValidate onSubmit={submit} className="flex flex-col gap-3">
        <Field
          label={t('dm.groupName')}
          name="name"
          autoComplete="off"
          autoFocus
          maxLength={100}
          defaultValue={channel.name ?? ''}
          placeholder={t('dm.groupNamePlaceholder')}
          error={error}
        />
        <FormError message={rename.error?.message} />
        <DialogActions>
          <button type="submit" className={primaryButton} disabled={rename.isPending}>
            {t('actions.save')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function AddPeopleDialog({ channel, onClose }: { channel: DmChannel; onClose: () => void }) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<string[]>([]);
  const inGroup = new Set(channel.recipients.map((u) => u.id));
  const friends = (useRelationships().data ?? [])
    .filter((r) => r.type === 'FRIEND' && !inGroup.has(r.user.id))
    .sort((a, b) => a.user.username.localeCompare(b.user.username));
  const room = DM_GROUP_MAX_MEMBERS - channel.recipients.length;
  const [failures, setFailures] = useState<string | null>(null);
  // One request per person; whoever fails stays selected so the user can retry.
  const add = useMutation({
    mutationFn: async (userIds: string[]) => {
      const failed: { id: string; reason: string }[] = [];
      for (const userId of userIds) {
        try {
          await api<unknown>(`/api/dms/${channel.id}/recipients/${userId}`, { method: 'PUT' });
        } catch (err) {
          failed.push({ id: userId, reason: err instanceof Error ? err.message : String(err) });
        }
      }
      return failed;
    },
    onSuccess: (failed) => {
      void queryClient.invalidateQueries({ queryKey: dmsKey });
      if (failed.length === 0) return onClose();
      setSelected(failed.map((f) => f.id));
      const name = (id: string) => {
        const user = friends.find((r) => r.user.id === id)?.user;
        return user ? displayNameOf(user) : id;
      };
      setFailures(t('dm.addFailed', { list: failed.map((f) => `${name(f.id)} (${f.reason})`).join(', ') }));
    },
  });

  return (
    <Dialog onClose={onClose} title={t('dm.addPeople')}>
      <form
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setFailures(null);
          if (selected.length > 0) add.mutate(selected);
        }}
      >
        {friends.length === 0 ? (
          <p className="text-sm text-muted">{t('dm.noFriendsToAdd')}</p>
        ) : (
          <>
            <p className="text-xs text-faint">{t('dm.roomLeft', { count: room })}</p>
            <ul className="flex max-h-64 flex-col overflow-y-auto">
              {friends.map((r) => {
                const checked = selected.includes(r.user.id);
                return (
                  <li key={r.user.id}>
                    <label className="flex h-10 cursor-pointer items-center gap-3 rounded-md px-2 hover:bg-hover">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!checked && selected.length >= room}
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
        <FormError message={failures ?? add.error?.message} />
        <DialogActions>
          <button type="submit" className={primaryButton} disabled={selected.length === 0 || add.isPending}>
            {t('dm.add')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function GroupMembers({ channel, id }: { channel: DmChannel; id: string }) {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const presenceOf = usePresenceOf();
  const isOwner = channel.ownerId === me.id;
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<PublicUser | null>(null);
  const [leaving, setLeaving] = useState(false);
  const leave = useLeaveDm(channel);
  const remove = useMutation({
    mutationFn: (userId: string) => api<void>(`/api/dms/${channel.id}/recipients/${userId}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: dmsKey });
      setRemoving(null);
    },
  });
  const people = [...channel.recipients].sort((a, b) => displayNameOf(a).localeCompare(displayNameOf(b)));

  return (
    <aside id={id} aria-label={t('members.title')} tabIndex={-1} className="sis-layer flex h-full w-68 flex-col gap-2 overflow-y-auto bg-surface px-2 py-3">
      <h2 className="px-2 text-xs font-semibold text-faint">
        {t('members.title')} — {people.length}
      </h2>
      {isOwner && people.length < DM_GROUP_MAX_MEMBERS && (
        <button type="button" className={`${secondaryButton} mx-2`} onClick={() => setAdding(true)}>
          {t('dm.addPeople')}
        </button>
      )}
      <ul className="flex flex-col gap-px">
        {people.map((user) => {
          const info = user.id === me.id ? undefined : presenceOf(user.id);
          return (
            <PersonRow
              key={user.id}
              user={user}
              presence={info?.presence}
              customStatus={info?.customStatus}
              activities={info?.activities}
              name={user.id === me.id ? undefined : friendName(user)}
              badge={user.id === channel.ownerId ? t('roles.owner') : undefined}
              actions={
                isOwner &&
                user.id !== me.id && (
                  <button
                    type="button"
                    className={`${rowButton} mr-1`}
                    aria-label={t('dm.removePerson', { name: displayNameOf(user) })}
                    title={t('dm.removePerson', { name: displayNameOf(user) })}
                    onClick={() => {
                      remove.reset();
                      setRemoving(user);
                    }}
                  >
                    <CloseIcon />
                  </button>
                )
              }
            />
          );
        })}
      </ul>
      <div className="mt-auto border-t border-border px-2 pt-3">
        <button type="button" className={`${dangerOutlineButton} w-full`} onClick={() => setLeaving(true)}>
          {t('dm.leaveGroup')}
        </button>
      </div>
      {adding && <AddPeopleDialog channel={channel} onClose={() => setAdding(false)} />}
      {removing && (
        <ConfirmDialog
          title={t('dm.removeTitle')}
          message={t('dm.removeMessage', { name: displayNameOf(removing) })}
          confirmLabel={t('dm.remove')}
          pending={remove.isPending}
          error={remove.error?.message}
          onConfirm={() => remove.mutate(removing.id)}
          onClose={() => setRemoving(null)}
        />
      )}
      {leaving && (
        <ConfirmDialog
          title={t('dm.leaveGroup')}
          message={t('dm.leaveGroupMessage', { name: dmName(channel, me.id) })}
          confirmLabel={t('dm.leave')}
          pending={leave.isPending}
          error={leave.error?.message}
          onConfirm={() => leave.mutate()}
          onClose={() => setLeaving(false)}
        />
      )}
    </aside>
  );
}

export function DmView() {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const { channelId } = useParams();
  const dms = useDms();
  const channel = dms.data?.find((c) => c.id === channelId);
  if (dms.isPending) return null;
  if (!channel) return <Navigate to="/app/friends" replace state={{ notice: t('notices.dmClosed') }} />;
  return <DmConversation key={channel.id} channel={channel} meId={me.id} />;
}

// `user` is undefined when the other person deleted their account.
function CannotMessage({ user }: { user: PublicUser | undefined }) {
  const { t } = useTranslation();
  const relationship = useRelationships().data?.find((r) => r.user.id === user?.id);
  const { request, accept } = useRelationshipActions();
  // Blocked users look like unknown usernames to the API; keep the reason neutral.
  const error = request.error ? t('dm.requestFailed') : accept.error?.message;
  return (
    <div className="mx-4 mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface px-3 py-2.5 text-sm">
      <p className="min-w-0 flex-1 text-muted">{t('dm.cannotMessage')}</p>
      {user && !relationship && (
        <button type="button" className={secondaryButton} disabled={request.isPending} onClick={() => request.mutate(user.username)}>
          {t('friends.addFriend')}
        </button>
      )}
      {relationship?.type === 'OUTGOING' && (
        <button type="button" className={secondaryButton} disabled>
          {t('friends.requestSent')}
        </button>
      )}
      {relationship?.type === 'INCOMING' && (
        <button type="button" className={secondaryButton} disabled={accept.isPending} onClick={() => relationship && accept.mutate(relationship.user.id)}>
          {t('friends.accept')}
        </button>
      )}
      {error && <FormError message={error} />}
    </div>
  );
}

function DmStart({ user }: { user: PublicUser }) {
  const { t } = useTranslation();
  const { t: tp } = useTranslation('profiles');
  const profile = useProfile(user.id, undefined).data;
  const friend = useRelationships().data?.some((r) => r.user.id === user.id && r.type === 'FRIEND');
  const name = displayNameOf(user);
  const facts = [
    friend && t('dm.friends'),
    profile && profile.mutualServers.length > 0 && tp('mutualServers', { count: profile.mutualServers.length }),
  ].filter(Boolean);
  return (
    <div className="flex flex-col gap-1 px-4 pt-10 pb-4">
      <span className="mb-2">
        <Avatar user={user} size="lg" />
      </span>
      <h2 className="text-xl font-semibold break-words">{name}</h2>
      {name !== user.username && <p className="text-muted">{user.username}</p>}
      <p className="text-muted">{t('dm.start', { name })}</p>
      {facts.length > 0 && <p className="text-sm text-faint">{facts.join(' · ')}</p>}
    </div>
  );
}

// The other person in a direct message, beside the chat as in Discord: banner, status, about,
// shared servers and friends, and a private note.
function DmProfile({ user, onFullProfile }: { user: PublicUser; onFullProfile: () => void }) {
  const { t: tp } = useTranslation('profiles');
  const navigate = useNavigate();
  const context = useProfileContext(user, undefined);
  const { relationship, name, customStatus, shownUser, about, activities } = context;
  const profile = context.profile.data;
  const menu = useUserMenu(user, undefined, { onViewProfile: onFullProfile });
  const row = `${groupRow} min-h-10 py-1.5 hover:bg-hover`;
  return (
    <div className="flex min-h-full flex-col" style={profileThemeStyle(profile?.theme ?? null)}>
      <ProfileHeader
        user={shownUser}
        name={name}
        pronouns={profile?.pronouns}
        presence={relationship?.presence?.presence}
        bannerUrl={profile?.bannerUrl ?? null}
        bannerColor={bannerColorOf(profile)}
        customStatus={customStatus}
        onAvatarClick={onFullProfile}
        actions={
          <Menu label={tp('options', { name })} items={menu.items()} buttonClassName={profileOverlayButton}>
            <MoreIcon />
          </Menu>
        }
      />
      <div className="flex flex-1 flex-col gap-3 px-3 pt-3 pb-3">
        {profile && <ProfileNotices profile={profile} />}
        {profile && <ProfileBadges badges={profile.badges} />}
        <ProfileActivities activities={activities} />
        <ProfileInfo profile={profile} about={about} roles={[]} onShowAll={onFullProfile} />
        {profile && (profile.mutualServers.length > 0 || profile.mutualFriends.length > 0) && (
          <div className={groupCard}>
            {profile.mutualServers.length > 0 && (
              <details className="group/servers" open={profile.mutualServers.length <= 4}>
                <summary className={`${row} cursor-pointer list-none font-medium [&::-webkit-details-marker]:hidden`}>
                  <span className="flex-1">{tp('mutualServers', { count: profile.mutualServers.length })}</span>
                  <span className="text-faint transition-transform duration-(--sis-duration-fast) group-open/servers:rotate-90 motion-reduce:transition-none">
                    <ChevronIcon open={false} />
                  </span>
                </summary>
                <ul className="flex flex-col pb-1.5">
                  {profile.mutualServers.map((server) => (
                    <li key={server.id}>
                      <button type="button" className={row} onClick={() => navigate(`/app/servers/${server.id}`)}>
                        <ServerIcon server={server} small />
                        <span className="min-w-0 truncate">{server.name}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {profile.mutualFriends.length > 0 && (
              <details className="group/friends" open={profile.mutualFriends.length <= 4}>
                <summary className={`${row} cursor-pointer list-none font-medium [&::-webkit-details-marker]:hidden`}>
                  <span className="flex-1">{tp('mutualFriends', { count: profile.mutualFriends.length })}</span>
                  <span className="text-faint transition-transform duration-(--sis-duration-fast) group-open/friends:rotate-90 motion-reduce:transition-none">
                    <ChevronIcon open={false} />
                  </span>
                </summary>
                <ul className="flex flex-col pb-1.5">
                  {profile.mutualFriends.map((friend) => (
                    <li key={friend.id} className={`${groupRow} min-h-10 py-1.5`}>
                      <Avatar user={friend} size="sm" />
                      <span className="min-w-0 truncate">{displayNameOf(friend)}</span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
        {profile && (
          <div className={`${groupCard} px-3 py-2.5`}>
            <NoteField key={user.id} userId={user.id} note={profile.note} autoFocus={false} />
          </div>
        )}
        <FormError message={context.profile.error?.message} />
        <button type="button" className={`${secondaryButton} mt-auto w-full`} onClick={onFullProfile}>
          {tp('viewFull')}
        </button>
      </div>
      {menu.dialogs}
    </div>
  );
}

function DmProfilePanel({ user, id, onFullProfile }: { user: PublicUser; id: string; onFullProfile: () => void }) {
  const { t } = useTranslation('profiles');
  return (
    <aside
      id={id}
      aria-label={t('panel', { name: displayNameOf(user) })}
      tabIndex={-1}
      className="sis-layer flex h-full w-80 flex-col overflow-y-auto bg-surface"
    >
      <DmProfile user={user} onFullProfile={onFullProfile} />
    </aside>
  );
}

function DmConversation({ channel, meId }: { channel: DmChannel; meId: string }) {
  const { t } = useTranslation();
  const { t: tp } = useTranslation('profiles');
  const context = useDmChatContext(channel);
  const [renaming, setRenaming] = useState(false);
  const isGroup = channel.type === 'GROUP_DM';
  const name = dmName(channel, meId);
  const [other] = otherRecipients(channel, meId);
  const relationships = useRelationships().data;
  const [profileOpen, setProfileOpen] = useState(false);
  const headerStatus = isGroup ? null : activeCustomStatus(relationships?.find((r) => r.user.id === other?.id)?.presence?.customStatus);
  const pins = useRightPanel('pins');
  // Until relationships load, assume the user can write rather than flashing the notice. Calls
  // follow the same rule as messages: friends only, never a deleted account.
  const canWrite =
    isGroup || (!!other && (!relationships || relationships.some((r) => r.user.id === other.id && r.type === 'FRIEND')));
  const direct = !isGroup && other ? other : null;
  useKeybind('startCall', () => {
    const voice = getVoice();
    if (!canWrite || isIn(voice, channel.id) || voice.joining === channel.id) return false;
    startCall(channel, meId, false);
  });

  return (
    <SidePanelPage
      title={
        <div className="flex min-w-0 items-center gap-2">
          <DmAvatar channel={channel} meId={meId} />
          <InfoTitle
            name={name}
            desktop={
              direct && (
              <button
                type="button"
                className="max-w-full truncate rounded-sm hover:underline"
                title={t('viewFull', { ns: 'profiles' })}
                onClick={() => setProfileOpen(true)}
              >
                {name}
              </button>
              )
            }
          />
          {headerStatus && <span className="hidden min-w-0 truncate text-sm text-muted md:inline">· {headerStatus.text}</span>}
          {isGroup && (
            <button
              type="button"
              aria-label={t('dm.rename')}
              title={t('dm.rename')}
              onClick={() => setRenaming(true)}
              className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-text max-md:hidden"
            >
              <PencilIcon />
            </button>
          )}
        </div>
      }
      search={<MessageSearch scope={{ kind: 'dm', channelId: channel.id, recipients: channel.recipients }} />}
      actions={canWrite && <DmCallButtons channel={channel} />}
      secondary={<PinsButton channelId={channel.id} context={context} />}
      panel={
        direct
          ? (id) => <DmProfilePanel user={direct} id={id} onFullProfile={() => setProfileOpen(true)} />
          : (id) => <GroupMembers channel={channel} id={id} />
      }
      panelToggle={direct ? { label: tp('showPanel'), icon: <UserIcon /> } : undefined}
      info={{
        title: name,
        body: (
          <>
            {direct && <DmProfile user={direct} onFullProfile={() => setProfileOpen(true)} />}
            <div className="flex flex-col gap-4 pt-2 pb-4">
              <InfoGroup title={t('sidePanel.chatGroup')}>
                {isGroup && <InfoRow icon={<PencilIcon />} label={t('dm.rename')} onSelect={() => setRenaming(true)} />}
                <InfoRow icon={<PinIcon />} label={t('chat.pins')} onSelect={() => pins.open({ back: 'info' })} />
              </InfoGroup>
              <InfoGroup title={t('sidePanel.yoursGroup')}>
                <InboxRows />
              </InfoGroup>
            </div>
          </>
        ),
      }}
    >
      <DmCallPanel channel={channel} />
      <ChatPane
        context={context}
        channelId={channel.id}
        placeholder={isGroup ? t('dm.placeholderGroup', { name }) : t('dm.placeholder', { name: other ? displayNameOf(other) : name })}
        composerNotice={canWrite ? undefined : <CannotMessage user={other} />}
        voiceButton={<VoiceMessageButton channel={channel} />}
        start={
          direct ? (
            <DmStart user={direct} />
          ) : (
            <ChannelStart
              icon={<UsersIcon />}
              title={name}
              text={isGroup ? t('dm.startGroup', { name }) : t('dm.start', { name })}
            />
          )
        }
      />
      {renaming && <RenameGroupDialog channel={channel} onClose={() => setRenaming(false)} />}
      {profileOpen && direct && <FullProfileDialog user={direct} serverId={undefined} onClose={() => setProfileOpen(false)} />}
    </SidePanelPage>
  );
}
