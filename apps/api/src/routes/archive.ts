import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { canArchiveChannelType, isForumType, SERVER_EXPORT_INTERVAL_HOURS, type ServerExportResponse } from '@sisoda/shared';
import { archiveDocument, archiveDocumentEnd, ARCHIVE_PAGE_SIZE, archivePage, ArchiveMessageWriter, ArchiveNames } from '../archive.ts';
import { audit } from '../audit.ts';
import { ipKey, perUserLimit, requireUser } from '../auth.ts';
import { prisma } from '../db.ts';
import { isLeader } from '../env.ts';
import { ApiError, parse, rateLimited, violatedUniqueIndex } from '../errors.ts';
import { deleteFiles, fileUrl, readFile } from '../files.ts';
import { escapeHtml } from '../mail.ts';
import { getAuthz, hiddenFromEveryone, requireMember, type ServerAuthz } from '../permissions.ts';
import { io } from '../realtime.ts';
import { drainServerExports, toServerExport } from '../serverExport.ts';

const id = z.uuid({ error: 'Geçersiz kimlik.' });
const serverParams = z.object({ serverId: id });
const exportParams = z.object({ serverId: id, exportId: id });
const archiveParams = z.object({ serverId: id, channelId: id });
const pageQuery = z.object({ after: id.optional() });

const INTERVAL_MS = SERVER_EXPORT_INTERVAL_HOURS * 60 * 60 * 1000;
const FAILED_KEPT_MS = 7 * 24 * 60 * 60 * 1000;

const exportNotFound = () => new ApiError(404, 'NOT_FOUND', 'Dışa aktarım bulunamadı.');

// The export holds every channel the owner sees, so only the owner may make or fetch one:
// MANAGE_SERVER or ADMINISTRATOR can be handed out, ownership is a deliberate transfer.
async function requireOwner(serverId: string, userId: string) {
  const { authz } = await requireMember(serverId, userId);
  if (authz.ownerId !== userId) throw new ApiError(403, 'FORBIDDEN', 'Dışa aktarımı yalnızca sunucu sahibi yapabilir.');
}

