import {
  normalizeServerRail,
  SERVER_FOLDER_NAME_MAX,
  type ServerRailEntry,
  type ServerRailFolder,
  type ServerRailResponse,
  type ServerSummary,
} from '@sisoda/shared';
import {
  closestCenter,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MeasuringStrategy,
  MouseSensor,
  pointerWithin,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Active,
  type Announcements,
  type CollisionDetection,
  type KeyboardCoordinateGetter,
  type Over,
} from '@dnd-kit/core';
import { useMutation } from '@tanstack/react-query';
import { useRef, useState, type CSSProperties, type FocusEvent as ReactFocusEvent, type FormEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { NavLink, useMatch } from 'react-router';
import { api, queryClient } from '../api';
import { serverKeys, setServerRail, useServerRail, useServers } from '../servers';
import { serverUnread, useEffectiveUnread } from '../unread';
import { Dialog, DialogActions, Field, FormError, Menu, primaryButton, secondaryButton, ServerIcon, useContextMenu, type MenuItem } from '../ui';
import { GripIcon, MoreIcon, SpeakerIcon, PencilIcon } from '../icons';
import { UndoIcon } from '../voice/icons';
import { useServerActions } from './channels';
import { ColorPicker } from './roles';
import { useVoice } from '../voice/connection';

// The pill on the rail's left edge: tall for the open item, short for unread, grows on hover.
function RailBadges({
  unread,
  mentions,
  active,
  voice,
}: {
  unread?: boolean | undefined;
  mentions?: number | undefined;
  active?: boolean;
  // You are in one of this server's voice channels.
  voice?: boolean;
}) {
  return (
    <>
      <span
        aria-hidden
        className={`pointer-events-none absolute top-1/2 -left-3 w-1 -translate-y-1/2 rounded-r-full bg-text transition-[height,opacity] duration-200 ease-sis motion-reduce:transition-none ${
          active ? 'h-10' : unread ? 'h-2 group-hover:h-5' : 'h-2 opacity-0 group-hover:h-5 group-hover:opacity-100'
        }`}
      />
      {voice && (
        <span
          aria-hidden
          className="sis-badge-in absolute -top-1 -right-1 flex size-5 items-center justify-center rounded-full bg-success text-sunken ring-[3px] ring-surface [&>svg]:size-3 [&>svg]:stroke-[2.5]"
        >
          <SpeakerIcon />
        </span>
      )}
      {!!mentions && (
        <span className="sis-badge-in absolute -right-1 -bottom-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-accent px-1 text-[11px] font-bold text-accent-fg tabular-nums ring-[3px] ring-surface">
          {mentions}
        </span>
      )}
    </>
  );
}

const railItem = (active: boolean) =>
  `group relative flex size-12 shrink-0 items-center justify-center rounded-squircle ${active ? 'text-text' : 'text-muted hover:text-text'}`;

// Glyph items (home, discovery, group DMs) sit on a fill that turns copper while open.
const railFill = (active: boolean) =>
  `flex size-12 items-center justify-center transition-colors duration-(--sis-duration-fast) ${
    active ? 'bg-accent text-accent-fg' : 'bg-raised group-hover:bg-hover'
  }`;

// The rail scrolls, so its name tips live in a portal beside the item instead of inside the column.
// Only a mouse or keyboard focus opens one; touch has the long-press menu.
export function useRailTip(label: string, detail = '') {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const handlers = {
    onPointerEnter: (e: ReactPointerEvent<HTMLElement>) => {
      if (e.pointerType === 'mouse') setAnchor(e.currentTarget);
    },
    onPointerLeave: () => setAnchor(null),
    onPointerDownCapture: () => setAnchor(null),
    onFocus: (e: ReactFocusEvent<HTMLElement>) => {
      if (e.currentTarget.matches(':focus-visible')) setAnchor(e.currentTarget);
    },
    onBlur: () => setAnchor(null),
  };
  const rect = anchor?.getBoundingClientRect();
  const tip =
    rect &&
    createPortal(
      <div
        aria-hidden
        style={{ left: rect.right + 12, top: rect.top + rect.height / 2, '--sis-tip-from': '-4px 0' } as CSSProperties}
        className="sis-tip-in pointer-events-none fixed z-50 max-w-60 -translate-y-1/2 rounded-lg border border-border bg-raised px-3 py-2 shadow-pop"
      >
        <span className="absolute top-1/2 -left-1 size-2 -translate-y-1/2 rotate-45 border-b border-l border-border bg-raised" />
        <p className="text-sm font-semibold break-words text-text">{label}</p>
        {detail && <p className="text-xs text-muted">{detail}</p>}
      </div>,
      document.body,
    );
  return { handlers, tip };
}

function useUnreadDetail(unread?: boolean, mentions?: number) {
  const { t } = useTranslation();
  return mentions ? t('rail.mentions', { count: mentions }) : unread ? t('rail.unread') : '';
}

function useUnreadSuffix(unread?: boolean, mentions?: number) {
  const { t } = useTranslation();
  return mentions ? t('shell.mentionsSuffix', { count: mentions }) : unread ? t('shell.unreadSuffix') : '';
}

export function RailLink({
  to,
  end,
  active,
  label,
  unread,
  mentions,
  voice,
  fill,
  drag,
  children,
}: {
  to: string;
  end?: boolean;
  active?: boolean;
  label: string;
  unread?: boolean;
  mentions?: number;
  voice?: boolean;
  // The child is a bare icon drawn on the rail's own fill.
  fill?: boolean;
  drag?: ReturnType<typeof useDraggable>;
  children: ReactNode;
}) {
  const extra = useUnreadSuffix(unread, mentions);
  const { handlers, tip } = useRailTip(label, useUnreadDetail(unread, mentions));
  return (
    <NavLink
      to={to}
      end={end}
      ref={drag?.setNodeRef}
      {...drag?.attributes}
      {...drag?.listeners}
      {...handlers}
      draggable={false}
      aria-label={label + extra}
      className={({ isActive }) => railItem(active ?? isActive)}
    >
      {({ isActive }) => (
        <>
          <span className="flex size-12 items-center justify-center overflow-hidden rounded-squircle">
            {fill ? <span className={railFill(active ?? isActive)}>{children}</span> : children}
          </span>
          <RailBadges unread={unread} mentions={mentions} active={active ?? isActive} voice={voice} />
          {tip}
        </>
      )}
    </NavLink>
  );
}

interface Item {
  kind: 'server' | 'folder';
  id: string;
  // The folder a server sits in; null at the top level (and for folders).
  folderId: string | null;
}
type Zone = 'before' | 'merge' | 'after';

const dropId = (item: Item) => `drop:${item.kind}:${item.id}`;

// Where on the target the dragged item's middle is: its top or bottom quarter places it next to the
// target, the middle groups them. Folders don't nest, so a folder only goes before or after.
function zoneOf(active: Active, over: Over): Zone {
  const rect = active.rect.current.translated;
  if (!rect) return 'before';
  const at = (rect.top + rect.height / 2 - over.rect.top) / over.rect.height;
  if ((active.data.current as Item).kind === 'folder') return at < 0.5 ? 'before' : 'after';
  return at < 0.25 ? 'before' : at > 0.75 ? 'after' : 'merge';
}

// Arrow keys step through the same spots a pointer can drop on, in screen order.
const railKeyboardCoordinates: KeyboardCoordinateGetter = (event, { currentCoordinates, context }) => {
  const step = ({ ArrowDown: 1, ArrowUp: -1 } as Record<string, number>)[event.code];
  // The collision rect isn't measured yet right after the drag starts; the item's own rect stands in.
  const rect = context.collisionRect ?? context.active?.rect.current.translated ?? context.active?.rect.current.initial;
  const activeItem = context.active?.data.current as Item | undefined;
  if (!step || !rect || !activeItem) return undefined;
  event.preventDefault();
  const spots = context.droppableContainers
    .getEnabled()
    .filter((container) => container.id !== dropId(activeItem))
    .flatMap((container) => {
      const r = context.droppableRects.get(container.id);
      if (!r) return [];
      return activeItem.kind === 'folder'
        ? [r.top + r.height * 0.15, r.top + r.height * 0.85]
        : [r.top + r.height * 0.15, r.top + r.height * 0.5, r.top + r.height * 0.85];
    })
    .sort((a, b) => a - b);
  const center = rect.top + rect.height / 2;
  const next = step > 0 ? spots.find((y) => y > center + 1) : spots.findLast((y) => y < center - 1);
  return next === undefined ? currentCoordinates : { x: currentCoordinates.x, y: currentCoordinates.y + next - center };
};

const railCollision: CollisionDetection = (args) => {
  const own = dropId(args.active.data.current as Item);
  const others = { ...args, droppableContainers: args.droppableContainers.filter((c) => c.id !== own) };
  const hit = pointerWithin(others);
  return hit.length > 0 ? hit : closestCenter(others);
};

// Start only on Space: Enter keeps following the link.
const keyboardCodes = { start: ['Space'], cancel: ['Escape'], end: ['Space', 'Enter'] };

function moveInRail(entries: ServerRailEntry[], active: Item, target: Item, zone: Zone, openFolders: string[]): ServerRailEntry[] {
  if (active.id === target.id) return entries;
  if (active.kind === 'folder') {
    const moved = entries.find((e) => e.id === active.id);
    const rest = entries.filter((e) => e.id !== active.id);
    const index = rest.findIndex((e) => e.id === (target.folderId ?? target.id));
    if (!moved || index === -1) return entries;
    return rest.toSpliced(index + (zone === 'after' ? 1 : 0), 0, moved);
  }
  const rest = entries.flatMap((e): ServerRailEntry[] => {
    if (e.type === 'server') return e.id === active.id ? [] : [e];
    return [{ ...e, serverIds: e.serverIds.filter((id) => id !== active.id) }];
  });
  const server = { type: 'server' as const, id: active.id };
  const intoFolder = (folderId: string, place: (ids: string[]) => string[]) =>
    rest.map((e) => (e.type === 'folder' && e.id === folderId ? { ...e, serverIds: place(e.serverIds) } : e));
  let next: ServerRailEntry[];
  if (target.kind === 'folder') {
    const index = rest.findIndex((e) => e.id === target.id);
    if (zone === 'merge') next = intoFolder(target.id, (ids) => [...ids, active.id]);
    else if (zone === 'after' && openFolders.includes(target.id)) next = intoFolder(target.id, (ids) => [active.id, ...ids]);
    else next = rest.toSpliced(index + (zone === 'after' ? 1 : 0), 0, server);
  } else if (target.folderId) {
    next = intoFolder(target.folderId, (ids) => ids.toSpliced(ids.indexOf(target.id) + (zone === 'before' ? 0 : 1), 0, active.id));
  } else {
    const index = rest.findIndex((e) => e.id === target.id);
    next =
      zone === 'merge'
        ? rest.toSpliced(index, 1, { type: 'folder', id: crypto.randomUUID(), name: null, color: null, serverIds: [target.id, active.id] })
        : rest.toSpliced(index + (zone === 'after' ? 1 : 0), 0, server);
  }
  return next.filter((e) => e.type === 'server' || e.serverIds.length > 0);
}

const openFoldersKey = 'sisoda-open-folders';

function useOpenFolders() {
  const [open, setOpen] = useState<string[]>(() => {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(openFoldersKey) ?? '[]');
      return Array.isArray(stored) ? stored.filter((id) => typeof id === 'string') : [];
    } catch (err) {
      console.error('Ignoring unreadable open-folder state', err);
      return [];
    }
  });
  function toggle(folderId: string) {
    const next = open.includes(folderId) ? open.filter((id) => id !== folderId) : [...open, folderId];
    localStorage.setItem(openFoldersKey, JSON.stringify(next));
    setOpen(next);
  }
  return { open, toggle };
}

