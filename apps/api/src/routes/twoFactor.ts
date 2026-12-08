import argon2 from 'argon2';
import type { FastifyInstance } from 'fastify';
import { twoFactorActionSchema, type TwoFactorBackupCodesResponse, type TwoFactorSetupResponse } from '@sisoda/shared';
import { requireSession, userRateLimitKey } from '../auth.ts';
import { prisma } from '../db.ts';
import { ApiError, parse } from '../errors.ts';
import type { User } from '../generated/prisma/client.ts';
import { assertTwoFactorKey, finishSetup, newBackupCodes, requireTwoFactorCode, startSetup, twoFactorOff } from '../twoFactor.ts';
import { wrongPassword } from './account.ts';

const limit = { config: { rateLimit: { max: 10, timeWindow: '1 hour', keyGenerator: userRateLimitKey } } };

const notEnabled = () => new ApiError(409, 'CONFLICT', 'İki adımlı doğrulama kapalı.');

async function checkPassword(user: User, password: string) {
  if (!(await argon2.verify(user.passwordHash, password))) throw wrongPassword('password');
}

// Cookie sessions only: bots never sign in with a password, so they have nothing to protect here.
export async function twoFactorRoutes(app: FastifyInstance) {
  await assertTwoFactorKey();

  app.post('/api/users/me/two-factor/setup', limit, async (request): Promise<TwoFactorSetupResponse> => {
    const { user } = await requireSession(request);
    if (user.twoFactorEnabledAt) throw new ApiError(409, 'CONFLICT', 'İki adımlı doğrulama zaten açık.');
    return startSetup(user);
  });

  app.post('/api/users/me/two-factor', limit, async (request, reply): Promise<TwoFactorBackupCodesResponse> => {
    const { user } = await requireSession(request);
    const { password, code } = parse(twoFactorActionSchema, request.body);
    await checkPassword(user, password);
    const backupCodes = await finishSetup(user, code);
    request.log.info({ userId: user.id }, 'two-factor enabled');
    reply.status(201);
    return { backupCodes };
  });

  app.post('/api/users/me/two-factor/backup-codes', limit, async (request): Promise<TwoFactorBackupCodesResponse> => {
    const { user } = await requireSession(request);
    const { password, code } = parse(twoFactorActionSchema, request.body);
    if (!user.twoFactorEnabledAt) throw notEnabled();
    await checkPassword(user, password);
    await requireTwoFactorCode(user, code);
    const backup = newBackupCodes();
    await prisma.user.update({ where: { id: user.id }, data: { twoFactorBackupCodes: backup.hashes } });
    return { backupCodes: backup.codes };
  });

  app.delete('/api/users/me/two-factor', limit, async (request, reply) => {
    const { user } = await requireSession(request);
    const { password, code } = parse(twoFactorActionSchema, request.body);
    if (!user.twoFactorEnabledAt) throw notEnabled();
    await checkPassword(user, password);
    await requireTwoFactorCode(user, code);
    await prisma.user.update({ where: { id: user.id }, data: twoFactorOff });
    request.log.info({ userId: user.id }, 'two-factor disabled');
    return reply.status(204).send();
  });
}
