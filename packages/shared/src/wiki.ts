import { z } from 'zod';
import type { PublicUser } from './auth.js';

// Server wiki: markdown pages every member can read; MANAGE_WIKI edits them, and pages
// marked communityEditable can also be edited by members who may send messages in the server.
export const WIKI_TITLE_MAX = 100;
export const WIKI_BODY_MAX = 50_000;
export const WIKI_SLUG_MAX = 80;
export const WIKI_PAGES_PER_SERVER = 500;
// Older revisions are pruned once a page has more than this many.
export const WIKI_REVISIONS_KEPT = 100;

// [[Page title]] in chat and in pages links to the page of that title (or slug) in the same server.
export const WIKI_LINK_PATTERN = /\[\[([^[\]\n]{1,100})\]\]/;

export function wikiSlugOf(title: string) {
  const slug = title
    .toLocaleLowerCase('tr-TR')
    // "ı" is the only Turkish letter NFKD doesn't split into a base letter and a mark.
    .replace(/ı/g, 'i')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, WIKI_SLUG_MAX)
    .replace(/-+$/, '');
  return slug || 'sayfa';
}

// How [[...]] and page titles are compared: case and surrounding spaces don't matter.
export const wikiTitleKey = (title: string) => title.trim().toLocaleLowerCase('tr-TR');

export const wikiSlugSchema = z
  .string()
  .trim()
  .max(WIKI_SLUG_MAX, { error: `Adres en fazla ${WIKI_SLUG_MAX} karakter olabilir.` })
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, { error: 'Adres yalnızca küçük harf, rakam ve tire içerebilir.' });

const titleSchema = z
  .string()
  .transform((title) => title.replace(/[\p{Cc}\p{Cf}]/gu, '').trim())
  .pipe(
    z
      .string()
      .min(1, { error: 'Başlık boş olamaz.' })
      .max(WIKI_TITLE_MAX, { error: `Başlık en fazla ${WIKI_TITLE_MAX} karakter olabilir.` })
      .refine((title) => !/[[\]]/.test(title), { error: 'Başlıkta köşeli parantez olamaz.' }),
  );
const bodySchema = z.string().max(WIKI_BODY_MAX, { error: `Sayfa en fazla ${WIKI_BODY_MAX} karakter olabilir.` });

// POST /api/servers/:serverId/wiki (MANAGE_WIKI). The slug defaults to one made from the title;
// `source` is the message the page was made from ("Wiki'ye ekle"), kept as a link on the page.
export const createWikiPageSchema = z.object({
  title: titleSchema,
  body: bodySchema,
  slug: wikiSlugSchema.optional(),
  parentId: z.uuid().nullable().optional(),
  communityEditable: z.boolean().optional(),
  source: z.object({ channelId: z.uuid(), messageId: z.uuid() }).optional(),
});
export type CreateWikiPageInput = z.input<typeof createWikiPageSchema>;

// PATCH /api/servers/:serverId/wiki/:pageId. Title and body: anyone who may edit the page.
// Slug, parent and communityEditable: MANAGE_WIKI only.
export const updateWikiPageSchema = z.object({
  title: titleSchema.optional(),
  body: bodySchema.optional(),
  slug: wikiSlugSchema.optional(),
  parentId: z.uuid().nullable().optional(),
  communityEditable: z.boolean().optional(),
});
export type UpdateWikiPageInput = z.input<typeof updateWikiPageSchema>;

// POST /api/servers/:serverId/wiki/:pageId/append: adds `text` after the body, as one revision.
export const appendWikiPageSchema = z.object({
  text: z.string().trim().min(1, { error: 'Eklenecek metin boş olamaz.' }).max(WIKI_BODY_MAX, { error: `Sayfa en fazla ${WIKI_BODY_MAX} karakter olabilir.` }),
});

// PUT /api/servers/:serverId/wiki/order (MANAGE_WIKI): sibling pages in their new order.
export const reorderWikiPagesSchema = z.object({ pageIds: z.array(z.uuid()).min(1).max(WIKI_PAGES_PER_SERVER) });

export interface WikiPageSummary {
  id: string;
  serverId: string;
  title: string;
  slug: string;
  // Pages nest one level: a page with a parent has no children of its own.
  parentId: string | null;
  position: number;
  communityEditable: boolean;
  // Whether the viewer may edit the title and body.
  canEdit: boolean;
  // The creator; null once their account is gone. Later editors are in the revisions.
  author: PublicUser | null;
  updatedAt: string;
}

export interface WikiPage extends WikiPageSummary {
  body: string;
  createdAt: string;
  // The message it was made from; `path` is the web route to it.
  source: { channelId: string; messageId: string; path: string } | null;
}

export interface WikiRevisionSummary {
  id: string;
  title: string;
  author: PublicUser | null;
  createdAt: string;
  // Body length in characters.
  size: number;
}

export interface WikiRevision extends WikiRevisionSummary {
  body: string;
}

// GET /api/servers/:serverId/wiki -> every page without bodies, by position; canManage: MANAGE_WIKI.
export interface WikiPagesResponse {
  pages: WikiPageSummary[];
  canManage: boolean;
}
// GET /api/servers/:serverId/wiki/:slug, and every write above -> { page }.
export interface WikiPageResponse {
  page: WikiPage;
}
// GET /api/servers/:serverId/wiki/:pageId/revisions -> newest first.
// GET /api/servers/:serverId/wiki/:pageId/revisions/:revisionId -> { revision }.
// POST /api/servers/:serverId/wiki/:pageId/revisions/:revisionId/restore -> { page }: the title and
// body of that revision become a new revision.
// DELETE /api/servers/:serverId/wiki/:pageId (MANAGE_WIKI) -> 204; its subpages move to the top level.
export interface WikiRevisionsResponse {
  revisions: WikiRevisionSummary[];
}
export interface WikiRevisionResponse {
  revision: WikiRevision;
}

// Socket `wiki:updated` goes to the server room on every change; clients refetch what they show.
export interface WikiUpdatedPayload {
  serverId: string;
  pageId: string;
  slug: string;
  deleted: boolean;
}
