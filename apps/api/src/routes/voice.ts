import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AccessToken, TrackSource, WebhookReceiver } from 'livekit-server-sdk';
import { z } from 'zod';
import {
  activityActionSchema,
  activityStartSchema,
  DM_GROUP_MAX_MEMBERS,
  drawOpSchema,
  e2eeHelloSchema,
  e2eeKeySchema,
  focusStartSchema,
  hasVoiceRoom,
  Permission,
  startCallSchema,
  voiceModerationSchema,
  voiceMoveSchema,
  voiceSelfStateSchema,
  voiceStatusSchema,
  voiceTokenSchema,
  type ActivityResponse,
  type CallStateResponse,
  type FocusTimer,
  type VoiceStatesResponse,
  type VoiceTokenResponse,
  isForumType,
} from '@sisoda/shared';
import { requireUser, userRateLimitKey } from '../auth.ts';
import { callParticipantJoined, callParticipantLeft, currentRinging, declineCall, endStaleCalls, holdRinging, resumeRinging, startRinging } from '../calls.ts';
import { assertAgeConfirmed, assertCanContact, isDm, loadChannelAccess } from '../channels.ts';
import { overLimit, prisma } from '../db.ts';
import { env, isLeader } from '../env.ts';
import { ApiError, parse } from '../errors.ts';
import { audit } from '../audit.ts';
import { assertCanActOn, can, permissionsIn, requirePermission, rulesNotAccepted, rulesPending } from '../permissions.ts';
import { io, userRoom } from '../realtime.ts';
import { isBlockedEitherWay } from '../social.ts';
import {
  addParticipant,
  channelVoiceState,
  clearRoom,
  disconnectFromChannel,
  endFocus,
  ensureRoom,
  isParticipant,
  participantCount,
  participantIds,
  readFocus,
  reconcileVoiceState,
  removeParticipant,
  resumeFocus,
  serverVoiceGrant,
  serverVoiceStates,
  setPublishing,
  setSelfState,
  setServerModeration,
  setVoiceStatus,
  skipFocus,
  startFocus,
  type FocusError,
} from '../voice.ts';
import { otherSpeakers } from '../stage.ts';
import { actOnActivity, activityView, drawOnCanvas, startActivity, type ActivityError } from '../activities.ts';

const id = z.uuid({ error: 'Geçersiz kimlik.' });
const channelParams = z.object({ channelId: id });
const voiceSelfPayload = voiceSelfStateSchema.extend({ channelId: z.uuid() });
const focusChannelPayload = z.object({ channelId: z.uuid() });
const participantParams = z.object({ channelId: id, userId: id });

const webhookReceiver = new WebhookReceiver(env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET);

const CALL_FORBIDDEN = 'Bu kişiyi arayamazsın.';

async function loadDmAccess(channelId: string, userId: string) {
  const channel = await loadChannelAccess(channelId, userId);
  if (!isDm(channel)) throw new ApiError(400, 'VALIDATION', 'Bu bir özel mesaj kanalı değil.');
  return channel;
}

