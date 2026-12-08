import {
  closestCorners,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragOverEvent,
  type UniqueIdentifier,
} from '@dnd-kit/core';
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  BOARD_CARD_ASSIGNEES_MAX,
  BOARD_CARD_DESCRIPTION_MAX,
  BOARD_CARD_LABELS_MAX,
  BOARD_COLUMN_NAME_MAX,
  BOARD_COLUMNS_MAX,
  BOARD_LABEL_NAME_MAX,
  hasPermission,
  MESSAGE_MAX_LENGTH,
  Permission,
  ROLE_COLOR_PRESETS,
  type BoardCard,
  type BoardCardResponse,
  type BoardColumn,
  type BoardCommentResponse,
  type BoardLabel,
  type BoardResponse,
  type Channel,
  type ServerMemberInfo,
  type UpdateBoardCardInput,
} from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useId, useMemo, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router';
import { api, queryClient, useCurrentUser } from '../api';
import { upsertMessage } from '../chat';
import { formatDate, formatDateTime } from '../format';
import { displayName, useMembers } from '../servers';
import { onReconnect, socket } from '../socket';
import { Avatar, ConfirmDialog, Dialog, DialogActions, escapeHandledElsewhere, FormError, ghostButton, inputClass, Menu, primaryButton, secondaryButton, tabListKeyDown, type MenuItem } from '../ui';
import { ArchiveIcon, ChatIcon, ClockIcon, CloseIcon, MoreIcon, PlusIcon } from '../icons';
import { TrashIcon } from '../voice/icons';
import { ChatContext, MessageMarkdown } from './messageContent';
import { useNarrowScreen } from './actionSheet';
import { MessagePane, useServerChatContext } from './messages';

const boardKey = (channelId: string) => ['board', channelId];
const archivedQuery = (channelId: string) => ({
  queryKey: ['board', channelId, 'archived'],
  queryFn: () => api<BoardResponse>(`/api/channels/${channelId}/board?archived=true`),
});

type Order = Record<string, string[]>;

const byPosition = (a: BoardCard, b: BoardCard) => a.position - b.position || a.id.localeCompare(b.id);

function orderOf(columns: BoardColumn[], cards: BoardCard[]): Order {
  const order: Order = Object.fromEntries(columns.map((c) => [c.id, [] as string[]]));
  for (const card of [...cards].sort(byPosition)) order[card.columnId]?.push(card.id);
  return order;
}

function patchBoard(channelId: string, update: (data: BoardResponse) => BoardResponse) {
  queryClient.setQueryData<BoardResponse>(boardKey(channelId), (data) => data && update(data));
}

// Positions follow the given order; cards not listed keep theirs.
function applyOrder(cards: BoardCard[], columns: { id: string; cardIds: string[] }[]) {
  const placed = new Map(columns.flatMap((column) => column.cardIds.map((id, position) => [id, { columnId: column.id, position }] as const)));
  return cards.map((card) => ({ ...card, ...placed.get(card.id) }));
}

// The board's cache holds the cards in play, the archived query the rest.
function upsertCard(card: BoardCard) {
  const place = (data: BoardResponse, keep: boolean) => ({
    ...data,
    cards: keep ? [...data.cards.filter((c) => c.id !== card.id), card] : data.cards.filter((c) => c.id !== card.id),
  });
  patchBoard(card.channelId, (data) => place(data, !card.archived));
  queryClient.setQueryData<BoardResponse>(archivedQuery(card.channelId).queryKey, (data) => data && place(data, card.archived));
}

function forgetCard(channelId: string, cardId: string) {
  const drop = (data: BoardResponse | undefined) => data && { ...data, cards: data.cards.filter((c) => c.id !== cardId) };
  queryClient.setQueryData<BoardResponse>(boardKey(channelId), drop);
  queryClient.setQueryData<BoardResponse>(archivedQuery(channelId).queryKey, drop);
}

socket.on('boardCard:upserted', ({ card }) => upsertCard(card));
// Moves commit one at a time, but their events can arrive in another order; reading the board again
// shortly after the last one settles any difference.
const settleTimers = new Map<string, ReturnType<typeof setTimeout>>();
function settleBoard(channelId: string) {
  clearTimeout(settleTimers.get(channelId));
  settleTimers.set(channelId, setTimeout(() => void queryClient.invalidateQueries({ queryKey: boardKey(channelId), exact: true }), 500));
}

socket.on('boardCard:moved', ({ card, columns }) => {
  patchBoard(card.channelId, (data) => ({ ...data, cards: applyOrder([...data.cards.filter((c) => c.id !== card.id), card], columns) }));
  settleBoard(card.channelId);
});
socket.on('boardCard:deleted', ({ channelId, cardId }) => forgetCard(channelId, cardId));
// Removed columns hand their cards to the first one, so the whole board is read again.
socket.on('board:columns', ({ channelId }) => void queryClient.invalidateQueries({ queryKey: boardKey(channelId) }));
socket.on('thread:upserted', ({ thread }) =>
  patchBoard(thread.parentId, (data) => ({
    ...data,
    cards: data.cards.map((c) => (c.threadId === thread.id ? { ...c, commentCount: thread.messageCount } : c)),
  })),
);
onReconnect(() => void queryClient.invalidateQueries({ queryKey: ['board'] }));

function useBoard(channelId: string) {
  return useQuery({
    queryKey: boardKey(channelId),
    queryFn: () => api<BoardResponse>(`/api/channels/${channelId}/board`),
  });
}

function useCardUpdate(channelId: string, cardId: string) {
  return useMutation({
    mutationFn: (body: UpdateBoardCardInput) =>
      api<BoardCardResponse>(`/api/channels/${channelId}/board/cards/${cardId}`, { method: 'PATCH', body }),
    onSuccess: ({ card }) => upsertCard(card),
  });
}

