import { randomBytes } from 'node:crypto';
import argon2 from 'argon2';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { z } from 'zod';
import {
  deleteAccountSchema,
  displayNameOf,
  PASSKEYS_MAX,
  passkeyLoginSchema,
  passkeyTicketSchema,
  passkeyTwoFactorSchema,
  registerPasskeySchema,
  renamePasskeySchema,
  type Passkey,
  type PasskeyLoginOptionsResponse,
  type PasskeyResponse,
  type PasskeysResponse,
  type UserResponse,
  type WebAuthnOptionsResponse,
} from '@sisoda/shared';
import { assertNotSuspended, hashToken, ipKey, requireSession, startSession, toMe, userRateLimitKey } from '../auth.ts';
import { prisma, redis } from '../db.ts';
import { describeUserAgent } from '../devices.ts';
import { env } from '../env.ts';
import { ApiError, parse } from '../errors.ts';
import type { PasskeyCredential, User } from '../generated/prisma/client.ts';
import { requireTwoFactorCode } from '../twoFactor.ts';
import { wrongPassword } from './account.ts';
import { ticketGone, ticketKey, TICKET_TTL_SECONDS } from './auth.ts';

const site = new URL(env.PUBLIC_URL);
const rpID = site.hostname;
// Android's Credential Manager reports the app's signing certificate instead of a web origin.
const origin = [
  site.origin,
  ...env.ANDROID_CERT_SHA256.map((fingerprint) => `android:apk-key-hash:${Buffer.from(fingerprint.replaceAll(':', ''), 'hex').toString('base64url')}`),
];
const CHALLENGE_TTL_SECONDS = 5 * 60;

const passkeyParams = z.object({ passkeyId: z.uuid({ error: 'Geçersiz kimlik.' }) });
const registrationKey = (userId: string) => `sisoda-webauthn-reg:${userId}`;
const loginKey = (flow: string) => `sisoda-webauthn-login:${hashToken(flow)}`;
const challengeGone = () => new ApiError(400, 'VALIDATION', 'İşlemin süresi doldu, tekrar dene.');
const unknownPasskey = () => new ApiError(401, 'INVALID_CREDENTIALS', 'Bu anahtar hiçbir hesaba bağlı değil.');
const notVerified = () => new ApiError(401, 'INVALID_CREDENTIALS', 'Anahtar doğrulanamadı.');

const toPasskey = (row: PasskeyCredential): Passkey => ({
  id: row.id,
  name: row.name,
  createdAt: row.createdAt.toISOString(),
  lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  synced: row.backedUp,
});

function defaultName(request: FastifyRequest) {
  const device = describeUserAgent(request.headers['user-agent'] ?? null);
  const app = device.client === 'desktop' ? 'Sisoda' : device.browser;
  return [app, device.os].filter(Boolean).join(', ') || 'Passkey';
}

async function verifyAssertion(credential: PasskeyCredential, response: AuthenticationResponseJSON, challenge: string, requireUserVerification: boolean) {
  let verified;
  try {
    verified = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification,
      credential: {
        id: credential.credentialId,
        publicKey: new Uint8Array(credential.publicKey),
        counter: Number(credential.counter),
        transports: credential.transports,
      },
    });
  } catch {
    throw notVerified();
  }
  if (!verified.verified) throw notVerified();
  await prisma.passkeyCredential.update({
    where: { id: credential.id },
    data: { counter: verified.authenticationInfo.newCounter, lastUsedAt: new Date(), backedUp: verified.authenticationInfo.credentialBackedUp },
  });
}

async function signIn(request: FastifyRequest, reply: FastifyReply, user: User): Promise<UserResponse> {
  await startSession(request, reply, user);
  return { user: await toMe(user) };
}

