import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  isStageModerator,
  Permission,
  stageHandSchema,
  stageInviteAnswerSchema,
  startStageSchema,
  updateStageSchema,
  type StageState,
  type StageStatesResponse,
} from '@sisoda/shared';
import { loadPublicUser, requireUser, userRateLimitKey } from '../auth.ts';
import { audit } from '../audit.ts';
import { channelRooms, loadChannelAccess } from '../channels.ts';
import { prisma, redis } from '../db.ts';
import { isLeader } from '../env.ts';
import { ApiError, parse } from '../errors.ts';
import { assertCanActOn, can, permissionsIn, requireMember } from '../permissions.ts';
import { io } from '../realtime.ts';
import {
  clearStage,
  declineInvite,
  emitStage,
  endLive,
  invite,
  isInvited,
  isSpeaker,
  otherSpeakers,
  readLive,
  readStage,
  makeSpeaker,
  removeSpeaker,
  setHand,
  setTopic,
  startLive,
} from '../stage.ts';
import { disconnectFromChannel, isParticipant, participantCount, refreshVoicePermissions } from '../voice.ts';

const id = z.uuid({ error: 'Geçersiz kimlik.' });
const channelParams = z.object({ channelId: id });
const memberParams = z.object({ channelId: id, userId: id });
const limited = { config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: userRateLimitKey } } };

const NOT_MODERATOR = 'Bu sahneyi yönetme iznin yok.';

async function loadStage(request: FastifyRequest) {
  const user = await requireUser(request);
  const { channelId } = parse(channelParams, request.params);
  const channel = await loadChannelAccess(channelId, user.id);
  if (channel.type !== 'STAGE' || !channel.serverId || !channel.authz) throw new ApiError(400, 'VALIDATION', 'Bu bir sahne kanalı değil.');
  return { user, channel, serverId: channel.serverId, authz: channel.authz, moderator: isStageModerator(channel.permissions) };
}

async function loadModeratedStage(request: FastifyRequest) {
  const stage = await loadStage(request);
  if (!stage.moderator) throw new ApiError(403, 'FORBIDDEN', NOT_MODERATOR);
  return stage;
}

async function requireConnected(channelId: string, userId: string, message: string) {
  if (!(await isParticipant(channelId, userId))) throw new ApiError(404, 'NOT_FOUND', message);
}

// The user limit of a stage counts its speakers.
async function assertSpeakerSeat(channelId: string, userId: string, userLimit: number) {
  if (userLimit > 0 && (await otherSpeakers(channelId, userId)) >= userLimit) {
    throw new ApiError(409, 'CONFLICT', 'Konuşmacı yerleri dolu.');
  }
}

async function promote(serverId: string, channelId: string, userId: string, request: FastifyRequest) {
  await makeSpeaker(channelId, userId);
  await refreshVoicePermissions(serverId, userId, request.log);
  await emitStage(serverId, channelId);
}

