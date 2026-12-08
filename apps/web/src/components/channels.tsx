import {
  effectiveNotification,
  hasPermission,
  hasVoiceRoom,
  isForumType,
  Permission,
  type ChannelResponse,
  type NotificationSetting,
  type Category,
  type Channel,
  type ServerDetail,
  type UnreadState,
  type UpdateLayoutInput,
} from '@sisoda/shared';
import {
  closestCenter,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  pointerWithin,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type UniqueIdentifier,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useMutation } from '@tanstack/react-query';
import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, useMatch, useNavigate } from 'react-router';
import { api, queryClient, useCurrentUser } from '../api';
import { canAny, canManageIntegrations, channelGroups, forgetServer, serverKeys, settingsSections, useMembers, useServer } from '../servers';
import { isUnread, markRead, rollUpThreads, useEffectiveUnread } from '../unread';
import { setFavorite, useIsFavorite, useJoinedThreads } from '../favorites';
import { FavoritesSection } from './favorites';
import { useLoadThreadsFor } from '../threadLookup';
import { ConfirmDialog, ErrorDialog, FormError, Menu, secondaryButton, ServerIcon, type MenuItem, useContextMenu, useCopy } from '../ui';
import { BellIcon, ChannelTypeIcon, ChatIcon, ChevronIcon, ClockIcon, CopyIcon, EyeIcon, GearIcon, GripIcon, IdIcon, LinkIcon, ListIcon, LogoutIcon, PencilIcon, PlusIcon, PrivateBadge, SlidersIcon, SpeakerIcon, StarIcon, UserIcon, UserPlusIcon, UsersIcon } from '../icons';
import {
  CreateCategoryDialog,
  CreateChannelDialog,
  InviteDialog,
  NicknameDialog,
  ServerProfileDialog,
  NotificationSettingsDialog,
  useNotificationMenu,
} from './dialogs';
import { DeleteScopeDialog } from '../pages/channelSettings';
import { useNotificationSettings } from '../notifications';
import { isIn, join, leave, useVoice } from '../voice/connection';
import { CheckIcon, TrashIcon } from '../voice/icons';
import { EventsButton } from './events';
import { WikiButton } from '../pages/wiki';
import { OnboardingLinks } from '../pages/onboarding';
import { isGreeterIn, NewcomersDialog } from '../pages/rituals';
import { StageLiveLine, VoiceChannelLink } from '../voice/VoiceChannelLink';
import { VoiceStatusLine } from '../voice/VoiceStatus';
import { VoiceParticipants } from '../voice/VoiceParticipants';

// Channel ids per group; NONE is the uncategorized group shown above all categories.
const NONE = 'none';
const noStates: UnreadState[] = [];
interface Groups {
  categoryIds: string[];
  channels: Record<string, string[]>;
}

const catId = (id: string) => `cat:${id}`;
const chId = (id: string) => `ch:${id}`;
const zoneId = (key: string) => `zone:${key}`;
const unprefix = (id: UniqueIdentifier) => String(id).slice(String(id).indexOf(':') + 1);

function toGroups(server: ServerDetail): Groups {
  const groups: Groups = { categoryIds: [], channels: {} };
  for (const group of channelGroups(server)) {
    const key = group.categoryId ?? NONE;
    if (group.categoryId) groups.categoryIds.push(group.categoryId);
    groups.channels[key] = group.channels.map((c) => c.id);
  }
  return groups;
}

function groupOf(groups: Groups, channelId: string) {
  return Object.keys(groups.channels).find((key) => groups.channels[key]?.includes(channelId));
}

function layoutBody(groups: Groups): UpdateLayoutInput {
  return {
    categoryIds: groups.categoryIds,
    channels: [NONE, ...groups.categoryIds].flatMap((key) =>
      (groups.channels[key] ?? []).map((id) => ({ id, categoryId: key === NONE ? null : key })),
    ),
  };
}

function applyGroups(server: ServerDetail, groups: Groups): ServerDetail {
  const placement = new Map<string, { categoryId: string | null; position: number }>();
  for (const [key, ids] of Object.entries(groups.channels)) {
    ids.forEach((id, position) => placement.set(id, { categoryId: key === NONE ? null : key, position }));
  }
  return {
    ...server,
    categories: server.categories.map((c) => ({ ...c, position: groups.categoryIds.indexOf(c.id) })),
    channels: server.channels.map((c) => ({ ...c, ...placement.get(c.id) })),
  };
}

// Channels only collide with channels and group drop zones, categories only with categories.
const collisionDetection: CollisionDetection = (args) => {
  const only = (prefix: string) => args.droppableContainers.filter((c) => String(c.id).startsWith(prefix));
  if (String(args.active.id).startsWith('cat:')) return closestCenter({ ...args, droppableContainers: only('cat:') });
  const channels = only('ch:');
  const zones = only('zone:');
  const onChannel = pointerWithin({ ...args, droppableContainers: channels });
  if (onChannel.length) return onChannel;
  const onZone = pointerWithin({ ...args, droppableContainers: zones });
  if (onZone.length) return onZone;
  return closestCenter({ ...args, droppableContainers: [...channels, ...zones] });
};

function useCollapsed(serverId: string) {
  const storageKey = `sisoda-collapsed:${serverId}`;
  const [collapsed, setCollapsed] = useState<string[]>(() => {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
      return Array.isArray(stored) ? stored.filter((id) => typeof id === 'string') : [];
    } catch (err) {
      console.error('Ignoring unreadable collapsed-category state', err);
      return [];
    }
  });
  function save(next: string[]) {
    localStorage.setItem(storageKey, JSON.stringify(next));
    setCollapsed(next);
  }
  const toggle = (categoryId: string) =>
    save(collapsed.includes(categoryId) ? collapsed.filter((id) => id !== categoryId) : [...collapsed, categoryId]);
  return { collapsed, toggle, collapseAll: (categoryIds: string[]) => save(categoryIds) };
}

