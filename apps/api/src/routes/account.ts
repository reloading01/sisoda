import { createHash, randomBytes } from 'node:crypto';
import argon2 from 'argon2';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import {
  changeEmailSchema,
  changePasswordSchema,
  deleteAccountSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  TERMS_VERSION,
  tokenSchema,
  type MeResponse,
  type SessionsResponse,
} from '@sisoda/shared';
import { z } from 'zod';
import { birthdayOf, clearAuthCookies, ipKey, profileFields, requireSession, requireUser, toMe, userRateLimitKey } from '../auth.ts';
import { describeUserAgent } from '../devices.ts';
import { channelRooms } from '../channels.ts';
import { prisma, redis } from '../db.ts';
import { env, isLeader } from '../env.ts';
import { ApiError, parse, violatedUniqueIndex } from '../errors.ts';
import { embedImageKeys, embedImageKeysWhere } from '../embeds.ts';
import { deleteFiles, fileUrl } from '../files.ts';
import type { EmailTokenType, User } from '../generated/prisma/client.ts';
import { requestLanguage, type Language } from '../i18n.ts';
import { mailEnabled, requireMailDomain, sendEmailChangeMail, sendEmailChangeNotice, sendPasswordResetMail, sendVerificationMail } from '../mail.ts';
import { disconnectSession, io, serverRoom, userRoom } from '../realtime.ts';
import { emitDmUpserted, emitRelationships, listRelationships } from '../social.ts';
import { requireTwoFactorCode } from '../twoFactor.ts';
import { disconnectUser } from '../voice.ts';
import { removeBotRole } from './servers.ts';
import { removeRecipient } from './social.ts';

const TOKEN_TTL_MS: Record<EmailTokenType, number> = {
  VERIFY_EMAIL: 24 * 60 * 60 * 1000,
  RESET_PASSWORD: 60 * 60 * 1000,
  CHANGE_EMAIL: 24 * 60 * 60 * 1000,
};
const UNVERIFIED_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// Devices not signed in from for this long count as new again.
const KNOWN_DEVICE_TTL_MS = 365 * 24 * 60 * 60 * 1000;

const sessionParams = z.object({ sessionId: z.uuid({ error: 'Geçersiz kimlik.' }) });
const emailTaken = () => new ApiError(409, 'EMAIL_TAKEN', 'Bu e-posta adresiyle zaten bir hesap var.');
// Reset mails per address per hour, on top of the per-IP route limit.
const RESET_MAILS_PER_ADDRESS = 3;
const EXPORT_PAGE_SIZE = 1000;

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const invalidLink = () => new ApiError(400, 'VALIDATION', 'Bağlantı geçersiz veya süresi dolmuş.');
// Also part of every recovery step (password reset or change, signing out elsewhere): a change
// started by whoever had the password must not complete after the owner took the account back.
const cancelEmailChange = (userId: string): [ReturnType<typeof prisma.user.update>, ReturnType<typeof prisma.emailToken.deleteMany>] => [
  prisma.user.update({ where: { id: userId }, data: { pendingEmail: null } }),
  prisma.emailToken.deleteMany({ where: { userId, type: 'CHANGE_EMAIL', usedAt: null } }),
];
export const wrongPassword = (field: string) =>
  new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { [field]: 'Şifre hatalı.' });

// Issuing a token drops the user's older unused ones of the same type, so only the newest link works.
async function issueToken(userId: string, type: EmailTokenType) {
  const token = randomBytes(32).toString('base64url');
  await prisma.$transaction([
    prisma.emailToken.deleteMany({ where: { userId, type, usedAt: null } }),
    prisma.emailToken.create({
      data: { userId, type, tokenHash: sha256(token), expiresAt: new Date(Date.now() + TOKEN_TTL_MS[type]) },
    }),
  ]);
  return token;
}

// Single use: marking it used and reading the owner happen in one statement.
async function consumeToken(token: string, type: EmailTokenType) {
  const [row] = await prisma.$queryRaw<{ user_id: string }[]>`
    UPDATE email_tokens SET used_at = now() AT TIME ZONE 'UTC'
    WHERE token_hash = ${sha256(token)} AND type = ${type}::"EmailTokenType"
      AND used_at IS NULL AND expires_at > now() AT TIME ZONE 'UTC'
    RETURNING user_id`;
  return row?.user_id ?? null;
}

