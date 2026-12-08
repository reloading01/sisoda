import {
  hasPermission,
  Permission,
  type BoardCard,
  type BoardCardResponse,
  type BoardColumn,
  type BoardCommentResponse,
  type BoardResponse,
  type Channel,
  type UpdateBoardCardInput,
} from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { api, queryClient } from './api';
import { upsertMessage } from './chat';
import { threadsQuery } from './community';
import { openLocation } from './navigation';
import { socket } from './socket';

// The same cache layout as the web's board page (apps/web/src/components/boards.tsx).
const boardKey = (channelId: string) => ['board', channelId];
const archivedKey = (channelId: string) => ['board', channelId, 'archived'];

export const byPosition = (a: BoardCard, b: BoardCard) => a.position - b.position || a.id.localeCompare(b.id);

export function useBoard(channelId: string) {
  return useQuery({ queryKey: boardKey(channelId), queryFn: () => api<BoardResponse>(`/api/channels/${channelId}/board`) });
}

export function useArchivedCards(channelId: string, enabled = true) {
  return useQuery({
    queryKey: archivedKey(channelId),
    queryFn: () => api<BoardResponse>(`/api/channels/${channelId}/board?archived=true`),
    enabled,
  });
}

export const canWriteBoard = (board: Channel) => !board.archived && hasPermission(board.permissions, Permission.SEND_MESSAGES);
export const canManageBoard = (board: Channel) => !board.archived && hasPermission(board.permissions, Permission.MANAGE_CHANNELS);
// Archiving and deleting: the card's creator while they may write, or anyone who manages messages.
export const canRemoveCard = (board: Channel, card: BoardCard, meId: string) =>
  card.creatorId === meId ? canWriteBoard(board) : !board.archived && hasPermission(board.permissions, Permission.MANAGE_MESSAGES);

// The last column is where finished cards go, so its cards are never overdue.
export const isOverdue = (card: BoardCard, columns: BoardColumn[], now: number) =>
  card.dueAt !== null && Date.parse(card.dueAt) < now && card.columnId !== columns.at(-1)?.id;

function patchBoard(channelId: string, update: (data: BoardResponse) => BoardResponse) {
  queryClient.setQueryData<BoardResponse>(boardKey(channelId), (data) => data && update(data));
}

// Positions follow the given order; cards not listed keep theirs.
function applyOrder(cards: BoardCard[], columns: { id: string; cardIds: string[] }[]) {
  const placed = new Map(columns.flatMap((column) => column.cardIds.map((id, position) => [id, { columnId: column.id, position }] as const)));
  return cards.map((card) => ({ ...card, ...placed.get(card.id) }));
}

export function columnOrder(columns: BoardColumn[], cards: BoardCard[]) {
  const order = new Map(columns.map((c) => [c.id, [] as string[]]));
  for (const card of [...cards].sort(byPosition)) order.get(card.columnId)?.push(card.id);
  return order;
}

// The board's cache holds the cards in play, the archived query the rest.
function upsertCard(card: BoardCard) {
  const place = (data: BoardResponse, keep: boolean) => ({
    ...data,
    cards: keep ? [...data.cards.filter((c) => c.id !== card.id), card] : data.cards.filter((c) => c.id !== card.id),
  });
  patchBoard(card.channelId, (data) => place(data, !card.archived));
  queryClient.setQueryData<BoardResponse>(archivedKey(card.channelId), (data) => data && place(data, card.archived));
}

function forgetCard(channelId: string, cardId: string) {
  const drop = (data: BoardResponse | undefined) => data && { ...data, cards: data.cards.filter((c) => c.id !== cardId) };
  queryClient.setQueryData<BoardResponse>(boardKey(channelId), drop);
  queryClient.setQueryData<BoardResponse>(archivedKey(channelId), drop);
}

