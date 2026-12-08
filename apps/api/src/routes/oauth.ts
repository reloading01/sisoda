import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  OAUTH_ACCESS_TTL_SECONDS,
  OAUTH_CODE_TTL_SECONDS,
  oauthAuthorizeQuerySchema,
  oauthRevokeSchema,
  oauthTokenSchema,
  type OAuthApproveResponse,
  type OAuthAuthorizationsResponse,
  type OAuthAuthorizeInfo,
  type OAuthErrorResponse,
  type OAuthMeResponse,
  type OAuthScope,
  type OAuthServersResponse,
  type OAuthTokenResponse,
} from '@sisoda/shared';
import { activeBot, hashToken, ipKey, noteAuthFailure, requireUser, sameHash, toPublicUser } from '../auth.ts';
import { prisma, redis } from '../db.ts';
import { ApiError, parse } from '../errors.ts';
import { fileUrl } from '../files.ts';
import { mailEnabled } from '../mail.ts';
import type { User } from '../generated/prisma/client.ts';
import { getAuthz, permissionsIn } from '../permissions.ts';
import { addBotToServer, privilegedIntentNames } from './bots.ts';

const id = z.uuid({ error: 'Geçersiz kimlik.' });
const applicationParams = z.object({ applicationId: id });

// The bot scope adds the bot to a server; applications.commands comes with it. The rest are granted to tokens.
const INSTALL_SCOPES = new Set<OAuthScope>(['bot', 'applications.commands']);
const tokenLimit = { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: ipKey } };

type AuthorizeQuery = z.output<typeof oauthAuthorizeQuerySchema>;

interface StoredCode {
  botId: string;
  userId: string;
  scopes: OAuthScope[];
  redirectUri: string;
  codeChallenge: string | null;
}
const codeKey = (code: string) => `oauth-code:${hashToken(code)}`;

const invalid = (field: string, message: string) => new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { [field]: message });
const newSecret = () => randomBytes(32).toString('base64url');

// The application and the checked request; the same checks run when the page loads and on approval.
async function checkAuthorize(query: AuthorizeQuery, user: User) {
  const bot = await prisma.user.findFirst({
    where: { id: query.client_id, ...activeBot },
  });
  if (!bot) throw new ApiError(404, 'NOT_FOUND', 'Uygulama bulunamadı.');
  const install = query.scope.includes('bot');
  // Only the owner adds a private bot; anyone may sign in to a private application.
  if (install && !bot.botPublic && bot.botOwnerId !== user.id) throw new ApiError(404, 'NOT_FOUND', 'Uygulama bulunamadı.');
  const granted = query.scope.filter((s) => !INSTALL_SCOPES.has(s));
  if (granted.length > 0 && (query.response_type !== 'code' || !query.redirect_uri)) {
    throw invalid('response_type', 'Bu kapsamlar için response_type=code ve redirect_uri gerekli.');
  }
  if (query.redirect_uri && !bot.botRedirectUris.includes(query.redirect_uri)) {
    throw invalid('redirect_uri', 'Bu yönlendirme adresi uygulamada kayıtlı değil.');
  }
  if (query.code_challenge && query.code_challenge_method !== 'S256') throw invalid('code_challenge_method', 'Yalnızca S256 desteklenir.');
  return { bot, install, granted, redirectUri: query.redirect_uri ?? null };
}

function oauthError(reply: FastifyReply, status: number, error: OAuthErrorResponse['error'], description: string) {
  return reply.status(status).header('cache-control', 'no-store').send({ error, error_description: description } satisfies OAuthErrorResponse);
}

// HTTP Basic or client_id/client_secret fields. A public client (PKCE) sends client_id alone.
function clientCredentials(request: FastifyRequest, body: { client_id?: string | undefined; client_secret?: string | undefined }) {
  const header = request.headers.authorization;
  if (header?.startsWith('Basic ')) {
    const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
    const colon = decoded.indexOf(':');
    if (colon > 0) return { clientId: decodeURIComponent(decoded.slice(0, colon)), clientSecret: decodeURIComponent(decoded.slice(colon + 1)) };
  }
  return { clientId: body.client_id, clientSecret: body.client_secret };
}

async function loadClient(clientId: string | undefined, clientSecret: string | undefined) {
  if (!clientId || !z.uuid().safeParse(clientId).success) return null;
  const bot = await prisma.user.findFirst({ where: { id: clientId, ...activeBot } });
  if (!bot) return null;
  if (clientSecret === undefined) return { bot, confidential: false };
  return bot.botClientSecretHash && sameHash(bot.botClientSecretHash, hashToken(clientSecret)) ? { bot, confidential: true } : null;
}

