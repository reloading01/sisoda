import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { CookieSerializeOptions } from '@fastify/cookie';
import type { JWT } from '@fastify/jwt';
import { isMinor, readAppearance, skinTones, TERMS_VERSION, type Birthday, type CustomStatus, type DndSchedule, type Me, type ProfileLink, type PublicUser, type SkinTone, type UserPreferences } from '@sisoda/shared';
import { prisma, redis, secondsLeft } from './db.ts';
import { ApiError, rateLimited, unauthorized } from './errors.ts';
import { fileUrl } from './files.ts';
import { noteDevice } from './devices.ts';
import { mailEnabled } from './mail.ts';
import type { Prisma, User } from './generated/prisma/client.ts';

declare module '@fastify/jwt' {
  interface FastifyJWT {
    namespaces: 'access' | 'refresh';
  }
}

interface AccessClaims {
  sub: string;
  sid: string;
}

interface RefreshClaims {
  sid: string;
  jti: string;
}

export const ACCESS_TTL_SECONDS = 15 * 60;
export const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60;
export const ACCESS_COOKIE = 'sisoda_at';
const REFRESH_COOKIE = 'sisoda_rt';
const REFRESH_COOKIE_PATH = '/api/auth';

const baseCookie: CookieSerializeOptions = { httpOnly: true, secure: true, sameSite: 'strict' };

// sha256 hex of a secret: refresh token ids, bot tokens, webhook tokens.
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export const refreshExpiry = () => new Date(Date.now() + REFRESH_TTL_SECONDS * 1000);

export function setAuthCookies(reply: FastifyReply, userId: string, sessionId: string, jti: string) {
  const { access, refresh } = reply.server.jwt;
  reply.setCookie(ACCESS_COOKIE, access.sign({ sub: userId, sid: sessionId } satisfies AccessClaims), {
    ...baseCookie,
    path: '/',
    maxAge: ACCESS_TTL_SECONDS,
  });
  reply.setCookie(REFRESH_COOKIE, refresh.sign({ sid: sessionId, jti } satisfies RefreshClaims), {
    ...baseCookie,
    path: REFRESH_COOKIE_PATH,
    maxAge: REFRESH_TTL_SECONDS,
  });
}

export function clearAuthCookies(reply: FastifyReply) {
  reply.clearCookie(ACCESS_COOKIE, { ...baseCookie, path: '/' });
  reply.clearCookie(REFRESH_COOKIE, { ...baseCookie, path: REFRESH_COOKIE_PATH });
}

// Signing in also unfreezes an account the user deactivated.
export async function startSession(request: FastifyRequest, reply: FastifyReply, user: User) {
  const jti = randomUUID();
  if (user.deactivatedAt) await prisma.user.update({ where: { id: user.id }, data: { deactivatedAt: null } });
  await noteDevice(request, reply, user);
  const session = await prisma.session.create({
    data: {
      userId: user.id,
      tokenHash: hashToken(jti),
      userAgent: request.headers['user-agent']?.slice(0, 512) ?? null,
      expiresAt: refreshExpiry(),
    },
  });
  setAuthCookies(reply, user.id, session.id, jti);
}

function suspensionError(user: Pick<User, 'suspensionReason' | 'suspendedUntil'>) {
  const error = new ApiError(403, 'ACCOUNT_SUSPENDED', 'Hesabın askıya alındı.');
  error.suspension = { reason: user.suspensionReason, until: user.suspendedUntil?.toISOString() ?? null };
  return error;
}

// Throws while an admin suspension runs; one that has run out is lifted on the way.
export async function assertNotSuspended(user: User) {
  if (!user.suspendedAt) return;
  if (user.suspendedUntil && user.suspendedUntil <= new Date()) {
    await prisma.user.update({ where: { id: user.id }, data: { suspendedAt: null, suspensionReason: null, suspendedUntil: null } });
    return;
  }
  throw suspensionError(user);
}

export function readRefreshClaims(request: FastifyRequest): RefreshClaims | null {
  const token = request.cookies[REFRESH_COOKIE];
  if (!token) return null;
  try {
    return request.server.jwt.refresh.verify<RefreshClaims>(token);
  } catch {
    return null;
  }
}

