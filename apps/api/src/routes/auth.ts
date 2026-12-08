import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import argon2 from 'argon2';
import type { FastifyInstance } from 'fastify';
import {
  loginSchema,
  loginTwoFactorSchema,
  registerSchema,
  TERMS_VERSION,
  type AuthStatusResponse,
  type LoginResponse,
  type UserResponse,
} from '@sisoda/shared';
import { requestLanguage } from '../i18n.ts';
import { sendVerification } from './account.ts';
import { prisma, redis, secondsLeft } from '../db.ts';
import { env, isLeader } from '../env.ts';
import { mailEnabled, requireMailDomain } from '../mail.ts';
import { disconnectSession } from '../realtime.ts';
import { ApiError, parse, rateLimited, unauthorized, violatedUniqueIndex } from '../errors.ts';
import {
  assertNotSuspended,
  clearAuthCookies,
  hashToken,
  ipKey,
  readRefreshClaims,
  refreshExpiry,
  requireUser,
  setAuthCookies,
  startSession,
  toMe,
} from '../auth.ts';
import { consumeTwoFactorCode, twoFactorAvailable, wrongCode } from '../twoFactor.ts';

const REFRESH_GRACE_SECONDS = 30;

// Arbitrary constant shared by every registration so the "first user becomes admin" check is serialized.
const REGISTER_LOCK_KEY = 7_105_311;

// Verified against when the email is unknown so both failure paths cost one argon2 run.
const dummyHash = await argon2.hash(randomBytes(32).toString('hex'));

// Until the first account exists, registering needs this code from the API log, so a stranger
// cannot claim admin on a freshly deployed public instance before its owner does. The leader makes
// a new one at every start; Redis shares it with the other workers.
const SETUP_CODE_KEY = 'sisoda:setup-code';
const sha256 = (value: string) => createHash('sha256').update(value).digest();
const isSetupCode = async (value: string | undefined) => {
  const setupCode = await redis.get(SETUP_CODE_KEY);
  return value !== undefined && setupCode !== null && timingSafeEqual(sha256(value), sha256(setupCode));
};

export async function registrationOpen(db: Pick<typeof prisma, 'instanceSettings'> = prisma) {
  return (await db.instanceSettings.findUnique({ where: { id: 1 } }))?.registrationOpen ?? false;
}

// A login ticket is the proof that the password was right; it waits for the second factor.
export const TICKET_TTL_SECONDS = 5 * 60;
const TICKET_MAX_FAILURES = 5;
// Wrong codes per account across all its tickets, so new tickets don't buy more guesses.
const USER_MAX_FAILURES = 10;
const USER_FAILURE_WINDOW_SECONDS = 15 * 60;
export const ticketKey = (ticket: string) => `sisoda-2fa-ticket:${hashToken(ticket)}`;
const userFailureKey = (userId: string) => `sisoda-rl-2fa-fail:${userId}`;
export const ticketGone = () => new ApiError(401, 'UNAUTHORIZED', 'Girişin süresi doldu, tekrar giriş yap.');

async function countFailure(key: string, ttlSeconds: number) {
  const failures = await redis.incr(key);
  if (failures === 1) await redis.expire(key, ttlSeconds);
  return failures;
}

const invalidInvite = () => new ApiError(400, 'INVALID_INVITE', 'Davet kodu geçersiz veya süresi dolmuş.');