export async function sendVerification(user: Pick<User, 'id' | 'email' | 'username'>, language: Language) {
  await sendVerificationMail(user.email, user.username, await issueToken(user.id, 'VERIFY_EMAIL'), language);
}

// Ends every session of the user except `keepSessionId` and drops their sockets.
export async function endSessions(userId: string, keepSessionId: string | null) {
  const sessions = await prisma.session.findMany({
    where: { userId, ...(keepSessionId && { id: { not: keepSessionId } }) },
    select: { id: true },
  });
  await prisma.session.deleteMany({ where: { id: { in: sessions.map((s) => s.id) } } });
  for (const session of sessions) disconnectSession(session.id);
}

async function assertOwnsNoServers(userId: string, action: string) {
  const owned = await prisma.server.findMany({ where: { ownerId: userId }, select: { name: true }, orderBy: { createdAt: 'asc' } });
  if (owned.length > 0) throw new ApiError(409, 'CONFLICT', `${action}: ${owned.map((s) => s.name).join(', ')}.`);
}

async function buildExport(user: User) {
  const [memberships, relationships, dms, reactions, bots, saved, notes, feedback, pushSubscriptions, pushDevices, oauthTokens, passkeys, appeals, connections] = await Promise.all([
    prisma.serverMember.findMany({ where: { userId: user.id }, include: { server: true }, orderBy: { joinedAt: 'asc' } }),
    listRelationships(user.id),
    prisma.channel.findMany({
      where: { type: { in: ['DM', 'GROUP_DM'] }, recipients: { some: { userId: user.id } } },
      include: { recipients: { include: { user: { select: { username: true } } } } },
    }),
    prisma.reaction.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'asc' } }),
    prisma.user.findMany({ where: { botOwnerId: user.id }, select: { id: true, username: true, botPublic: true, createdAt: true } }),
    prisma.savedMessage.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'asc' } }),
    prisma.userNote.findMany({ where: { authorId: user.id }, include: { target: { select: { username: true } } } }),
    prisma.feedback.findMany({ where: { userId: user.id }, orderBy: { id: 'asc' } }),
    prisma.pushSubscription.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'asc' } }),
    prisma.pushDevice.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'asc' } }),
    prisma.oAuthToken.findMany({ where: { userId: user.id }, include: { bot: { select: { username: true } } }, orderBy: { createdAt: 'asc' } }),
    prisma.passkeyCredential.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'asc' } }),
    prisma.banAppeal.findMany({ where: { userId: user.id }, include: { server: { select: { name: true } } }, orderBy: { createdAt: 'asc' } }),
    prisma.userConnection.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'asc' } }),
  ]);

  const messages = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await prisma.message.findMany({
      where: { authorId: user.id, ...(cursor && { id: { gt: cursor } }) },
      include: { channel: { select: { type: true, name: true, serverId: true } }, attachments: true },
      orderBy: { id: 'asc' },
      take: EXPORT_PAGE_SIZE,
    });
    for (const m of page) {
      messages.push({
        id: m.id,
        channelId: m.channelId,
        channelType: m.channel.type,
        channelName: m.channel.name || null,
        serverId: m.channel.serverId,
        content: m.content,
        createdAt: m.createdAt.toISOString(),
        editedAt: m.editedAt?.toISOString() ?? null,
        attachments: m.attachments.map((a) => ({ filename: a.filename, url: fileUrl(a.key) })),
      });
    }
    if (page.length < EXPORT_PAGE_SIZE) break;
    cursor = page.at(-1)?.id;
  }

  return {
    exportedAt: new Date().toISOString(),
    profile: {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      email: user.email,
      createdAt: user.createdAt.toISOString(),
      emailVerifiedAt: user.emailVerifiedAt?.toISOString() ?? null,
      termsVersion: user.termsVersion,
      termsAcceptedAt: user.termsAcceptedAt?.toISOString() ?? null,
      twoFactorEnabled: user.twoFactorEnabledAt !== null,
      pendingEmail: user.pendingEmail,
      friendRequestPrivacy: user.friendRequestPrivacy,
      profileVisibility: user.profileVisibility,
      allowClips: user.allowClips,
      status: user.status,
      customStatus: user.customStatus,
      about: user.about,
      avatarUrl: user.avatarKey ? fileUrl(user.avatarKey) : null,
      ...profileFields(user),
      tagServerId: user.tagServerId,
      ageConfirmedAt: user.ageConfirmedAt?.toISOString() ?? null,
      birthYear: user.birthYear,
      birthday: birthdayOf(user),
      birthdayVisible: user.birthdayVisible,
    },
    servers: memberships.map((m) => ({
      id: m.serverId,
      name: m.server.name,
      joinedAt: m.joinedAt.toISOString(),
      nickname: m.nickname,
      about: m.about,
      owner: m.server.ownerId === user.id,
      onboardingAnswers: m.onboardingOptionIds,
    })),
    banAppeals: appeals.map((a) => ({
      server: a.server.name,
      text: a.text,
      status: a.status,
      response: a.response,
      createdAt: a.createdAt.toISOString(),
    })),
    relationships: relationships.map((r) => ({ userId: r.user.id, username: r.user.username, type: r.type, since: r.since })),
    directMessages: dms.map((c) => ({
      id: c.id,
      type: c.type,
      name: c.name || null,
      recipients: c.recipients.map((r) => r.user.username),
    })),
    messages,
    reactions: reactions.map((r) => ({ messageId: r.messageId, emoji: r.emoji, createdAt: r.createdAt.toISOString() })),
    savedMessages: saved.map((s) => ({ messageId: s.messageId, savedAt: s.createdAt.toISOString() })),
    notes: notes.map((n) => ({ userId: n.targetId, username: n.target.username, note: n.note, nickname: n.nickname, updatedAt: n.updatedAt.toISOString() })),
    feedback: feedback.map((f) => ({ message: f.message, page: f.page, createdAt: f.createdAt.toISOString() })),
    // The endpoint itself is a delivery secret; its host names the browser's push service.
    pushSubscriptions: pushSubscriptions.map((p) => ({
      service: new URL(p.endpoint).host,
      userAgent: p.userAgent,
      createdAt: p.createdAt.toISOString(),
      lastUsedAt: p.lastUsedAt?.toISOString() ?? null,
    })),
    // The token is a delivery secret too.
    pushDevices: pushDevices.map((d) => ({ platform: d.platform, createdAt: d.createdAt.toISOString(), lastUsedAt: d.lastUsedAt?.toISOString() ?? null })),
    bots: bots.map((b) => ({ id: b.id, username: b.username, public: b.botPublic, createdAt: b.createdAt.toISOString() })),
    connections: connections.map((c) => ({ provider: c.provider, name: c.name, url: c.url, visible: c.visible, createdAt: c.createdAt.toISOString() })),
    passkeys: passkeys.map((p) => ({ name: p.name, createdAt: p.createdAt.toISOString(), lastUsedAt: p.lastUsedAt?.toISOString() ?? null })),
    authorizedApps: oauthTokens.map((t) => ({ applicationId: t.botId, username: t.bot.username, scopes: t.scopes, createdAt: t.createdAt.toISOString() })),
  };
}

