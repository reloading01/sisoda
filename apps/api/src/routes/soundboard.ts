import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  Permission,
  playSoundSchema,
  SOUND_COOLDOWN_SECONDS,
  SOUND_MAX_BYTES,
  SOUND_MAX_SECONDS,
  soundFieldsSchema,
  SOUNDS_PER_SERVER,
  type SoundboardSound,
} from '@sisoda/shared';
import { audit } from '../audit.ts';
import { perUserLimit, requireUser } from '../auth.ts';
import { assertCanWrite, loadChannelAccess } from '../channels.ts';
import { prisma, redis } from '../db.ts';
import { env } from '../env.ts';
import { ApiError, parse, rateLimited, violatedUniqueIndex } from '../errors.ts';
import { deleteFiles, fileUrl, putFile } from '../files.ts';
import type { SoundboardSound as SoundRow } from '../generated/prisma/client.ts';
import { requestLanguage, type Language } from '../i18n.ts';
import { requireMember } from '../permissions.ts';
import { io, serverRoom, userRoom } from '../realtime.ts';
import { readUpload, soundboardAudio } from '../uploads.ts';
import { channelVoiceState } from '../voice.ts';
import { requireExpressionManager } from './stickers.ts';

const id = z.uuid({ error: 'Geçersiz kimlik.' });
const serverParams = z.object({ serverId: id });
const soundParams = z.object({ serverId: id, soundId: id });
const channelParams = z.object({ channelId: id });

const toSound = (row: SoundRow): SoundboardSound => ({
  id: row.id,
  serverId: row.serverId,
  name: row.name,
  emoji: row.emoji,
  volume: row.volume,
  url: fileUrl(row.key),
  durationMs: row.durationMs,
});

// Files live in apps/web/public/soundboard; the ids are fixed so clients can play them by id.
const defaultSounds = (
  [
    ['b30dfa96-e20a-4478-8bb7-a1553902eed5', 'korna', 'Korna', 'Air horn', '📯', 1611],
    ['60488b78-1642-480d-b695-d6c5932b4212', 'ba-dum-tss', 'Ba dum tss', 'Ba dum tss', '🥁', 4600],
    ['154b6e8c-897c-4737-9ea0-3e9156ee520a', 'alkis', 'Alkış', 'Applause', '👏', 4600],
    ['8c4e3f01-900d-4b0f-b049-6aad283d5aed', 'huzunlu-trombon', 'Hüzünlü trombon', 'Sad trombone', '🎺', 4327],
    ['144c4fa2-d412-4a51-973a-5bb28602d5f8', 'yanlis', 'Yanlış', 'Wrong', '❌', 1919],
    ['c8088f93-d69b-4c30-aa61-be198d708749', 'dogru', 'Doğru', 'Correct', '✅', 308],
    ['4634db8d-894e-4d65-8f97-dab6033df49e', 'duduk', 'Düdük', 'Whistle', '🏁', 3228],
    ['6493b988-5b7a-48db-845f-da5b46bc4abf', 'kahkaha', 'Kahkaha', 'Laugh', '😂', 1796],
    ['a273b397-79d4-4df8-bbf1-75a2e1ceb868', 'boing', 'Boing', 'Boing', '🤸', 737],
    ['7ec87ccb-356e-4912-a5f1-7cae707f48da', 'plak-cizirtisi', 'Plak cızırtısı', 'Record scratch', '💿', 1458],
    ['cf914635-8572-4606-b8ac-8805cba3914f', 'patlama', 'Patlama', 'Explosion', '💥', 4600],
    ['fb79b69c-0385-447a-b04c-222e70abe1df', 'davul', 'Davul', 'Drum roll', '🥁', 4533],
    ['cefdb593-a577-43df-8ef0-682bb5e365f9', 'vay-be', 'Vay be', 'Whoa', '😮', 4104],
  ] as const
).map(([id, file, tr, en, emoji, durationMs]) => ({ id, file, name: { tr, en }, emoji, durationMs }));

const toDefaultSound = (sound: (typeof defaultSounds)[number], language: Language): SoundboardSound => ({
  id: sound.id,
  serverId: null,
  name: sound.name[language],
  emoji: sound.emoji,
  volume: 1,
  url: `${env.PUBLIC_URL}/soundboard/${sound.file}.mp3`,
  durationMs: sound.durationMs,
});

const listSounds = async (serverId: string) =>
  (await prisma.soundboardSound.findMany({ where: { serverId }, orderBy: { name: 'asc' } })).map(toSound);

const nameTaken = (error: unknown) =>
  violatedUniqueIndex(error) === 'soundboard_sounds_server_id_name_key'
    ? new ApiError(409, 'CONFLICT', 'Bu adda bir ses zaten var.', { name: 'Bu adda bir ses zaten var.' })
    : error;

