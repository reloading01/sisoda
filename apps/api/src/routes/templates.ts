import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyMultipartBaseOptions } from '@fastify/multipart';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  DISCORD_IMPORT_MAX_BYTES,
  discordTemplateCodeSchema,
  type DiscordImportResponse,
  type DiscordImportsResponse,
  Permission,
  templateDetailsSchema,
  type DiscordTemplatePreviewResponse,
  updateTemplateSchema,
  type ServerTemplateInfo,
  type ServerTemplateResponse,
  type TemplatePreviewResponse,
  type TemplateSnapshot,
} from '@sisoda/shared';
import { ipKey, perUserLimit, requireUser } from '../auth.ts';
import { audit } from '../audit.ts';
import { generateCode } from '../codes.ts';
import { prisma } from '../db.ts';
import { isLeader } from '../env.ts';
import { ApiError, parse, violatedUniqueIndex } from '../errors.ts';
import { deleteFiles, putLocalFile } from '../files.ts';
import type { Prisma, ServerTemplate } from '../generated/prisma/client.ts';
import { can, permissionsIn, requireMember, requirePermission } from '../permissions.ts';
import { io } from '../realtime.ts';
import {
  drainDiscordImports,
  fetchDiscordAvatar,
  fetchDiscordTemplate,
  isDiscordAvatarPath,
  looksLikeExport,
  snapshotFromDiscord,
  toDiscordImport,
} from '../discordImport.ts';
import { takeSnapshot, toOutline } from '../templates.ts';

const serverParams = z.object({ serverId: z.uuid({ error: 'Geçersiz kimlik.' }) });
const importFields = z.object({ channelId: z.uuid({ error: 'Bir kanal seç.' }) });
const codeParams = z.object({ code: z.string().trim().toLowerCase().min(1).max(64) });

const notFound = () => new ApiError(404, 'NOT_FOUND', 'Şablon bulunamadı.');

const toInfo = (row: ServerTemplate): ServerTemplateInfo => ({
  code: row.code,
  name: row.name,
  description: row.description,
  usageCount: row.usageCount,
  createdAt: row.createdAt.toISOString(),
  syncedAt: row.syncedAt.toISOString(),
});

const snapshotJson = (snapshot: TemplateSnapshot) => snapshot as unknown as Prisma.InputJsonObject;

async function requireManager(serverId: string, userId: string) {
  const member = await requireMember(serverId, userId);
  requirePermission(member.permissions, Permission.MANAGE_SERVER, 'Sunucuyu yönetme iznin yok.');
  return member;
}

const importBusy = () => new ApiError(409, 'CONFLICT', 'Bu kanala zaten bir içe aktarım yapılıyor. Bitince tekrar dene.');
const notAnExport = () =>
  new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { file: "Bu dosya DiscordChatExporter'ın JSON dışa aktarımı değil." });