async function deleteEmptiedMessages(candidateIds: string[]) {
  const emptied = await prisma.message.findMany({
    where: { id: { in: candidateIds }, attachments: { none: {} } },
    select: {
      id: true,
      richEmbeds: true,
      channel: { select: { id: true, type: true, serverId: true, recipients: { select: { userId: true } } } },
    },
  });
  if (emptied.length === 0) return [];
  await prisma.message.deleteMany({ where: { id: { in: emptied.map((m) => m.id) } } });
  const channels = new Map(emptied.map((m) => [m.channel.id, m.channel]));
  for (const channel of channels.values()) {
    if (channel.serverId === null) {
      const latest = await prisma.message.findFirst({ where: { channelId: channel.id }, orderBy: { id: 'desc' }, select: { id: true } });
      await prisma.channel.update({ where: { id: channel.id }, data: { lastMessageId: latest?.id ?? null } });
    }
  }
  for (const { id, channel } of emptied) {
    const rooms = await channelRooms({
      id: channel.id,
      serverId: channel.serverId,
      recipientIds: channel.recipients.map((r) => r.userId),
    });
    io.to(rooms).emit('message:deleted', { serverId: channel.serverId, channelId: channel.id, messageId: id });
  }
  return emptied.flatMap((m) => embedImageKeys(m.richEmbeds));
}