function DropMark({ zone }: { zone: Zone | undefined }) {
  if (zone !== 'before' && zone !== 'after') return null;
  return (
    <span
      aria-hidden
      className={`pointer-events-none absolute inset-x-0 h-0.5 rounded-full bg-accent ${zone === 'before' ? '-top-1.5' : '-bottom-1.5'}`}
    />
  );
}

const tint = (color: string | null, percent: number) =>
  color ? { backgroundColor: `color-mix(in srgb, ${color} ${percent}%, transparent)` } : undefined;

function FolderIcon({ color }: { color: string | null }) {
  return (
    <svg width={20} height={20} viewBox="0 0 24 24" fill="currentColor" aria-hidden style={color ? { color } : undefined}>
      <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.38a1.5 1.5 0 0 1 1.06.44L11.5 7h8A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" />
    </svg>
  );
}

interface ListContext {
  activeServerId: string | undefined;
  editing: boolean;
  dragging: Item | null;
  hover: { id: string; zone: Zone } | null;
}

function RailServer({ server, folderId, list }: { server: ServerSummary; folderId: string | null; list: ListContext }) {
  const { t } = useTranslation();
  const unread = useEffectiveUnread();
  // The menu needs the server's detail; it's fetched once the pointer or focus gets there.
  const [armed, setArmed] = useState(false);
  const actions = useServerActions(server.id, armed);
  const contextMenu = useContextMenu(t('contextMenu.server'), () => actions.items());
  const item: Item = { kind: 'server', id: server.id, folderId };
  const drag = useDraggable({ id: `server:${server.id}`, data: item, attributes: { role: 'link' } });
  const drop = useDroppable({ id: dropId(item), data: item, disabled: list.dragging?.kind === 'folder' && folderId !== null });
  const zone = list.hover?.id === dropId(item) ? list.hover.zone : undefined;
  const state = serverUnread(unread, server.id);
  const voice = useVoice();
  return (
    <div
      ref={drop.setNodeRef}
      onPointerEnter={() => setArmed(true)}
      onFocus={() => setArmed(true)}
      {...contextMenu.handlers}
      className={`relative rounded-lg ${drag.isDragging ? 'opacity-40' : ''} ${zone === 'merge' ? 'outline-2 outline-offset-2 outline-accent' : ''}`}
    >
      <DropMark zone={zone} />
      <RailLink
        to={`/app/servers/${server.id}`}
        label={server.name}
        unread={state.unread}
        mentions={state.mentions}
        voice={voice.status !== 'idle' && voice.serverId === server.id}
        drag={drag}
      >
        <ServerIcon server={server} rail />
      </RailLink>
      {contextMenu.menu}
      {actions.dialogs}
    </div>
  );
}