async function issueTokens(botId: string, userId: string, scopes: OAuthScope[], replaceId?: string): Promise<OAuthTokenResponse> {
  const access = newSecret();
  const refresh = newSecret();
  const data = {
    accessTokenHash: hashToken(access),
    refreshTokenHash: hashToken(refresh),
    accessExpiresAt: new Date(Date.now() + OAUTH_ACCESS_TTL_SECONDS * 1000),
  };
  if (replaceId) await prisma.oAuthToken.update({ where: { id: replaceId }, data });
  else await prisma.oAuthToken.create({ data: { ...data, botId, userId, scopes } });
  return { access_token: access, token_type: 'Bearer', expires_in: OAUTH_ACCESS_TTL_SECONDS, refresh_token: refresh, scope: scopes.join(' ') };
}

// Authorization: Bearer <access token>; the scopes it was granted decide what it may read.
async function requireBearer(request: FastifyRequest, scope: OAuthScope | null) {
  const header = request.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const row = token
    ? await prisma.oAuthToken.findUnique({
        where: { accessTokenHash: hashToken(token) },
        include: { user: { include: { tagServer: { select: { id: true, tag: true } } } }, bot: { select: { id: true, username: true, avatarKey: true, suspendedAt: true } } },
      })
    : null;
  if (!row || row.accessExpiresAt <= new Date() || row.user.suspendedAt || row.bot.suspendedAt) {
    await noteAuthFailure(request);
    throw new ApiError(401, 'UNAUTHORIZED', 'Erişim anahtarı geçersiz ya da süresi dolmuş.');
  }
  if (scope && !row.scopes.includes(scope)) throw new ApiError(403, 'FORBIDDEN', `Bu işlem için "${scope}" kapsamı gerekli.`);
  return row;
}