export async function deleteAccount(user: User, log: FastifyBaseLogger) {
  const [memberships, friendships, blockedBy, dms, uploads] = await Promise.all([
    prisma.serverMember.findMany({ where: { userId: user.id }, select: { serverId: true, avatarKey: true } }),
    prisma.friendship.findMany({ where: { OR: [{ userAId: user.id }, { userBId: user.id }] } }),
    prisma.block.findMany({ where: { blockedId: user.id }, select: { blockerId: true } }),
    prisma.channelRecipient.findMany({ where: { userId: user.id }, include: { channel: { select: { type: true } } } }),
    prisma.attachment.findMany({ where: { uploaderId: user.id }, select: { key: true } }),
  ]);

  io.in(userRoom(user.id)).disconnectSockets(true);
  await disconnectUser(user.id, log);
  for (const dm of dms.filter((d) => d.channel.type === 'GROUP_DM')) await removeRecipient(dm.channelId, user.id, log);
  const directIds = dms.filter((d) => d.channel.type === 'DM').map((d) => d.channelId);

  // Text-less messages carried only this user's uploads, which go with the account.
  const fileOnly = await prisma.message.findMany({ where: { authorId: user.id, content: '' }, select: { id: true } });

  // The database would remove the owner's bots by cascade, without telling their servers.
  for (const bot of await prisma.user.findMany({ where: { botOwnerId: user.id } })) await deleteAccount(bot, log);
  // The cascade would leave a gap in its servers' role positions.
  if (user.isBot) for (const { serverId } of memberships) await removeBotRole(serverId, user.id);
  await prisma.user.delete({ where: { id: user.id } });
  const deletedEmbedImages = await deleteEmptiedMessages(fileOnly.map((m) => m.id));
  // A 1:1 DM whose other side is already gone has nobody left to read it.
  const emptied = await prisma.channel.findMany({
    where: { id: { in: directIds }, recipients: { none: {} } },
    select: { id: true, attachments: { select: { key: true } } },
  });
  const emptiedEmbedImages = await embedImageKeysWhere(prisma, { channelId: { in: emptied.map((c) => c.id) } });
  await prisma.channel.deleteMany({ where: { id: { in: emptied.map((c) => c.id) } } });

  for (const { serverId } of memberships) io.to(serverRoom(serverId)).emit('member:left', { serverId, userId: user.id });
  const others = [
    ...friendships.map((f) => (f.userAId === user.id ? f.userBId : f.userAId)),
    ...blockedBy.map((b) => b.blockerId),
  ];
  for (const otherId of new Set(others)) await emitRelationships([otherId, user.id]);
  for (const channelId of directIds.filter((id) => !emptied.some((c) => c.id === id))) await emitDmUpserted(channelId);

  await deleteFiles(
    [
      ...uploads.map((u) => u.key),
      ...emptied.flatMap((c) => c.attachments.map((a) => a.key)),
      ...deletedEmbedImages,
      ...emptiedEmbedImages,
      ...[user.avatarKey, user.bannerKey, ...memberships.map((m) => m.avatarKey)].filter((key) => key !== null),
    ],
    log,
  );
}

