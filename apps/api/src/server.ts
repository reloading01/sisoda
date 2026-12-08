import { createHash } from 'node:crypto';
import Fastify, { type FastifyError } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyJwt from '@fastify/jwt';
import fastifyMultipart from '@fastify/multipart';
import fastifyRateLimit from '@fastify/rate-limit';
import { ACCESS_TTL_SECONDS, REFRESH_TTL_SECONDS, userRateLimitKey } from './auth.ts';
import { prisma, redis } from './db.ts';
import { env } from './env.ts';
import { auditReason, readAuditReason } from './audit.ts';
import { ApiError, rateLimited } from './errors.ts';
import { errorBody } from './i18n.ts';
import { accountRoutes } from './routes/account.ts';
import { archiveRoutes } from './routes/archive.ts';
import { adminRoutes } from './routes/admin.ts';
import { authRoutes } from './routes/auth.ts';
import { automodRoutes } from './routes/automod.ts';
import { botRoutes } from './routes/bots.ts';
import { emojiRoutes } from './routes/emojis.ts';
import { eventRoutes } from './routes/events.ts';
import { forumRoutes } from './routes/forums.ts';
import { forwardRoutes } from './routes/forward.ts';
import { announcementRoutes } from './routes/announcements.ts';
import { gifRoutes } from './routes/gifs.ts';
import { inboxRoutes } from './routes/inbox.ts';
import { reminderRoutes } from './routes/reminders.ts';
import { interactionRoutes } from './routes/interactions.ts';
import { inviteRoutes } from './routes/invites.ts';
import { discoveryRoutes } from './routes/discovery.ts';
import { connectionRoutes } from './routes/connections.ts';
import { templateRoutes } from './routes/templates.ts';
import { discordBotRoutes } from './routes/discordBot.ts';
import { messageRoutes } from './routes/messages.ts';
import { oauthRoutes } from './routes/oauth.ts';
import { moderationRoutes } from './routes/moderation.ts';
import { pollRoutes } from './routes/polls.ts';
import { pushRoutes } from './routes/push.ts';
import { roleRoutes } from './routes/roles.ts';
import { searchRoutes } from './routes/search.ts';
import { serverRoutes } from './routes/servers.ts';
import { socialRoutes } from './routes/social.ts';
import { soundboardRoutes } from './routes/soundboard.ts';
import { stickerRoutes } from './routes/stickers.ts';
import { threadRoutes } from './routes/threads.ts';
import { passkeyRoutes } from './routes/passkeys.ts';
import { twoFactorRoutes } from './routes/twoFactor.ts';
import { userRoutes } from './routes/users.ts';
import { voiceRoutes } from './routes/voice.ts';
import { stageRoutes } from './routes/stage.ts';
import { webhookRoutes } from './routes/webhooks.ts';
import { onboardingRoutes } from './routes/onboarding.ts';
import { insightRoutes } from './routes/insights.ts';
import { wikiRoutes } from './routes/wiki.ts';
import { boardRoutes } from './routes/boards.ts';
import { ritualRoutes } from './routes/rituals.ts';
import { attachRealtime } from './realtime.ts';

