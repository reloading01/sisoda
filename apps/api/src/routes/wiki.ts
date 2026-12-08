import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  appendWikiPageSchema,
  createWikiPageSchema,
  Permission,
  reorderWikiPagesSchema,
  updateWikiPageSchema,
  WIKI_BODY_MAX,
  WIKI_PAGES_PER_SERVER,
  WIKI_REVISIONS_KEPT,
  wikiSlugOf,
  type WikiPage,
  type WikiPageResponse,
  type WikiPagesResponse,
  type WikiPageSummary,
  type WikiRevisionResponse,
  type WikiRevisionsResponse,
} from '@sisoda/shared';
import { audit } from '../audit.ts';
import { perUserLimit, publicUserSelect, requireUser, toPublicUser } from '../auth.ts';
import { loadChannelAccess } from '../channels.ts';
import { prisma } from '../db.ts';
import { ApiError, parse, violatedUniqueIndex } from '../errors.ts';
import type { Prisma } from '../generated/prisma/client.ts';
import { can, participationBlock, permissionsIn, requireMember, type ServerAuthz } from '../permissions.ts';
import { io, serverRoom } from '../realtime.ts';

const id = z.uuid({ error: 'Geçersiz kimlik.' });
const serverParams = z.object({ serverId: id });
const pageParams = z.object({ serverId: id, page: id });
const revisionParams = z.object({ serverId: id, page: id, revisionId: id });
const lookupParams = z.object({ serverId: id, page: z.string().min(1).max(100) });

const pageInclude = { author: { select: publicUserSelect } } satisfies Prisma.WikiPageInclude;
type PageRow = Prisma.WikiPageGetPayload<{ include: typeof pageInclude }>;
const summarySelect = {
  id: true,
  serverId: true,
  title: true,
  slug: true,
  parentId: true,
  position: true,
  communityEditable: true,
  updatedAt: true,
  author: { select: publicUserSelect },
} satisfies Prisma.WikiPageSelect;
type SummaryRow = Prisma.WikiPageGetPayload<{ select: typeof summarySelect }>;
const revisionInclude = { author: { select: publicUserSelect } } satisfies Prisma.WikiRevisionInclude;

const notFound = () => new ApiError(404, 'NOT_FOUND', 'Wiki sayfası bulunamadı.');
const forbidden = () => new ApiError(403, 'FORBIDDEN', "Wiki'yi düzenleme iznin yok.");
const tooLong = () => new ApiError(400, 'VALIDATION', `Sayfa en fazla ${WIKI_BODY_MAX} karakter olabilir.`);
const slugTaken = (error: unknown) =>
  violatedUniqueIndex(error) === 'wiki_pages_server_id_slug_key'
    ? new ApiError(409, 'CONFLICT', 'Bu adreste bir sayfa zaten var.', { slug: 'Bu adreste bir sayfa zaten var.' })
    : error;

const managesWiki = (authz: ServerAuthz, userId: string) => can(permissionsIn(authz, userId), Permission.MANAGE_WIKI);

// Community pages: anyone who may send messages here and isn't held back by rules, onboarding,
// verification or a timeout.
function canEditPage(authz: ServerAuthz, userId: string, page: { communityEditable: boolean }) {
  const perms = permissionsIn(authz, userId);
  if (can(perms, Permission.MANAGE_WIKI)) return true;
  return page.communityEditable && can(perms, Permission.SEND_MESSAGES) && !participationBlock(authz, userId);
}

