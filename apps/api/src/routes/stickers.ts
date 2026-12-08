import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { Permission, STICKER_MAX_BYTES, stickerFieldsSchema, STICKERS_PER_SERVER, type Message, type ServerSticker } from '@sisoda/shared';
import { audit } from '../audit.ts';
import { perUserLimit, requireUser } from '../auth.ts';
import { prisma } from '../db.ts';
import { ApiError, parse, violatedUniqueIndex } from '../errors.ts';
import { deleteFiles, fileUrl, putFile } from '../files.ts';
import type { Sticker } from '../generated/prisma/client.ts';
import { requireMember, requirePermission } from '../permissions.ts';
import { io, serverRoom } from '../realtime.ts';
import { readUpload, toStickerWebp } from '../uploads.ts';

const id = z.uuid({ error: 'Geçersiz kimlik.' });
const serverParams = z.object({ serverId: id });
const stickerParams = z.object({ serverId: id, stickerId: id });

export const toSticker = (row: Sticker): ServerSticker => ({
  id: row.id,
  serverId: row.serverId,
  name: row.name,
  emoji: row.emoji,
  description: row.description,
  url: fileUrl(row.key),
  animated: row.animated,
});

export const stickerSelect = { sticker: { select: { id: true, key: true } } } as const;

export const toMessageSticker = (row: { stickerName: string | null; sticker: { id: string; key: string } | null }): Message['sticker'] =>
  row.stickerName === null
    ? null
    : { id: row.sticker?.id ?? null, name: row.stickerName, url: row.sticker ? fileUrl(row.sticker.key) : null };

// Stickers only work inside their own server: never in DMs, never in another server's channels.
// Any sticker of a server the author is a member of, in that server, another one or a DM.
export async function resolveSticker(userId: string, stickerId: string) {
  const row = await prisma.sticker.findFirst({
    where: { id: stickerId, OR: [{ serverId: null }, { server: { members: { some: { userId } } } }] },
    select: { id: true, name: true },
  });
  if (!row) throw new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { stickerId: 'Bu çıkartma burada kullanılamaz.' });
  return row;
}

const listStickers = async (serverId: string) =>
  (await prisma.sticker.findMany({ where: { serverId }, orderBy: { name: 'asc' } })).map(toSticker);

const nameTaken = (error: unknown) =>
  violatedUniqueIndex(error) === 'stickers_server_id_name_key'
    ? new ApiError(409, 'CONFLICT', 'Bu adda bir çıkartma zaten var.', { name: 'Bu adda bir çıkartma zaten var.' })
    : error;

export async function requireExpressionManager(serverId: string, userId: string) {
  const { permissions } = await requireMember(serverId, userId);
  requirePermission(permissions, Permission.MANAGE_EMOJIS, 'Emoji, çıkartma ve sesleri yönetme iznin yok.');
}

export async function stickerRoutes(app: FastifyInstance) {
  const emitStickers = async (serverId: string) =>
    io.to(serverRoom(serverId)).emit('stickers:updated', { serverId, stickers: await listStickers(serverId) });

  app.get('/api/servers/:serverId/stickers', async (request): Promise<{ stickers: ServerSticker[] }> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireMember(serverId, user.id);
    return { stickers: await listStickers(serverId) };
  });

  // Multipart: the image in `sticker`; name, emoji and description as fields.
  app.post(
    '/api/servers/:serverId/stickers',
    { config: perUserLimit(30, '1 hour') },
    async (request, reply): Promise<{ sticker: ServerSticker }> => {
      const user = await requireUser(request);
      const { serverId } = parse(serverParams, request.params);
      await requireExpressionManager(serverId, user.id);
      const upload = await readUpload(request, 'sticker', STICKER_MAX_BYTES);
      const fields = parse(stickerFieldsSchema, {
        name: upload.fields.name,
        emoji: upload.fields.emoji,
        description: upload.fields.description ?? '',
      });
      const image = await toStickerWebp(upload.buffer);
      const key = `stickers/${randomUUID()}.webp`;
      await putFile(key, image.buffer, 'image/webp');
      let row;
      try {
        row = await prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT 1 FROM servers WHERE id = ${serverId}::uuid FOR UPDATE`;
          if ((await tx.sticker.count({ where: { serverId } })) >= STICKERS_PER_SERVER) {
            throw new ApiError(409, 'CONFLICT', `Bir sunucuda en fazla ${STICKERS_PER_SERVER} çıkartma olabilir.`);
          }
          return tx.sticker.create({ data: { serverId, ...fields, key, animated: image.animated, createdById: user.id } });
        });
      } catch (error) {
        await deleteFiles([key], request.log);
        throw nameTaken(error);
      }
      await audit(serverId, user.id, 'STICKER_CREATE', row.id, { name: row.name });
      await emitStickers(serverId);
      reply.status(201);
      return { sticker: toSticker(row) };
    },
  );

  app.patch('/api/servers/:serverId/stickers/:stickerId', async (request): Promise<{ sticker: ServerSticker }> => {
    const user = await requireUser(request);
    const { serverId, stickerId } = parse(stickerParams, request.params);
    await requireExpressionManager(serverId, user.id);
    const fields = parse(stickerFieldsSchema, request.body);
    const existing = await prisma.sticker.findFirst({ where: { id: stickerId, serverId } });
    if (!existing) throw new ApiError(404, 'NOT_FOUND', 'Çıkartma bulunamadı.');
    const row = await prisma.sticker.update({ where: { id: stickerId }, data: fields }).catch((error: unknown) => {
      throw nameTaken(error);
    });
    await audit(serverId, user.id, 'STICKER_UPDATE', row.id, { before: { name: existing.name }, after: { name: row.name } });
    await emitStickers(serverId);
    return { sticker: toSticker(row) };
  });

  // Messages that carried it keep the copied name and show that the sticker is gone.
  app.delete('/api/servers/:serverId/stickers/:stickerId', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId, stickerId } = parse(stickerParams, request.params);
    await requireExpressionManager(serverId, user.id);
    const existing = await prisma.sticker.findFirst({ where: { id: stickerId, serverId }, select: { key: true, name: true } });
    if (!existing) throw new ApiError(404, 'NOT_FOUND', 'Çıkartma bulunamadı.');
    await prisma.sticker.delete({ where: { id: stickerId } });
    await deleteFiles([existing.key], request.log);
    await audit(serverId, user.id, 'STICKER_DELETE', stickerId, { name: existing.name });
    await emitStickers(serverId);
    return reply.status(204).send();
  });
}