export async function templateRoutes(app: FastifyInstance) {
  if (isLeader) {
    app.addHook('onReady', async () => {
      // A restart cut short whatever was running; it starts over and skips what already came in.
      await prisma.discordImport.updateMany({ where: { status: 'RUNNING' }, data: { status: 'PENDING' } });
      drainDiscordImports(app.log);
    });
    io.on('imports:drain', () => drainDiscordImports(app.log));
  }

  app.get('/api/servers/:serverId/template', async (request): Promise<ServerTemplateResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireManager(serverId, user.id);
    const row = await prisma.serverTemplate.findUnique({ where: { serverId } });
    return { template: row && toInfo(row) };
  });

  app.post('/api/servers/:serverId/template', { config: perUserLimit(10, '1 hour') }, async (request, reply): Promise<ServerTemplateResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireManager(serverId, user.id);
    const input = parse(templateDetailsSchema, request.body);
    if (await prisma.serverTemplate.findUnique({ where: { serverId }, select: { id: true } })) {
      throw new ApiError(409, 'CONFLICT', 'Bu sunucunun zaten bir şablonu var.');
    }
    // 16 characters of a 31-letter alphabet: not guessable, and the lookup is rate limited too.
    const row = await prisma.serverTemplate.create({
      data: { serverId, code: generateCode(16), name: input.name, description: input.description, snapshot: snapshotJson(await takeSnapshot(serverId)) },
    });
    await audit(serverId, user.id, 'TEMPLATE_CREATE', null, { name: row.name });
    reply.status(201);
    return { template: toInfo(row) };
  });

  app.patch('/api/servers/:serverId/template', async (request): Promise<ServerTemplateResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireManager(serverId, user.id);
    const input = parse(updateTemplateSchema, request.body);
    const { count } = await prisma.serverTemplate.updateMany({ where: { serverId }, data: input });
    if (count === 0) throw notFound();
    return { template: toInfo(await prisma.serverTemplate.findUniqueOrThrow({ where: { serverId } })) };
  });

  app.post('/api/servers/:serverId/template/sync', { config: perUserLimit(30, '1 hour') }, async (request): Promise<ServerTemplateResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireManager(serverId, user.id);
    const existing = await prisma.serverTemplate.findUnique({ where: { serverId }, select: { id: true } });
    if (!existing) throw notFound();
    const row = await prisma.serverTemplate.update({
      where: { id: existing.id },
      data: { snapshot: snapshotJson(await takeSnapshot(serverId)), syncedAt: new Date() },
    });
    await audit(serverId, user.id, 'TEMPLATE_SYNC', null, { name: row.name });
    return { template: toInfo(row) };
  });

  app.delete('/api/servers/:serverId/template', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireManager(serverId, user.id);
    const { count } = await prisma.serverTemplate.deleteMany({ where: { serverId } });
    if (count === 0) throw notFound();
    await audit(serverId, user.id, 'TEMPLATE_DELETE', null);
    return reply.status(204).send();
  });

  app.get(
    '/api/discord-templates/:code',
    { config: perUserLimit(30, '1 hour') },
    async (request): Promise<DiscordTemplatePreviewResponse> => {
      await requireUser(request);
      const { code } = parse(z.object({ code: discordTemplateCodeSchema }), request.params);
      const template = await fetchDiscordTemplate(code);
      return {
        template: {
          code: template.code,
          name: template.serialized_source_guild.name || template.name,
          description: template.description,
          outline: toOutline(snapshotFromDiscord(template)),
        },
      };
    },
  );

  app.get('/api/servers/:serverId/discord-imports', async (request): Promise<DiscordImportsResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireManager(serverId, user.id);
    const rows = await prisma.discordImport.findMany({ where: { serverId }, orderBy: { createdAt: 'desc' }, take: 10 });
    return { imports: rows.map(toDiscordImport) };
  });

  app.post(
    '/api/servers/:serverId/discord-imports',
    { config: perUserLimit(10, '1 hour') },
    async (request, reply): Promise<DiscordImportResponse> => {
      const user = await requireUser(request);
      const { serverId } = parse(serverParams, request.params);
      const { authz } = await requireManager(serverId, user.id);
      if (!request.isMultipart()) throw notAnExport();
      const dir = await mkdtemp(join(tmpdir(), 'sisoda-import-'));
      try {
        const path = join(dir, 'export.json');
        const fields: Record<string, string> = {};
        let fileName: string | null = null;
        // parts() accepts throwFileSizeLimit at runtime, but its type only lists busboy's options.
        const options: FastifyMultipartBaseOptions = {
          limits: { fileSize: DISCORD_IMPORT_MAX_BYTES, files: 1, fields: 5, fieldSize: 100 },
          throwFileSizeLimit: false,
        };
        for await (const part of request.parts(options)) {
          if (part.type === 'field') {
            if (typeof part.value === 'string') fields[part.fieldname] = part.value;
            continue;
          }
          if (part.fieldname !== 'file') {
            part.file.resume();
            continue;
          }
          await pipeline(part.file, createWriteStream(path));
          if (part.file.truncated) {
            throw new ApiError(413, 'PAYLOAD_TOO_LARGE', `Dosya en fazla ${DISCORD_IMPORT_MAX_BYTES / 1024 / 1024} MB olabilir.`);
          }
          fileName = part.filename.slice(0, 200) || 'export.json';
        }
        const { channelId } = parse(importFields, fields);
        if (!fileName) throw new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { file: 'Bir dosya seç.' });
        const channel = await prisma.channel.findFirst({ where: { id: channelId, serverId }, select: { type: true } });
        if (!channel || !can(permissionsIn(authz, user.id, channelId), Permission.VIEW_CHANNEL)) {
          throw new ApiError(404, 'NOT_FOUND', 'Kanal bulunamadı.');
        }
        if (channel.type !== 'TEXT' && channel.type !== 'ANNOUNCEMENT') {
          throw new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { channelId: 'Mesajlar yalnızca bir metin kanalına aktarılabilir.' });
        }
        const handle = await open(path);
        const start = await handle.read(Buffer.alloc(4096), 0, 4096, 0).finally(() => handle.close());
        if (!looksLikeExport(start.buffer.toString('utf8', 0, start.bytesRead))) throw notAnExport();
        if (await prisma.discordImport.findFirst({ where: { channelId, status: { in: ['PENDING', 'RUNNING'] } }, select: { id: true } })) {
          throw importBusy();
        }
        const fileKey = `imports/${randomUUID()}.json`;
        const fileSize = await putLocalFile(fileKey, path, 'application/json');
        const row = await prisma.discordImport
          .create({ data: { serverId, channelId, requestedById: user.id, fileKey, fileName, fileSize } })
          .catch(async (error: unknown) => {
            await deleteFiles([fileKey], request.log);
            if (violatedUniqueIndex(error)) throw importBusy();
            throw error;
          });
        await audit(serverId, user.id, 'DISCORD_IMPORT', channelId, { fileName });
        drainDiscordImports(app.log);
        reply.status(202);
        return { import: toDiscordImport(row) };
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  // Signed-in only, and only paths shaped like Discord avatars: this is not a general image proxy.
  app.get('/api/discord-avatars/*', async (request, reply) => {
    await requireUser(request);
    const path = (request.params as { '*': string })['*'];
    const avatar = isDiscordAvatarPath(path) ? await fetchDiscordAvatar(path) : null;
    if (!avatar) throw new ApiError(404, 'NOT_FOUND', 'Resim bulunamadı.');
    return reply.header('content-type', avatar.type).header('cache-control', 'private, max-age=86400').send(avatar.body);
  });

  app.get(
    '/api/templates/:code',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: ipKey } } },
    async (request): Promise<TemplatePreviewResponse> => {
      await requireUser(request);
      const { code } = parse(codeParams, request.params);
      const row = await prisma.serverTemplate.findUnique({ where: { code } });
      if (!row) throw notFound();
      return { template: { ...toInfo(row), outline: toOutline(row.snapshot as unknown as TemplateSnapshot) } };
    },
  );
}