export async function stageRoutes(app: FastifyInstance) {
  // A stage whose room emptied while the API was down would otherwise stay live.
  if (isLeader) {
    app.addHook('onReady', async () => {
      for await (const batch of redis.scanStream({ match: 'stage:live:*', count: 500 })) {
        for (const key of batch as string[]) {
          const channelId = key.slice('stage:live:'.length);
          if ((await participantCount(channelId)) === 0) await clearStage(channelId);
        }
      }
    });
  }

  app.get('/api/servers/:serverId/stages', async (request): Promise<StageStatesResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(z.object({ serverId: id }), request.params);
    const { authz } = await requireMember(serverId, user.id);
    const channels = await prisma.channel.findMany({ where: { serverId, type: 'STAGE' }, select: { id: true } });
    const visible = channels.filter((c) => can(permissionsIn(authz, user.id, c.id), Permission.VIEW_CHANNEL));
    const stages: StageState[] = await Promise.all(visible.map((c) => readStage(c.id)));
    return { stages };
  });

  app.post('/api/stages/:channelId/start', limited, async (request, reply) => {
    const { user, channel, serverId } = await loadModeratedStage(request);
    const { topic, notify } = parse(startStageSchema, request.body);
    if (!(await startLive(channel.id, { topic, startedAt: new Date().toISOString(), startedBy: user.id }))) {
      throw new ApiError(409, 'CONFLICT', 'Bu sahne zaten canlı.');
    }
    await audit(serverId, user.id, 'STAGE_START', channel.id, { topic });
    await emitStage(serverId, channel.id);
    if (notify) {
      const startedBy = await loadPublicUser(user.id);
      const rooms = await channelRooms({ id: channel.id, serverId, recipientIds: [] });
      io.to(rooms).emit('stage:started', { serverId, channelId: channel.id, topic, startedBy });
    }
    return reply.status(204).send();
  });

  app.patch('/api/stages/:channelId', limited, async (request, reply) => {
    const { channel, serverId } = await loadModeratedStage(request);
    const { topic } = parse(updateStageSchema, request.body);
    if (!(await setTopic(channel.id, topic))) throw new ApiError(409, 'CONFLICT', 'Bu sahne canlı değil.');
    await emitStage(serverId, channel.id);
    return reply.status(204).send();
  });

  app.delete('/api/stages/:channelId', limited, async (request, reply) => {
    const { user, channel, serverId } = await loadModeratedStage(request);
    const live = await readLive(channel.id);
    if (!live) throw new ApiError(409, 'CONFLICT', 'Bu sahne canlı değil.');
    await endLive(serverId, channel.id, request.log);
    await audit(serverId, user.id, 'STAGE_END', channel.id, { topic: live.topic });
    await emitStage(serverId, channel.id);
    return reply.status(204).send();
  });

  // Listeners only; a speaker has nothing to ask for.
  app.put('/api/stages/:channelId/hand', limited, async (request, reply) => {
    const { user, channel, serverId } = await loadStage(request);
    const { raised } = parse(stageHandSchema, request.body);
    if (raised && channel.block) throw channel.block;
    await requireConnected(channel.id, user.id, 'Önce sahneye katıl.');
    if (raised && (await isSpeaker(channel.id, user.id))) throw new ApiError(409, 'CONFLICT', 'Zaten konuşmacısın.');
    await setHand(channel.id, user.id, raised);
    await emitStage(serverId, channel.id);
    return reply.status(204).send();
  });

  app.delete('/api/stages/:channelId/hands/:userId', limited, async (request, reply) => {
    const { channel, serverId } = await loadModeratedStage(request);
    const { userId } = parse(memberParams, request.params);
    await setHand(channel.id, userId, false);
    await emitStage(serverId, channel.id);
    return reply.status(204).send();
  });

  // A moderator asks a listener to speak (they still have to accept); asking themselves seats them.
  app.post('/api/stages/:channelId/speakers/:userId', limited, async (request, reply) => {
    const { user, channel, serverId } = await loadModeratedStage(request);
    const { userId } = parse(memberParams, request.params);
    await requireConnected(channel.id, userId, 'Bu kişi sahnede değil.');
    if (await isSpeaker(channel.id, userId)) throw new ApiError(409, 'CONFLICT', 'Bu kişi zaten konuşmacı.');
    if (userId === user.id) {
      await assertSpeakerSeat(channel.id, userId, channel.userLimit);
      await promote(serverId, channel.id, userId, request);
    } else {
      await invite(channel.id, userId);
      await emitStage(serverId, channel.id);
    }
    return reply.status(204).send();
  });

  app.post('/api/stages/:channelId/invitation', limited, async (request, reply) => {
    const { user, channel, serverId } = await loadStage(request);
    const { accept } = parse(stageInviteAnswerSchema, request.body);
    if (!(await isInvited(channel.id, user.id))) throw new ApiError(404, 'NOT_FOUND', 'Bekleyen bir konuşma davetin yok.');
    if (accept) {
      if (channel.block) throw channel.block;
      await assertSpeakerSeat(channel.id, user.id, channel.userLimit);
      await promote(serverId, channel.id, user.id, request);
    } else {
      await declineInvite(channel.id, user.id);
      await emitStage(serverId, channel.id);
    }
    return reply.status(204).send();
  });

  // Back to the audience: a speaker stepping down, or a moderator moving someone below them.
  app.delete('/api/stages/:channelId/speakers/:userId', limited, async (request, reply) => {
    const { user, channel, serverId, authz, moderator } = await loadStage(request);
    const { userId } = parse(memberParams, request.params);
    if (userId !== user.id) {
      if (!moderator) throw new ApiError(403, 'FORBIDDEN', NOT_MODERATOR);
      assertCanActOn(authz, user.id, userId);
    }
    if (!(await removeSpeaker(channel.id, userId))) throw new ApiError(404, 'NOT_FOUND', 'Bu kişi konuşmacı değil.');
    await refreshVoicePermissions(serverId, userId, request.log);
    await emitStage(serverId, channel.id);
    return reply.status(204).send();
  });

  app.delete('/api/stages/:channelId/participants/:userId', limited, async (request, reply) => {
    const { user, channel, serverId, authz } = await loadModeratedStage(request);
    const { userId } = parse(memberParams, request.params);
    if (userId === user.id) throw new ApiError(400, 'VALIDATION', 'Kendini sahneden çıkaramazsın; ayrılabilirsin.');
    assertCanActOn(authz, user.id, userId);
    await requireConnected(channel.id, userId, 'Bu kişi sahnede değil.');
    await disconnectFromChannel(channel.id, userId, request.log);
    const { name } = await prisma.channel.findUniqueOrThrow({ where: { id: channel.id }, select: { name: true } });
    await audit(serverId, user.id, 'STAGE_REMOVE', userId, { channelId: channel.id, channelName: name });
    return reply.status(204).send();
  });
}