export async function oauthRoutes(app: FastifyInstance) {
  // RFC 6749 clients send the token requests form-encoded.
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_request, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(body as string)));
  });

  app.get('/api/oauth2/authorize', async (request): Promise<OAuthAuthorizeInfo> => {
    const user = await requireUser(request);
    const query = parse(oauthAuthorizeQuerySchema, request.query);
    const { bot, granted, redirectUri } = await checkAuthorize(query, user);
    const existing = granted.length
      ? await prisma.oAuthToken.findFirst({ where: { botId: bot.id, userId: user.id, scopes: { hasEvery: granted } }, select: { id: true } })
      : null;
    return {
      application: { id: bot.id, user: toPublicUser({ ...bot, tagServer: null }), about: bot.about, termsUrl: bot.botTermsUrl, privacyUrl: bot.botPrivacyUrl },
      scopes: query.scope,
      redirectUri,
      privilegedIntents: privilegedIntentNames(bot.botPrivilegedIntents),
      alreadyAuthorized: existing !== null,
    };
  });

  app.post('/api/oauth2/authorize', { config: { rateLimit: { max: 20, timeWindow: '10 minutes' } } }, async (request): Promise<OAuthApproveResponse> => {
    const user = await requireUser(request);
    const query = parse(oauthAuthorizeQuerySchema, request.body);
    const { bot, install, granted, redirectUri } = await checkAuthorize(query, user);
    if (install) {
      if (!query.server_id) throw invalid('server_id', 'Bir sunucu seç.');
      await addBotToServer(user, query.server_id, bot.id, query.permissions, request.log);
    }
    if (!redirectUri) return { location: null };
    const location = new URL(redirectUri);
    if (granted.length > 0) {
      const code = newSecret();
      const stored: StoredCode = { botId: bot.id, userId: user.id, scopes: granted, redirectUri, codeChallenge: query.code_challenge ?? null };
      await redis.set(codeKey(code), JSON.stringify(stored), 'EX', OAUTH_CODE_TTL_SECONDS);
      location.searchParams.set('code', code);
    }
    if (query.state !== undefined) location.searchParams.set('state', query.state);
    if (install && query.server_id) location.searchParams.set('server_id', query.server_id);
    return { location: location.toString() };
  });

  app.post('/api/oauth2/token', { config: tokenLimit }, async (request, reply) => {
    const parsed = oauthTokenSchema.safeParse(request.body);
    if (!parsed.success) {
      const grant = (request.body as { grant_type?: unknown } | null)?.grant_type;
      if (typeof grant === 'string' && grant !== 'authorization_code' && grant !== 'refresh_token') {
        return oauthError(reply, 400, 'unsupported_grant_type', 'grant_type authorization_code ya da refresh_token olmalı.');
      }
      return oauthError(reply, 400, 'invalid_request', 'İstek eksik ya da hatalı.');
    }
    const input = parsed.data;
    const { clientId, clientSecret } = clientCredentials(request, input);
    const client = await loadClient(clientId, clientSecret);
    if (!client) {
      await noteAuthFailure(request);
      return oauthError(reply, 401, 'invalid_client', 'Uygulama kimliği ya da gizli anahtarı hatalı.');
    }

    if (input.grant_type === 'authorization_code') {
      const raw = await redis.getdel(codeKey(input.code));
      const stored = raw ? (JSON.parse(raw) as StoredCode) : null;
      if (!stored || stored.botId !== client.bot.id || stored.redirectUri !== input.redirect_uri) {
        return oauthError(reply, 400, 'invalid_grant', 'Kod geçersiz, kullanılmış ya da süresi dolmuş.');
      }
      if (stored.codeChallenge) {
        const challenge = input.code_verifier && createHash('sha256').update(input.code_verifier).digest('base64url');
        if (challenge !== stored.codeChallenge) return oauthError(reply, 400, 'invalid_grant', 'code_verifier eşleşmiyor.');
      } else if (!client.confidential) {
        return oauthError(reply, 401, 'invalid_client', 'PKCE kullanmayan uygulamalar gizli anahtarı göndermeli.');
      }
      const tokens = await issueTokens(stored.botId, stored.userId, stored.scopes);
      return reply.header('cache-control', 'no-store').send(tokens);
    }

    // An application with a secret must use it; only public (PKCE) clients refresh with the id alone.
    if (client.bot.botClientSecretHash && !client.confidential) {
      return oauthError(reply, 401, 'invalid_client', 'Bu uygulama gizli anahtarını göndermeli.');
    }
    const row = await prisma.oAuthToken.findUnique({ where: { refreshTokenHash: hashToken(input.refresh_token) } });
    if (!row || row.botId !== client.bot.id) return oauthError(reply, 400, 'invalid_grant', 'Yenileme anahtarı geçersiz.');
    const tokens = await issueTokens(row.botId, row.userId, row.scopes as OAuthScope[], row.id);
    return reply.header('cache-control', 'no-store').send(tokens);
  });

  // RFC 7009: answers 200 whether or not the token was valid.
  app.post('/api/oauth2/token/revoke', { config: tokenLimit }, async (request, reply) => {
    const parsed = oauthRevokeSchema.safeParse(request.body);
    if (!parsed.success) return oauthError(reply, 400, 'invalid_request', 'İstek eksik ya da hatalı.');
    const { clientId, clientSecret } = clientCredentials(request, parsed.data);
    const client = await loadClient(clientId, clientSecret);
    if (!client) {
      await noteAuthFailure(request);
      return oauthError(reply, 401, 'invalid_client', 'Uygulama kimliği ya da gizli anahtarı hatalı.');
    }
    const hash = hashToken(parsed.data.token);
    const row = await prisma.oAuthToken.findFirst({ where: { botId: client.bot.id, OR: [{ accessTokenHash: hash }, { refreshTokenHash: hash }] } });
    if (row) await prisma.oAuthToken.deleteMany({ where: { botId: row.botId, userId: row.userId } });
    return reply.status(200).send({});
  });

  app.get('/api/oauth2/@me', async (request): Promise<OAuthMeResponse> => {
    const row = await requireBearer(request, null);
    const scopes = row.scopes as OAuthScope[];
    const user = scopes.includes('identify')
      ? {
          ...toPublicUser(row.user),
          ...(scopes.includes('email') && { email: row.user.email, emailVerified: !mailEnabled || row.user.emailVerifiedAt !== null }),
        }
      : null;
    return {
      application: { id: row.bot.id, username: row.bot.username, avatarUrl: row.bot.avatarKey ? fileUrl(row.bot.avatarKey) : null },
      scopes,
      expires: row.accessExpiresAt.toISOString(),
      user,
    };
  });

  app.get('/api/oauth2/@me/servers', async (request): Promise<OAuthServersResponse> => {
    const row = await requireBearer(request, 'servers');
    const memberships = await prisma.serverMember.findMany({
      where: { userId: row.userId },
      select: { server: { select: { id: true, name: true, iconKey: true, ownerId: true } } },
      orderBy: { joinedAt: 'asc' },
    });
    const servers: OAuthServersResponse['servers'] = [];
    for (const { server } of memberships) {
      const authz = await getAuthz(server.id);
      servers.push({
        id: server.id,
        name: server.name,
        iconUrl: server.iconKey ? fileUrl(server.iconKey) : null,
        owner: server.ownerId === row.userId,
        permissions: (authz ? permissionsIn(authz, row.userId) : 0n).toString(),
      });
    }
    return { servers };
  });

  app.get('/api/oauth2/authorizations', async (request): Promise<OAuthAuthorizationsResponse> => {
    const user = await requireUser(request);
    const rows = await prisma.oAuthToken.findMany({
      where: { userId: user.id },
      include: { bot: true },
      orderBy: { createdAt: 'asc' },
    });
    const byApp = new Map<string, OAuthAuthorizationsResponse['authorizations'][number]>();
    for (const row of rows) {
      const current = byApp.get(row.botId);
      const scopes = [...new Set([...(current?.scopes ?? []), ...(row.scopes as OAuthScope[])])];
      byApp.set(row.botId, { application: toPublicUser({ ...row.bot, tagServer: null }), scopes, createdAt: (current?.createdAt ?? row.createdAt.toISOString()) });
    }
    return { authorizations: [...byApp.values()] };
  });

  app.delete('/api/oauth2/authorizations/:applicationId', async (request, reply) => {
    const user = await requireUser(request);
    const { applicationId } = parse(applicationParams, request.params);
    await prisma.oAuthToken.deleteMany({ where: { userId: user.id, botId: applicationId } });
    return reply.status(204).send();
  });
}