export async function soundboardRoutes(app: FastifyInstance) {
  const emitSounds = async (serverId: string) =>
    io.to(serverRoom(serverId)).emit('soundboard:updated', { serverId, sounds: await listSounds(serverId) });

  app.get('/api/soundboard/defaults', async (request): Promise<{ sounds: SoundboardSound[] }> => {
    await requireUser(request);
    const language = requestLanguage(request);
    return { sounds: defaultSounds.map((sound) => toDefaultSound(sound, language)) };
  });

  app.get('/api/servers/:serverId/soundboard', async (request): Promise<{ sounds: SoundboardSound[] }> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireMember(serverId, user.id);
    return { sounds: await listSounds(serverId) };
  });

  // Multipart: the clip in `sound`; name, emoji (may be empty) and volume as fields.
  app.post(
    '/api/servers/:serverId/soundboard',
    { config: perUserLimit(30, '1 hour') },
    async (request, reply): Promise<{ sound: SoundboardSound }> => {
      const user = await requireUser(request);
      const { serverId } = parse(serverParams, request.params);
      await requireExpressionManager(serverId, user.id);
      const upload = await readUpload(request, 'sound', SOUND_MAX_BYTES);
      const fields = parse(soundFieldsSchema, {
        name: upload.fields.name,
        emoji: upload.fields.emoji || null,
        volume: upload.fields.volume ?? 1,
      });
      const audio = soundboardAudio(upload.buffer);
      if (!audio) throw new ApiError(415, 'UNSUPPORTED_MEDIA', 'Ses MP3, OGG, WAV veya M4A olmalı.');
      if (audio.durationMs > SOUND_MAX_SECONDS * 1000) {
        throw new ApiError(400, 'VALIDATION', `Ses en fazla ${SOUND_MAX_SECONDS} saniye olabilir.`, {
          sound: `Ses en fazla ${SOUND_MAX_SECONDS} saniye olabilir.`,
        });
      }
      const key = `sounds/${randomUUID()}`;
      await putFile(key, upload.buffer, audio.contentType);
      let row;
      try {
        row = await prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT 1 FROM servers WHERE id = ${serverId}::uuid FOR UPDATE`;
          if ((await tx.soundboardSound.count({ where: { serverId } })) >= SOUNDS_PER_SERVER) {
            throw new ApiError(409, 'CONFLICT', `Bir sunucuda en fazla ${SOUNDS_PER_SERVER} ses olabilir.`);
          }
          return tx.soundboardSound.create({ data: { serverId, ...fields, key, durationMs: audio.durationMs, createdById: user.id } });
        });
      } catch (error) {
        await deleteFiles([key], request.log);
        throw nameTaken(error);
      }
      await audit(serverId, user.id, 'SOUND_CREATE', row.id, { name: row.name });
      await emitSounds(serverId);
      reply.status(201);
      return { sound: toSound(row) };
    },
  );

  app.patch('/api/servers/:serverId/soundboard/:soundId', async (request): Promise<{ sound: SoundboardSound }> => {
    const user = await requireUser(request);
    const { serverId, soundId } = parse(soundParams, request.params);
    await requireExpressionManager(serverId, user.id);
    const fields = parse(soundFieldsSchema, request.body);
    const existing = await prisma.soundboardSound.findFirst({ where: { id: soundId, serverId } });
    if (!existing) throw new ApiError(404, 'NOT_FOUND', 'Ses bulunamadı.');
    const row = await prisma.soundboardSound.update({ where: { id: soundId }, data: fields }).catch((error: unknown) => {
      throw nameTaken(error);
    });
    await audit(serverId, user.id, 'SOUND_UPDATE', row.id, { before: { name: existing.name }, after: { name: row.name } });
    await emitSounds(serverId);
    return { sound: toSound(row) };
  });

  app.delete('/api/servers/:serverId/soundboard/:soundId', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId, soundId } = parse(soundParams, request.params);
    await requireExpressionManager(serverId, user.id);
    const existing = await prisma.soundboardSound.findFirst({ where: { id: soundId, serverId }, select: { key: true, name: true } });
    if (!existing) throw new ApiError(404, 'NOT_FOUND', 'Ses bulunamadı.');
    await prisma.soundboardSound.delete({ where: { id: soundId } });
    await deleteFiles([existing.key], request.log);
    await audit(serverId, user.id, 'SOUND_DELETE', soundId, { name: existing.name });
    await emitSounds(serverId);
    return reply.status(204).send();
  });

  // Each listener's client plays the clip itself, so their deafen, per-person volume and
  // "mute soundboard" settings apply; only people connected to this channel get the event.
  app.post('/api/voice/:channelId/soundboard', async (request, reply) => {
    const user = await requireUser(request);
    const { channelId } = parse(channelParams, request.params);
    const channel = await loadChannelAccess(channelId, user.id);
    if (channel.type !== 'VOICE' || !channel.serverId) throw new ApiError(400, 'VALIDATION', 'Bu bir ses kanalı değil.');
    assertCanWrite(channel, Permission.SPEAK, 'Bu kanalda konuşma iznin yok.');
    const { soundId } = parse(playSoundSchema, request.body);
    const participants = await channelVoiceState(channelId, channel.serverId);
    const self = participants.find((p) => p.user.id === user.id);
    if (!self) throw new ApiError(409, 'CONFLICT', 'Ses kanalında değilsin.');
    if (self.serverMuted) throw new ApiError(403, 'FORBIDDEN', 'Susturulmuşken ses çalamazsın.');
    if (self.deafened || self.serverDeafened) throw new ApiError(403, 'FORBIDDEN', 'Sağırlaştırılmışken ses çalamazsın.');
    const builtIn = defaultSounds.find((sound) => sound.id === soundId);
    const row = builtIn ? null : await prisma.soundboardSound.findFirst({ where: { id: soundId, serverId: channel.serverId } });
    const sound = builtIn ? toDefaultSound(builtIn, requestLanguage(request)) : row && toSound(row);
    if (!sound) throw new ApiError(404, 'NOT_FOUND', 'Ses bulunamadı.');
    const cooldownKey = `soundboard:${user.id}`;
    if ((await redis.set(cooldownKey, '1', 'EX', SOUND_COOLDOWN_SECONDS, 'NX')) !== 'OK') {
      const remaining = Math.max(1, await redis.ttl(cooldownKey));
      throw rateLimited(remaining, `Biraz bekle; ${remaining} saniye sonra tekrar ses çalabilirsin.`);
    }
    io.to(participants.map((p) => userRoom(p.user.id))).emit('soundboard:played', {
      serverId: channel.serverId,
      channelId,
      userId: user.id,
      sound,
    });
    return reply.status(204).send();
  });
}