// The secret part of webhook and interaction URLs must never reach the logs.
const redactUrl = (url: string) => url.replace(/^(\/api\/(?:webhooks|interactions)\/[^/]+\/)[^/?#]+/, '$1[gizli]');

// Only Caddy can reach this port, and it overwrites X-Forwarded-For with the real client address.
const app = Fastify({
  logger: {
    serializers: {
      req: (req) => ({
        method: req.method,
        url: redactUrl(req.url),
        host: req.host,
        remoteAddress: req.ip,
        remotePort: req.socket?.remotePort,
      }),
    },
  },
  trustProxy: true,
  bodyLimit: 64 * 1024,
  // /api/v1/... is the versioned address for bots and integrations; routes are registered once under /api.
  rewriteUrl: (req) => (req.url ?? '/').replace(/^\/api\/v1(?=\/|$|\?)/, '/api'),
});

app.addHook('onClose', async () => {
  await prisma.$disconnect();
  await redis.quit();
});

await app.register(fastifyCookie);
await app.register(fastifyMultipart);
for (const [namespace, secret, ttl] of [
  ['access', env.JWT_ACCESS_SECRET, ACCESS_TTL_SECONDS],
  ['refresh', env.JWT_REFRESH_SECRET, REFRESH_TTL_SECONDS],
] as const) {
  await app.register(fastifyJwt, {
    namespace,
    secret,
    sign: { algorithm: 'HS256', expiresIn: `${ttl}s` },
    verify: { algorithms: ['HS256'] },
  });
}
// Logged-in traffic is limited per user so people sharing one IP (home, campus) don't block each other;
// routes that guard guessable secrets (login, register, invite codes) override this with the IP.
await app.register(fastifyRateLimit, {
  max: 300,
  timeWindow: '1 minute',
  keyGenerator: userRateLimitKey,
  redis,
  nameSpace: 'sisoda-rl-',
  errorResponseBuilder: (_request, context) => rateLimited(context.ttl / 1000),
});

// Audited actions record the reason a bot or integration gave in X-Audit-Log-Reason.
app.addHook('onRequest', (request, _reply, done) => {
  auditReason.run(readAuditReason(request.headers['x-audit-log-reason']), done);
});

// Routes with their own limit have their own bucket; the rest share the global one.
app.addHook('onSend', async (request, reply) => {
  const url = request.routeOptions.url;
  if (!url) return;
  const own = (request.routeOptions.config as { rateLimit?: unknown }).rateLimit !== undefined;
  reply.header('x-ratelimit-bucket', own ? createHash('sha256').update(`${request.method} ${url}`).digest('hex').slice(0, 16) : 'global');
});

app.setErrorHandler((error: FastifyError, request, reply) => {
  if (error instanceof ApiError) {
    if (error.retryAfter !== undefined) {
      reply.header('retry-after', String(error.retryAfter));
      // The plugin's limits are per account (or IP); the others (slow mode, webhooks, follow-ups) are shared.
      reply.header('x-ratelimit-scope', reply.hasHeader('x-ratelimit-limit') ? 'user' : 'shared');
    }
    return reply.status(error.statusCode).send(errorBody(error, request));
  }
  if (error.statusCode === 413) {
    return reply.status(413).send(errorBody(new ApiError(413, 'PAYLOAD_TOO_LARGE', 'İstek çok büyük.'), request));
  }
  if (error.statusCode !== undefined && error.statusCode >= 400 && error.statusCode < 500) {
    return reply.status(error.statusCode).send(errorBody(new ApiError(error.statusCode, 'VALIDATION', 'İstek geçersiz.'), request));
  }
  request.log.error({ err: error }, 'unhandled error');
  return reply.status(500).send(errorBody(new ApiError(500, 'INTERNAL', 'Beklenmeyen bir hata oluştu.'), request));
});

app.setNotFoundHandler({ preHandler: app.rateLimit() }, (request, reply) =>
  reply.status(404).send(errorBody(new ApiError(404, 'NOT_FOUND', 'Böyle bir adres yok.'), request)),
);

await app.register(authRoutes);
await app.register(adminRoutes);
await app.register(serverRoutes);
await app.register(inviteRoutes);
await app.register(messageRoutes);
await app.register(forwardRoutes);
await app.register(announcementRoutes);
await app.register(userRoutes);
await app.register(voiceRoutes);
await app.register(stageRoutes);
await app.register(accountRoutes);
await app.register(twoFactorRoutes);
await app.register(passkeyRoutes);
await app.register(socialRoutes);
await app.register(roleRoutes);
await app.register(moderationRoutes);
await app.register(onboardingRoutes);
await app.register(insightRoutes);
await app.register(wikiRoutes);
await app.register(boardRoutes);
await app.register(ritualRoutes);
await app.register(automodRoutes);
await app.register(searchRoutes);
await app.register(threadRoutes);
await app.register(forumRoutes);
await app.register(pollRoutes);
await app.register(eventRoutes);
await app.register(emojiRoutes);
await app.register(stickerRoutes);
await app.register(soundboardRoutes);
await app.register(gifRoutes);
await app.register(webhookRoutes);
await app.register(botRoutes);
await app.register(interactionRoutes);
await app.register(oauthRoutes);
await app.register(inboxRoutes);
await app.register(reminderRoutes);
await app.register(pushRoutes);
await app.register(templateRoutes);
await app.register(discordBotRoutes);
await app.register(discoveryRoutes);
await app.register(connectionRoutes);
await app.register(archiveRoutes);
app.get('/api/health', async () => ({ ok: true }));

// A terminal's Ctrl+C reaches the workers directly and again as SIGTERM from the primary.
let shuttingDown = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'shutting down');
    app.close().then(
      () => process.exit(0),
      (err: unknown) => {
        app.log.error({ err }, 'shutdown failed');
        process.exit(1);
      },
    );
  });
}

attachRealtime(app);
await app.listen({ host: '0.0.0.0', port: env.PORT });
