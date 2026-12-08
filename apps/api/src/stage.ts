import type { FastifyBaseLogger } from 'fastify';
import { isStageModerator, type StageLive, type StageState } from '@sisoda/shared';
import { channelRooms } from './channels.ts';
import { prisma, redis } from './db.ts';
import { getAuthz, permissionsIn } from './permissions.ts';
import { io } from './realtime.ts';
import { participantIds, refreshVoicePermissions } from './voice.ts';

// Outside voice:*, which reconcileVoiceState wipes: a live stage survives an API restart.
// Speakers, hands and invitations may name people who already left; readStage only lists those
// still connected, and leaving removes them.
const liveKey = (channelId: string) => `stage:live:${channelId}`;
const speakersKey = (channelId: string) => `stage:speakers:${channelId}`;
const handsKey = (channelId: string) => `stage:hands:${channelId}`;
const invitesKey = (channelId: string) => `stage:invites:${channelId}`;
const stageKeys = (channelId: string) => [liveKey(channelId), speakersKey(channelId), handsKey(channelId), invitesKey(channelId)];

export const isSpeaker = async (channelId: string, userId: string) => (await redis.sismember(speakersKey(channelId), userId)) === 1;

export async function readLive(channelId: string) {
  const raw = await redis.get(liveKey(channelId));
  return raw ? (JSON.parse(raw) as StageLive) : null;
}

export async function readStage(channelId: string): Promise<StageState> {
  const [connected, live, speakers, hands, invites] = await Promise.all([
    participantIds(channelId),
    readLive(channelId),
    redis.smembers(speakersKey(channelId)),
    redis.zrange(handsKey(channelId), '0', '-1', 'WITHSCORES'),
    redis.smembers(invitesKey(channelId)),
  ]);
  const here = new Set(connected);
  const raised: StageState['hands'] = [];
  for (let i = 0; i < hands.length; i += 2) {
    if (here.has(hands[i]!)) raised.push({ userId: hands[i]!, raisedAt: new Date(Number(hands[i + 1])).toISOString() });
  }
  return {
    channelId,
    live,
    speakerIds: speakers.filter((id) => here.has(id)),
    hands: raised,
    invitedIds: invites.filter((id) => here.has(id)),
  };
}

export async function emitStage(serverId: string, channelId: string) {
  const rooms = await channelRooms({ id: channelId, serverId, recipientIds: [] });
  io.to(rooms).emit('stage:state', { serverId, ...(await readStage(channelId)) });
}

// Connected speakers other than `exceptId`, for the speaker limit.
export async function otherSpeakers(channelId: string, exceptId: string) {
  return (await readStage(channelId)).speakerIds.filter((id) => id !== exceptId).length;
}

// Every join starts over: stage moderators take a speaker seat when one is free, everyone else listens.
export async function seatOnJoin(serverId: string, channelId: string, userId: string) {
  await forgetMember(channelId, userId);
  const [authz, channel] = await Promise.all([
    getAuthz(serverId),
    prisma.channel.findUnique({ where: { id: channelId }, select: { userLimit: true } }),
  ]);
  if (!authz || !channel || !isStageModerator(permissionsIn(authz, userId, channelId))) return;
  if (channel.userLimit === 0 || (await otherSpeakers(channelId, userId)) < channel.userLimit) {
    await redis.sadd(speakersKey(channelId), userId);
  }
}

export async function forgetMember(channelId: string, userId: string) {
  await redis
    .multi()
    .srem(speakersKey(channelId), userId)
    .zrem(handsKey(channelId), userId)
    .srem(invitesKey(channelId), userId)
    .exec();
}

export async function startLive(channelId: string, live: StageLive) {
  // NX: two moderators starting at once get one stage.
  return (await redis.set(liveKey(channelId), JSON.stringify(live), 'NX')) === 'OK';
}

export async function setTopic(channelId: string, topic: string) {
  const live = await readLive(channelId);
  if (!live) return false;
  await redis.set(liveKey(channelId), JSON.stringify({ ...live, topic }));
  return true;
}

export async function setHand(channelId: string, userId: string, raised: boolean) {
  if (raised) await redis.zadd(handsKey(channelId), 'NX', Date.now(), userId);
  else await redis.zrem(handsKey(channelId), userId);
}

export async function invite(channelId: string, userId: string) {
  await redis.multi().sadd(invitesKey(channelId), userId).zrem(handsKey(channelId), userId).exec();
}

export const isInvited = async (channelId: string, userId: string) => (await redis.sismember(invitesKey(channelId), userId)) === 1;

export async function declineInvite(channelId: string, userId: string) {
  await redis.srem(invitesKey(channelId), userId);
}

export async function makeSpeaker(channelId: string, userId: string) {
  await redis
    .multi()
    .sadd(speakersKey(channelId), userId)
    .srem(invitesKey(channelId), userId)
    .zrem(handsKey(channelId), userId)
    .exec();
}

export async function removeSpeaker(channelId: string, userId: string) {
  return (await redis.srem(speakersKey(channelId), userId)) === 1;
}

// Ending keeps everyone connected: hands and invitations go, and speakers who are not stage
// moderators go back to the audience.
export async function endLive(serverId: string, channelId: string, log: FastifyBaseLogger) {
  const authz = await getAuthz(serverId);
  const speakers = await redis.smembers(speakersKey(channelId));
  const demoted = speakers.filter((id) => !authz || !isStageModerator(permissionsIn(authz, id, channelId)));
  const tx = redis.multi().del(liveKey(channelId), handsKey(channelId), invitesKey(channelId));
  if (demoted.length) tx.srem(speakersKey(channelId), ...demoted);
  await tx.exec();
  for (const userId of demoted) await refreshVoicePermissions(serverId, userId, log);
}

// The room emptied or the channel is gone: nothing of the stage is kept.
export async function clearStage(channelId: string) {
  return (await redis.del(...stageKeys(channelId))) > 0;
}