// Checks the session row too, so logout and password resets revoke access tokens immediately.
export async function sessionFromAccessToken(jwt: JWT, token: string | undefined) {
  if (!token) return null;
  let claims: AccessClaims;
  try {
    claims = jwt.verify<AccessClaims>(token);
  } catch {
    return null;
  }
  const session = await prisma.session.findUnique({ where: { id: claims.sid }, include: { user: true } });
  if (!session || session.userId !== claims.sub || session.expiresAt <= new Date() || session.user.suspendedAt) return null;
  return session;
}

// Why this account may not use the app yet; null when it may. Shared by HTTP routes and the
// socket handshake so both refuse the same users.
export function accountBlock(user: User): ApiError | null {
  if (user.isBot) return null;
  if (mailEnabled && user.emailVerifiedAt === null) {
    return new ApiError(403, 'EMAIL_NOT_VERIFIED', 'E-posta adresini doğrulaman gerekiyor.');
  }
  if (user.termsVersion !== TERMS_VERSION) {
    return new ApiError(403, 'TERMS_NOT_ACCEPTED', 'Devam etmek için güncel şartları kabul etmelisin.');
  }
  return null;
}

// Cookie sessions only: bots have none, so routes that need the session (password change) refuse them.
// allowBlocked: for the few routes an unverified user or one with outdated terms still needs
// (own profile, accepting terms, resending mail, password, export, account deletion).
export async function requireSession(request: FastifyRequest, options: { allowBlocked?: boolean } = {}) {
  const session = await sessionFromAccessToken(request.server.jwt.access, request.cookies[ACCESS_COOKIE]);
  if (!session) throw unauthorized();
  const block = options.allowBlocked ? null : accountBlock(session.user);
  if (block) throw block;
  return session;
}

export const sameHash = (a: string, b: string) => timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));

// Bot tokens are `<botUserId>.<secret>`; only the sha256 of the whole token is stored.
const BOT_TOKEN = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.[\w-]{20,128}$/;

const botTokenOf = (request: FastifyRequest) => {
  const header = request.headers.authorization;
  return header?.startsWith('Bot ') ? header.slice(4).trim() : undefined;
};

export async function botFromToken(token: string) {
  const botId = BOT_TOKEN.exec(token)?.[1];
  if (!botId) return null;
  const row = await prisma.user.findUnique({ where: { id: botId }, include: { botOwner: { select: { suspendedAt: true } } } });
  if (!row) return null;
  const { botOwner, ...bot } = row;
  const valid = bot.isBot && !!bot.botTokenHash && sameHash(bot.botTokenHash, hashToken(token));
  return valid && !bot.suspendedAt && !botOwner?.suspendedAt ? bot : null;
}

// Bot tokens and webhook URLs are long random secrets; this only slows down an IP that keeps guessing.
// Checked after a failed attempt, so a valid secret from a busy IP keeps working.
const AUTH_FAILURES_PER_IP = 30;
const AUTH_FAILURE_WINDOW_SECONDS = 10 * 60;
const failureKey = (request: FastifyRequest) => `sisoda-rl-authfail:${request.ip}`;

export async function noteAuthFailure(request: FastifyRequest) {
  const key = failureKey(request);
  const failures = await redis.incr(key);
  if (failures === 1) await redis.expire(key, AUTH_FAILURE_WINDOW_SECONDS);
  if (failures > AUTH_FAILURES_PER_IP) throw rateLimited(await secondsLeft(key));
}

// Account-level routes a bot may not use: its owner manages it from the developer page, and bots
// have no friends, DMs or invites of their own. Matched against the route pattern.
const botRefusedPrefixes = ['/api/relationships', '/api/blocks', '/api/dms', '/api/bots', '/api/admin', '/api/push', '/api/oauth2'];
const botRefusedRoutes = new Set([
  'POST /api/servers',
  'POST /api/servers/:serverId/bots',
  'POST /api/channels/:channelId/interactions',
  'POST /api/invites/:code/accept',
  'POST /api/discovery/:serverId/join',
  'POST /api/users/me/accept-terms',
  'POST /api/auth/resend-verification',
  'GET /api/users/me/export',
  'DELETE /api/users/me',
  'PUT /api/users/me/avatar',
  'DELETE /api/users/me/avatar',
  'PUT /api/users/me/banner',
  'DELETE /api/users/me/banner',
  'PUT /api/servers/:serverId/owner',
]);