// Passkeys and security keys sign in on their own (they verify the person on the device), and stand in
// for the authenticator code while two-factor authentication is on. Cookie sessions only.
export async function passkeyRoutes(app: FastifyInstance) {
  const accountLimit = { config: { rateLimit: { max: 20, timeWindow: '1 hour', keyGenerator: userRateLimitKey } } };
  const loginLimit = { config: { rateLimit: { max: 20, timeWindow: '5 minutes', keyGenerator: ipKey } } };

  app.get('/api/users/me/passkeys', async (request): Promise<PasskeysResponse> => {
    const { user } = await requireSession(request);
    const rows = await prisma.passkeyCredential.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'asc' } });
    return { passkeys: rows.map(toPasskey) };
  });

  // Adding a key keeps working after the password changes, so it asks for the password (and code) first.
  app.post('/api/users/me/passkeys/options', accountLimit, async (request): Promise<WebAuthnOptionsResponse> => {
    const { user } = await requireSession(request);
    const { password, code } = parse(deleteAccountSchema, request.body);
    if (!(await argon2.verify(user.passwordHash, password))) throw wrongPassword('password');
    await requireTwoFactorCode(user, code);
    const existing = await prisma.passkeyCredential.findMany({ where: { userId: user.id }, select: { credentialId: true, transports: true } });
    if (existing.length >= PASSKEYS_MAX) throw new ApiError(409, 'CONFLICT', `En fazla ${PASSKEYS_MAX} anahtar ekleyebilirsin.`);
    const options = await generateRegistrationOptions({
      rpName: 'Sisoda',
      rpID,
      userName: user.username,
      userDisplayName: displayNameOf(user),
      userID: new TextEncoder().encode(user.id),
      attestationType: 'none',
      excludeCredentials: existing.map((c) => ({ id: c.credentialId, transports: c.transports })),
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
    });
    await redis.set(registrationKey(user.id), options.challenge, 'EX', CHALLENGE_TTL_SECONDS);
    return { options: options as unknown as Record<string, unknown> };
  });

  app.post('/api/users/me/passkeys', accountLimit, async (request, reply): Promise<PasskeyResponse> => {
    const { user } = await requireSession(request);
    const { credential } = parse(registerPasskeySchema, request.body);
    const challenge = await redis.getdel(registrationKey(user.id));
    if (!challenge) throw challengeGone();
    let verified;
    try {
      verified = await verifyRegistrationResponse({
        response: credential as unknown as RegistrationResponseJSON,
        expectedChallenge: challenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        requireUserVerification: false,
      });
    } catch {
      throw notVerified();
    }
    if (!verified.verified) throw notVerified();
    const info = verified.registrationInfo;
    if (await prisma.passkeyCredential.findUnique({ where: { credentialId: info.credential.id }, select: { id: true } })) {
      throw new ApiError(409, 'CONFLICT', 'Bu anahtar zaten ekli.');
    }
    const row = await prisma.passkeyCredential.create({
      data: {
        userId: user.id,
        credentialId: info.credential.id,
        publicKey: Buffer.from(info.credential.publicKey),
        counter: info.credential.counter,
        transports: info.credential.transports ?? [],
        backedUp: info.credentialBackedUp,
        name: defaultName(request),
      },
    });
    request.log.info({ userId: user.id }, 'passkey added');
    reply.status(201);
    return { passkey: toPasskey(row) };
  });

  app.patch('/api/users/me/passkeys/:passkeyId', async (request): Promise<PasskeyResponse> => {
    const { user } = await requireSession(request);
    const { passkeyId } = parse(passkeyParams, request.params);
    const { name } = parse(renamePasskeySchema, request.body);
    const { count } = await prisma.passkeyCredential.updateMany({ where: { id: passkeyId, userId: user.id }, data: { name } });
    if (count === 0) throw new ApiError(404, 'NOT_FOUND', 'Anahtar bulunamadı.');
    return { passkey: toPasskey(await prisma.passkeyCredential.findUniqueOrThrow({ where: { id: passkeyId } })) };
  });

  app.delete('/api/users/me/passkeys/:passkeyId', async (request, reply) => {
    const { user } = await requireSession(request);
    const { passkeyId } = parse(passkeyParams, request.params);
    const { count } = await prisma.passkeyCredential.deleteMany({ where: { id: passkeyId, userId: user.id } });
    if (count === 0) throw new ApiError(404, 'NOT_FOUND', 'Anahtar bulunamadı.');
    request.log.info({ userId: user.id }, 'passkey removed');
    return reply.status(204).send();
  });

  // Discoverable credentials: the browser lists the passkeys it holds for this site.
  app.post('/api/auth/passkey/options', loginLimit, async (): Promise<PasskeyLoginOptionsResponse> => {
    const flow = randomBytes(32).toString('base64url');
    const options = await generateAuthenticationOptions({ rpID, userVerification: 'required' });
    await redis.set(loginKey(flow), options.challenge, 'EX', CHALLENGE_TTL_SECONDS);
    return { flow, options: options as unknown as Record<string, unknown> };
  });

  app.post('/api/auth/passkey', loginLimit, async (request, reply): Promise<UserResponse> => {
    const { flow, credential } = parse(passkeyLoginSchema, request.body);
    const challenge = await redis.getdel(loginKey(flow));
    if (!challenge) throw challengeGone();
    const row = await prisma.passkeyCredential.findUnique({ where: { credentialId: credential.id }, include: { user: true } });
    if (!row || row.user.isBot) throw unknownPasskey();
    await verifyAssertion(row, credential as unknown as AuthenticationResponseJSON, challenge, true);
    await assertNotSuspended(row.user);
    return signIn(request, reply, row.user);
  });

  app.post('/api/auth/login/2fa/passkey/options', loginLimit, async (request): Promise<WebAuthnOptionsResponse> => {
    const { ticket } = parse(passkeyTicketSchema, request.body);
    const userId = await redis.get(ticketKey(ticket));
    if (!userId) throw ticketGone();
    const credentials = await prisma.passkeyCredential.findMany({ where: { userId }, select: { credentialId: true, transports: true } });
    if (credentials.length === 0) throw new ApiError(409, 'CONFLICT', 'Bu hesapta anahtar yok.');
    const options = await generateAuthenticationOptions({
      rpID,
      userVerification: 'preferred',
      allowCredentials: credentials.map((c) => ({ id: c.credentialId, transports: c.transports })),
    });
    await redis.set(`${ticketKey(ticket)}:webauthn`, options.challenge, 'EX', TICKET_TTL_SECONDS);
    return { options: options as unknown as Record<string, unknown> };
  });

  app.post('/api/auth/login/2fa/passkey', loginLimit, async (request, reply): Promise<UserResponse> => {
    const { ticket, credential } = parse(passkeyTwoFactorSchema, request.body);
    const key = ticketKey(ticket);
    const userId = await redis.get(key);
    const challenge = await redis.getdel(`${key}:webauthn`);
    if (!userId) throw ticketGone();
    if (!challenge) throw challengeGone();
    const row = await prisma.passkeyCredential.findUnique({ where: { credentialId: credential.id }, include: { user: true } });
    if (!row || row.userId !== userId) throw notVerified();
    if (row.user.suspendedAt || !row.user.twoFactorEnabledAt) {
      await redis.del(key);
      throw ticketGone();
    }
    await verifyAssertion(row, credential as unknown as AuthenticationResponseJSON, challenge, false);
    // Single use, as with a code.
    if ((await redis.del(key)) === 0) throw ticketGone();
    await redis.del(`${key}:failures`);
    return signIn(request, reply, row.user);
  });
}