function RailFolder({
  folder,
  servers,
  open,
  list,
  onToggle,
  onEdit,
  onUngroup,
}: {
  folder: ServerRailFolder;
  servers: ServerSummary[];
  open: boolean;
  list: ListContext;
  onToggle: () => void;
  onEdit: () => void;
  onUngroup: () => void;
}) {
  const { t } = useTranslation();
  const unread = useEffectiveUnread();
  const item: Item = { kind: 'folder', id: folder.id, folderId: null };
  const drag = useDraggable({ id: `folder:${folder.id}`, data: item });
  const drop = useDroppable({ id: dropId(item), data: item });
  const zone = list.hover?.id === dropId(item) ? list.hover.zone : undefined;
  const totals = servers.map((s) => serverUnread(unread, s.id));
  const mentions = open ? 0 : totals.reduce((sum, s) => sum + s.mentions, 0);
  const hasUnread = !open && totals.some((s) => s.unread);
  const extra = useUnreadSuffix(hasUnread, mentions);
  const names = servers.map((s) => s.name).join(', ');
  const label = folder.name ?? t('rail.unnamedFolder', { names });
  const unreadDetail = useUnreadDetail(hasUnread, mentions);
  const { handlers, tip } = useRailTip(folder.name ?? names, folder.name ? names : unreadDetail);
  const menuItems: MenuItem[] = [
    { label: t('rail.editFolder'), icon: <PencilIcon />, onSelect: onEdit },
    { label: t('rail.ungroup'), icon: <UndoIcon />, onSelect: onUngroup },
  ];
  const contextMenu = useContextMenu(t('rail.folderMenu'), () => menuItems);
  const current = !open && servers.some((s) => s.id === list.activeServerId);
  const voice = useVoice();
  const inVoice = !open && voice.status !== 'idle' && servers.some((s) => s.id === voice.serverId);
  return (
    <div
      className={`flex w-14 shrink-0 flex-col items-center gap-2 rounded-2xl ${open ? `pb-1.5 ${folder.color ? '' : 'bg-raised'}` : ''}`}
      style={open ? tint(folder.color, 22) : undefined}
    >
      <div
        ref={drop.setNodeRef}
        className={`relative rounded-lg ${drag.isDragging ? 'opacity-40' : ''} ${zone === 'merge' ? 'outline-2 outline-offset-2 outline-accent' : ''}`}
        {...contextMenu.handlers}
      >
        <DropMark zone={zone} />
        <button
          type="button"
          ref={drag.setNodeRef}
          {...drag.attributes}
          {...drag.listeners}
          {...handlers}
          aria-expanded={open}
          aria-label={(names && folder.name ? `${label}: ${names}` : label) + extra}
          onClick={onToggle}
          className={`${railItem(current)} ${open ? '' : `bg-raised ${folder.color ? '' : 'border border-border'}`}`}
          style={open ? undefined : tint(folder.color, 35)}
        >
          {open ? (
            <FolderIcon color={folder.color} />
          ) : (
            <span aria-hidden className="grid grid-cols-2 gap-0.5">
              {servers.slice(0, 4).map((s) => (
                <ServerIcon key={s.id} server={s} tiny />
              ))}
            </span>
          )}
          <RailBadges unread={hasUnread} mentions={mentions} active={current} voice={inVoice} />
          {tip}
        </button>
        <Menu
          label={t('rail.folderMenu')}
          items={menuItems}
          className="absolute -top-1.5 -left-1.5"
          buttonClassName={`flex size-5 items-center justify-center rounded-full border border-border bg-raised text-muted hover:text-text [&>svg]:size-3 ${
            list.editing ? '' : 'pointer-events-none opacity-0 focus-visible:pointer-events-auto focus-visible:opacity-100'
          }`}
        >
          <MoreIcon />
        </Menu>
      </div>
      {open && servers.map((server) => <RailServer key={server.id} server={server} folderId={folder.id} list={list} />)}
      {contextMenu.menu}
    </div>
  );
}