export async function authRoutes(app: FastifyInstance) {
  // Bots don't count as accounts here.
  if (isLeader && (await prisma.user.findFirst({ where: { isBot: false }, select: { id: true } })) === null) {
    const setupCode = randomBytes(9).toString('base64url');
    await redis.set(SETUP_CODE_KEY, setupCode);
    app.log.warn(`Henüz hesap yok. İlk (yönetici) hesabı açmak için kurulum kodu: ${setupCode}`);
  }

  app.get('/api/auth/status', async (): Promise<AuthStatusResponse> => {
    const anyUser = await prisma.user.findFirst({ where: { isBot: false }, select: { id: true } });
    return {
      needsSetup: anyUser === null,
      emailEnabled: mailEnabled,
      contactEmail: env.CONTACT_EMAIL,
      registrationOpen: await registrationOpen(),
      twoFactorAvailable,
    };
  });

  app.post(
    '/api/auth/register',
    { config: { rateLimit: { max: 10, timeWindow: '1 hour', keyGenerator: ipKey } } },
    async (request, reply): Promise<UserResponse> => {
      const input = parse(registerSchema, request.body);
      await requireMailDomain(input.email);
      const passwordHash = await argon2.hash(input.password);

      let user;
      try {
        user = await prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${REGISTER_LOCK_KEY})`;
          const isFirstUser = (await tx.user.findFirst({ where: { isBot: false }, select: { id: true } })) === null;

          let registeredWithCodeId: string | null = null;
          if (isFirstUser) {
            if (!(await isSetupCode(input.inviteCode))) throw new ApiError(400, 'INVALID_INVITE', 'Kurulum kodu hatalı.');
          } else if (!input.inviteCode) {
            if (!(await registrationOpen(tx))) throw invalidInvite();
          } else {
            const [code] = await tx.$queryRaw<{ id: string }[]>`
              UPDATE registration_codes SET uses = uses + 1
              WHERE code = ${input.inviteCode.toLowerCase()}
                AND revoked_at IS NULL
                AND (expires_at IS NULL OR expires_at > now() AT TIME ZONE 'UTC')
                AND (max_uses IS NULL OR uses < max_uses)
              RETURNING id`;
            if (!code) throw invalidInvite();
            registeredWithCodeId = code.id;
          }

          return tx.user.create({
            data: {
              email: input.email,
              username: input.username,
              passwordHash,
              isAdmin: isFirstUser,
              registeredWithCodeId,
              birthYear: input.birthYear ?? null,
              termsVersion: TERMS_VERSION,
              termsAcceptedAt: new Date(),
              // Without SMTP there is no way to prove the address, so it isn't asked for.
              emailVerifiedAt: mailEnabled ? null : new Date(),
            },
          });
        });
      } catch (error) {
        const index = violatedUniqueIndex(error);
        if (index === 'users_email_key') throw new ApiError(409, 'EMAIL_TAKEN', 'Bu e-posta adresiyle zaten bir hesap var.');
        if (index === 'users_username_key') throw new ApiError(409, 'USERNAME_TAKEN', 'Bu kullanıcı adı alınmış.');
        throw error;
      }

      if (mailEnabled) {
        // The account works either way; the user can ask for another mail from the app.
        await sendVerification(user, requestLanguage(request)).catch((err: unknown) => request.log.error({ err }, 'verification mail failed'));
      }
      await startSession(request, reply, user);
      reply.status(201);
      return { user: await toMe(user) };
    },
  );

  app.post(
    '/api/auth/login',
    { config: { rateLimit: { max: 20, timeWindow: '5 minutes', keyGenerator: ipKey } } },
    async (request, reply): Promise<LoginResponse> => {
      const input = parse(loginSchema, request.body);
      const user = await prisma.user.findUnique({ where: input.email.includes('@') ? { email: input.email } : { username: input.email } });
      // Bot accounts sign in with their token only; checked against the dummy so timing stays the same.
      const valid = await argon2.verify(user && !user.isBot ? user.passwordHash : dummyHash, input.password);
      if (!user || user.isBot || !valid) throw new ApiError(401, 'INVALID_CREDENTIALS', 'E-posta, kullanıcı adı veya şifre hatalı.');
      await assertNotSuspended(user);

      if (user.twoFactorEnabledAt) {
        const ticket = randomBytes(32).toString('base64url');
        await redis.set(ticketKey(ticket), user.id, 'EX', TICKET_TTL_SECONDS);
        const passkey = (await prisma.passkeyCredential.count({ where: { userId: user.id } })) > 0;
        return { twoFactorRequired: true, ticket, passkey };
      }
      await startSession(request, reply, user);
      return { user: await toMe(user) };
    },
  );

  app.post(
    '/api/auth/login/2fa',
    { config: { rateLimit: { max: 20, timeWindow: '5 minutes', keyGenerator: ipKey } } },
    async (request, reply): Promise<UserResponse> => {
      const { ticket, code } = parse(loginTwoFactorSchema, request.body);
      const key = ticketKey(ticket);
      const userId = await redis.get(key);
      if (!userId) throw ticketGone();
      const failuresKey = userFailureKey(userId);
      if (Number(await redis.get(failuresKey)) >= USER_MAX_FAILURES) throw rateLimited(await secondsLeft(failuresKey));
      const user = await prisma.user.findUnique({ where: { id: userId } });
      if (!user || user.suspendedAt || !user.twoFactorEnabledAt) {
        await redis.del(key);
        throw ticketGone();
      }

      if (!(await consumeTwoFactorCode(user, code))) {
        await countFailure(failuresKey, USER_FAILURE_WINDOW_SECONDS);
        if ((await countFailure(`${key}:failures`, TICKET_TTL_SECONDS)) >= TICKET_MAX_FAILURES) {
          await redis.del(key, `${key}:failures`);
          throw new ApiError(401, 'UNAUTHORIZED', 'Çok fazla hatalı kod girildi. Tekrar giriş yap.');
        }
        throw wrongCode();
      }
      // Single use: of two requests racing with valid codes, only the one that deletes the ticket signs in.
      if ((await redis.del(key)) === 0) throw ticketGone();
      await redis.del(`${key}:failures`);

      await startSession(request, reply, user);
      return { user: await toMe(user) };
    },
  );

  app.post('/api/auth/refresh', async (request, reply) => {
    const claims = readRefreshClaims(request);
    const session =
      claims &&
      (await prisma.session.findUnique({ where: { id: claims.sid }, include: { user: { select: { suspendedAt: true } } } }));
    if (!claims || !session || session.expiresAt <= new Date() || session.user.suspendedAt) {
      clearAuthCookies(reply);
      throw unauthorized();
    }

    const jti = randomUUID();
    const presented = hashToken(claims.jti);
    // One atomic statement: previous_token_hash takes the pre-update token_hash, so a token that was
    // just replaced stays valid for REFRESH_GRACE_SECONDS; anything older is a replay.
    const count = await prisma.$executeRaw`
      UPDATE sessions
      SET previous_token_hash = token_hash, token_hash = ${hashToken(jti)}, rotated_at = now(),
          last_used_at = now(), expires_at = ${refreshExpiry()}
      WHERE id = ${session.id}::uuid
        AND (token_hash = ${presented}
          OR (previous_token_hash = ${presented} AND rotated_at > now() - make_interval(secs => ${REFRESH_GRACE_SECONDS})))`;
    if (count === 0) {
      // An already-rotated refresh token was replayed: treat the session as stolen.
      await prisma.session.deleteMany({ where: { id: session.id } });
      disconnectSession(session.id);
      request.log.warn({ sessionId: session.id, userId: session.userId }, 'refresh token reuse, session revoked');
      clearAuthCookies(reply);
      throw unauthorized();
    }

    setAuthCookies(reply, session.userId, session.id, jti);
    return reply.status(204).send();
  });

  app.post('/api/auth/logout', async (request, reply) => {
    const claims = readRefreshClaims(request);
    if (claims) {
      await prisma.session.deleteMany({ where: { id: claims.sid } });
      disconnectSession(claims.sid);
    }
    clearAuthCookies(reply);
    return reply.status(204).send();
  });

  app.get('/api/users/me', async (request): Promise<UserResponse> => {
    const user = await requireUser(request, { allowBlocked: true });
    return { user: await toMe(user) };
  });
}