// /api/bots/@me/... is the bot's own corner of /api/bots.
function botRefused(request: FastifyRequest) {
  const url = request.routeOptions.url ?? '';
  if (url.startsWith('/api/bots/@me/')) return false;
  return botRefusedPrefixes.some((prefix) => url.startsWith(prefix)) || botRefusedRoutes.has(`${request.method} ${url}`);
}

export async function requireUser(request: FastifyRequest, options: { allowBlocked?: boolean } = {}): Promise<User> {
  const token = botTokenOf(request);
  if (token === undefined) return (await requireSession(request, options)).user;
  const user = await botFromToken(token);
  if (!user) {
    await noteAuthFailure(request);
    throw new ApiError(401, 'UNAUTHORIZED', 'Bot anahtarı geçersiz.');
  }
  if (botRefused(request)) throw new ApiError(403, 'FORBIDDEN', 'Botlar bu işlemi yapamaz.');
  return user;
}

export async function requireBot(request: FastifyRequest): Promise<User> {
  const user = await requireUser(request);
  if (!user.isBot) throw new ApiError(403, 'FORBIDDEN', 'Bu işlem yalnızca bot anahtarıyla yapılabilir.');
  return user;
}

export async function requireAdmin(request: FastifyRequest): Promise<User> {
  const user = await requireUser(request);
  if (!user.isAdmin) throw new ApiError(403, 'FORBIDDEN', 'Bu işlem için yetkin yok.');
  return user;
}

// A bot that may act: neither it nor its owner is suspended.
export const activeBot = { isBot: true, suspendedAt: null, botOwner: { suspendedAt: null } } satisfies Prisma.UserWhereInput;

export const publicUserSelect = {
  id: true,
  username: true,
  displayName: true,
  avatarKey: true,
  isBot: true,
  tagServer: { select: { id: true, tag: true } },
} satisfies Prisma.UserSelect;

export const toPublicUser = (
  user: Pick<User, 'id' | 'username' | 'displayName' | 'avatarKey' | 'isBot'> & { tagServer: { id: string; tag: string | null } | null },
): PublicUser => ({
  id: user.id,
  username: user.username,
  displayName: user.displayName,
  avatarUrl: user.avatarKey ? fileUrl(user.avatarKey) : null,
  bot: user.isBot,
  tag: user.tagServer?.tag ? { serverId: user.tagServer.id, text: user.tagServer.tag } : null,
});

// For a full user row (no relations loaded), e.g. the signed-in user.
export async function loadPublicUser(userId: string) {
  return toPublicUser(await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: publicUserSelect }));
}

// An expired custom status reads as none even before the sweep clears it.
export function customStatusOf(user: Pick<User, 'customStatus' | 'customStatusExpiresAt'>): CustomStatus | null {
  if (user.customStatus === null) return null;
  if (user.customStatusExpiresAt && user.customStatusExpiresAt <= new Date()) return null;
  return { text: user.customStatus, expiresAt: user.customStatusExpiresAt?.toISOString() ?? null };
}

export const toMe = async (user: User): Promise<Me> => ({
  ...toPublicUser({
    ...user,
    tagServer: user.tagServerId ? await prisma.server.findUnique({ where: { id: user.tagServerId }, select: { id: true, tag: true } }) : null,
  }),
  email: user.email,
  isAdmin: user.isAdmin,
  createdAt: user.createdAt.toISOString(),
  status: user.status,
  customStatus: customStatusOf(user),
  emailVerified: !mailEnabled || user.emailVerifiedAt !== null,
  termsAccepted: user.termsVersion === TERMS_VERSION,
  twoFactorEnabled: user.twoFactorEnabledAt !== null,
  pendingEmail: user.pendingEmail,
  friendRequestPrivacy: user.friendRequestPrivacy,
  profileVisibility: user.profileVisibility,
  allowClips: user.allowClips,
  dndSchedule: dndScheduleOf(user),
  about: user.about,
  ...profileFields(user),
  tagServerId: user.tagServerId,
  ageConfirmed: user.ageConfirmedAt !== null,
  birthYear: user.birthYear,
  minor: isMinor(user.birthYear),
  birthday: birthdayOf(user),
  birthdayVisible: user.birthdayVisible,
  trustedDomains: user.trustedDomains,
  preferences: toPreferences(user),
});