// Moves the card in the cache right away; the server's boardCard:moved settles any difference.
function moveLocally(channelId: string, cardId: string, columnId: string, index: number) {
  patchBoard(channelId, (data) => {
    const card = data.cards.find((c) => c.id === cardId);
    if (!card) return data;
    const order = columnOrder(data.columns, data.cards);
    const source = (order.get(card.columnId) ?? []).filter((id) => id !== cardId);
    const target = card.columnId === columnId ? source : (order.get(columnId) ?? []).filter((id) => id !== cardId);
    target.splice(Math.min(index, target.length), 0, cardId);
    const touched = [{ id: columnId, cardIds: target }];
    if (card.columnId !== columnId) touched.push({ id: card.columnId, cardIds: source });
    return { ...data, cards: applyOrder(data.cards, touched) };
  });
}

export async function createCard(channelId: string, columnId: string, title: string) {
  const { card } = await api<BoardCardResponse>(`/api/channels/${channelId}/board/cards`, { method: 'POST', body: { columnId, title } });
  upsertCard(card);
  return card;
}

export async function updateCard(card: BoardCard, body: UpdateBoardCardInput) {
  const { card: saved } = await api<BoardCardResponse>(`/api/channels/${card.channelId}/board/cards/${card.id}`, { method: 'PATCH', body });
  upsertCard(saved);
  return saved;
}

// index: among the target column's other cards; past the end means last.
export async function moveCard(card: BoardCard, columnId: string, index: number) {
  moveLocally(card.channelId, card.id, columnId, index);
  try {
    await api<BoardCardResponse>(`/api/channels/${card.channelId}/board/cards/${card.id}/move`, { method: 'POST', body: { columnId, index } });
  } catch (err) {
    void queryClient.invalidateQueries({ queryKey: boardKey(card.channelId) });
    throw err;
  }
}

export async function deleteCard(card: BoardCard) {
  await api<void>(`/api/channels/${card.channelId}/board/cards/${card.id}`, { method: 'DELETE' });
  forgetCard(card.channelId, card.id);
}

// Opens the card's thread; the comment's message lands in that thread's cache.
export async function firstComment(card: BoardCard, content: string) {
  const { card: saved, message } = await api<BoardCommentResponse>(`/api/channels/${card.channelId}/board/cards/${card.id}/comments`, {
    method: 'POST',
    body: { content },
  });
  upsertMessage(message);
  upsertCard(saved);
  return saved;
}

export async function saveColumns(channelId: string, columns: { id?: string; name: string }[]) {
  await api<{ columns: BoardColumn[] }>(`/api/channels/${channelId}/board/columns`, { method: 'PUT', body: { columns } });
  await queryClient.invalidateQueries({ queryKey: boardKey(channelId) });
}

// The conversation screen finds a thread in its parent's thread list, so that list is loaded first.
export async function openCardThread(serverId: string, card: BoardCard) {
  if (!card.threadId) return;
  await queryClient.fetchQuery({ ...threadsQuery(card.channelId), staleTime: 0 });
  openLocation({ serverId, channelId: card.threadId, parentId: card.channelId });
  router.dismissTo('/');
}

socket.on('boardCard:upserted', ({ card }) => upsertCard(card));
// Moves commit one at a time, but their events can arrive in another order; reading the board again
// shortly after the last one settles any difference.
const settleTimers = new Map<string, ReturnType<typeof setTimeout>>();
socket.on('boardCard:moved', ({ card, columns }) => {
  patchBoard(card.channelId, (data) => ({ ...data, cards: applyOrder([...data.cards.filter((c) => c.id !== card.id), card], columns) }));
  clearTimeout(settleTimers.get(card.channelId));
  settleTimers.set(
    card.channelId,
    setTimeout(() => void queryClient.invalidateQueries({ queryKey: boardKey(card.channelId), exact: true }), 500),
  );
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
socket.on('connect', () => void queryClient.invalidateQueries({ queryKey: ['board'] }));