function useMoveCard(channelId: string) {
  return useMutation({
    mutationFn: ({ cardId, columnId, index }: { cardId: string; columnId: string; index: number }) =>
      api<BoardCardResponse>(`/api/channels/${channelId}/board/cards/${cardId}/move`, { method: 'POST', body: { columnId, index } }),
    onError: () => void queryClient.invalidateQueries({ queryKey: boardKey(channelId) }),
  });
}

// Moves the card in the cache right away; the server's boardCard:moved settles any difference.
function moveLocally(channelId: string, cardId: string, columnId: string, index: number) {
  patchBoard(channelId, (data) => {
    const card = data.cards.find((c) => c.id === cardId);
    if (!card) return data;
    const order = orderOf(data.columns, data.cards);
    const source = (order[card.columnId] ?? []).filter((id) => id !== cardId);
    const target = card.columnId === columnId ? source : (order[columnId] ?? []).filter((id) => id !== cardId);
    target.splice(Math.min(index, target.length), 0, cardId);
    const touched = [{ id: columnId, cardIds: target }];
    if (card.columnId !== columnId) touched.push({ id: card.columnId, cardIds: source });
    return { ...data, cards: applyOrder(data.cards, touched) };
  });
}

function isOverdue(card: BoardCard, doneColumnId: string | undefined, now: number) {
  return card.dueAt !== null && Date.parse(card.dueAt) < now && card.columnId !== doneColumnId;
}