// Failed exports don't count against the daily allowance.
async function exportState(serverId: string): Promise<ServerExportResponse> {
  const [latest, counted] = await Promise.all([
    prisma.serverExport.findFirst({ where: { serverId }, orderBy: { createdAt: 'desc' } }),
    prisma.serverExport.findFirst({ where: { serverId, status: { not: 'FAILED' } }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
  ]);
  const next = counted && new Date(counted.createdAt.getTime() + INTERVAL_MS);
  return { export: latest && toServerExport(latest), nextAllowedAt: next && next > new Date() ? next.toISOString() : null };
}

const ARCHIVE_CSP = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function sendPage(reply: FastifyReply, status: number, html: string) {
  return reply
    .status(status)
    .header('content-type', 'text/html; charset=utf-8')
    .header('content-security-policy', ARCHIVE_CSP)
    .header('x-robots-tag', 'noindex, nofollow')
    // Turning the archive off must take effect at once.
    .header('cache-control', 'no-store')
    .send(html);
}

const notPublic = (reply: FastifyReply) =>
  sendPage(
    reply,
    404,
    archiveDocument({ title: 'Arşiv bulunamadı', heading: 'Arşiv bulunamadı', noindex: true }) +
      '<p class="empty">Bu arşiv yok ya da herkese açık değil.</p>\n' +
      archiveDocumentEnd(),
  );

// Readable without an account: archived, not age-restricted, and visible to @everyone.
const publicChannel = (authz: ServerAuthz, channel: { id: string; type: string; archivedAt: Date | null; nsfw: boolean }) =>
  canArchiveChannelType(channel.type) && channel.archivedAt !== null && !channel.nsfw && !hiddenFromEveryone(authz, channel.id);

async function loadPublicServer(serverId: string) {
  const server = await prisma.server.findUnique({ where: { id: serverId }, select: { id: true, name: true, publicArchive: true } });
  const authz = server?.publicArchive ? await getAuthz(serverId) : null;
  return server && authz ? { server, authz } : null;
}

export async function archiveRoutes(app: FastifyInstance) {
  async function deleteExpiredExports() {
    const now = new Date();
    const rows = await prisma.serverExport.findMany({
      where: { OR: [{ expiresAt: { lt: now } }, { status: 'FAILED', createdAt: { lt: new Date(now.getTime() - FAILED_KEPT_MS) } }] },
      select: { id: true, key: true },
    });
    if (rows.length === 0) return;
    await prisma.serverExport.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } });
    await deleteFiles(rows.flatMap((r) => (r.key ? [r.key] : [])), app.log);
    app.log.info({ count: rows.length }, 'expired server exports deleted');
  }
  const runCleanup = () => deleteExpiredExports().catch((err: unknown) => app.log.error({ err }, 'server export cleanup failed'));
  if (isLeader) {
    app.addHook('onReady', async () => {
      // A restart cut short whatever was running; it starts over.
      await prisma.serverExport.updateMany({ where: { status: 'RUNNING' }, data: { status: 'PENDING' } });
      drainServerExports(app.log);
      void runCleanup();
    });
    io.on('exports:drain', () => drainServerExports(app.log));
    const cleanup = setInterval(runCleanup, 60 * 60 * 1000);
    app.addHook('onClose', async () => clearInterval(cleanup));
  }

  app.get('/api/servers/:serverId/exports', async (request): Promise<ServerExportResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireOwner(serverId, user.id);
    return exportState(serverId);
  });

  app.post('/api/servers/:serverId/exports', { config: perUserLimit(5, '1 hour') }, async (request, reply): Promise<ServerExportResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireOwner(serverId, user.id);
    const state = await exportState(serverId);
    if (state.export?.status === 'PENDING' || state.export?.status === 'RUNNING') {
      throw new ApiError(409, 'CONFLICT', 'Bu sunucunun dışa aktarımı zaten hazırlanıyor.');
    }
    if (state.nextAllowedAt) {
      throw rateLimited(Math.ceil((new Date(state.nextAllowedAt).getTime() - Date.now()) / 1000), 'Bir sunucu için günde bir dışa aktarım yapılabilir.');
    }
    const row = await prisma.serverExport.create({ data: { serverId, requestedById: user.id } }).catch((error: unknown) => {
      if (violatedUniqueIndex(error)) throw new ApiError(409, 'CONFLICT', 'Bu sunucunun dışa aktarımı zaten hazırlanıyor.');
      throw error;
    });
    await audit(serverId, user.id, 'SERVER_EXPORT', row.id);
    drainServerExports(app.log);
    reply.status(202);
    return exportState(serverId);
  });

  app.get('/api/servers/:serverId/exports/:exportId/download', { config: perUserLimit(20, '1 hour') }, async (request, reply) => {
    const user = await requireUser(request);
    const { serverId, exportId } = parse(exportParams, request.params);
    await requireOwner(serverId, user.id);
    const row = await prisma.serverExport.findFirst({
      where: { id: exportId, serverId, requestedById: user.id, status: 'READY', expiresAt: { gt: new Date() } },
    });
    if (!row?.key) throw exportNotFound();
    const { body, size } = await readFile(row.key);
    const day = (row.finishedAt ?? row.createdAt).toISOString().slice(0, 10);
    reply
      .header('content-type', 'application/zip')
      .header('content-disposition', `attachment; filename="sisoda-sunucu-${day}.zip"`)
      .header('cache-control', 'private, no-store');
    if (size !== null) reply.header('content-length', String(size));
    return reply.send(body);
  });

  const publicLimit = { rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: ipKey } };

  app.get('/archive/:serverId', { config: publicLimit }, async (request, reply) => {
    const params = serverParams.safeParse(request.params);
    const loaded = params.success ? await loadPublicServer(params.data.serverId) : null;
    if (!loaded) return notPublic(reply);
    const { server, authz } = loaded;
    const channels = (
      await prisma.channel.findMany({
        where: { serverId: server.id, archivedAt: { not: null }, type: { not: 'THREAD' } },
        select: { id: true, name: true, type: true, topic: true, archivedAt: true, nsfw: true },
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
      })
    ).filter((c) => publicChannel(authz, c));
    const items = channels.map(
      (c) => `<li><a href="/archive/${server.id}/${c.id}">${escapeHtml(c.name)}</a>${c.topic ? `<br><small>${escapeHtml(c.topic)}</small>` : ''}</li>`,
    );
    return sendPage(
      reply,
      200,
      archiveDocument({ title: `${server.name} arşivi`, heading: server.name, subtitle: 'Arşivlenmiş kanallar', noindex: true }) +
        (items.length ? `<ul class="list">\n${items.join('\n')}\n</ul>\n` : '<p class="empty">Herkese açık arşivlenmiş kanal yok.</p>\n') +
        archiveDocumentEnd(),
    );
  });

  app.get('/archive/:serverId/:channelId', { config: publicLimit }, async (request, reply) => {
    const params = archiveParams.safeParse(request.params);
    const query = pageQuery.safeParse(request.query);
    const loaded = params.success && query.success ? await loadPublicServer(params.data.serverId) : null;
    if (!loaded || !params.success || !query.success) return notPublic(reply);
    const { server, authz } = loaded;
    const { after } = query.data;
    const channel = await prisma.channel.findFirst({
      where: { id: params.data.channelId, serverId: server.id },
      select: {
        id: true,
        name: true,
        type: true,
        topic: true,
        archivedAt: true,
        nsfw: true,
        parent: { select: { id: true, name: true, type: true, archivedAt: true, nsfw: true } },
      },
    });
    // A thread is as public as the channel it lives in.
    const home = channel?.type === 'THREAD' ? channel.parent : channel;
    if (!channel || !home || !publicChannel(authz, home)) return notPublic(reply);

    const back =
      channel.type === 'THREAD'
        ? `<a href="/archive/${server.id}/${home.id}">← ${escapeHtml(home.name)}</a>`
        : `<a href="/archive/${server.id}">← ${escapeHtml(server.name)} arşivi</a>`;
    const head = archiveDocument({
      title: `${channel.name} · ${server.name}`,
      heading: channel.name,
      subtitle: channel.type === 'THREAD' ? `${home.name} içinde bir konu · ${server.name}` : (channel.topic ?? server.name),
      notice: 'Bu kanal arşivlendi. Mesajlar salt okunur olarak gösteriliyor.',
      noindex: true,
    });
    const nav = (next: string | null) =>
      `<p class="nav">${back}${after ? `<a href="?">Başa dön</a>` : ''}${next ? `<a href="?after=${next}">Sonraki sayfa →</a>` : ''}</p>\n`;

    if (isForumType(channel.type)) {
      const posts = await prisma.channel.findMany({
        where: { parentId: channel.id, type: 'THREAD', ...(after && { id: { gt: after } }) },
        select: { id: true, name: true, createdAt: true, _count: { select: { messages: true } } },
        orderBy: { id: 'asc' },
        take: ARCHIVE_PAGE_SIZE + 1,
      });
      const shown = posts.slice(0, ARCHIVE_PAGE_SIZE);
      const next = posts.length > ARCHIVE_PAGE_SIZE ? (shown.at(-1)?.id ?? null) : null;
      const items = shown.map(
        (p) => `<li><a href="/archive/${server.id}/${p.id}">${escapeHtml(p.name)}</a><br><small>${p._count.messages} mesaj</small></li>`,
      );
      return sendPage(
        reply,
        200,
        head + nav(null) + (items.length ? `<ul class="list">\n${items.join('\n')}\n</ul>\n` : '<p class="empty">Gönderi yok.</p>\n') + nav(next) + archiveDocumentEnd(),
      );
    }

    const rows = await archivePage(channel.id, after, ARCHIVE_PAGE_SIZE + 1);
    const shown = rows.slice(0, ARCHIVE_PAGE_SIZE);
    const next = rows.length > ARCHIVE_PAGE_SIZE ? (shown.at(-1)?.id ?? null) : null;
    const names = new ArchiveNames(server.id);
    await names.load(shown);
    const writer = new ArchiveMessageWriter({
      names,
      avatarUrl: fileUrl,
      attachmentHref: (a) => fileUrl(a.key),
      threadHref: (thread) => `/archive/${server.id}/${thread.id}`,
    });
    const body = shown.length ? shown.map((row) => writer.render(row)).join('') : '<p class="empty">Mesaj yok.</p>\n';
    return sendPage(reply, 200, head + nav(null) + body + nav(next) + archiveDocumentEnd());
  });
}