export async function voiceRoutes(app: FastifyInstance) {
  // Before the other workers start: the reconcile replaces the voice state webhooks keep up to date.
  if (isLeader) {
    app.addHook('onReady', async () => {
      // A LiveKit outage must not keep the rest of the API from starting; voice state then fills
      // from webhooks as people join.
      await reconcileVoiceState(app.log).catch((err: unknown) => app.log.error({ err }, 'voice reconcile failed'));
      await resumeRinging(app.log);
      await endStaleCalls(participantCount);
      await resumeFocus(app.log);
    });
  }

  // LiveKit signs the exact body, so it has to reach the handler unparsed.
  app.addContentTypeParser('application/webhook+json', { parseAs: 'string' }, (_request, body, done) => done(null, body));

  app.post(
    '/api/voice/:channelId/token',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: userRateLimitKey } } },
    async (request): Promise<VoiceTokenResponse> => {
      const user = await requireUser(request);
      const { channelId } = parse(channelParams, request.params);
      const channel = await loadChannelAccess(channelId, user.id);
      if (channel.type === 'TEXT' || channel.type === 'ANNOUNCEMENT' || isForumType(channel.type) || channel.type === 'THREAD' || channel.type === 'BOARD') {
        throw new ApiError(400, 'VALIDATION', 'Bu bir ses kanalı değil.');
      }
      await assertCanContact(channel, user.id, CALL_FORBIDDEN);
      requirePermission(channel.permissions, Permission.CONNECT, 'Bu ses kanalına bağlanma iznin yok.');
      assertAgeConfirmed(channel, user);
      // Unaccepted rules keep a member out of voice entirely; a timeout only takes away publishing.
      if (channel.authz && rulesPending(channel.authz, user.id)) throw rulesNotAccepted();
      const stage = channel.type === 'STAGE';
      // On a stage the user limit counts speakers (checked when someone takes the floor); everyone joins as a listener.
      const limit = stage ? env.STAGE_AUDIENCE_MAX : channel.userLimit;
      if (limit > 0) {
        const others = (await participantCount(channelId)) - ((await isParticipant(channelId, user.id)) ? 1 : 0);
        const listeners = stage ? others - (await otherSpeakers(channelId, user.id)) : others;
        if (listeners >= limit) throw new ApiError(409, 'CONFLICT', stage ? 'Sahnenin dinleyici sınırı doldu.' : 'Kanal dolu.');
      }
      if (env.VOICE_E2EE && voiceTokenSchema.safeParse(request.body).data?.e2ee !== true) {
        throw new ApiError(400, 'VALIDATION', 'Uçtan uca şifreleme desteklenmiyor; uygulamanı güncelle.');
      }
      await ensureRoom(channelId, isDm(channel) ? DM_GROUP_MAX_MEMBERS : stage ? 0 : channel.userLimit);

      const token = new AccessToken(env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET, {
        identity: user.id,
        name: user.username,
        // LiveKit refreshes the token of a connected participant, so this only bounds the join window.
        ttl: '2m',
      });
      const grant = channel.serverId
        ? await serverVoiceGrant(channel.serverId, channelId, user.id)
        : {
            canSubscribe: true,
            canPublish: true,
            canPublishData: false,
            canPublishSources: [TrackSource.MICROPHONE, TrackSource.CAMERA, TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO],
          };
      token.addGrant({ roomJoin: true, room: channelId, ...grant });
      return { token: await token.toJwt(), e2ee: env.VOICE_E2EE };
    },
  );

  app.post('/api/livekit/webhook', async (request, reply) => {
    let event;
    try {
      event = await webhookReceiver.receive(String(request.body ?? ''), request.headers.authorization);
    } catch {
      throw new ApiError(401, 'UNAUTHORIZED', 'Geçersiz imza.');
    }
    const channelId = event.room?.name;
    if (!channelId || !z.uuid().safeParse(channelId).success) return reply.status(204).send();

    switch (event.event) {
      case 'participant_joined': {
        if (!event.participant) break;
        const { identity, sid } = event.participant;
        if (await addParticipant(channelId, identity, sid, request.log)) await callParticipantJoined(channelId, identity, request.log);
        break;
      }
      case 'participant_left':
      case 'participant_connection_aborted': {
        if (!event.participant) break;
        const { identity, sid } = event.participant;
        if (await removeParticipant(channelId, identity, sid)) await callParticipantLeft(channelId, identity, request.log);
        break;
      }
      case 'track_published':
      case 'track_unpublished': {
        if (!event.participant || !event.track) break;
        const { identity, sid } = event.participant;
        await setPublishing(channelId, identity, sid, event.track.source, event.event === 'track_published');
        break;
      }
      case 'room_finished':
        await clearRoom(channelId);
        break;
    }
    return reply.status(204).send();
  });

  app.get('/api/servers/:serverId/voice', async (request): Promise<VoiceStatesResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(z.object({ serverId: id }), request.params);
    const member = await prisma.serverMember.findUnique({ where: { serverId_userId: { serverId, userId: user.id } } });
    if (!member) throw new ApiError(404, 'NOT_FOUND', 'Sunucu bulunamadı.');
    return { channels: await serverVoiceStates(serverId, user.id) };
  });

  // Late joiners read the timer here; changes arrive as focus:state.
  app.get('/api/voice/:channelId/focus', async (request): Promise<{ focus: FocusTimer | null }> => {
    const user = await requireUser(request);
    const { channelId } = parse(channelParams, request.params);
    const channel = await loadChannelAccess(channelId, user.id);
    if (channel.type !== 'VOICE') throw new ApiError(400, 'VALIDATION', 'Bu bir ses kanalı değil.');
    return { focus: await readFocus(channelId) };
  });

  // `now` lets clients place a playing video without trusting their own clock.
  app.get('/api/voice/:channelId/activity', async (request): Promise<ActivityResponse> => {
    const user = await requireUser(request);
    const { channelId } = parse(channelParams, request.params);
    const channel = await loadChannelAccess(channelId, user.id);
    if (channel.type !== 'VOICE') throw new ApiError(400, 'VALIDATION', 'Bu bir ses kanalı değil.');
    return activityView(channelId, user.id);
  });

  // Shown under the channel name while the room is occupied; whoever is in it may set it, and
  // channel managers also from outside.
  app.put(
    '/api/voice/:channelId/status',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: userRateLimitKey } } },
    async (request, reply) => {
      const user = await requireUser(request);
      const { channelId } = parse(channelParams, request.params);
      const { status } = parse(voiceStatusSchema, request.body);
      const channel = await loadChannelAccess(channelId, user.id);
      if (channel.type !== 'VOICE' || !channel.serverId) throw new ApiError(400, 'VALIDATION', 'Bu bir ses kanalı değil.');
      requirePermission(channel.permissions, Permission.SET_VOICE_CHANNEL_STATUS, 'Ses kanalının durumunu ayarlama iznin yok.');
      const inside = await isParticipant(channelId, user.id);
      if (!inside && (!can(channel.permissions, Permission.MANAGE_CHANNELS) || (await participantCount(channelId)) === 0)) {
        throw new ApiError(403, 'FORBIDDEN', 'Durumu ayarlamak için bu ses kanalında olmalısın.');
      }
      await setVoiceStatus(channelId, status);
      await audit(channel.serverId, user.id, 'VOICE_STATUS_UPDATE', channelId, { status });
      return reply.status(204).send();
    },
  );

  app.post(
    '/api/dms/:channelId/call',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute', keyGenerator: userRateLimitKey } } },
    async (request, reply) => {
      const user = await requireUser(request);
      const { channelId } = parse(channelParams, request.params);
      const channel = await loadDmAccess(channelId, user.id);
      await assertCanContact(channel, user.id, CALL_FORBIDDEN);
      const { video } = parse(startCallSchema, request.body);
      const callees: string[] = [];
      for (const calleeId of channel.recipientIds) {
        if (calleeId !== user.id && !(await isBlockedEitherWay(prisma, user.id, calleeId))) callees.push(calleeId);
      }
      if (callees.length === 0) throw new ApiError(403, 'FORBIDDEN', CALL_FORBIDDEN);
      const accepting = (await prisma.user.findMany({ where: { id: { in: callees }, allowCalls: true }, select: { id: true } })).map((u) => u.id);
      if (accepting.length === 0) throw new ApiError(403, 'FORBIDDEN', 'Bu kişi aramaları kabul etmiyor.');
      await startRinging(channelId, user.id, video, accepting, request.log);
      return reply.status(204).send();
    },
  );

  app.post('/api/dms/:channelId/call/decline', async (request, reply) => {
    const user = await requireUser(request);
    const { channelId } = parse(channelParams, request.params);
    const channel = await loadDmAccess(channelId, user.id);
    await declineCall(channelId, user.id, channel.type === 'GROUP_DM', request.log);
    return reply.status(204).send();
  });

  app.post('/api/dms/:channelId/call/answering', async (request, reply) => {
    const user = await requireUser(request);
    const { channelId } = parse(channelParams, request.params);
    await loadDmAccess(channelId, user.id);
    await holdRinging(channelId, user.id, request.log);
    return reply.status(204).send();
  });

  app.get('/api/dms/:channelId/call', async (request): Promise<CallStateResponse> => {
    const user = await requireUser(request);
    const { channelId } = parse(channelParams, request.params);
    await loadDmAccess(channelId, user.id);
    return { ringing: await currentRinging(channelId, request.log), participants: await channelVoiceState(channelId, null) };
  });

  // Shared checks for moderating someone in a server voice channel.
  async function loadVoiceModeration(request: FastifyRequest, bit: bigint) {
    const user = await requireUser(request);
    const { channelId, userId } = parse(participantParams, request.params);
    const channel = await loadChannelAccess(channelId, user.id);
    if (!hasVoiceRoom(channel.type) || !channel.serverId || !channel.authz) {
      throw new ApiError(400, 'VALIDATION', 'Bu bir sunucu ses kanalı değil.');
    }
    requirePermission(channel.permissions, bit, 'Bunu yapma iznin yok.');
    if (!(await isParticipant(channelId, userId))) throw new ApiError(404, 'NOT_FOUND', 'Bu kişi bu ses kanalında değil.');
    assertCanActOn(channel.authz, user.id, userId);
    return { user, channelId, userId, serverId: channel.serverId, authz: channel.authz };
  }

  app.post('/api/voice/:channelId/participants/:userId', async (request, reply) => {
    const change = parse(voiceModerationSchema, request.body);
    const bit = (change.muted !== undefined ? Permission.MUTE_MEMBERS : 0n) | (change.deafened !== undefined ? Permission.DEAFEN_MEMBERS : 0n);
    const { user, serverId, userId, channelId } = await loadVoiceModeration(request, bit);
    await setServerModeration(serverId, userId, change, request.log);
    if (change.muted !== undefined) await audit(serverId, user.id, 'MEMBER_VOICE_MUTE', userId, { channelId, muted: change.muted });
    if (change.deafened !== undefined) {
      await audit(serverId, user.id, 'MEMBER_VOICE_DEAFEN', userId, { channelId, deafened: change.deafened });
    }
    return reply.status(204).send();
  });

  // The client of the moved user reconnects to the new channel when it gets voice:move.
  app.post('/api/voice/:channelId/participants/:userId/move', async (request, reply) => {
    const { channelId: destinationId } = parse(voiceMoveSchema, request.body);
    const { user, serverId, userId, channelId, authz } = await loadVoiceModeration(request, Permission.MOVE_MEMBERS);
    const destination = await prisma.channel.findFirst({ where: { id: destinationId, serverId, type: 'VOICE' }, select: { id: true, nsfw: true } });
    if (!destination || !can(permissionsIn(authz, user.id, destinationId), Permission.VIEW_CHANNEL)) {
      throw new ApiError(404, 'NOT_FOUND', 'Hedef ses kanalı bulunamadı.');
    }
    const target = await prisma.user.findUnique({ where: { id: userId }, select: { isBot: true, ageConfirmedAt: true } });
    if (!can(permissionsIn(authz, userId, destinationId), Permission.CONNECT) || (destination.nsfw && target && !target.isBot && !target.ageConfirmedAt)) {
      throw new ApiError(403, 'FORBIDDEN', 'Bu kişi hedef kanala bağlanamaz.');
    }
    io.to(userRoom(userId)).emit('voice:move', { serverId, channelId: destinationId });
    await audit(serverId, user.id, 'MEMBER_VOICE_MOVE', userId, { from: channelId, to: destinationId });
    return reply.status(204).send();
  });

  app.post('/api/voice/:channelId/participants/:userId/disconnect', async (request, reply) => {
    const { user, serverId, userId, channelId } = await loadVoiceModeration(request, Permission.MOVE_MEMBERS);
    await disconnectFromChannel(channelId, userId, request.log);
    await audit(serverId, user.id, 'MEMBER_VOICE_DISCONNECT', userId, { channelId });
    return reply.status(204).send();
  });

  io.on('connection', (socket) => {
    socket.on('voice:self', async (payload) => {
      const parsed = voiceSelfPayload.safeParse(payload);
      if (!parsed.success || (await overLimit(`sisoda-rl-voice-self:${socket.data.userId}`, 20, 10_000))) return;
      const { channelId, muted, deafened } = parsed.data;
      setSelfState(channelId, socket.data.userId, muted, deafened).catch((err: unknown) =>
        app.log.error({ err }, 'voice:self failed'),
      );
    });

    // Every change goes out to all viewers of the channel, so one person can't flood it.
    const focusAllowed = async (userId: string) => !(await overLimit(`sisoda-rl-focus:${userId}`, 10, 30_000));

    // Acks carry an error code (null on success); the client shows it from its translations.
    function onFocus<T>(
      event: 'focus:start' | 'focus:skip' | 'focus:stop',
      schema: z.ZodType<T>,
      run: (data: T, userId: string) => Promise<FocusError | null>,
    ) {
      socket.on(event, (payload: unknown, ack: unknown) => {
        const respond = typeof ack === 'function' ? (ack as (error: string | null) => void) : () => {};
        const parsed = schema.safeParse(payload);
        if (!parsed.success) return respond('VALIDATION');
        const userId = socket.data.userId;
        focusAllowed(userId)
          .then((allowed) => (allowed ? run(parsed.data, userId) : 'RATE_LIMITED'))
          .then(respond, (err: unknown) => {
            app.log.error({ err, event }, 'focus event failed');
            respond('INTERNAL');
          });
      });
    }
    onFocus('focus:start', focusStartSchema, (p, userId) => startFocus(p.channelId, userId, p.workMinutes, p.breakMinutes, app.log));
    onFocus('focus:skip', focusChannelPayload, (p, userId) => skipFocus(p.channelId, userId, app.log));
    onFocus('focus:stop', focusChannelPayload, (p, userId) => endFocus(p.channelId, userId));

    const activityAllowed = async (userId: string) => !(await overLimit(`sisoda-rl-activity:${userId}`, 30, 10_000));
    // Strokes arrive in chunks while the pointer moves, so the canvas gets a far higher limit.
    const drawAllowed = async (userId: string) => !(await overLimit(`sisoda-rl-draw:${userId}`, 300, 10_000));
    function onActivity<T>(
      event: 'activity:start' | 'activity:action' | 'activity:draw',
      schema: z.ZodType<T>,
      run: (data: T, userId: string) => Promise<ActivityError | null>,
      allowed = activityAllowed,
    ) {
      socket.on(event, (payload: unknown, ack: unknown) => {
        const respond = typeof ack === 'function' ? (ack as (error: string | null) => void) : () => {};
        const parsed = schema.safeParse(payload);
        if (!parsed.success) return respond('VALIDATION');
        const userId = socket.data.userId;
        allowed(userId)
          .then((ok) => (ok ? run(parsed.data, userId) : 'RATE_LIMITED'))
          .then(respond, (err: unknown) => {
            app.log.error({ err, event }, 'activity event failed');
            respond('INTERNAL');
          });
      });
    }
    onActivity('activity:start', activityStartSchema, startActivity);
    onActivity('activity:action', activityActionSchema, actOnActivity);
    onActivity('activity:draw', drawOpSchema, drawOnCanvas, drawAllowed);

    // Key exchange for end-to-end encrypted media: relayed only between people LiveKit reported in
    // the same room. The payloads are public keys and sealed keys, never anything the API can open.
    const e2eeAllowed = async (userId: string) => !(await overLimit(`sisoda-rl-e2ee:${userId}`, 120, 30_000));
    socket.on('e2ee:hello', (payload: unknown) => {
      const parsed = e2eeHelloSchema.safeParse(payload);
      if (!parsed.success) return;
      const { channelId, publicKey } = parsed.data;
      const userId = socket.data.userId;
      void (async () => {
        if (!(await e2eeAllowed(userId)) || !(await isParticipant(channelId, userId))) return;
        const others = (await participantIds(channelId)).filter((id) => id !== userId);
        if (others.length) io.to(others.map(userRoom)).emit('e2ee:hello', { channelId, userId, publicKey });
      })().catch((err: unknown) => app.log.error({ err }, 'e2ee:hello failed'));
    });
    socket.on('e2ee:key', (payload: unknown) => {
      const parsed = e2eeKeySchema.safeParse(payload);
      if (!parsed.success) return;
      const { to, ...key } = parsed.data;
      const userId = socket.data.userId;
      if (to === userId) return;
      void (async () => {
        if (!(await e2eeAllowed(userId))) return;
        if (!(await isParticipant(key.channelId, userId)) || !(await isParticipant(key.channelId, to))) return;
        io.to(userRoom(to)).emit('e2ee:key', { ...key, from: userId });
      })().catch((err: unknown) => app.log.error({ err }, 'e2ee:key failed'));
    });
  });
}