export const toPreferences = (
  user: Pick<
    User,
    | 'emojiSkinTone'
    | 'notifyFriendOnline'
    | 'highlightDigest'
    | 'notificationPreview'
    | 'shareActivity'
    | 'sendTyping'
    | 'showVoiceStatus'
    | 'allowGroupDms'
    | 'allowCalls'
    | 'allowServerInvites'
    | 'suppressEveryone'
    | 'suppressRoles'
    | 'emailNewLogin'
    | 'emailEventReminders'
    | 'appearance'
  >,
): UserPreferences => ({
  emojiSkinTone: (skinTones as readonly string[]).includes(user.emojiSkinTone) ? (user.emojiSkinTone as SkinTone) : 'none',
  notifyFriendOnline: user.notifyFriendOnline,
  highlightDigest: user.highlightDigest,
  notificationPreview: user.notificationPreview,
  shareActivity: user.shareActivity,
  sendTyping: user.sendTyping,
  showVoiceStatus: user.showVoiceStatus,
  allowGroupDms: user.allowGroupDms,
  allowCalls: user.allowCalls,
  allowServerInvites: user.allowServerInvites,
  suppressEveryone: user.suppressEveryone,
  suppressRoles: user.suppressRoles,
  emailNewLogin: user.emailNewLogin,
  emailEventReminders: user.emailEventReminders,
  appearance: readAppearance(user.appearance),
});

export const birthdayOf = (user: Pick<User, 'birthdayDay' | 'birthdayMonth'>): Birthday | null =>
  user.birthdayDay !== null && user.birthdayMonth !== null ? { day: user.birthdayDay, month: user.birthdayMonth } : null;

export function dndScheduleOf(user: Pick<User, 'dndStart' | 'dndEnd' | 'dndTimeZone'>): DndSchedule | null {
  if (user.dndStart === null || user.dndEnd === null || user.dndTimeZone === null) return null;
  return { start: user.dndStart, end: user.dndEnd, timeZone: user.dndTimeZone };
}

// The parts of a profile beyond PublicUser that the card shows; the links column only ever holds
// profileLinksSchema output.
export const profileFields = (user: Pick<User, 'pronouns' | 'bannerKey' | 'bannerColor' | 'themePrimary' | 'themeAccent' | 'profileLinks'>) => ({
  pronouns: user.pronouns,
  bannerUrl: user.bannerKey ? fileUrl(user.bannerKey) : null,
  bannerColor: user.bannerColor,
  theme: user.themePrimary && user.themeAccent ? { primary: user.themePrimary, accent: user.themeAccent } : null,
  links: user.profileLinks as unknown as ProfileLink[],
});

export const ipKey = (request: FastifyRequest) => request.ip;

// Per-user rate limit key; runs before the handler, so it verifies the token itself and falls
// back to the IP (the handler then rejects the request as unauthenticated anyway).
export async function userRateLimitKey(request: FastifyRequest) {
  // Keyed by the token itself: the bot id in it is public, so it must not pick another bot's bucket.
  // A token that doesn't check out stays on the IP, or each made-up header would get a fresh bucket.
  const botToken = botTokenOf(request);
  if (botToken && (await botFromToken(botToken))) return `bot:${hashToken(botToken).slice(0, 32)}`;
  const token = request.cookies[ACCESS_COOKIE];
  if (token) {
    try {
      return `user:${request.server.jwt.access.verify<AccessClaims>(token).sub}`;
    } catch {
      return request.ip;
    }
  }
  return request.ip;
}

export const perUserLimit = (max: number, timeWindow: string) => ({ rateLimit: { max, timeWindow, keyGenerator: userRateLimitKey } });