// "Hide muted channels", per server and device, shared by the server menu and the channel list.
const hideMutedKey = (serverId: string) => `sisoda-hide-muted:${serverId}`;
const hideMutedListeners = new Set<() => void>();

function subscribeHideMuted(listener: () => void) {
  hideMutedListeners.add(listener);
  return () => hideMutedListeners.delete(listener);
}

function setHideMuted(serverId: string, hide: boolean) {
  if (hide) localStorage.setItem(hideMutedKey(serverId), '1');
  else localStorage.removeItem(hideMutedKey(serverId));
  for (const listener of hideMutedListeners) listener();
}

function useHideMuted(serverId: string) {
  return useSyncExternalStore(subscribeHideMuted, () => localStorage.getItem(hideMutedKey(serverId)) === '1');
}

// Muted channels and categories (a channel in a muted category counts as muted); a muted server hides
// nothing, and the open channel always stays.
function mutedScopes(server: ServerDetail, settings: NotificationSetting[] | undefined, activeChannelId: string | undefined) {
  const muted = (id: string, categoryId: string | null = null) => effectiveNotification(settings, null, id, null, categoryId).muted;
  return new Set([
    ...server.categories.filter((c) => muted(c.id)).map((c) => c.id),
    ...server.channels.filter((c) => c.id !== activeChannelId && muted(c.id, c.categoryId)).map((c) => c.id),
  ]);
}
const nothingHidden: ReadonlySet<string> = new Set();

const rowButton =
  'flex size-6 shrink-0 items-center justify-center rounded-sm text-faint hover:bg-hover hover:text-text opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:size-9 pointer-coarse:opacity-100';
// Touch screens edit through the long-press menu; a pencil on every row would crowd the list.
const editButton = `${rowButton} pointer-coarse:hidden`;

// Touch screens show the handles only in reorder mode (from the server menu); a mouse finds them on hover.
const handleSpace = (reordering: boolean) => (reordering ? '' : 'pointer-coarse:pl-1');

function DragHandle({ label, sortable, reordering }: { label: string; sortable: ReturnType<typeof useSortable>; reordering: boolean }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      ref={sortable.setActivatorNodeRef}
      {...sortable.attributes}
      {...sortable.listeners}
      aria-label={label}
      title={t('channels.dragHint')}
      className={`flex h-6 w-4 shrink-0 cursor-grab touch-none items-center justify-center rounded-sm text-faint opacity-0 group-hover:opacity-100 hover:text-text focus-visible:opacity-100 pointer-coarse:h-9 pointer-coarse:w-8 pointer-coarse:opacity-100 ${
        reordering ? '' : 'pointer-coarse:hidden'
      }`}
    >
      <GripIcon />
    </button>
  );
}

interface ListProps {
  server: ServerDetail;
  // Server-wide MANAGE_CHANNELS: reorder, create, edit categories.
  canManage: boolean;
  reordering: boolean;
  activeChannelId: string | undefined;
  onEditChannel: (channel: Channel) => void;
  onInviteToChannel: (channel: Channel) => void;
  onEditCategory: (category: Category) => void;
  onDeleteChannel: (channel: Channel) => void;
  onDeleteCategory: (category: Category) => void;
  onCreateChannel: (categoryId: string | null) => void;
  // Rolled up per channel row (threads included).
  unread: Map<string, UnreadState>;
  // Channels and categories left out by "hide muted channels".
  hidden: ReadonlySet<string>;
}

