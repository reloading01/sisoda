import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { EMOJI_MAX_BYTES, emojiNameSchema, EMOJIS_PER_SERVER, Permission, type ServerEmoji } from '@sisoda/shared';
import { audit } from '../audit.ts';
import { perUserLimit, requireUser } from '../auth.ts';
import { prisma } from '../db.ts';
import { ApiError, parse, violatedUniqueIndex } from '../errors.ts';
import { deleteFiles, fileUrl, putFile } from '../files.ts';
import { requireMember, requirePermission } from '../permissions.ts';
import { io, serverRoom } from '../realtime.ts';
import { readUpload, toEmojiWebp } from '../uploads.ts';

const id = z.uuid({ error: 'Geçersiz kimlik.' });
const serverParams = z.object({ serverId: id });
const emojiParams = z.object({ serverId: id, emojiId: id });
const nameBody = z.object({ name: emojiNameSchema });

export const toEmoji = (row: { id: string; name: string; key: string; animated: boolean }): ServerEmoji => ({
  id: row.id,
  name: row.name,
  url: fileUrl(row.key),
  animated: row.animated,
});

const listEmojis = async (serverId: string) =>
  (await prisma.serverEmoji.findMany({ where: { serverId }, orderBy: { name: 'asc' } })).map(toEmoji);

const nameTaken = (error: unknown) =>
  violatedUniqueIndex(error) === 'server_emojis_server_id_name_key'
    ? new ApiError(409, 'CONFLICT', 'Bu adda bir emoji zaten var.', { name: 'Bu adda bir emoji zaten var.' })
    : error;

async function requireEmojiManager(serverId: string, userId: string) {
  const { permissions } = await requireMember(serverId, userId);
  requirePermission(permissions, Permission.MANAGE_EMOJIS, 'Emoji yönetme iznin yok.');
}

export async function emojiRoutes(app: FastifyInstance) {
  const emitEmojis = async (serverId: string) =>
    io.to(serverRoom(serverId)).emit('emojis:updated', { serverId, emojis: await listEmojis(serverId) });

  // Where an emoji of another server is drawn from; the file is public, so no session is needed,
  // and a deleted emoji (or server) is a 404 that clients show as :name:.
  app.get('/api/emojis/:emojiId/image', async (request, reply) => {
    const { emojiId } = parse(z.object({ emojiId: id }), request.params);
    const row = await prisma.serverEmoji.findUnique({ where: { id: emojiId }, select: { key: true } });
    if (!row) throw new ApiError(404, 'NOT_FOUND', 'Emoji bulunamadı.');
    return reply.header('cache-control', 'public, max-age=3600').redirect(fileUrl(row.key), 302);
  });

  app.get('/api/servers/:serverId/emojis', async (request): Promise<{ emojis: ServerEmoji[] }> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireMember(serverId, user.id);
    return { emojis: await listEmojis(serverId) };
  });

  // Multipart: the image in `emoji`, the name in `name`.
  app.post(
    '/api/servers/:serverId/emojis',
    { config: perUserLimit(30, '1 hour') },
    async (request, reply): Promise<{ emoji: ServerEmoji }> => {
      const user = await requireUser(request);
      const { serverId } = parse(serverParams, request.params);
      await requireEmojiManager(serverId, user.id);
      const upload = await readUpload(request, 'emoji', EMOJI_MAX_BYTES);
      const { name } = parse(nameBody, { name: upload.fields.name });
      const image = await toEmojiWebp(upload.buffer);
      const key = `emojis/${randomUUID()}.webp`;
      await putFile(key, image.buffer, 'image/webp');
      let row;
      try {
        row = await prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT 1 FROM servers WHERE id = ${serverId}::uuid FOR UPDATE`;
          if ((await tx.serverEmoji.count({ where: { serverId } })) >= EMOJIS_PER_SERVER) {
            throw new ApiError(409, 'CONFLICT', `Bir sunucuda en fazla ${EMOJIS_PER_SERVER} emoji olabilir.`);
          }
          return tx.serverEmoji.create({ data: { serverId, name, key, animated: image.animated, createdById: user.id } });
        });
      } catch (error) {
        await deleteFiles([key], request.log);
        throw nameTaken(error);
      }
      await audit(serverId, user.id, 'EMOJI_CREATE', row.id, { name: row.name });
      await emitEmojis(serverId);
      reply.status(201);
      return { emoji: toEmoji(row) };
    },
  );

  app.patch('/api/servers/:serverId/emojis/:emojiId', async (request): Promise<{ emoji: ServerEmoji }> => {
    const user = await requireUser(request);
    const { serverId, emojiId } = parse(emojiParams, request.params);
    await requireEmojiManager(serverId, user.id);
    const { name } = parse(nameBody, request.body);
    const existing = await prisma.serverEmoji.findFirst({ where: { id: emojiId, serverId }, select: { name: true } });
    if (!existing) throw new ApiError(404, 'NOT_FOUND', 'Emoji bulunamadı.');
    const row = await prisma.serverEmoji.update({ where: { id: emojiId }, data: { name } }).catch((error: unknown) => {
      throw nameTaken(error);
    });
    await audit(serverId, user.id, 'EMOJI_UPDATE', emojiId, { before: { name: existing.name }, after: { name: row.name } });
    await emitEmojis(serverId);
    return { emoji: toEmoji(row) };
  });

  app.delete('/api/servers/:serverId/emojis/:emojiId', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId, emojiId } = parse(emojiParams, request.params);
    await requireEmojiManager(serverId, user.id);
    const existing = await prisma.serverEmoji.findFirst({ where: { id: emojiId, serverId }, select: { key: true, name: true } });
    if (!existing) throw new ApiError(404, 'NOT_FOUND', 'Emoji bulunamadı.');
    await prisma.serverEmoji.delete({ where: { id: emojiId } });
    await deleteFiles([existing.key], request.log);
    await audit(serverId, user.id, 'EMOJI_DELETE', emojiId, { name: existing.name });
    await emitEmojis(serverId);
    return reply.status(204).send();
  });
}