// Date inputs speak local calendar days; a due date means the end of that day.
const dueInputValue = (dueAt: string | null) => {
  if (!dueAt) return '';
  const d = new Date(dueAt);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const dueFromInput = (value: string) => {
  const [y, m, d] = value.split('-').map(Number);
  return y && m && d ? new Date(y, m - 1, d, 23, 59).toISOString() : null;
};

interface Filters {
  mine: boolean;
  label: string;
  assignee: string;
}
const noFilters: Filters = { mine: false, label: '', assignee: '' };

export function BoardView({ serverId, channel, threadId }: { serverId: string; channel: Channel; threadId?: string }) {
  const { t } = useTranslation(['boards', 'common']);
  const me = useCurrentUser();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const board = useBoard(channel.id);
  // Read only from the cache: an archived card opens from the archive list, which loads it.
  const archivedCards = useQuery({ ...archivedQuery(channel.id), enabled: false }).data?.cards;
  const members = useMembers(serverId).data;
  const [filters, setFilters] = useState<Filters>(noFilters);
  const [tab, setTab] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'columns' | 'archived' | null>(null);
  const tabsId = useId();

  const canWrite = !channel.archived && hasPermission(channel.permissions, Permission.SEND_MESSAGES);
  const canManage = !channel.archived && hasPermission(channel.permissions, Permission.MANAGE_CHANNELS);
  const columns = board.data?.columns ?? [];
  const cards = board.data?.cards ?? [];
  const membersById = useMemo(() => new Map(members?.map((m) => [m.user.id, m])), [members]);
  const labelNames = [...new Set(cards.flatMap((c) => c.labels.map((l) => l.name)))].sort((a, b) => a.localeCompare(b, 'tr'));
  const assigneeIds = [...new Set(cards.flatMap((c) => c.assigneeIds))].filter((id) => membersById.has(id));
  const filtered = filters.mine || filters.label !== '' || filters.assignee !== '';
  const visible = cards.filter(
    (c) =>
      (!filters.mine || c.assigneeIds.includes(me.id)) &&
      (!filters.label || c.labels.some((l) => l.name === filters.label)) &&
      (!filters.assignee || c.assigneeIds.includes(filters.assignee)),
  );

  const selectedId = params.get('card') ?? (threadId ? cards.find((c) => c.threadId === threadId)?.id : undefined);
  const selected = selectedId ? (cards.find((c) => c.id === selectedId) ?? archivedCards?.find((c) => c.id === selectedId)) : undefined;
  const boardPath = `/app/servers/${serverId}/${channel.id}`;
  const open = (cardId: string) => (threadId ? navigate(`${boardPath}?card=${cardId}`) : setParams({ card: cardId }));
  const close = () => (threadId ? navigate(boardPath) : setParams({}));
  const activeTab = columns.some((c) => c.id === tab) ? tab : (columns[0]?.id ?? null);

  if (board.isPending) return null;
  if (board.isError) {
    return (
      <div className="flex flex-col items-start gap-3 px-4 py-6">
        <FormError message={board.error.message} />
        <button type="button" className={secondaryButton} onClick={() => board.refetch()}>
          {t('common:actions.retry')}
        </button>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <div role="group" aria-label={t('filters.label')} className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
          <button
            type="button"
            aria-pressed={filters.mine}
            onClick={() => setFilters((f) => ({ ...f, mine: !f.mine }))}
            className="inline-flex h-9 items-center rounded-md border border-border px-3 text-sm text-muted hover:bg-hover hover:text-text aria-pressed:border-accent/60 aria-pressed:bg-accent-soft aria-pressed:text-text pointer-coarse:h-10"
          >
            {t('filters.mine')}
          </button>
          <select
            aria-label={t('filters.byLabel')}
            value={filters.label}
            onChange={(e) => setFilters((f) => ({ ...f, label: e.target.value }))}
            className={`${inputClass} w-auto max-w-40 pr-7 text-sm pointer-coarse:h-10`}
          >
            <option value="">{t('filters.anyLabel')}</option>
            {labelNames.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <select
            aria-label={t('filters.byAssignee')}
            value={filters.assignee}
            onChange={(e) => setFilters((f) => ({ ...f, assignee: e.target.value }))}
            className={`${inputClass} w-auto max-w-44 pr-7 text-sm pointer-coarse:h-10`}
          >
            <option value="">{t('filters.anyAssignee')}</option>
            {assigneeIds.map((id) => (
              <option key={id} value={id}>
                {displayName(membersById.get(id)!)}
              </option>
            ))}
          </select>
          {filtered && (
            <button type="button" className={ghostButton} onClick={() => setFilters(noFilters)}>
              {t('filters.clear')}
            </button>
          )}
          <div className="ml-auto flex items-center gap-1">
            <button type="button" className={`${ghostButton} gap-1.5`} onClick={() => setDialog('archived')}>
              <ArchiveIcon />
              <span className="max-sm:sr-only">{t('archived.open')}</span>
            </button>
            {canManage && (
              <button type="button" className={ghostButton} onClick={() => setDialog('columns')}>
                {t('columns.edit')}
              </button>
            )}
          </div>
        </div>
        <div
          role="tablist"
          aria-label={t('columns.tabs')}
          className="flex gap-1 overflow-x-auto border-b border-border px-2 py-1.5 sm:hidden [scrollbar-width:none]"
        >
          {columns.map((column) => (
            <button
              key={column.id}
              id={`${tabsId}-${column.id}`}
              type="button"
              role="tab"
              aria-selected={column.id === activeTab}
              aria-controls={`${tabsId}-${column.id}-panel`}
              tabIndex={column.id === activeTab ? 0 : -1}
              onClick={() => setTab(column.id)}
              onKeyDown={(e) =>
                tabListKeyDown(e, columns.map((c) => c.id), column.id, setTab, (id) => `${tabsId}-${id}`)
              }
              className="flex h-9 shrink-0 items-center gap-1.5 rounded-md px-3 text-sm text-muted aria-selected:bg-raised aria-selected:font-medium aria-selected:text-text"
            >
              {column.name}
              <span className="text-xs text-faint">{visible.filter((c) => c.columnId === column.id).length}</span>
            </button>
          ))}
        </div>
        <Columns
          channel={channel}
          columns={columns}
          cards={cards}
          visible={visible}
          activeTab={activeTab}
          tabsId={tabsId}
          canWrite={canWrite}
          members={membersById}
          onOpen={open}
        />
      </div>
      {selected && (
        <CardPanel
          key={selected.id}
          serverId={serverId}
          channel={channel}
          card={selected}
          columns={columns}
          members={members ?? []}
          canWrite={canWrite}
          onClose={close}
        />
      )}
      {dialog === 'columns' && <ColumnsDialog channelId={channel.id} columns={columns} onClose={() => setDialog(null)} />}
      {dialog === 'archived' && (
        <ArchivedDialog
          channel={channel}
          onOpen={(cardId) => {
            setDialog(null);
            open(cardId);
          }}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

function Columns({
  channel,
  columns,
  cards,
  visible,
  activeTab,
  tabsId,
  canWrite,
  members,
  onOpen,
}: {
  channel: Channel;
  columns: BoardColumn[];
  cards: BoardCard[];
  visible: BoardCard[];
  activeTab: string | null;
  tabsId: string;
  canWrite: boolean;
  members: Map<string, ServerMemberInfo>;
  onOpen: (cardId: string) => void;
}) {
  const { t } = useTranslation(['boards', 'common']);
  const move = useMoveCard(channel.id);
  const now = Date.now();
  const [draft, setDraft] = useState<Order | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
    // Enter opens the card, so only Space picks it up and drops it.
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates, keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space'] } }),
  );
  const byId = new Map(cards.map((c) => [c.id, c]));
  const order = draft ?? orderOf(columns, visible);
  const doneColumnId = columns.at(-1)?.id;
  const columnOf = (o: Order, id: string) => (o[id] ? id : Object.keys(o).find((columnId) => o[columnId]?.includes(id)));

  const nameOf = (id: UniqueIdentifier | undefined) => byId.get(String(id))?.title ?? columns.find((c) => c.id === id)?.name ?? '';
  const announcements: Announcements = {
    onDragStart: ({ active }) => t('dnd.start', { card: nameOf(active.id) }),
    onDragOver: ({ active, over }) => {
      if (!over || !draft) return undefined;
      const columnId = columnOf(draft, String(over.id));
      const column = columns.find((c) => c.id === columnId);
      if (!column || !columnId) return undefined;
      return t('dnd.over', { card: nameOf(active.id), column: column.name, position: (draft[columnId]?.indexOf(String(active.id)) ?? 0) + 1 });
    },
    onDragEnd: ({ active, over }) => (over ? t('dnd.dropped', { card: nameOf(active.id) }) : t('dnd.cancelled', { card: nameOf(active.id) })),
    onDragCancel: ({ active }) => t('dnd.cancelled', { card: nameOf(active.id) }),
  };

  function onDragOver({ active, over }: DragOverEvent) {
    if (!over) return;
    const cardId = String(active.id);
    setDraft((current) => {
      const o = current ?? orderOf(columns, visible);
      const from = columnOf(o, cardId);
      const to = columnOf(o, String(over.id));
      if (!from || !to || from === to) return o;
      const target = [...(o[to] ?? [])];
      const overIndex = target.indexOf(String(over.id));
      target.splice(overIndex === -1 ? target.length : overIndex, 0, cardId);
      return { ...o, [from]: (o[from] ?? []).filter((id) => id !== cardId), [to]: target };
    });
  }

  function onDragEnd({ active, over }: DragEndEvent) {
    const current = draft;
    setDraft(null);
    setDragId(null);
    if (!over || !current) return;
    const cardId = String(active.id);
    const card = byId.get(cardId);
    const columnId = columnOf(current, String(over.id));
    if (!card || !columnId) return;
    let shown = current[columnId] ?? [];
    const from = shown.indexOf(cardId);
    const to = shown.indexOf(String(over.id));
    if (from !== -1 && to !== -1 && from !== to) shown = arrayMove(shown, from, to);
    // With a filter on, place it after the shown card it now follows among all of the column's cards.
    const full = orderOf(columns, cards)[columnId]?.filter((id) => id !== cardId) ?? [];
    const at = shown.indexOf(cardId);
    const previous = shown[at - 1];
    const next = shown[at + 1];
    const fullIndex = previous ? full.indexOf(previous) + 1 : next ? full.indexOf(next) : full.length;
    const unchanged = card.columnId === columnId && (orderOf(columns, cards)[columnId] ?? []).indexOf(cardId) === fullIndex;
    if (unchanged) return;
    moveLocally(channel.id, cardId, columnId, fullIndex);
    move.mutate({ cardId, columnId, index: fullIndex });
  }

  const dragged = dragId ? byId.get(dragId) : undefined;

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
      accessibility={{ announcements, screenReaderInstructions: { draggable: t('dnd.instructions') } }}
      onDragStart={({ active }) => {
        move.reset();
        setDragId(String(active.id));
        setDraft(orderOf(columns, visible));
      }}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDragCancel={() => {
        setDraft(null);
        setDragId(null);
      }}
    >
      {move.error && (
        <div className="px-4 pt-2">
          <FormError message={move.error.message} />
        </div>
      )}
      <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto p-3 max-sm:p-2">
        {columns.map((column) => (
          <ColumnView
            key={column.id}
            channelId={channel.id}
            column={column}
            cardIds={order[column.id] ?? []}
            cards={byId}
            hidden={column.id !== activeTab}
            tabId={`${tabsId}-${column.id}`}
            canWrite={canWrite}
            members={members}
            overdue={(card) => isOverdue(card, doneColumnId, now)}
            onOpen={onOpen}
          />
        ))}
      </div>
      <DragOverlay dropAnimation={null}>
        {dragged && <CardFace card={dragged} members={members} overdue={isOverdue(dragged, doneColumnId, now)} />}
      </DragOverlay>
    </DndContext>
  );
}

function ColumnView({
  channelId,
  column,
  cardIds,
  cards,
  hidden,
  tabId,
  canWrite,
  members,
  overdue,
  onOpen,
}: {
  channelId: string;
  column: BoardColumn;
  cardIds: string[];
  cards: Map<string, BoardCard>;
  // On a phone only the selected tab's column shows.
  hidden: boolean;
  tabId: string;
  canWrite: boolean;
  members: Map<string, ServerMemberInfo>;
  overdue: (card: BoardCard) => boolean;
  onOpen: (cardId: string) => void;
}) {
  const { t } = useTranslation(['boards', 'common']);
  const { setNodeRef } = useDroppable({ id: column.id });
  // Phones show one column at a time under the column tabs.
  const narrow = useNarrowScreen();
  return (
    <section
      id={`${tabId}-panel`}
      {...(narrow ? { role: 'tabpanel', 'aria-labelledby': tabId } : { 'aria-label': column.name })}
      className={`flex max-h-full w-72 shrink-0 flex-col self-start rounded-lg bg-surface max-sm:w-full max-sm:bg-transparent ${hidden ? 'max-sm:hidden' : ''}`}
    >
      <h2 className="flex items-center gap-2 px-3 pt-2.5 pb-1.5 text-xs font-semibold tracking-wide text-faint uppercase max-sm:hidden">
        <span className="truncate">{column.name}</span>
        <span className="font-normal">{cardIds.length}</span>
      </h2>
      <SortableContext id={column.id} items={cardIds} strategy={verticalListSortingStrategy}>
        <ul ref={setNodeRef} className="flex min-h-12 flex-col gap-1.5 overflow-y-auto px-2 pb-2">
          {cardIds.map((id) => {
            const card = cards.get(id);
            return card ? <SortableCard key={id} card={card} members={members} overdue={overdue(card)} disabled={!canWrite} onOpen={() => onOpen(id)} /> : null;
          })}
          {cardIds.length === 0 && <li className="px-1 py-2 text-sm text-faint">{t('columns.empty')}</li>}
        </ul>
      </SortableContext>
      {canWrite && <AddCard channelId={channelId} columnId={column.id} />}
    </section>
  );
}

function SortableCard({
  card,
  members,
  overdue,
  disabled,
  onOpen,
}: {
  card: BoardCard;
  members: Map<string, ServerMemberInfo>;
  overdue: boolean;
  disabled: boolean;
  onOpen: () => void;
}) {
  const { t } = useTranslation(['boards', 'common']);
  const sortable = useSortable({ id: card.id, disabled });
  const onKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key === 'Enter') onOpen();
    else sortable.listeners?.onKeyDown?.(e);
  };
  return (
    <li
      ref={sortable.setNodeRef}
      style={{ transform: CSS.Translate.toString(sortable.transform), transition: sortable.transition }}
      className={sortable.isDragging ? 'opacity-40' : ''}
    >
      <div
        {...sortable.attributes}
        {...sortable.listeners}
        role="button"
        tabIndex={0}
        aria-label={t('card.open', { title: card.title })}
        data-card-id={card.id}
        onClick={onOpen}
        onKeyDown={onKeyDown}
        className="cursor-pointer touch-manipulation rounded-md focus-visible:outline-2 focus-visible:outline-focus"
      >
        <CardFace card={card} members={members} overdue={overdue} />
      </div>
    </li>
  );
}

function LabelChip({ label, onRemove }: { label: BoardLabel; onRemove?: () => void }) {
  const { t } = useTranslation(['boards', 'common']);
  return (
    <span className="inline-flex h-5 max-w-full items-center gap-1 rounded-sm px-1.5 text-xs font-medium text-white" style={{ background: label.color }}>
      <span className="truncate">{label.name}</span>
      {onRemove && (
        <button type="button" aria-label={t('panel.removeLabel', { name: label.name })} onClick={onRemove} className="-mr-0.5 flex size-4 items-center justify-center rounded-sm hover:bg-black/20 [&_svg]:size-3">
          <CloseIcon />
        </button>
      )}
    </span>
  );
}

function CardFace({ card, members, overdue }: { card: BoardCard; members: Map<string, ServerMemberInfo>; overdue: boolean }) {
  const { t } = useTranslation(['boards', 'common']);
  const assignees = card.assigneeIds.flatMap((id) => {
    const member = members.get(id);
    return member ? [member] : [];
  });
  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-border bg-raised px-2.5 py-2 text-sm hover:border-muted">
      {card.labels.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {card.labels.map((label) => (
            <LabelChip key={label.name} label={label} />
          ))}
        </div>
      )}
      <p className="break-words text-text">{card.title}</p>
      {(card.dueAt || card.commentCount > 0 || assignees.length > 0) && (
        <div className="flex items-center gap-2 text-xs text-faint">
          {card.dueAt && (
            <span className={`inline-flex items-center gap-1 [&_svg]:size-3.5 ${overdue ? 'font-medium text-danger' : ''}`}>
              <ClockIcon />
              <time dateTime={card.dueAt}>{formatDate(card.dueAt)}</time>
              {overdue && <span className="sr-only">{t('card.overdue')}</span>}
            </span>
          )}
          {card.commentCount > 0 && (
            <span className="inline-flex items-center gap-1 [&_svg]:size-3.5" aria-label={t('card.comments', { count: card.commentCount })}>
              <ChatIcon />
              {card.commentCount}
            </span>
          )}
          {assignees.length > 0 && (
            <span className="ml-auto flex -space-x-1" aria-label={t('card.assignees', { names: assignees.map(displayName).join(', ') })}>
              {assignees.map((m) => (
                <span key={m.user.id} title={displayName(m)} className="rounded-full ring-2 ring-raised">
                  <Avatar user={{ username: displayName(m), avatarUrl: m.avatarUrl ?? m.user.avatarUrl }} size="sm" />
                </span>
              ))}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function AddCard({ channelId, columnId }: { channelId: string; columnId: string }) {
  const { t } = useTranslation(['boards', 'common']);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const create = useMutation({
    mutationFn: () => api<BoardCardResponse>(`/api/channels/${channelId}/board/cards`, { method: 'POST', body: { columnId, title } }),
    onSuccess: ({ card }) => {
      upsertCard(card);
      setTitle('');
    },
  });
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className={`${ghostButton} mx-2 mb-2 justify-start gap-1.5 pointer-coarse:h-10`}>
        <PlusIcon />
        {t('card.add')}
      </button>
    );
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (title.trim()) create.mutate();
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-1.5 px-2 pb-2">
      <input
        autoFocus
        aria-label={t('card.titleLabel')}
        placeholder={t('card.titlePlaceholder')}
        value={title}
        maxLength={100}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            setOpen(false);
          }
        }}
        className={`${inputClass} text-sm`}
      />
      <FormError message={create.error?.message} />
      <div className="flex gap-1.5">
        <button type="submit" className={primaryButton} disabled={create.isPending || !title.trim()}>
          {t('card.create')}
        </button>
        <button type="button" className={ghostButton} onClick={() => setOpen(false)}>
          {t('common:actions.cancel')}
        </button>
      </div>
    </form>
  );
}

function CardPanel({
  serverId,
  channel,
  card,
  columns,
  members,
  canWrite,
  onClose,
}: {
  serverId: string;
  channel: Channel;
  card: BoardCard;
  columns: BoardColumn[];
  members: ServerMemberInfo[];
  canWrite: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation(['boards', 'common']);
  const me = useCurrentUser();
  const context = useServerChatContext(serverId, channel);
  const update = useCardUpdate(channel.id, card.id);
  const move = useMoveCard(channel.id);
  const [title, setTitle] = useState(card.title);
  const [editing, setEditing] = useState(false);
  const [description, setDescription] = useState(card.description);
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => setTitle(card.title), [card.title]);
  useEffect(() => {
    if (!editing) setDescription(card.description);
  }, [card.description, editing]);
  const remove = useMutation({
    mutationFn: () => api<void>(`/api/channels/${channel.id}/board/cards/${card.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      forgetCard(channel.id, card.id);
      onClose();
    },
  });
  const canRemove = card.creatorId === me.id ? canWrite : !channel.archived && hasPermission(channel.permissions, Permission.MANAGE_MESSAGES);
  const membersById = new Map(members.map((m) => [m.user.id, m]));
  const creator = card.creatorId ? membersById.get(card.creatorId) : undefined;
  const assignable = members.filter((m) => !m.user.bot && !card.assigneeIds.includes(m.user.id));
  const now = Date.now();
  const overdue = isOverdue(card, columns.at(-1)?.id, now);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !escapeHandledElsewhere(e)) onClose();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const save = (body: UpdateBoardCardInput) => update.mutate(body);
  function saveTitle() {
    const next = title.trim();
    if (next && next !== card.title) save({ title: next });
    else setTitle(card.title);
  }

  const menu: MenuItem[] = canRemove
    ? [
        { label: card.archived ? t('panel.unarchive') : t('panel.archive'), icon: <ArchiveIcon />, onSelect: () => save({ archived: !card.archived }) },
        { label: t('panel.delete'), icon: <TrashIcon />, danger: true, separatorBefore: true, onSelect: () => setConfirmDelete(true) },
      ]
    : [];
  const thread: Channel | null = card.threadId ? { ...channel, id: card.threadId, name: card.title, topic: null } : null;

  return (
    <aside
      aria-label={t('panel.label', { title: card.title })}
      className="flex w-[26rem] shrink-0 flex-col border-l border-border bg-canvas max-lg:w-[22rem] max-sm:fixed max-sm:inset-0 max-sm:z-30 max-sm:w-full max-sm:border-l-0"
    >
      <div className="flex items-center gap-1 border-b border-border px-3 py-2">
        <span className="min-w-0 flex-1 truncate text-xs text-faint">
          {card.archived ? t('panel.archivedNote') : columns.find((c) => c.id === card.columnId)?.name}
        </span>
        {menu.length > 0 && (
          <Menu
            label={t('panel.options')}
            items={menu}
            buttonClassName="flex size-8 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-text aria-expanded:bg-hover"
          >
            <MoreIcon />
          </Menu>
        )}
        <button
          type="button"
          aria-label={t('panel.close')}
          title={t('panel.close')}
          onClick={onClose}
          className="flex size-8 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-text pointer-coarse:size-10"
        >
          <CloseIcon />
        </button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex max-h-[55%] shrink-0 flex-col gap-3 overflow-y-auto border-b border-border px-4 py-3">
          <input
            aria-label={t('card.titleLabel')}
            value={title}
            maxLength={100}
            readOnly={!canWrite}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={saveTitle}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
            className="-mx-1 rounded-sm bg-transparent px-1 text-lg font-semibold text-text hover:bg-hover focus:bg-field read-only:hover:bg-transparent"
          />
          <FormError message={update.error?.message ?? move.error?.message} />
          <dl className="grid grid-cols-[6.5rem_1fr] items-start gap-x-3 gap-y-2.5 text-sm">
            <dt className="pt-1.5 text-muted">{t('panel.column')}</dt>
            <dd>
              <select
                aria-label={t('panel.column')}
                value={card.columnId}
                disabled={!canWrite || card.archived}
                onChange={(e) => {
                  const index = Number.MAX_SAFE_INTEGER;
                  moveLocally(channel.id, card.id, e.target.value, index);
                  move.mutate({ cardId: card.id, columnId: e.target.value, index });
                }}
                className={`${inputClass} text-sm`}
              >
                {columns.map((column) => (
                  <option key={column.id} value={column.id}>
                    {column.name}
                  </option>
                ))}
              </select>
            </dd>
            <dt className="pt-1.5 text-muted">{t('panel.assignees')}</dt>
            <dd className="flex flex-wrap items-center gap-1.5">
              {card.assigneeIds.map((userId) => {
                const member = membersById.get(userId);
                const name = member ? displayName(member) : t('panel.formerMember');
                return (
                  <span key={userId} className="inline-flex h-7 items-center gap-1.5 rounded-full bg-raised pr-1 pl-0.5 text-sm">
                    <Avatar user={{ username: name, avatarUrl: member?.avatarUrl ?? member?.user.avatarUrl ?? null }} size="sm" />
                    <span className="max-w-32 truncate">{name}</span>
                    {canWrite && (
                      <button
                        type="button"
                        aria-label={t('panel.unassign', { name })}
                        onClick={() => save({ assigneeIds: card.assigneeIds.filter((id) => id !== userId) })}
                        className="flex size-5 items-center justify-center rounded-full text-faint hover:bg-hover hover:text-text [&_svg]:size-3"
                      >
                        <CloseIcon />
                      </button>
                    )}
                  </span>
                );
              })}
              {canWrite && card.assigneeIds.length < BOARD_CARD_ASSIGNEES_MAX && (
                <select
                  aria-label={t('panel.assign')}
                  value=""
                  onChange={(e) => e.target.value && save({ assigneeIds: [...card.assigneeIds, e.target.value] })}
                  className={`${inputClass} w-auto max-w-44 text-sm`}
                >
                  <option value="">{t('panel.assign')}</option>
                  {card.assigneeIds.includes(me.id) || !assignable.some((m) => m.user.id === me.id) ? null : (
                    <option value={me.id}>{t('panel.assignMe')}</option>
                  )}
                  {assignable
                    .filter((m) => m.user.id !== me.id)
                    .map((m) => (
                      <option key={m.user.id} value={m.user.id}>
                        {displayName(m)}
                      </option>
                    ))}
                </select>
              )}
              {card.assigneeIds.length === 0 && !canWrite && <span className="text-faint">{t('panel.nobody')}</span>}
            </dd>
            <dt className="pt-1.5 text-muted">{t('panel.due')}</dt>
            <dd className="flex items-center gap-1.5">
              <input
                type="date"
                aria-label={t('panel.due')}
                value={dueInputValue(card.dueAt)}
                readOnly={!canWrite}
                onChange={(e) => save({ dueAt: e.target.value ? dueFromInput(e.target.value) : null })}
                className={`${inputClass} w-auto text-sm ${overdue ? 'border-danger text-danger' : ''}`}
              />
              {overdue && <span className="text-xs font-medium text-danger">{t('card.overdue')}</span>}
            </dd>
            <dt className="pt-1 text-muted">{t('panel.labels')}</dt>
            <dd>
              <Labels card={card} canWrite={canWrite} onChange={(labels) => save({ labels })} />
            </dd>
          </dl>
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-medium text-muted">{t('panel.description')}</h3>
              {canWrite && !editing && (
                <button type="button" className={ghostButton} onClick={() => setEditing(true)}>
                  {t('panel.editDescription')}
                </button>
              )}
            </div>
            {editing ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  update.mutate({ description }, { onSuccess: () => setEditing(false) });
                }}
                className="flex flex-col gap-1.5"
              >
                <textarea
                  autoFocus
                  aria-label={t('panel.description')}
                  value={description}
                  maxLength={BOARD_CARD_DESCRIPTION_MAX}
                  onChange={(e) => setDescription(e.target.value)}
                  rows={5}
                  className="w-full resize-y rounded-md border border-field-border bg-field px-3 py-2 text-sm text-text placeholder:text-faint"
                  placeholder={t('panel.descriptionPlaceholder')}
                />
                <div className="flex gap-1.5">
                  <button type="submit" className={primaryButton} disabled={update.isPending}>
                    {t('common:actions.save')}
                  </button>
                  <button
                    type="button"
                    className={ghostButton}
                    onClick={() => {
                      setDescription(card.description);
                      setEditing(false);
                    }}
                  >
                    {t('common:actions.cancel')}
                  </button>
                </div>
              </form>
            ) : card.description ? (
              <div className="text-sm">
                <ChatContext value={context}>
                  <MessageMarkdown content={card.description} />
                </ChatContext>
              </div>
            ) : (
              <p className="text-sm text-faint">{t('panel.noDescription')}</p>
            )}
          </div>
          <p className="text-xs text-faint">
            {t('panel.created', { name: creator ? displayName(creator) : t('panel.formerMember'), date: formatDateTime(card.createdAt) })}
            {card.updatedAt !== card.createdAt && ` · ${t('panel.updated', { date: formatDateTime(card.updatedAt) })}`}
          </p>
        </div>
        <h3 className="px-4 pt-3 text-xs font-semibold tracking-wide text-faint uppercase">{t('panel.comments')}</h3>
        {thread ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <MessagePane key={thread.id} serverId={serverId} channel={thread} start={<p className="px-4 py-2 text-sm text-faint">{t('panel.threadStart')}</p>} />
          </div>
        ) : (
          <FirstComment channelId={channel.id} cardId={card.id} canWrite={canWrite} />
        )}
      </div>
      {confirmDelete && (
        <ConfirmDialog
          title={t('panel.delete')}
          message={t('panel.deleteMessage', { title: card.title })}
          confirmLabel={t('panel.deleteConfirm')}
          pending={remove.isPending}
          error={remove.error?.message}
          onConfirm={() => remove.mutate()}
          onClose={() => setConfirmDelete(false)}
        />
      )}
    </aside>
  );
}

function Labels({ card, canWrite, onChange }: { card: BoardCard; canWrite: boolean; onChange: (labels: BoardLabel[]) => void }) {
  const { t } = useTranslation(['boards', 'common']);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [color, setColor] = useState(ROLE_COLOR_PRESETS[0]!);
  const taken = card.labels.some((l) => l.name.toLocaleLowerCase('tr-TR') === name.trim().toLocaleLowerCase('tr-TR'));
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-1">
        {card.labels.map((label) => (
          <LabelChip key={label.name} label={label} onRemove={canWrite ? () => onChange(card.labels.filter((l) => l !== label)) : undefined} />
        ))}
        {canWrite && !adding && card.labels.length < BOARD_CARD_LABELS_MAX && (
          <button type="button" className={`${ghostButton} gap-1 text-xs`} onClick={() => setAdding(true)}>
            <PlusIcon />
            {t('panel.addLabel')}
          </button>
        )}
        {card.labels.length === 0 && !canWrite && <span className="pt-1 text-faint">{t('panel.noLabels')}</span>}
      </div>
      {adding && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim() || taken) return;
            onChange([...card.labels, { name: name.trim(), color }]);
            setName('');
            setAdding(false);
          }}
          className="flex flex-col gap-1.5"
        >
          <input
            autoFocus
            aria-label={t('panel.labelName')}
            placeholder={t('panel.labelName')}
            value={name}
            maxLength={BOARD_LABEL_NAME_MAX}
            onChange={(e) => setName(e.target.value)}
            className={`${inputClass} text-sm`}
          />
          <div role="radiogroup" aria-label={t('panel.labelColor')} className="flex flex-wrap gap-1">
            {ROLE_COLOR_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                role="radio"
                aria-checked={color === preset}
                aria-label={preset}
                onClick={() => setColor(preset)}
                className="size-6 rounded-full ring-offset-2 ring-offset-canvas aria-checked:ring-2 aria-checked:ring-text pointer-coarse:size-8"
                style={{ background: preset }}
              />
            ))}
          </div>
          {taken && <p className="text-xs text-danger">{t('panel.labelTaken')}</p>}
          <div className="flex gap-1.5">
            <button type="submit" className={primaryButton} disabled={!name.trim() || taken}>
              {t('panel.addLabel')}
            </button>
            <button type="button" className={ghostButton} onClick={() => setAdding(false)}>
              {t('common:actions.cancel')}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

function FirstComment({ channelId, cardId, canWrite }: { channelId: string; cardId: string; canWrite: boolean }) {
  const { t } = useTranslation(['boards', 'common']);
  const [content, setContent] = useState('');
  const comment = useMutation({
    mutationFn: () => api<BoardCommentResponse>(`/api/channels/${channelId}/board/cards/${cardId}/comments`, { method: 'POST', body: { content } }),
    onSuccess: ({ card, message }) => {
      upsertMessage(message);
      upsertCard(card);
    },
  });
  if (!canWrite) return <p className="px-4 py-3 text-sm text-faint">{t('panel.noComments')}</p>;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (content.trim()) comment.mutate();
      }}
      className="flex flex-col gap-1.5 px-4 py-3"
    >
      <textarea
        aria-label={t('panel.firstComment')}
        placeholder={t('panel.firstComment')}
        value={content}
        maxLength={MESSAGE_MAX_LENGTH}
        rows={3}
        onChange={(e) => setContent(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (content.trim()) comment.mutate();
          }
        }}
        className="w-full resize-y rounded-md border border-field-border bg-field px-3 py-2 text-base text-text placeholder:text-faint"
      />
      <FormError message={comment.error?.message} />
      <button type="submit" className={`${primaryButton} self-end`} disabled={comment.isPending || !content.trim()}>
        {t('panel.send')}
      </button>
    </form>
  );
}

function ColumnsDialog({ channelId, columns, onClose }: { channelId: string; columns: BoardColumn[]; onClose: () => void }) {
  const { t } = useTranslation(['boards', 'common']);
  const [rows, setRows] = useState<{ id?: string; name: string; key: string }[]>(() => columns.map((c) => ({ ...c, key: c.id })));
  const save = useMutation({
    mutationFn: () =>
      api<{ columns: BoardColumn[] }>(`/api/channels/${channelId}/board/columns`, {
        method: 'PUT',
        body: { columns: rows.map(({ id, name }) => (id ? { id, name } : { name })) },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: boardKey(channelId) });
      onClose();
    },
  });
  const swap = (index: number, other: number) =>
    setRows((current) => {
      const next = [...current];
      [next[index], next[other]] = [next[other]!, next[index]!];
      return next;
    });
  return (
    <Dialog title={t('columns.title')} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
        className="flex flex-col gap-3"
      >
        <p className="text-sm text-muted">{t('columns.hint', { count: BOARD_COLUMNS_MAX })}</p>
        <ol className="flex flex-col gap-1.5">
          {rows.map((row, index) => (
            <li key={row.key} className="flex items-center gap-1">
              <input
                aria-label={t('columns.name', { position: index + 1 })}
                value={row.name}
                maxLength={BOARD_COLUMN_NAME_MAX}
                onChange={(e) => setRows((current) => current.map((r) => (r.key === row.key ? { ...r, name: e.target.value } : r)))}
                className={`${inputClass} min-w-0 flex-1`}
              />
              <button type="button" aria-label={t('columns.up', { name: row.name })} disabled={index === 0} onClick={() => swap(index, index - 1)} className={`${ghostButton} h-9 px-2`}>
                ↑
              </button>
              <button
                type="button"
                aria-label={t('columns.down', { name: row.name })}
                disabled={index === rows.length - 1}
                onClick={() => swap(index, index + 1)}
                className={`${ghostButton} h-9 px-2`}
              >
                ↓
              </button>
              <button
                type="button"
                aria-label={t('columns.remove', { name: row.name })}
                disabled={rows.length === 1}
                onClick={() => setRows((current) => current.filter((r) => r.key !== row.key))}
                className={`${ghostButton} h-9 px-2 hover:text-danger [&_svg]:size-4`}
              >
                <CloseIcon />
              </button>
            </li>
          ))}
        </ol>
        {rows.length < BOARD_COLUMNS_MAX && (
          <button
            type="button"
            className={`${ghostButton} justify-start gap-1.5 self-start`}
            onClick={() => setRows((current) => [...current, { name: '', key: crypto.randomUUID() }])}
          >
            <PlusIcon />
            {t('columns.add')}
          </button>
        )}
        {rows.length < columns.length && <p className="text-xs text-faint">{t('columns.removeNote')}</p>}
        <FormError message={save.error?.message} />
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t('common:actions.cancel')}
          </button>
          <button type="submit" className={primaryButton} disabled={save.isPending || rows.some((r) => !r.name.trim())}>
            {t('common:actions.save')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function ArchivedDialog({ channel, onOpen, onClose }: { channel: Channel; onOpen: (cardId: string) => void; onClose: () => void }) {
  const { t } = useTranslation(['boards', 'common']);
  const archived = useQuery(archivedQuery(channel.id));
  const restore = useMutation({
    mutationFn: (cardId: string) => api<BoardCardResponse>(`/api/channels/${channel.id}/board/cards/${cardId}`, { method: 'PATCH', body: { archived: false } }),
    onSuccess: ({ card }) => upsertCard(card),
  });
  const me = useCurrentUser();
  const moderator = !channel.archived && hasPermission(channel.permissions, Permission.MANAGE_MESSAGES);
  const canWrite = !channel.archived && hasPermission(channel.permissions, Permission.SEND_MESSAGES);
  const cards = archived.data?.cards ?? [];
  return (
    <Dialog title={t('archived.title')} onClose={onClose}>
      <FormError message={archived.error?.message ?? restore.error?.message} />
      {archived.isSuccess && cards.length === 0 && <p className="text-sm text-muted">{t('archived.empty')}</p>}
      <ul className="-mx-2 flex max-h-96 flex-col overflow-y-auto">
        {cards.map((card) => (
          <li key={card.id} className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-hover">
            <button type="button" onClick={() => onOpen(card.id)} className="min-w-0 flex-1 truncate text-left text-sm">
              {card.title}
            </button>
            {(moderator || (canWrite && card.creatorId === me.id)) && (
              <button type="button" className={ghostButton} disabled={restore.isPending} onClick={() => restore.mutate(card.id)}>
                {t('panel.unarchive')}
              </button>
            )}
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