function ChannelRow({
  channel,
  serverId,
  canManage,
  reordering,
  active,
  unread,
  onEdit,
  onInvite,
  onDelete,
  onCreateChannel,
}: {
  channel: Channel;
  serverId: string;
  canManage: boolean;
  reordering: boolean;
  active: boolean;
  unread: UnreadState | undefined;
  onEdit: () => void;
  onInvite: () => void;
  onDelete: () => void;
  onCreateChannel: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const clipboard = useCopy();
  const voice = useVoice();
  const sortable = useSortable({ id: chId(channel.id), disabled: !canManage });
  const canEdit = hasPermission(channel.permissions, Permission.MANAGE_CHANNELS);
  const canInvite = hasPermission(channel.permissions, Permission.CREATE_INVITE);
  const hasUnread = !active && isUnread(unread);
  const mentions = active ? 0 : (unread?.mentionCount ?? 0);
  const notifications = useNotificationMenu(channel.id, true);
  const { t: tRead } = useTranslation('reading');
  const favorite = useIsFavorite(channel.id);
  const [favoriteError, setFavoriteError] = useState<string | null>(null);
  // Muted here or through its category; a muted server doesn't dim every channel.
  const muted = effectiveNotification(useNotificationSettings().data, null, channel.id, null, channel.categoryId).muted;
  const path = `/app/servers/${serverId}/${channel.id}`;
  const isVoice = hasVoiceRoom(channel.type);
  const here = isIn(voice, channel.id);
  const duplicate = useMutation({
    mutationFn: () => api<ChannelResponse>(`/api/servers/${serverId}/channels/${channel.id}/clone`, { method: 'POST' }),
  });
  const error = duplicate.error?.message ?? notifications.error ?? clipboard.error ?? favoriteError;
  const contextMenu = useContextMenu(t('contextMenu.channel'), () => [
    ...(isVoice && !here && hasPermission(channel.permissions, Permission.CONNECT)
      ? [
          {
            label: t('contextMenu.joinVoice'),
            icon: <SpeakerIcon />,
            onSelect: () => {
              navigate(path);
              void join(serverId, channel.id);
            },
          },
        ]
      : []),
    ...(isVoice && here ? [{ label: t('contextMenu.leaveVoice'), icon: <LogoutIcon />, onSelect: leave }] : []),
    ...(isVoice ? [{ label: t('contextMenu.openChat'), icon: <ChatIcon />, onSelect: () => navigate(path) }] : []),
    ...(isUnread(unread) && unread?.lastMessageId
      ? [{ label: t('contextMenu.markRead'), icon: <CheckIcon />, separatorBefore: isVoice, onSelect: () => void markRead(channel.id, unread.lastMessageId!) }]
      : []),
    ...(canInvite ? [{ label: t('contextMenu.inviteToChannel'), icon: <UserPlusIcon />, separatorBefore: true, onSelect: onInvite }] : []),
    {
      label: t('contextMenu.copyLink'),
      icon: <LinkIcon />,
      separatorBefore: !canInvite,
      onSelect: () => void clipboard.copy('link', `${window.location.origin}${path}`),
    },
    {
      label: favorite ? tRead('favorites.remove') : tRead('favorites.add'),
      icon: <StarIcon />,
      onSelect: () =>
        void setFavorite(channel.id, !favorite).catch((err: unknown) => setFavoriteError(err instanceof Error ? err.message : String(err))),
    },
    { ...notifications.muteItem(t('contextMenu.muteChannel'), t('contextMenu.unmuteChannel')), separatorBefore: true },
    notifications.levelItem(),
    ...(canEdit
      ? [
          { label: t('contextMenu.editChannel'), icon: <PencilIcon />, separatorBefore: true, onSelect: onEdit },
          ...(canManage
            ? [
                { label: t('contextMenu.duplicateChannel'), icon: <CopyIcon />, onSelect: () => duplicate.mutate() },
                { label: t('contextMenu.createChannel'), icon: <PlusIcon />, onSelect: onCreateChannel },
              ]
            : []),
          {
            label: t('contextMenu.deleteChannel'),
            icon: <TrashIcon />,
            danger: true,
            onSelect: onDelete,
          },
        ]
      : []),
    { label: t('contextMenu.copyChannelId'), icon: <IdIcon />, separatorBefore: true, onSelect: () => void clipboard.copy('id', channel.id) },
  ]);
  return (
    <li
      ref={sortable.setNodeRef}
      style={{ transform: CSS.Translate.toString(sortable.transform), transition: sortable.transition }}
      className={sortable.isDragging ? 'opacity-40' : ''}
      {...contextMenu.handlers}
    >
      {contextMenu.menu}
      {error && (
        <ErrorDialog
          message={error}
          onClose={() => {
            duplicate.reset();
            notifications.reset();
            clipboard.reset();
            setFavoriteError(null);
          }}
        />
      )}
      <div
        className={`group relative flex h-8 items-center gap-0.5 rounded-md pr-1 text-[0.9375rem] font-medium transition-colors duration-(--sis-duration-fast) pointer-coarse:h-10 ${
          active
            ? 'bg-accent-soft text-text'
            : hasUnread
              ? 'text-text hover:bg-hover'
              : 'text-faint hover:bg-hover hover:text-muted'
        } ${muted && !active ? 'opacity-45' : ''} ${canManage ? handleSpace(reordering) : 'pl-1.5'}`}
      >
        {/* Unread channels get a pip at the column edge, so they stand out from read ones at a glance. */}
        {hasUnread && <span aria-hidden className="sis-badge-in absolute top-1/2 -left-2 h-2 w-1 -translate-y-1/2 rounded-r-full bg-text" />}
        {canManage && (
          <DragHandle label={t('channels.moveChannel', { name: channel.name })} sortable={sortable} reordering={reordering} />
        )}
        {!hasVoiceRoom(channel.type) ? (
          <NavLink
            to={`/app/servers/${serverId}/${channel.id}`}
            data-nav-item
            className={`flex h-full min-w-0 flex-1 items-center gap-1.5 ${hasUnread ? 'font-semibold' : ''}`}
          >
            <span className={`relative shrink-0 ${hasUnread || active ? 'text-muted' : 'text-faint'} ${channel.private ? 'mr-1' : ''}`}>
              <ChannelTypeIcon type={channel.type} />
              {channel.private && <PrivateBadge />}
            </span>
            <span className="truncate">{channel.name}</span>
          </NavLink>
        ) : (
          <div className="flex h-full min-w-0 flex-1 items-center">
            <VoiceChannelLink serverId={serverId} channel={channel} />
          </div>
        )}
        {mentions > 0 && (
          <span
            role="img"
            aria-label={t('channels.mentions', { count: mentions })}
            className="sis-badge-in flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-bold text-accent-fg tabular-nums"
          >
            {mentions}
          </span>
        )}
        {canInvite && (
          <button
            type="button"
            className={editButton}
            aria-label={t('channels.inviteTo', { name: channel.name })}
            title={t('contextMenu.inviteToChannel')}
            onClick={onInvite}
          >
            <UserPlusIcon />
          </button>
        )}
        {canEdit && (
          <button
            type="button"
            className={editButton}
            aria-label={t('channels.editChannel', { name: channel.name })}
            title={t('contextMenu.editChannel')}
            onClick={onEdit}
          >
            <GearIcon />
          </button>
        )}
      </div>
      {channel.type === 'STAGE' && <StageLiveLine serverId={serverId} channelId={channel.id} />}
      {channel.type === 'VOICE' && <VoiceStatusLine serverId={serverId} channelId={channel.id} />}
      {/* Forum posts are the forum's content and stay inside it, so only text channels list joined threads. */}
      {!isForumType(channel.type) && <JoinedThreads serverId={serverId} channel={channel} />}
      {hasVoiceRoom(channel.type) && <VoiceParticipants serverId={serverId} channelId={channel.id} stage={channel.type === 'STAGE'} />}
    </li>
  );
}

function ChannelGroup({
  channelIds,
  byId,
  props,
  dropHint,
}: {
  channelIds: string[];
  byId: Map<string, Channel>;
  props: ListProps;
  dropHint: boolean;
}) {
  const { t } = useTranslation();
  const shown = channelIds.filter((id) => !props.hidden.has(id));
  return (
    <SortableContext items={shown.map(chId)} strategy={verticalListSortingStrategy}>
      <ul className="flex flex-col gap-px">
        {shown.map((id) => {
          const channel = byId.get(id);
          if (!channel) return null;
          return (
            <ChannelRow
              key={id}
              channel={channel}
              serverId={props.server.id}
              canManage={props.canManage}
              reordering={props.reordering}
              active={props.activeChannelId === id}
              unread={props.unread.get(id)}
              onEdit={() => props.onEditChannel(channel)}
              onInvite={() => props.onInviteToChannel(channel)}
              onDelete={() => props.onDeleteChannel(channel)}
              onCreateChannel={() => props.onCreateChannel(channel.categoryId)}
            />
          );
        })}
      </ul>
      {dropHint && channelIds.length === 0 && (
        <p className="flex h-8 items-center rounded-md border border-dashed border-border px-2 text-xs text-faint">
          {t('channels.uncategorized')}
        </p>
      )}
    </SortableContext>
  );
}

function DropZone({ groupKey, children }: { groupKey: string; children: ReactNode }) {
  const { setNodeRef } = useDroppable({ id: zoneId(groupKey) });
  return <div ref={setNodeRef}>{children}</div>;
}

function CategoryBlock({
  category,
  channelIds,
  byId,
  props,
  collapsed,
  onToggle,
  onCollapseAll,
}: {
  category: Category;
  channelIds: string[];
  byId: Map<string, Channel>;
  props: ListProps;
  collapsed: boolean;
  onToggle: () => void;
  onCollapseAll: () => void;
}) {
  const { t } = useTranslation();
  const clipboard = useCopy();
  const sortable = useSortable({ id: catId(category.id), disabled: !props.canManage });
  const visible = collapsed ? channelIds.filter((id) => id === props.activeChannelId) : channelIds;
  const notifications = useNotificationMenu(category.id, true);
  // Its channels and their threads, each marked read up to its own newest message.
  const unread = useEffectiveUnread()?.filter((s) => s.categoryId === category.id && isUnread(s)) ?? [];
  const contextMenu = useContextMenu(t('contextMenu.category'), () => [
    ...(unread.length > 0
      ? [{ label: t('contextMenu.markRead'), icon: <CheckIcon />, onSelect: () => unread.forEach((s) => void markRead(s.channelId, s.lastMessageId!)) }]
      : []),
    { label: t('contextMenu.collapseCategory'), icon: <ListIcon />, toggle: true, checked: collapsed, separatorBefore: true, onSelect: onToggle },
    { label: t('contextMenu.collapseAll'), icon: <ListIcon />, onSelect: onCollapseAll },
    { ...notifications.muteItem(t('contextMenu.muteCategory'), t('contextMenu.unmuteCategory')), separatorBefore: true },
    notifications.levelItem(),
    ...(props.canManage
      ? [
          { label: t('contextMenu.editCategory'), icon: <PencilIcon />, separatorBefore: true, onSelect: () => props.onEditCategory(category) },
          { label: t('contextMenu.createChannel'), icon: <PlusIcon />, onSelect: () => props.onCreateChannel(category.id) },
          {
            label: t('contextMenu.deleteCategory'),
            icon: <TrashIcon />,
            danger: true,
            onSelect: () => props.onDeleteCategory(category),
          },
        ]
      : []),
    { label: t('contextMenu.copyCategoryId'), icon: <IdIcon />, separatorBefore: true, onSelect: () => void clipboard.copy('id', category.id) },
  ]);
  const error = notifications.error ?? clipboard.error;
  // A muted category whose channels are all hidden goes too.
  if (props.hidden.has(category.id) && visible.every((id) => props.hidden.has(id))) return null;
  return (
    <div
      ref={sortable.setNodeRef}
      style={{ transform: CSS.Translate.toString(sortable.transform), transition: sortable.transition }}
      className={sortable.isDragging ? 'opacity-40' : ''}
      {...contextMenu.handlers}
    >
      {contextMenu.menu}
      {error && (
        <ErrorDialog
          message={error}
          onClose={() => {
            notifications.reset();
            clipboard.reset();
          }}
        />
      )}
      <DropZone groupKey={category.id}>
        <div className="group flex h-8 items-center gap-0.5 pt-4 pr-1 pointer-coarse:h-12">
          {props.canManage && (
            <DragHandle label={t('channels.moveCategory', { name: category.name })} sortable={sortable} reordering={props.reordering} />
          )}
          <button
            type="button"
            aria-expanded={!collapsed}
            onClick={onToggle}
            className={`flex min-w-0 flex-1 items-center gap-1 text-xs font-semibold text-faint transition-colors duration-(--sis-duration-fast) hover:text-muted motion:[&_svg]:transition-transform [&_svg]:duration-(--sis-duration-fast) ${
              props.canManage ? handleSpace(props.reordering) : 'pl-1'
            }`}
          >
            <span className="truncate">{category.name}</span>
            <ChevronIcon open={!collapsed} />
          </button>
          {props.canManage && (
            <>
              <button
                type="button"
                className={rowButton}
                aria-label={t('channels.addToCategory', { name: category.name })}
                onClick={() => props.onCreateChannel(category.id)}
              >
                <PlusIcon />
              </button>
              <button
                type="button"
                className={editButton}
                aria-label={t('channels.editCategory', { name: category.name })}
                onClick={() => props.onEditCategory(category)}
              >
                <PencilIcon />
              </button>
            </>
          )}
        </div>
        <div className="pt-0.5">
          <ChannelGroup channelIds={visible} byId={byId} props={props} dropHint={false} />
        </div>
      </DropZone>
    </div>
  );
}

// Archived channels leave their categories and sit together at the bottom, out of the way.
const ARCHIVE_GROUP = 'archive';

function ArchiveBlock({ channelIds, byId, props, collapsed, onToggle }: {
  channelIds: string[];
  byId: Map<string, Channel>;
  props: ListProps;
  collapsed: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation('serverAdmin');
  const visible = collapsed ? channelIds.filter((id) => id === props.activeChannelId) : channelIds;
  if (channelIds.every((id) => props.hidden.has(id))) return null;
  return (
    <div>
      <div className="flex h-8 items-center pt-4 pr-1 pointer-coarse:h-12">
        <button
          type="button"
          aria-expanded={!collapsed}
          onClick={onToggle}
          className="flex min-w-0 flex-1 items-center gap-1 pl-1 text-xs font-semibold text-faint transition-colors duration-(--sis-duration-fast) hover:text-muted motion:[&_svg]:transition-transform [&_svg]:duration-(--sis-duration-fast)"
        >
          <span className="truncate">{t('archive.section')}</span>
          <ChevronIcon open={!collapsed} />
        </button>
      </div>
      <div className="pt-0.5">
        <ChannelGroup channelIds={visible} byId={byId} props={{ ...props, reordering: false }} dropHint={false} />
      </div>
    </div>
  );
}

function ChannelList(fullProps: ListProps) {
  const { t } = useTranslation();
  const { server } = fullProps;
  const archivedIds = server.channels.filter((c) => c.archived).map((c) => c.id);
  const props = archivedIds.length > 0 ? { ...fullProps, hidden: new Set([...fullProps.hidden, ...archivedIds]) } : fullProps;
  const { collapsed, toggle, collapseAll } = useCollapsed(server.id);
  const [draft, setDraft] = useState<Groups | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const saveLayout = useMutation({
    mutationFn: ({ groups }: { groups: Groups; previous: ServerDetail }) =>
      api<void>(`/api/servers/${server.id}/layout`, { method: 'PUT', body: layoutBody(groups) }),
    onError: (_err, { previous }) => {
      queryClient.setQueryData(serverKeys.detail(server.id), previous);
      void queryClient.invalidateQueries({ queryKey: serverKeys.detail(server.id) });
    },
  });

  const groups = draft ?? toGroups(server);
  const channelsById = new Map(server.channels.map((c) => [c.id, c]));
  const categoriesById = new Map(server.categories.map((c) => [c.id, c]));

  function nameOf(id: UniqueIdentifier | undefined) {
    if (id === undefined) return '';
    const key = unprefix(id);
    return String(id).startsWith('cat:')
      ? t('channels.dnd.category', { name: categoriesById.get(key)?.name ?? '' })
      : t('channels.dnd.channel', { name: channelsById.get(key)?.name ?? '' });
  }

  const announcements: Announcements = {
    onDragStart: ({ active }) => t('channels.dnd.start', { item: nameOf(active.id) }),
    onDragOver: ({ active, over }) =>
      over
        ? t('channels.dnd.over', {
            item: nameOf(active.id),
            target: String(over.id).startsWith('zone:') ? t('channels.dnd.newGroup') : nameOf(over.id),
          })
        : undefined,
    onDragEnd: ({ active, over }) =>
      over ? t('channels.dnd.dropped', { item: nameOf(active.id) }) : t('channels.dnd.stayed', { item: nameOf(active.id) }),
    onDragCancel: ({ active }) => t('channels.dnd.cancelled', { item: nameOf(active.id) }),
  };

  function onDragOver({ active, over }: DragOverEvent) {
    if (!over || !String(active.id).startsWith('ch:')) return;
    const channelId = unprefix(active.id);
    const overId = String(over.id);
    setDraft((current) => {
      const g = current ?? toGroups(server);
      const from = groupOf(g, channelId);
      const to = overId.startsWith('zone:') ? unprefix(overId) : groupOf(g, unprefix(overId));
      if (!from || !to || from === to) return g;
      const target = [...(g.channels[to] ?? [])];
      const overIndex = overId.startsWith('ch:') ? target.indexOf(unprefix(overId)) : -1;
      target.splice(overIndex === -1 ? target.length : overIndex, 0, channelId);
      return {
        ...g,
        channels: { ...g.channels, [from]: (g.channels[from] ?? []).filter((id) => id !== channelId), [to]: target },
      };
    });
  }

  function onDragEnd({ active, over }: DragEndEvent) {
    setDragId(null);
    setDraft(null);
    if (!over) return;
    let next = groups;
    const activeKey = unprefix(active.id);
    const overKey = unprefix(over.id);
    if (String(active.id).startsWith('cat:')) {
      const from = next.categoryIds.indexOf(activeKey);
      const to = next.categoryIds.indexOf(overKey);
      if (from !== -1 && to !== -1) next = { ...next, categoryIds: arrayMove(next.categoryIds, from, to) };
    } else if (String(over.id).startsWith('ch:')) {
      const group = groupOf(next, activeKey);
      const ids = group ? next.channels[group] : undefined;
      if (group && ids?.includes(overKey)) {
        next = {
          ...next,
          channels: { ...next.channels, [group]: arrayMove(ids, ids.indexOf(activeKey), ids.indexOf(overKey)) },
        };
      }
    }
    if (JSON.stringify(layoutBody(next)) === JSON.stringify(layoutBody(toGroups(server)))) return;
    queryClient.setQueryData(serverKeys.detail(server.id), applyGroups(server, next));
    saveLayout.mutate({ groups: next, previous: server });
  }

  const dragging = dragId ? (String(dragId).startsWith('cat:') ? 'category' : 'channel') : null;

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collisionDetection}
      accessibility={{
        announcements,
        screenReaderInstructions: {
          draggable: t('channels.dnd.instructions'),
        },
      }}
      onDragStart={({ active }) => {
        saveLayout.reset();
        setDragId(String(active.id));
        setDraft(toGroups(server));
      }}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDragCancel={() => {
        setDragId(null);
        setDraft(null);
      }}
    >
      <nav aria-label={t('channels.title')} className="flex flex-col px-2 pt-2 pb-4">
        <div className="pb-1">
          <OnboardingLinks server={server} />
          <EventsButton serverId={server.id} />
          <WikiButton serverId={server.id} />
        </div>
        <FavoritesSection serverId={server.id} />
        {saveLayout.error && (
          <div className="px-2 pb-2">
            <FormError message={saveLayout.error.message} />
          </div>
        )}
        <DropZone groupKey={NONE}>
          <ChannelGroup
            channelIds={groups.channels[NONE] ?? []}
            byId={channelsById}
            props={props}
            dropHint={dragging === 'channel'}
          />
        </DropZone>
        <SortableContext items={groups.categoryIds.map(catId)} strategy={verticalListSortingStrategy}>
          {groups.categoryIds.map((id) => {
            const category = categoriesById.get(id);
            if (!category) return null;
            const ids = groups.channels[id] ?? [];
            // Only managers see a category emptied by the archive, so they can still use it.
            if (!props.canManage && ids.length > 0 && ids.every((channelId) => archivedIds.includes(channelId))) return null;
            return (
              <CategoryBlock
                key={id}
                category={category}
                channelIds={groups.channels[id] ?? []}
                byId={channelsById}
                props={props}
                collapsed={collapsed.includes(id)}
                onToggle={() => toggle(id)}
                onCollapseAll={() => collapseAll(groups.categoryIds)}
              />
            );
          })}
        </SortableContext>
        {archivedIds.length > 0 && (
          <ArchiveBlock
            channelIds={archivedIds}
            byId={channelsById}
            props={fullProps}
            collapsed={collapsed.includes(ARCHIVE_GROUP)}
            onToggle={() => toggle(ARCHIVE_GROUP)}
          />
        )}
      </nav>
      <DragOverlay dropAnimation={null}>
        {dragId && (
          <div className="flex h-8 items-center gap-1.5 rounded-md border border-border bg-raised px-2 text-sm text-text">
            {dragging === 'channel' ? (
              <>
                <span className="text-faint">
                  <ChannelTypeIcon type={channelsById.get(unprefix(dragId))?.type ?? 'TEXT'} />
                </span>
                {channelsById.get(unprefix(dragId))?.name}
              </>
            ) : (
              <span className="text-xs font-semibold text-muted">{categoriesById.get(unprefix(dragId))?.name}</span>
            )}
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
}

type DialogState =
  | { kind: 'invite'; channel?: Channel }
  | { kind: 'createChannel'; categoryId: string | null }
  | { kind: 'createCategory' }
  | { kind: 'delete'; scope: { channel: Channel } | { category: Category } }
  | { kind: 'leave' }
  | { kind: 'notifications' }
  | { kind: 'nickname' }
  | { kind: 'serverProfile' }
  | { kind: 'newcomers' };

const serverMenuButton =
  'flex h-9 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-muted transition-colors duration-(--sis-duration-fast) hover:bg-hover aria-expanded:bg-hover motion:[&>svg:last-child]:transition-transform [&>svg:last-child]:duration-(--sis-duration-fast) aria-expanded:[&>svg:last-child]:rotate-180';
// Over a banner: light text on a shade of the image, hover only darkens it a little.
const bannerHeader = 'text-white [&_button]:text-white/85 [&_button:hover]:bg-black/25 [&_button[aria-expanded=true]]:bg-black/25 [&_button:hover]:text-white';
const menuButton =
  'flex size-8 shrink-0 items-center justify-center rounded-md text-muted transition-colors duration-(--sis-duration-fast) hover:bg-hover hover:text-text aria-expanded:bg-hover aria-expanded:text-text';

// The server's own menu: the header dropdown and a right click on its icon in the server rail.
// Items need the server's detail; `enabled` lets the rail load it only once it's about to be used.
export function useServerActions(serverId: string, enabled = true) {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const navigate = useNavigate();
  const server = useServer(serverId, enabled);
  const members = useMembers(serverId, enabled).data;
  const unreadStates = useEffectiveUnread()?.filter((s) => s.serverId === serverId);
  const clipboard = useCopy();
  const notifications = useNotificationMenu(serverId, false);
  const hideMuted = useHideMuted(serverId);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const close = () => setDialog(null);

  const leave = useMutation({
    mutationFn: () => api<void>(`/api/servers/${serverId}/leave`, { method: 'POST' }),
    onSuccess: () => {
      setDialog(null);
      navigate('/app', { replace: true });
      forgetServer(serverId);
    },
  });

  function open(next: DialogState) {
    leave.reset();
    setDialog(next);
  }

  const data = server.data;
  const unread = (unreadStates ?? []).filter(isUnread);
  const hideMutedItem: MenuItem = {
    label: t('contextMenu.hideMuted'),
    icon: <EyeIcon />,
    toggle: true,
    checked: hideMuted,
    onSelect: () => setHideMuted(serverId, !hideMuted),
  };
  function items(extra: MenuItem[] = []): MenuItem[] {
    const copyId = { label: t('contextMenu.copyServerId'), icon: <IdIcon />, separatorBefore: true, onSelect: () => void clipboard.copy('id', serverId) };
    const markAllRead = unread.length
      ? [{ label: t('contextMenu.markRead'), icon: <CheckIcon />, onSelect: () => unread.forEach((s) => void markRead(s.channelId, s.lastMessageId!)) }]
      : [];
    if (!data) return [...markAllRead, copyId];
    const isOwner = data.ownerId === me.id;
    const can = (bit: bigint) => hasPermission(data.permissions, bit);
    // Webhook managers without any server-wide settings permission land on the integrations page.
    const settingsPath =
      settingsSections.find((s) => canAny(data.permissions, s.bit))?.path ??
      (canManageIntegrations(data) ? 'integrations' : undefined);
    return [
      ...markAllRead,
      ...(can(Permission.CREATE_INVITE) ? [{ label: t('channels.invite'), icon: <UserPlusIcon />, separatorBefore: unread.length > 0, onSelect: () => open({ kind: 'invite' }) }] : []),
      ...(can(Permission.MANAGE_CHANNELS)
        ? [
            {
              label: t('channels.createChannel'),
              icon: <PlusIcon />,
              separatorBefore: true,
              onSelect: () => open({ kind: 'createChannel', categoryId: channelGroups(data)[1]?.categoryId ?? null }),
            },
            { label: t('channels.createCategory'), icon: <ListIcon />, onSelect: () => open({ kind: 'createCategory' }) },
          ]
        : []),
      ...(can(Permission.MANAGE_EVENTS)
        ? [{ label: t('contextMenu.createEvent'), icon: <ClockIcon />, onSelect: () => navigate(`/app/servers/${serverId}/events`) }]
        : []),
      ...(isGreeterIn(data.roles, members?.find((m) => m.user.id === me.id)?.roleIds ?? [])
        ? [{ label: t('newcomers.title', { ns: 'rituals' }), icon: <UsersIcon />, onSelect: () => open({ kind: 'newcomers' }) }]
        : []),
      ...extra,
      { ...notifications.muteItem(t('contextMenu.muteServer'), t('contextMenu.unmuteServer')), icon: <BellIcon />, separatorBefore: true },
      { label: t('notificationSettings.server'), icon: <SlidersIcon />, onSelect: () => open({ kind: 'notifications' }) },
      hideMutedItem,
      ...(can(Permission.CHANGE_NICKNAME) ? [{ label: t('nickname.changeOwn'), icon: <PencilIcon />, onSelect: () => open({ kind: 'nickname' }) }] : []),
      { label: t('serverProfile.title', { ns: 'looks' }), icon: <UserIcon />, onSelect: () => open({ kind: 'serverProfile' }) },
      ...(settingsPath !== undefined
        ? [
            {
              label: t('serverSettings.title'),
              icon: <GearIcon />,
              onSelect: () => navigate(`/app/servers/${serverId}/settings${settingsPath ? `/${settingsPath}` : ''}`),
            },
          ]
        : []),
      ...(isOwner ? [] : [{ label: t('channels.leaveServer'), icon: <LogoutIcon />, danger: true, separatorBefore: true, onSelect: () => open({ kind: 'leave' }) }]),
      copyId,
    ];
  }

  const actionError = notifications.error ?? clipboard.error;
  const dialogs = data && (
    <>
      {actionError && (
        <ErrorDialog
          message={actionError}
          onClose={() => {
            notifications.reset();
            clipboard.reset();
          }}
        />
      )}
      {dialog?.kind === 'invite' && <InviteDialog serverId={serverId} channel={dialog.channel} onClose={close} />}
      {dialog?.kind === 'createChannel' && (
        <CreateChannelDialog
          serverId={serverId}
          categories={[...data.categories].sort((a, b) => a.position - b.position)}
          defaultCategoryId={dialog.categoryId}
          onClose={close}
        />
      )}
      {dialog?.kind === 'createCategory' && <CreateCategoryDialog serverId={serverId} onClose={close} />}
      {dialog?.kind === 'delete' && <DeleteScopeDialog serverId={serverId} scope={dialog.scope} onClose={close} />}
      {dialog?.kind === 'notifications' && (
        <NotificationSettingsDialog
          scopeId={serverId}
          title={t('notificationSettings.serverTitle', { name: data.name })}
          inherits={false}
          onClose={close}
        />
      )}
      {dialog?.kind === 'serverProfile' && <ServerProfileDialog serverId={serverId} onClose={close} />}
      {dialog?.kind === 'newcomers' && <NewcomersDialog serverId={serverId} onClose={close} />}
      {dialog?.kind === 'nickname' && (
        <NicknameDialog
          serverId={serverId}
          userId={me.id}
          current={members?.find((m) => m.user.id === me.id)?.nickname ?? null}
          own
          onClose={close}
        />
      )}
      {dialog?.kind === 'leave' && (
        <ConfirmDialog
          title={t('channels.leaveServer')}
          message={t('channels.leaveServerMessage', { name: data.name })}
          confirmLabel={t('channels.leave')}
          pending={leave.isPending}
          error={leave.error?.message}
          onConfirm={() => leave.mutate()}
          onClose={close}
        />
      )}
    </>
  );
  return { data, items, hideMutedItem, open, dialogs, isError: server.isError };
}

export function ServerSidebar({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const unreadStates = useEffectiveUnread()?.filter((s) => s.serverId === serverId);
  const navigate = useNavigate();
  const actions = useServerActions(serverId);
  const threadParents = useLoadThreadsFor(actions.data, unreadStates ?? noStates);
  const channelMatch = useMatch('/app/servers/:serverId/:channelId');
  const [reordering, setReordering] = useState(false);
  const open = actions.open;
  // A right click on the list's empty space; channel and category rows open their own menus.
  const listMenu = useContextMenu(t('channels.serverMenu'), () => {
    const data = actions.data;
    if (!data) return [];
    const can = (bit: bigint) => hasPermission(data.permissions, bit);
    return [
      ...(can(Permission.MANAGE_CHANNELS)
        ? [
            { label: t('channels.createChannel'), icon: <PlusIcon />, onSelect: () => open({ kind: 'createChannel', categoryId: channelGroups(data)[1]?.categoryId ?? null }) },
            { label: t('channels.createCategory'), icon: <PlusIcon />, onSelect: () => open({ kind: 'createCategory' }) },
          ]
        : []),
      ...(can(Permission.CREATE_INVITE)
        ? [{ label: t('channels.invite'), icon: <UserPlusIcon />, separatorBefore: can(Permission.MANAGE_CHANNELS), onSelect: () => open({ kind: 'invite' }) }]
        : []),
      { ...actions.hideMutedItem, separatorBefore: true },
    ];
  });
  const hideMuted = useHideMuted(serverId);
  const notificationSettings = useNotificationSettings().data;

  if (!actions.data) {
    return (
      <header className="flex h-12 shrink-0 items-center border-b border-border px-4">
        <p className="text-sm text-faint">{actions.isError ? '' : t('common.loading')}</p>
      </header>
    );
  }

  const data = actions.data;
  const can = (bit: bigint) => hasPermission(data.permissions, bit);
  const menuItems: MenuItem[] = actions.items(
    can(Permission.MANAGE_CHANNELS) && window.matchMedia('(pointer: coarse)').matches
      ? [{ label: t('channels.reorder'), icon: <GripIcon />, onSelect: () => setReordering(true) }]
      : [],
  );

  const header = (
    <header
      className={`flex h-12 shrink-0 items-center gap-1 px-2 ${
        data.bannerUrl ? `absolute inset-x-0 top-0 bg-linear-to-b from-black/60 to-transparent ${bannerHeader}` : 'border-b border-border'
      }`}
    >
      <h2 className="sr-only">{data.name}</h2>
      <Menu
        label={t('channels.serverMenu')}
        items={menuItems}
        buttonClassName={serverMenuButton}
        className="min-w-0 flex-1"
        focusFallback
      >
        <ServerIcon server={data} small />
        <span className={`min-w-0 truncate font-semibold ${data.bannerUrl ? 'text-white drop-shadow' : 'text-text'}`} title={data.name}>
          {data.name}
        </span>
        <ChevronIcon open />
      </Menu>
      {can(Permission.CREATE_INVITE) && (
        <button
          type="button"
          className={menuButton}
          aria-label={t('channels.invite')}
          title={t('channels.invite')}
          onClick={() => open({ kind: 'invite' })}
        >
          <UserPlusIcon />
        </button>
      )}
    </header>
  );

  return (
    <>
      {data.bannerUrl ? (
        <div className="relative shrink-0 border-b border-border">
          <img src={data.bannerUrl} alt="" className="h-30 w-full object-cover" />
          {header}
        </div>
      ) : (
        header
      )}
      {reordering && (
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
          <p className="min-w-0 flex-1 text-sm text-muted">{t('channels.reorderHint')}</p>
          <button type="button" className={secondaryButton} onClick={() => setReordering(false)}>
            {t('channels.reorderDone')}
          </button>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto pb-4" {...listMenu.handlers}>
        {listMenu.menu}
        <ChannelList
          server={data}
          canManage={can(Permission.MANAGE_CHANNELS)}
          reordering={reordering}
          activeChannelId={channelMatch?.params.channelId}
          onEditChannel={(channel) => navigate(`/app/servers/${serverId}/channels/${channel.id}/settings`)}
          onInviteToChannel={(channel) => open({ kind: 'invite', channel })}
          onEditCategory={(category) => navigate(`/app/servers/${serverId}/categories/${category.id}/settings`)}
          onDeleteChannel={(channel) => open({ kind: 'delete', scope: { channel } })}
          onDeleteCategory={(category) => open({ kind: 'delete', scope: { category } })}
          onCreateChannel={(categoryId) => open({ kind: 'createChannel', categoryId })}
          unread={rollUpThreads(unreadStates, threadParents)}
          hidden={hideMuted ? mutedScopes(data, notificationSettings, channelMatch?.params.channelId) : nothingHidden}
        />
      </div>

      {actions.dialogs}
    </>
  );
}

// Threads the user joined, listed under their channel like Discord does.
function JoinedThreads({ serverId, channel }: { serverId: string; channel: Channel }) {
  const { t } = useTranslation('reading');
  const threads = useJoinedThreads().data?.filter((thread) => thread.parentId === channel.id) ?? [];
  const unread = useEffectiveUnread();
  if (threads.length === 0) return null;
  return (
    <ul aria-label={t('threadMembership.joinedThreads', { name: channel.name })} className="ml-4 flex flex-col gap-px border-l border-border pl-1.5">
      {threads.map((thread) => {
        const state = unread?.find((s) => s.channelId === thread.id);
        return (
          <li key={thread.id}>
            <NavLink
              to={`/app/servers/${serverId}/${channel.id}/threads/${thread.id}`}
              data-nav-item
              className={({ isActive }) =>
                `flex h-8 items-center gap-1.5 rounded-md px-2 text-sm pointer-coarse:h-10 ${
                  isActive ? 'bg-accent-soft text-text' : isUnread(state) ? 'font-semibold text-text hover:bg-hover' : 'text-faint hover:bg-hover hover:text-text'
                }`
              }
            >
              <span className="min-w-0 flex-1 truncate">{thread.name}</span>
              {!!state?.mentionCount && (
                <span className="flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold text-accent-fg">
                  {state.mentionCount}
                </span>
              )}
            </NavLink>
          </li>
        );
      })}
    </ul>
  );
}
