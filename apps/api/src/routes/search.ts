import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { Permission, searchQuerySchema, type SearchResponse } from '@sisoda/shared';
import { perUserLimit, requireUser } from '../auth.ts';
import { isDm, loadChannelAccess } from '../channels.ts';
import { prisma } from '../db.ts';
import { ApiError, parse } from '../errors.ts';
import { Prisma } from '../generated/prisma/client.ts';
import { can, permissionsIn, requireMember } from '../permissions.ts';
import { forViewer, messageInclude, toMessages } from './messages.ts';

const PAGE_SIZE = 25;
// Counting every match of a common word is slow and nobody pages that far.
const TOTAL_CAP = 1000;

const id = z.uuid({ error: 'Geçersiz kimlik.' });

// The last plain word also matches as a prefix ("çorba" finds "çorbası"), so results show up while
// the word is still being typed. Quoted phrases, negations and "or" keep websearch semantics.
function tsQuery(q: string) {
  const last = /(?:^|\s)([\p{L}\p{N}]+)$/u.exec(q);
  const word = last?.[1];
  const insideQuote = (q.match(/"/g)?.length ?? 0) % 2 === 1;
  if (!last || !word || word.toLowerCase() === 'or' || insideQuote) return Prisma.sql`websearch_to_tsquery('turkish', ${q})`;
  const rest = q.slice(0, last.index);
  return Prisma.sql`(websearch_to_tsquery('turkish', ${rest}) && to_tsquery('turkish', ${`${word}:*`}))`;
}

// websearch_to_tsquery matches a quoted phrase by word stems ("çorba yedik" finds "çorbası yedim"),
// so each phrase must also appear word for word; case and punctuation between words don't count.
const searchedText = Prisma.sql`' ' || regexp_replace(lower(m.content || ' ' || COALESCE(m.forward ->> 'content', '')), '[^[:alnum:]]+', ' ', 'g') || ' '`;

function exactPhrases(q: string) {
  const phrases = [...q.matchAll(/"([^"]*)"/g)].map((match) => match[1]?.trim() ?? '').filter(Boolean);
  if (phrases.length === 0) return Prisma.empty;
  return Prisma.join(
    phrases.map(
      (phrase) => Prisma.sql`AND strpos(${searchedText}, ' ' || trim(regexp_replace(lower(${phrase}), '[^[:alnum:]]+', ' ', 'g')) || ' ') > 0`,
    ),
    ' ',
  );
}

async function search(channelIds: string[], query: z.output<typeof searchQuerySchema>, viewerId: string): Promise<SearchResponse> {
  if (channelIds.length === 0) return { messages: [], threads: [], total: 0, hasMore: false };
  const has = new Set(query.has);
  const filters = Prisma.sql`
    m.channel_id = ANY(${channelIds}::uuid[])
    ${query.q ? Prisma.sql`AND m.search @@ ${tsQuery(query.q)}` : Prisma.empty}
    ${exactPhrases(query.q)}
    ${query.authorId ? Prisma.sql`AND m.author_id = ${query.authorId}::uuid` : Prisma.empty}
    ${query.since ? Prisma.sql`AND m.created_at >= ${new Date(query.since)}` : Prisma.empty}
    ${query.until ? Prisma.sql`AND m.created_at < ${new Date(query.until)}` : Prisma.empty}
    ${has.has('link') ? Prisma.sql`AND (m.content ~* 'https?://' OR m.forward ->> 'content' ~* 'https?://')` : Prisma.empty}
    ${has.has('image') ? Prisma.sql`AND EXISTS (SELECT 1 FROM attachments a WHERE a.message_id = m.id AND a.content_type LIKE 'image/%')` : Prisma.empty}
    ${has.has('video') ? Prisma.sql`AND EXISTS (SELECT 1 FROM attachments a WHERE a.message_id = m.id AND a.content_type LIKE 'video/%')` : Prisma.empty}
    ${has.has('audio') ? Prisma.sql`AND EXISTS (SELECT 1 FROM attachments a WHERE a.message_id = m.id AND a.content_type LIKE 'audio/%')` : Prisma.empty}
    ${has.has('file') ? Prisma.sql`AND EXISTS (SELECT 1 FROM attachments a WHERE a.message_id = m.id)` : Prisma.empty}
    ${has.has('poll') ? Prisma.sql`AND EXISTS (SELECT 1 FROM polls p WHERE p.message_id = m.id)` : Prisma.empty}
    ${
      has.has('embed')
        ? Prisma.sql`AND (m.rich_embeds IS NOT NULL OR (NOT m.suppress_embeds AND m.content ~* 'https?://'
            AND EXISTS (SELECT 1 FROM link_previews lp WHERE NOT lp.failed AND strpos(m.content, lp.url) > 0)))`
        : Prisma.empty
    }
    ${query.mentionsId ? Prisma.sql`AND EXISTS (SELECT 1 FROM message_mentions mm WHERE mm.message_id = m.id AND mm.user_id = ${query.mentionsId}::uuid)` : Prisma.empty}
    ${query.pinned ? Prisma.sql`AND m.pinned_at IS NOT NULL` : Prisma.empty}`;
  const [page, [count]] = await Promise.all([
    prisma.$queryRaw<{ id: string }[]>`
      SELECT m.id FROM messages m
      WHERE ${filters} ${query.before ? Prisma.sql`AND m.id < ${query.before}::uuid` : Prisma.empty}
      ORDER BY m.id DESC LIMIT ${PAGE_SIZE + 1}`,
    prisma.$queryRaw<{ total: number }[]>`
      SELECT count(*)::int AS total FROM (SELECT 1 FROM messages m WHERE ${filters} LIMIT ${TOTAL_CAP}) matches`,
  ]);
  const ids = page.slice(0, PAGE_SIZE).map((r) => r.id);
  const rows = await prisma.message.findMany({ where: { id: { in: ids } }, include: messageInclude, orderBy: { id: 'desc' } });
  const threads = await prisma.channel.findMany({
    where: { id: { in: [...new Set(rows.map((r) => r.channelId))] }, type: 'THREAD' },
    select: { id: true, parentId: true, name: true },
  });
  return {
    messages: await toMessages(rows, viewerId),
    threads: threads.flatMap((t) => (t.parentId ? [{ id: t.id, parentId: t.parentId, name: t.name }] : [])),
    total: count?.total ?? 0,
    hasMore: page.length > PAGE_SIZE,
  };
}

export async function searchRoutes(app: FastifyInstance) {
  // Text channels and threads the viewer can see; threads follow their parent's permissions.
  app.get('/api/servers/:serverId/search', { config: perUserLimit(30, '1 minute') }, async (request): Promise<SearchResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(z.object({ serverId: id }), request.params);
    const query = parse(searchQuerySchema, request.query);
    const { authz } = await requireMember(serverId, user.id);
    const channels = await prisma.channel.findMany({
      where: { serverId, type: { in: ['TEXT', 'VOICE', 'ANNOUNCEMENT', 'STAGE', 'THREAD'] }, ...(query.channelId && { id: query.channelId }) },
      select: { id: true, nsfw: true, parent: { select: { nsfw: true } } },
    });
    // Age-restricted channels stay out of the results until the viewer confirmed their age.
    const ageOk = user.isBot || user.ageConfirmedAt !== null;
    const visible = channels
      .filter((c) => ageOk || !(c.parent?.nsfw ?? c.nsfw))
      .map((c) => c.id)
      .filter((cid) => can(permissionsIn(authz, user.id, cid), Permission.VIEW_CHANNEL));
    if (query.channelId && visible.length === 0) throw new ApiError(404, 'NOT_FOUND', 'Kanal bulunamadı.');
    const result = await search(visible, query, user.id);
    return { ...result, messages: forViewer(user, result.messages) };
  });

  app.get('/api/dms/:channelId/search', { config: perUserLimit(30, '1 minute') }, async (request): Promise<SearchResponse> => {
    const user = await requireUser(request);
    const { channelId } = parse(z.object({ channelId: id }), request.params);
    const query = parse(searchQuerySchema, request.query);
    const channel = await loadChannelAccess(channelId, user.id);
    if (!isDm(channel)) throw new ApiError(404, 'NOT_FOUND', 'Kanal bulunamadı.');
    return search([channelId], query, user.id);
  });
}