function toSummary(row: SummaryRow, canEdit: boolean): WikiPageSummary {
  return {
    id: row.id,
    serverId: row.serverId,
    title: row.title,
    slug: row.slug,
    parentId: row.parentId,
    position: row.position,
    communityEditable: row.communityEditable,
    canEdit,
    author: row.author && toPublicUser(row.author),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function toPage(row: PageRow, authz: ServerAuthz, userId: string): Promise<WikiPage> {
  let source: WikiPage['source'] = null;
  if (row.sourceChannelId && row.sourceMessageId) {
    const channel = await prisma.channel.findUnique({ where: { id: row.sourceChannelId }, select: { parentId: true } });
    const channelPath = channel?.parentId ? `${channel.parentId}/threads/${row.sourceChannelId}` : row.sourceChannelId;
    source = {
      channelId: row.sourceChannelId,
      messageId: row.sourceMessageId,
      path: `/app/servers/${row.serverId}/${channelPath}?message=${row.sourceMessageId}`,
    };
  }
  return {
    ...toSummary(row, canEditPage(authz, userId, row)),
    body: row.body,
    createdAt: row.createdAt.toISOString(),
    source,
  };
}

async function loadPage(serverId: string, pageId: string) {
  const row = await prisma.wikiPage.findFirst({ where: { id: pageId, serverId }, include: pageInclude });
  if (!row) throw notFound();
  return row;
}

// The slug made from the title, with -2, -3... when it is taken.
async function freeSlug(tx: Prisma.TransactionClient, serverId: string, title: string) {
  const base = wikiSlugOf(title);
  const taken = new Set(
    (await tx.wikiPage.findMany({ where: { serverId, slug: { startsWith: base } }, select: { slug: true } })).map((p) => p.slug),
  );
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

// Pages nest one level: the parent must be a top-level page of this server, and a page with
// subpages stays top-level.
async function assertParent(tx: Prisma.TransactionClient, serverId: string, parentId: string, pageId: string | null) {
  if (parentId === pageId) throw new ApiError(400, 'VALIDATION', 'Bir sayfa kendi alt sayfası olamaz.');
  const parent = await tx.wikiPage.findFirst({ where: { id: parentId, serverId }, select: { parentId: true } });
  if (!parent) throw new ApiError(400, 'VALIDATION', 'Üst sayfa bulunamadı.');
  const hasChildren = pageId !== null && (await tx.wikiPage.count({ where: { parentId: pageId } })) > 0;
  if (parent.parentId !== null || hasChildren) {
    throw new ApiError(400, 'VALIDATION', 'Alt sayfalar yalnızca bir seviye iç içe olabilir.');
  }
}

async function nextPosition(tx: Prisma.TransactionClient, serverId: string, parentId: string | null) {
  const last = await tx.wikiPage.aggregate({ where: { serverId, parentId }, _max: { position: true } });
  return (last._max.position ?? -1) + 1;
}

async function addRevision(tx: Prisma.TransactionClient, page: { id: string; title: string; body: string }, authorId: string) {
  await tx.wikiRevision.create({ data: { pageId: page.id, authorId, title: page.title, body: page.body } });
  await tx.$executeRaw`
    DELETE FROM wiki_revisions WHERE page_id = ${page.id}::uuid AND id NOT IN (
      SELECT id FROM wiki_revisions WHERE page_id = ${page.id}::uuid ORDER BY created_at DESC, id DESC LIMIT ${WIKI_REVISIONS_KEPT}
    )`;
}

const lockPage = (tx: Prisma.TransactionClient, pageId: string) =>
  tx.$executeRaw`SELECT 1 FROM wiki_pages WHERE id = ${pageId}::uuid FOR UPDATE`;

const emitChange = (page: { id: string; serverId: string; slug: string }, deleted = false) =>
  io.to(serverRoom(page.serverId)).emit('wiki:updated', { serverId: page.serverId, pageId: page.id, slug: page.slug, deleted });

export async function wikiRoutes(app: FastifyInstance) {
  const writeLimit = { config: perUserLimit(30, '1 minute') };

  app.get('/api/servers/:serverId/wiki', async (request): Promise<WikiPagesResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const { authz } = await requireMember(serverId, user.id);
    const rows = await prisma.wikiPage.findMany({ where: { serverId }, select: summarySelect, orderBy: [{ position: 'asc' }, { id: 'asc' }] });
    return { pages: rows.map((row) => toSummary(row, canEditPage(authz, user.id, row))), canManage: managesWiki(authz, user.id) };
  });

  // By slug, or by id.
  app.get('/api/servers/:serverId/wiki/:page', async (request): Promise<WikiPageResponse> => {
    const user = await requireUser(request);
    const { serverId, page } = parse(lookupParams, request.params);
    const { authz } = await requireMember(serverId, user.id);
    const row =
      (id.safeParse(page).success && (await prisma.wikiPage.findFirst({ where: { serverId, id: page }, include: pageInclude }))) ||
      (await prisma.wikiPage.findFirst({ where: { serverId, slug: page }, include: pageInclude }));
    if (!row) throw notFound();
    return { page: await toPage(row, authz, user.id) };
  });

  app.post('/api/servers/:serverId/wiki', writeLimit, async (request, reply): Promise<WikiPageResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const { authz } = await requireMember(serverId, user.id);
    if (!managesWiki(authz, user.id)) throw forbidden();
    const input = parse(createWikiPageSchema, request.body);
    if (input.source) {
      const access = await loadChannelAccess(input.source.channelId, user.id);
      const message = await prisma.message.findFirst({ where: { id: input.source.messageId, channelId: access.id }, select: { id: true } });
      if (access.serverId !== serverId || !message) throw new ApiError(404, 'NOT_FOUND', 'Mesaj bulunamadı.');
    }
    const parentId = input.parentId ?? null;
    const row = await prisma
      .$transaction(async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM servers WHERE id = ${serverId}::uuid FOR UPDATE`;
        if ((await tx.wikiPage.count({ where: { serverId } })) >= WIKI_PAGES_PER_SERVER) {
          throw new ApiError(409, 'CONFLICT', `Bir sunucuda en fazla ${WIKI_PAGES_PER_SERVER} wiki sayfası olabilir.`);
        }
        if (parentId) await assertParent(tx, serverId, parentId, null);
        const created = await tx.wikiPage.create({
          data: {
            serverId,
            title: input.title,
            slug: input.slug ?? (await freeSlug(tx, serverId, input.title)),
            body: input.body,
            parentId,
            position: await nextPosition(tx, serverId, parentId),
            communityEditable: input.communityEditable ?? false,
            authorId: user.id,
            sourceChannelId: input.source?.channelId ?? null,
            sourceMessageId: input.source?.messageId ?? null,
          },
          include: pageInclude,
        });
        await addRevision(tx, created, user.id);
        return created;
      })
      .catch((error: unknown) => {
        throw slugTaken(error);
      });
    await audit(serverId, user.id, 'WIKI_PAGE_CREATE', row.id, { name: row.title });
    emitChange(row);
    reply.status(201);
    return { page: await toPage(row, authz, user.id) };
  });

  app.patch('/api/servers/:serverId/wiki/:page', writeLimit, async (request): Promise<WikiPageResponse> => {
    const user = await requireUser(request);
    const { serverId, page: pageId } = parse(pageParams, request.params);
    const { authz } = await requireMember(serverId, user.id);
    const input = parse(updateWikiPageSchema, request.body);
    const existing = await loadPage(serverId, pageId);
    const settings = input.slug !== undefined || input.parentId !== undefined || input.communityEditable !== undefined;
    if (settings ? !managesWiki(authz, user.id) : !canEditPage(authz, user.id, existing)) {
      throw new ApiError(403, 'FORBIDDEN', 'Bu sayfayı düzenleme iznin yok.');
    }
    const row = await prisma
      .$transaction(async (tx) => {
        await lockPage(tx, pageId);
        const current = await tx.wikiPage.findUniqueOrThrow({ where: { id: pageId } });
        const parentChanged = input.parentId !== undefined && input.parentId !== current.parentId;
        if (parentChanged && input.parentId) await assertParent(tx, serverId, input.parentId, pageId);
        const contentChanged =
          (input.title !== undefined && input.title !== current.title) || (input.body !== undefined && input.body !== current.body);
        const updated = await tx.wikiPage.update({
          where: { id: pageId },
          data: {
            title: input.title,
            body: input.body,
            slug: input.slug,
            communityEditable: input.communityEditable,
            ...(parentChanged && { parentId: input.parentId, position: await nextPosition(tx, serverId, input.parentId ?? null) }),
            ...(contentChanged && { updatedAt: new Date() }),
          },
          include: pageInclude,
        });
        if (contentChanged) await addRevision(tx, updated, user.id);
        return updated;
      })
      .catch((error: unknown) => {
        throw slugTaken(error);
      });
    const before = { name: existing.title, slug: existing.slug, parentId: existing.parentId, communityEditable: existing.communityEditable };
    const after = { name: row.title, slug: row.slug, parentId: row.parentId, communityEditable: row.communityEditable };
    // Body edits are kept as revisions; the audit log records what changes the page itself.
    if (JSON.stringify(before) !== JSON.stringify(after)) await audit(serverId, user.id, 'WIKI_PAGE_UPDATE', pageId, { before, after });
    emitChange(row);
    return { page: await toPage(row, authz, user.id) };
  });

  app.post('/api/servers/:serverId/wiki/:page/append', writeLimit, async (request): Promise<WikiPageResponse> => {
    const user = await requireUser(request);
    const { serverId, page: pageId } = parse(pageParams, request.params);
    const { authz } = await requireMember(serverId, user.id);
    const { text } = parse(appendWikiPageSchema, request.body);
    if (!canEditPage(authz, user.id, await loadPage(serverId, pageId))) throw new ApiError(403, 'FORBIDDEN', 'Bu sayfayı düzenleme iznin yok.');
    const row = await prisma.$transaction(async (tx) => {
      await lockPage(tx, pageId);
      const current = await tx.wikiPage.findUniqueOrThrow({ where: { id: pageId } });
      const body = current.body.trimEnd() ? `${current.body.trimEnd()}\n\n${text}` : text;
      if (body.length > WIKI_BODY_MAX) throw tooLong();
      const updated = await tx.wikiPage.update({ where: { id: pageId }, data: { body, updatedAt: new Date() }, include: pageInclude });
      await addRevision(tx, updated, user.id);
      return updated;
    });
    emitChange(row);
    return { page: await toPage(row, authz, user.id) };
  });

  app.put('/api/servers/:serverId/wiki/order', writeLimit, async (request, reply) => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const { authz } = await requireMember(serverId, user.id);
    if (!managesWiki(authz, user.id)) throw forbidden();
    const { pageIds } = parse(reorderWikiPagesSchema, request.body);
    const pages = await prisma.wikiPage.findMany({ where: { serverId, id: { in: pageIds } }, select: { id: true, parentId: true, slug: true } });
    if (pages.length !== new Set(pageIds).size || pages.length !== pageIds.length) throw notFound();
    if (new Set(pages.map((p) => p.parentId)).size !== 1) {
      throw new ApiError(400, 'VALIDATION', 'Sayfaların hepsi aynı üst sayfanın altında olmalı.');
    }
    await prisma.$transaction(pageIds.map((pageId, position) => prisma.wikiPage.update({ where: { id: pageId }, data: { position } })));
    emitChange({ id: pageIds[0]!, serverId, slug: pages.find((p) => p.id === pageIds[0])!.slug });
    return reply.status(204).send();
  });

  app.delete('/api/servers/:serverId/wiki/:page', writeLimit, async (request, reply) => {
    const user = await requireUser(request);
    const { serverId, page: pageId } = parse(pageParams, request.params);
    const { authz } = await requireMember(serverId, user.id);
    if (!managesWiki(authz, user.id)) throw forbidden();
    const existing = await loadPage(serverId, pageId);
    await prisma.wikiPage.delete({ where: { id: pageId } });
    await audit(serverId, user.id, 'WIKI_PAGE_DELETE', pageId, { name: existing.title });
    emitChange(existing, true);
    return reply.status(204).send();
  });

  app.get('/api/servers/:serverId/wiki/:page/revisions', async (request): Promise<WikiRevisionsResponse> => {
    const user = await requireUser(request);
    const { serverId, page: pageId } = parse(pageParams, request.params);
    await requireMember(serverId, user.id);
    await loadPage(serverId, pageId);
    const rows = await prisma.wikiRevision.findMany({
      where: { pageId },
      include: revisionInclude,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: WIKI_REVISIONS_KEPT,
    });
    return {
      revisions: rows.map((row) => ({
        id: row.id,
        title: row.title,
        author: row.author && toPublicUser(row.author),
        createdAt: row.createdAt.toISOString(),
        size: row.body.length,
      })),
    };
  });

  async function loadRevision(pageId: string, revisionId: string) {
    const row = await prisma.wikiRevision.findFirst({ where: { id: revisionId, pageId }, include: revisionInclude });
    if (!row) throw new ApiError(404, 'NOT_FOUND', 'Sürüm bulunamadı.');
    return row;
  }

  app.get('/api/servers/:serverId/wiki/:page/revisions/:revisionId', async (request): Promise<WikiRevisionResponse> => {
    const user = await requireUser(request);
    const { serverId, page: pageId, revisionId } = parse(revisionParams, request.params);
    await requireMember(serverId, user.id);
    await loadPage(serverId, pageId);
    const row = await loadRevision(pageId, revisionId);
    return {
      revision: {
        id: row.id,
        title: row.title,
        author: row.author && toPublicUser(row.author),
        createdAt: row.createdAt.toISOString(),
        size: row.body.length,
        body: row.body,
      },
    };
  });

  app.post('/api/servers/:serverId/wiki/:page/revisions/:revisionId/restore', writeLimit, async (request): Promise<WikiPageResponse> => {
    const user = await requireUser(request);
    const { serverId, page: pageId, revisionId } = parse(revisionParams, request.params);
    const { authz } = await requireMember(serverId, user.id);
    if (!canEditPage(authz, user.id, await loadPage(serverId, pageId))) throw new ApiError(403, 'FORBIDDEN', 'Bu sayfayı düzenleme iznin yok.');
    const revision = await loadRevision(pageId, revisionId);
    const row = await prisma.$transaction(async (tx) => {
      await lockPage(tx, pageId);
      const updated = await tx.wikiPage.update({
        where: { id: pageId },
        data: { title: revision.title, body: revision.body, updatedAt: new Date() },
        include: pageInclude,
      });
      await addRevision(tx, updated, user.id);
      return updated;
    });
    await audit(serverId, user.id, 'WIKI_PAGE_RESTORE', pageId, { name: row.title, revisionId });
    emitChange(row);
    return { page: await toPage(row, authz, user.id) };
  });
}