function FolderDialog({
  folder,
  pending,
  error,
  onSave,
  onClose,
}: {
  folder: ServerRailFolder;
  pending: boolean;
  error: string | undefined;
  onSave: (folder: ServerRailFolder) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [color, setColor] = useState(folder.color);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const name = String(new FormData(e.currentTarget).get('name') ?? '').trim();
    onSave({ ...folder, name: name || null, color });
  }
  return (
    <Dialog onClose={onClose} title={t('rail.folderSettings')}>
      <form noValidate onSubmit={submit} className="flex flex-col gap-4">
        <Field
          label={t('rail.folderName')}
          name="name"
          autoComplete="off"
          maxLength={SERVER_FOLDER_NAME_MAX}
          defaultValue={folder.name ?? ''}
          autoFocus
        />
        <ColorPicker label={t('rail.folderColor')} value={color} disabled={pending} onChange={setColor} />
        <FormError message={error} />
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t('actions.cancel')}
          </button>
          <button type="submit" className={primaryButton} disabled={pending}>
            {t('actions.save')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

// The user's servers in their own order, with folders; drag one onto another to group them.
export function RailServers() {
  const { t } = useTranslation();
  const servers = useServers();
  const rail = useServerRail();
  const activeServerId = useMatch('/app/servers/:serverId/*')?.params.serverId;
  const { open, toggle } = useOpenFolders();
  const [editing, setEditing] = useState(false);
  const [dragging, setDragging] = useState<Item | null>(null);
  const [hover, setHover] = useState<ListContext['hover']>(null);
  // The drop goes where the marker last showed; recomputing at drop time can land elsewhere.
  const shown = useRef<ListContext['hover']>(null);
  const [folderSettings, setFolderSettings] = useState<ServerRailFolder | null>(null);
  const mouse = useSensor(MouseSensor, { activationConstraint: { distance: 4 } });
  const touch = useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } });
  const keyboard = useSensor(KeyboardSensor, { coordinateGetter: railKeyboardCoordinates, keyboardCodes });
  // Touch drags only in edit mode, so a finger resting on the rail still scrolls it.
  const sensors = useSensors(mouse, keyboard, editing ? touch : null);
  const save = useMutation({
    mutationFn: (entries: ServerRailEntry[]) =>
      api<ServerRailResponse>('/api/users/me/server-layout', { method: 'PUT', body: { entries } }),
    onMutate: (entries) => {
      const previous = queryClient.getQueryData<ServerRailEntry[]>(serverKeys.rail);
      setServerRail(entries);
      return { previous };
    },
    onError: (_err, _entries, context) => {
      if (context?.previous) setServerRail(context.previous);
      void queryClient.invalidateQueries({ queryKey: serverKeys.rail });
    },
    onSuccess: ({ entries }) => setServerRail(entries),
  });

  if (!servers.data || (rail.data === undefined && !rail.isError)) return null;
  const byId = new Map(servers.data.map((s) => [s.id, s]));
  const entries = normalizeServerRail(rail.data ?? [], servers.data.map((s) => s.id));
  const list: ListContext = { activeServerId, editing, dragging, hover };
  const draggedServer = dragging?.kind === 'server' ? byId.get(dragging.id) : undefined;

  const folderName = (id: string) => {
    const folder = entries.find((e): e is ServerRailFolder => e.type === 'folder' && e.id === id);
    return folder?.name ?? t('rail.folder');
  };
  const nameOf = (item: Item) => (item.kind === 'server' ? (byId.get(item.id)?.name ?? '') : folderName(item.id));
  const describe = (active: Active, over: Over | null) => {
    const item = active.data.current as Item;
    if (!over) return t('rail.dnd.nowhere', { item: nameOf(item) });
    return t(`rail.dnd.${zoneOf(active, over)}`, { item: nameOf(item), target: nameOf(over.data.current as Item) });
  };
  const announcements: Announcements = {
    onDragStart: ({ active }) => t('rail.dnd.start', { item: nameOf(active.data.current as Item) }),
    onDragOver: ({ active, over }) => describe(active, over),
    onDragMove: ({ active, over }) => describe(active, over),
    onDragEnd: ({ active }) => t('rail.dnd.dropped', { item: nameOf(active.data.current as Item) }),
    onDragCancel: ({ active }) => t('rail.dnd.cancelled', { item: nameOf(active.data.current as Item) }),
  };

  function track(active: Active, over: Over | null) {
    const next = over ? { id: String(over.id), zone: zoneOf(active, over) } : null;
    shown.current = next;
    if (next?.id !== hover?.id || next?.zone !== hover?.zone) setHover(next);
  }

  function saveIfChanged(next: ServerRailEntry[]) {
    if (JSON.stringify(next) !== JSON.stringify(entries)) save.mutate(next);
  }

  function ungroup(folderId: string) {
    saveIfChanged(entries.flatMap((e) => (e.type === 'folder' && e.id === folderId ? e.serverIds.map((id) => ({ type: 'server' as const, id })) : [e])));
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={railCollision}
      // The rail scrolls while dragging; stale drop rects would send arrow keys to the wrong spot.
      measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
      accessibility={{ announcements, screenReaderInstructions: { draggable: t('rail.dnd.instructions') } }}
      onDragStart={({ active }) => {
        save.reset();
        setDragging(active.data.current as Item);
      }}
      onDragMove={({ active, over }) => track(active, over)}
      onDragOver={({ active, over }) => track(active, over)}
      onDragEnd={({ active, over }) => {
        setDragging(null);
        setHover(null);
        const target = shown.current;
        shown.current = null;
        if (over && target?.id === String(over.id)) saveIfChanged(moveInRail(entries, active.data.current as Item, over.data.current as Item, target.zone, open));
      }}
      onDragCancel={() => {
        shown.current = null;
        setDragging(null);
        setHover(null);
      }}
    >
      {entries.map((entry) => {
        if (entry.type === 'server') {
          const server = byId.get(entry.id);
          return server && <RailServer key={entry.id} server={server} folderId={null} list={list} />;
        }
        return (
          <RailFolder
            key={entry.id}
            folder={entry}
            servers={entry.serverIds.flatMap((id) => byId.get(id) ?? [])}
            open={open.includes(entry.id)}
            list={list}
            onToggle={() => toggle(entry.id)}
            onEdit={() => {
              save.reset();
              setFolderSettings(entry);
            }}
            onUngroup={() => ungroup(entry.id)}
          />
        );
      })}
      <DragOverlay dropAnimation={null}>
        {dragging && (
          <span className="flex size-12 items-center justify-center overflow-hidden rounded-squircle bg-raised shadow-pop">
            {draggedServer ? <ServerIcon server={draggedServer} rail /> : <FolderIcon color={null} />}
          </span>
        )}
      </DragOverlay>
      {save.isError && !folderSettings && (
        <button
          type="button"
          title={save.error.message}
          aria-label={`${t('rail.saveFailed')}: ${save.error.message}`}
          onClick={() => save.reset()}
          className="flex size-12 shrink-0 items-center justify-center rounded-squircle border border-danger text-danger"
        >
          !
        </button>
      )}
      {entries.length > 1 && (
        <button
          type="button"
          aria-pressed={editing}
          aria-label={editing ? t('rail.editDone') : t('rail.edit')}
          title={editing ? t('rail.editDone') : t('rail.edit')}
          onClick={() => setEditing(!editing)}
          className={`hidden size-12 shrink-0 items-center justify-center rounded-squircle pointer-coarse:flex ${
            editing ? 'bg-accent text-accent-fg' : 'border border-border text-muted'
          }`}
        >
          <GripIcon />
        </button>
      )}
      {folderSettings && (
        <FolderDialog
          folder={folderSettings}
          pending={save.isPending}
          error={save.error?.message}
          onClose={() => setFolderSettings(null)}
          onSave={(folder) =>
            save.mutate(
              entries.map((e) => (e.id === folder.id ? folder : e)),
              { onSuccess: () => setFolderSettings(null) },
            )
          }
        />
      )}
    </DndContext>
  );
}