export async function accountRoutes(app: FastifyInstance) {
  if (!env.CONTACT_EMAIL && isLeader) app.log.warn('Gizlilik politikasında veri sorumlusu iletişim adresi yok: CONTACT_EMAIL ayarla');

  // Retention: expired sessions, and email tokens a week after they were used or expired.
  const runRetention = () =>
    deleteStaleRecords().catch((err: unknown) => app.log.error({ err }, 'retention cleanup failed'));
  if (isLeader) {
    app.addHook('onReady', async () => void runRetention());
    const retention = setInterval(runRetention, 60 * 60 * 1000);
    app.addHook('onClose', async () => clearInterval(retention));
  }

  async function deleteStaleRecords() {
    const now = new Date();
    const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const [sessions, tokens, devices, suspensions] = await prisma.$transaction([
      prisma.session.deleteMany({ where: { expiresAt: { lt: now } } }),
      prisma.emailToken.deleteMany({ where: { OR: [{ usedAt: { lt: weekAgo } }, { expiresAt: { lt: weekAgo } }] } }),
      prisma.knownDevice.deleteMany({ where: { lastSeenAt: { lt: new Date(now.getTime() - KNOWN_DEVICE_TTL_MS) } } }),
      // Lets the bots of a user whose suspension ran out work again before the user signs in.
      prisma.user.updateMany({ where: { suspendedUntil: { lte: now } }, data: { suspendedAt: null, suspensionReason: null, suspendedUntil: null } }),
    ]);
    if (sessions.count || tokens.count || devices.count || suspensions.count) {
      app.log.info({ sessions: sessions.count, emailTokens: tokens.count, knownDevices: devices.count, suspensions: suspensions.count }, 'retention cleanup');
    }
    if (!mailEnabled) return;
    // An address nobody confirmed within the window frees its username and email again.
    const unverified = await prisma.user.findMany({
      where: { isBot: false, emailVerifiedAt: null, createdAt: { lt: new Date(now.getTime() - UNVERIFIED_TTL_MS) } },
    });
    for (const user of unverified) await deleteAccount(user, app.log);
    if (unverified.length) app.log.info({ count: unverified.length }, 'deleted unverified accounts');
  }

  app.post('/api/auth/verify-email', async (request, reply) => {
    const { token } = parse(tokenSchema, request.body);
    const userId = await consumeToken(token, 'VERIFY_EMAIL');
    if (!userId) throw invalidLink();
    await prisma.user.updateMany({ where: { id: userId, emailVerifiedAt: null }, data: { emailVerifiedAt: new Date() } });
    return reply.status(204).send();
  });

  app.post(
    '/api/auth/resend-verification',
    { config: { rateLimit: { max: 3, timeWindow: '1 hour', keyGenerator: userRateLimitKey } } },
    async (request, reply) => {
      const user = await requireUser(request, { allowBlocked: true });
      if (mailEnabled && user.emailVerifiedAt === null) {
        try {
          await sendVerification(user, requestLanguage(request));
        } catch (err) {
          request.log.error({ err }, 'verification mail failed');
          throw new ApiError(503, 'INTERNAL', 'E-posta gönderilemedi. Biraz sonra tekrar dene.');
        }
      }
      return reply.status(204).send();
    },
  );

  // Always 204, whether or not the address has an account, so addresses can't be probed.
  app.post(
    '/api/auth/forgot-password',
    { config: { rateLimit: { max: 5, timeWindow: '1 hour', keyGenerator: ipKey } } },
    async (request, reply) => {
      const { email } = parse(forgotPasswordSchema, request.body);
      if (!mailEnabled) return reply.status(204).send();
      const counterKey = `mail:reset:${sha256(email)}`;
      const sent = await redis.incr(counterKey);
      if (sent === 1) await redis.expire(counterKey, 3600);
      const user = sent <= RESET_MAILS_PER_ADDRESS ? await prisma.user.findUnique({ where: { email } }) : null;
      if (user) {
        // Not awaited: the response time must not reveal whether the account exists.
        issueToken(user.id, 'RESET_PASSWORD')
          .then((token) => sendPasswordResetMail(user.email, user.username, token, requestLanguage(request)))
          .catch((err: unknown) => request.log.error({ err }, 'password reset mail failed'));
      }
      return reply.status(204).send();
    },
  );

  app.post(
    '/api/auth/reset-password',
    { config: { rateLimit: { max: 10, timeWindow: '1 hour', keyGenerator: ipKey } } },
    async (request, reply) => {
      const { token, password } = parse(resetPasswordSchema, request.body);
      const userId = await consumeToken(token, 'RESET_PASSWORD');
      if (!userId) throw invalidLink();
      const passwordHash = await argon2.hash(password);
      // The link arrived by email, which proves the address too.
      await prisma.$transaction([
        prisma.user.update({ where: { id: userId }, data: { passwordHash } }),
        prisma.user.updateMany({ where: { id: userId, emailVerifiedAt: null }, data: { emailVerifiedAt: new Date() } }),
        prisma.emailToken.deleteMany({ where: { userId, type: 'RESET_PASSWORD', usedAt: null } }),
        ...cancelEmailChange(userId),
      ]);
      await endSessions(userId, null);
      return reply.status(204).send();
    },
  );

  app.post('/api/users/me/accept-terms', async (request): Promise<MeResponse> => {
    const current = await requireUser(request, { allowBlocked: true });
    const user = await prisma.user.update({
      where: { id: current.id },
      data: { termsVersion: TERMS_VERSION, termsAcceptedAt: new Date() },
    });
    return { user: await toMe(user) };
  });

  app.patch(
    '/api/users/me/password',
    { config: { rateLimit: { max: 10, timeWindow: '1 hour', keyGenerator: userRateLimitKey } } },
    async (request, reply) => {
      const session = await requireSession(request, { allowBlocked: true });
      const { currentPassword, newPassword, code } = parse(changePasswordSchema, request.body);
      if (!(await argon2.verify(session.user.passwordHash, currentPassword))) throw wrongPassword('currentPassword');
      await requireTwoFactorCode(session.user, code);
      const passwordHash = await argon2.hash(newPassword);
      await prisma.$transaction([prisma.user.update({ where: { id: session.userId }, data: { passwordHash } }), ...cancelEmailChange(session.userId)]);
      await endSessions(session.userId, session.id);
      return reply.status(204).send();
    },
  );

  app.get(
    '/api/users/me/export',
    { config: { rateLimit: { max: 3, timeWindow: '1 hour', keyGenerator: userRateLimitKey } } },
    async (request, reply) => {
      const user = await requireUser(request, { allowBlocked: true });
      const data = await buildExport(user);
      return reply
        .header('content-type', 'application/json; charset=utf-8')
        .header('content-disposition', 'attachment; filename="sisoda-verilerim.json"')
        .send(JSON.stringify(data, null, 2));
    },
  );

  app.delete(
    '/api/users/me',
    { config: { rateLimit: { max: 5, timeWindow: '1 hour', keyGenerator: userRateLimitKey } } },
    async (request, reply) => {
      const user = await requireUser(request, { allowBlocked: true });
      const { password, code } = parse(deleteAccountSchema, request.body);
      if (!(await argon2.verify(user.passwordHash, password))) throw wrongPassword('password');
      await assertOwnsNoServers(user.id, 'Önce sunucularını devret veya sil');
      await requireTwoFactorCode(user, code);
      await deleteAccount(user, request.log);
      clearAuthCookies(reply);
      return reply.status(204).send();
    },
  );

  // Reversible: the account stays, every session ends, and the next login unfreezes it.
  app.post(
    '/api/users/me/deactivate',
    { config: { rateLimit: { max: 5, timeWindow: '1 hour', keyGenerator: userRateLimitKey } } },
    async (request, reply) => {
      const { user } = await requireSession(request, { allowBlocked: true });
      const { password, code } = parse(deleteAccountSchema, request.body);
      if (!(await argon2.verify(user.passwordHash, password))) throw wrongPassword('password');
      await assertOwnsNoServers(user.id, 'Hesabını dondurmadan önce sunucularını devret veya sil');
      await requireTwoFactorCode(user, code);
      await prisma.user.update({ where: { id: user.id }, data: { deactivatedAt: new Date() } });
      await endSessions(user.id, null);
      await disconnectUser(user.id, request.log);
      request.log.info({ userId: user.id }, 'account deactivated');
      clearAuthCookies(reply);
      return reply.status(204).send();
    },
  );

  // Without SMTP the new address can't be proven, so it applies at once, as at registration.
  app.post(
    '/api/users/me/email',
    { config: { rateLimit: { max: 5, timeWindow: '1 hour', keyGenerator: userRateLimitKey } } },
    async (request): Promise<MeResponse> => {
      const { user } = await requireSession(request, { allowBlocked: true });
      const { email, password, code } = parse(changeEmailSchema, request.body);
      if (!(await argon2.verify(user.passwordHash, password))) throw wrongPassword('password');
      await requireTwoFactorCode(user, code);
      if (email === user.email) throw new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { email: 'Bu zaten e-posta adresin.' });
      if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) throw emailTaken();
      await requireMailDomain(email);

      if (!mailEnabled) {
        try {
          return { user: await toMe(await prisma.user.update({ where: { id: user.id }, data: { email, pendingEmail: null } })) };
        } catch (error) {
          if (violatedUniqueIndex(error) === 'users_email_key') throw emailTaken();
          throw error;
        }
      }
      const updated = await prisma.user.update({ where: { id: user.id }, data: { pendingEmail: email } });
      const language = requestLanguage(request);
      try {
        await sendEmailChangeMail(email, user.username, await issueToken(user.id, 'CHANGE_EMAIL'), language);
      } catch (err) {
        request.log.error({ err }, 'email change mail failed');
        throw new ApiError(503, 'INTERNAL', 'E-posta gönderilemedi. Biraz sonra tekrar dene.');
      }
      await sendEmailChangeNotice(user.email, user.username, email, language).catch((err: unknown) =>
        request.log.error({ err }, 'email change notice failed'),
      );
      return { user: await toMe(updated) };
    },
  );

  app.delete('/api/users/me/email', async (request): Promise<MeResponse> => {
    const { user } = await requireSession(request, { allowBlocked: true });
    const [updated] = await prisma.$transaction(cancelEmailChange(user.id));
    return { user: await toMe(updated) };
  });

  app.post(
    '/api/auth/confirm-email-change',
    { config: { rateLimit: { max: 10, timeWindow: '1 hour', keyGenerator: ipKey } } },
    async (request, reply) => {
      const { token } = parse(tokenSchema, request.body);
      const userId = await consumeToken(token, 'CHANGE_EMAIL');
      const user = userId ? await prisma.user.findUnique({ where: { id: userId } }) : null;
      if (!user?.pendingEmail) throw invalidLink();
      try {
        // The link reached the new address, which proves it.
        await prisma.$transaction([
          prisma.user.update({ where: { id: user.id }, data: { email: user.pendingEmail, pendingEmail: null, emailVerifiedAt: new Date() } }),
          prisma.emailToken.deleteMany({ where: { userId: user.id, type: 'VERIFY_EMAIL', usedAt: null } }),
        ]);
      } catch (error) {
        if (violatedUniqueIndex(error) === 'users_email_key') throw emailTaken();
        throw error;
      }
      request.log.info({ userId: user.id }, 'email changed');
      return reply.status(204).send();
    },
  );

  app.get('/api/users/me/sessions', async (request): Promise<SessionsResponse> => {
    const current = await requireSession(request);
    const sessions = await prisma.session.findMany({
      where: { userId: current.userId, expiresAt: { gt: new Date() } },
      orderBy: { lastUsedAt: 'desc' },
    });
    return {
      sessions: sessions.map((s) => ({
        id: s.id,
        current: s.id === current.id,
        ...describeUserAgent(s.userAgent),
        createdAt: s.createdAt.toISOString(),
        lastActiveAt: s.lastUsedAt.toISOString(),
      })),
    };
  });

  app.delete('/api/users/me/sessions/:sessionId', async (request, reply) => {
    const current = await requireSession(request);
    const { sessionId } = parse(sessionParams, request.params);
    if (sessionId === current.id) throw new ApiError(400, 'VALIDATION', 'Bu cihazdan çıkmak için çıkış yap.');
    const { count } = await prisma.session.deleteMany({ where: { id: sessionId, userId: current.userId } });
    if (count === 0) throw new ApiError(404, 'NOT_FOUND', 'Oturum bulunamadı.');
    disconnectSession(sessionId);
    return reply.status(204).send();
  });

  app.delete('/api/users/me/sessions', async (request, reply) => {
    const current = await requireSession(request);
    await prisma.$transaction(cancelEmailChange(current.userId));
    await endSessions(current.userId, current.id);
    return reply.status(204).send();
  });
}

