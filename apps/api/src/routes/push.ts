import type { FastifyInstance } from 'fastify';
import { pushDeviceRemoveSchema, pushDeviceSchema, pushSubscriptionSchema, pushUnsubscribeSchema, type PushKeyResponse } from '@sisoda/shared';
import { perUserLimit, requireSession, requireUser } from '../auth.ts';
import { prisma } from '../db.ts';
import { env } from '../env.ts';
import { ApiError, parse } from '../errors.ts';
import { apnsEnabled } from '../apns.ts';
import { fcmEnabled } from '../fcm.ts';
import { webPushEnabled } from '../push.ts';

// Each one is pushed to for every message; old devices that never unsubscribed drop off first.
const MAX_SUBSCRIPTIONS = 10;

export async function pushRoutes(app: FastifyInstance) {
  app.get('/api/push/key', async (request): Promise<PushKeyResponse> => {
    await requireUser(request);
    return { publicKey: webPushEnabled ? env.VAPID_PUBLIC_KEY : null };
  });

  // Upsert by endpoint: the browser may hand the same endpoint to whoever logs in next on it.
  app.post('/api/push/subscriptions', { config: perUserLimit(60, '1 hour') }, async (request, reply) => {
    const session = await requireSession(request);
    if (!webPushEnabled) throw new ApiError(404, 'NOT_FOUND', 'Anlık bildirimler kapalı.');
    const { endpoint, keys, language } = parse(pushSubscriptionSchema, request.body);
    const data = {
      userId: session.userId,
      sessionId: session.id,
      p256dh: keys.p256dh,
      auth: keys.auth,
      language,
      userAgent: request.headers['user-agent']?.slice(0, 200) ?? null,
    };
    await prisma.pushSubscription.upsert({ where: { endpoint }, create: { endpoint, ...data }, update: data });
    const stale = await prisma.pushSubscription.findMany({
      where: { userId: session.userId },
      orderBy: { createdAt: 'desc' },
      skip: MAX_SUBSCRIPTIONS,
      select: { id: true },
    });
    if (stale.length) await prisma.pushSubscription.deleteMany({ where: { id: { in: stale.map((s) => s.id) } } });
    return reply.status(204).send();
  });

  app.delete('/api/push/subscriptions', { config: perUserLimit(60, '1 hour') }, async (request, reply) => {
    const session = await requireSession(request);
    const { endpoint } = parse(pushUnsubscribeSchema, request.body);
    await prisma.pushSubscription.deleteMany({ where: { endpoint, userId: session.userId } });
    return reply.status(204).send();
  });

  // The phone app registers its FCM (Android) or APNs (iOS) token after login; re-registering moves it to the current session.
  app.put('/api/push/devices', { config: perUserLimit(60, '1 hour') }, async (request, reply) => {
    const session = await requireSession(request);
    const { platform, token, language } = parse(pushDeviceSchema, request.body);
    if (!(platform === 'ios' ? apnsEnabled : fcmEnabled)) throw new ApiError(404, 'NOT_FOUND', 'Anlık bildirimler kapalı.');
    const data = { userId: session.userId, sessionId: session.id, platform, language };
    await prisma.pushDevice.upsert({ where: { token }, create: { token, ...data }, update: data });
    const stale = await prisma.pushDevice.findMany({
      where: { userId: session.userId },
      orderBy: { createdAt: 'desc' },
      skip: MAX_SUBSCRIPTIONS,
      select: { id: true },
    });
    if (stale.length) await prisma.pushDevice.deleteMany({ where: { id: { in: stale.map((d) => d.id) } } });
    return reply.status(204).send();
  });

  app.delete('/api/push/devices', { config: perUserLimit(60, '1 hour') }, async (request, reply) => {
    const session = await requireSession(request);
    const { token } = parse(pushDeviceRemoveSchema, request.body);
    await prisma.pushDevice.deleteMany({ where: { token, userId: session.userId } });
    return reply.status(204).send();
  });
}
