import { z } from 'zod';
import { createThreadSchema } from './community.js';
import { messageContentSchema, type Message } from './messages.js';
import { ROLE_COLOR_PRESETS } from './moderation.js';

// Board channels ("Pano"): cards in ordered columns. Each card's discussion is a thread of the board,
// created with the first comment (or the first assignment notice) and linked through threadId.
export const BOARD_COLUMNS_MAX = 10;
export const BOARD_COLUMN_NAME_MAX = 40;
export const BOARD_CARD_DESCRIPTION_MAX = 4000;
export const BOARD_CARD_ASSIGNEES_MAX = 5;
export const BOARD_CARD_LABELS_MAX = 5;
export const BOARD_LABEL_NAME_MAX = 20;
// A board without columns gets these the first time it is read.
export const BOARD_DEFAULT_COLUMNS = ['Yapılacak', 'Yapılıyor', 'Bitti'];

export interface BoardColumn {
  id: string;
  name: string;
}

export interface BoardLabel {
  name: string;
  // One of ROLE_COLOR_PRESETS.
  color: string;
}

export interface BoardCard {
  id: string;
  channelId: string;
  columnId: string;
  // Cards in a column sort by position, then id; gaps are allowed.
  position: number;
  title: string;
  // Markdown, rendered like message content.
  description: string;
  assigneeIds: string[];
  dueAt: string | null;
  labels: BoardLabel[];
  // Null once the creator's account is deleted.
  creatorId: string | null;
  // The card's thread; null until the first comment or assignment notice.
  threadId: string | null;
  // Messages in the thread, assignment and "done" lines included.
  commentCount: number;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

// GET /api/channels/:channelId/board -> the columns in order and every card that isn't archived;
// ?archived=true lists the archived cards instead.
export interface BoardResponse {
  columns: BoardColumn[];
  cards: BoardCard[];
}
export const boardQuerySchema = z.object({ archived: z.stringbool().default(false) });

export interface BoardCardResponse {
  card: BoardCard;
}

const columnNameSchema = z
  .string()
  .trim()
  .min(1, { error: 'Sütun adını yaz.' })
  .max(BOARD_COLUMN_NAME_MAX, { error: `Sütun adı en fazla ${BOARD_COLUMN_NAME_MAX} karakter olabilir.` });

// PUT /api/channels/:channelId/board/columns (MANAGE_CHANNELS): the complete list in display order.
// Columns left out are removed; their cards move to the end of the first remaining column.
export const updateBoardColumnsSchema = z.object({
  columns: z
    .array(z.object({ id: z.uuid().optional(), name: columnNameSchema }))
    .min(1, { error: 'Panoda en az bir sütun olmalı.' })
    .max(BOARD_COLUMNS_MAX, { error: `Bir panoda en fazla ${BOARD_COLUMNS_MAX} sütun olabilir.` }),
});
export type UpdateBoardColumnsInput = z.input<typeof updateBoardColumnsSchema>;

export const boardLabelSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, { error: 'Etiket adını yaz.' })
    .max(BOARD_LABEL_NAME_MAX, { error: `Etiket adı en fazla ${BOARD_LABEL_NAME_MAX} karakter olabilir.` }),
  color: z
    .string()
    .transform((color) => color.toLowerCase())
    .refine((color) => ROLE_COLOR_PRESETS.includes(color), { error: 'Etiket rengi hazır renklerden biri olmalı.' }),
});

const cardFields = {
  title: createThreadSchema.shape.name.max(100, { error: 'Kart başlığı en fazla 100 karakter olabilir.' }),
  description: z
    .string()
    .trim()
    .max(BOARD_CARD_DESCRIPTION_MAX, { error: `Açıklama en fazla ${BOARD_CARD_DESCRIPTION_MAX} karakter olabilir.` }),
  // Server members who can see the board.
  assigneeIds: z
    .array(z.uuid())
    .max(BOARD_CARD_ASSIGNEES_MAX, { error: `Bir karta en fazla ${BOARD_CARD_ASSIGNEES_MAX} kişi atanabilir.` })
    .transform((ids) => [...new Set(ids)]),
  dueAt: z.iso.datetime({ error: 'Geçersiz tarih.' }).nullable(),
  labels: z
    .array(boardLabelSchema)
    .max(BOARD_CARD_LABELS_MAX, { error: `Bir kartta en fazla ${BOARD_CARD_LABELS_MAX} etiket olabilir.` }),
};

// POST /api/channels/:channelId/board/cards (SEND_MESSAGES): added at the end of the column.
export const createBoardCardSchema = z.object({
  columnId: z.uuid(),
  title: cardFields.title,
  description: cardFields.description.default(''),
  assigneeIds: cardFields.assigneeIds.default([]),
  dueAt: cardFields.dueAt.default(null),
  labels: cardFields.labels.default([]),
});
export type CreateBoardCardInput = z.input<typeof createBoardCardSchema>;

// PATCH /api/channels/:channelId/board/cards/:cardId (SEND_MESSAGES). archived: MANAGE_MESSAGES or
// the card's creator; an unarchived card goes back to the end of its column. New assignees other
// than the editor get a mention in the card's thread (inbox) and a push.
export const updateBoardCardSchema = z
  .object({ ...cardFields, archived: z.boolean() })
  .partial()
  .refine((value) => Object.values(value).some((v) => v !== undefined), { error: 'Değişiklik yok.' });
export type UpdateBoardCardInput = z.input<typeof updateBoardCardSchema>;

// POST /api/channels/:channelId/board/cards/:cardId/move (SEND_MESSAGES): index among the target
// column's unarchived cards without the moved one; past the end means last. Moves on one board run
// one at a time and renumber the touched columns 0..n-1.
export const moveBoardCardSchema = z.object({ columnId: z.uuid(), index: z.int().min(0) });

// DELETE /api/channels/:channelId/board/cards/:cardId: MANAGE_MESSAGES or the card's creator;
// the card's thread goes with it.

// POST /api/channels/:channelId/board/cards/:cardId/comments (SEND_MESSAGES): a comment that opens
// the card's thread when it has none. Later comments are ordinary messages sent to threadId.
export const boardCommentSchema = z.object({ content: messageContentSchema });
export interface BoardCommentResponse {
  card: BoardCard;
  message: Message;
}
