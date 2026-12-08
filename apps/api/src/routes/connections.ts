import { randomBytes } from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  connectionProviders,
  lastfmConnectSchema,
  updateConnectionSchema,
  type ConnectionProvider,
  type ConnectionsResponse,
  type ConnectionStartResponse,
} from '@sisoda/shared';
import { perUserLimit, requireUser } from '../auth.ts';
import {
  availableProviders,
  encryptToken,
  lastfmEnabled,
  lastfmProfile,
  lastfmUserBackoffKey,
  lastfmUserGone,
  refreshLastfm,
  spotifyBasicAuth,
  startListeningPolls,
  toConnection,
} from '../connections.ts';
import { prisma, redis } from '../db.ts';
import { env, isLeader } from '../env.ts';
import { ApiError, parse } from '../errors.ts';
import { clearListening } from '../presence.ts';

const providerParams = z.object({
  provider: z
    .string()
    .transform((value) => value.toUpperCase())
    .pipe(z.enum(connectionProviders)),
});

// The provider sends the user back to this web page, which hands the answer to /finish with the
// session cookie; a state minted for one account can't be finished by another.
const callbackUrl = (provider: ConnectionProvider) => `${env.PUBLIC_URL}/app/settings/connections/callback/${provider.toLowerCase()}`;
const stateKey = (state: string) => `connect-state:${state}`;
const STATE_SECONDS = 10 * 60;

const failed = () => new ApiError(400, 'VALIDATION', 'Bağlantı kurulamadı. Tekrar dene.');
const notAvailable = () => new ApiError(404, 'NOT_FOUND', 'Bu bağlantı şu an kullanılamıyor.');

interface Linked {
  providerUserId: string;
  name: string;
  url: string | null;
  refreshToken?: string;
}

async function json(res: Response) {
  if (!res.ok) throw failed();
  return (await res.json()) as unknown;
}

async function linkSpotify(code: string): Promise<Linked> {
  const token = z.object({ access_token: z.string(), refresh_token: z.string() }).parse(
    await json(
      await fetch('https://accounts.spotify.com/api/token', {
        method: 'POST',
        headers: { authorization: spotifyBasicAuth(), 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: callbackUrl('SPOTIFY') }),
        signal: AbortSignal.timeout(5_000),
      }),
    ),
  );
  const profile = z
    .object({ id: z.string(), display_name: z.string().nullable().optional(), external_urls: z.object({ spotify: z.string().optional() }) })
    .parse(await json(await fetch('https://api.spotify.com/v1/me', { headers: { authorization: `Bearer ${token.access_token}` }, signal: AbortSignal.timeout(5_000) })));
  return {
    providerUserId: profile.id,
    name: (profile.display_name || profile.id).slice(0, 100),
    url: profile.external_urls.spotify?.startsWith('https://open.spotify.com/') ? profile.external_urls.spotify : null,
    refreshToken: token.refresh_token,
  };
}

async function linkGithub(code: string, log: FastifyBaseLogger): Promise<Linked> {
  const token = z.object({ access_token: z.string() }).safeParse(
    await json(
      await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, code, redirect_uri: callbackUrl('GITHUB') }),
        signal: AbortSignal.timeout(5_000),
      }),
    ),
  );
  if (!token.success) throw failed();
  const headers = { authorization: `Bearer ${token.data.access_token}`, accept: 'application/vnd.github+json', 'user-agent': 'Sisoda' };
  const profile = z
    .object({ id: z.number(), login: z.string(), html_url: z.string() })
    .parse(await json(await fetch('https://api.github.com/user', { headers, signal: AbortSignal.timeout(5_000) })));
  // Only the public login is kept, so the token is handed back at once.
  fetch(`https://api.github.com/applications/${env.GITHUB_CLIENT_ID}/token`, {
    method: 'DELETE',
    headers: {
      authorization: `Basic ${Buffer.from(`${env.GITHUB_CLIENT_ID}:${env.GITHUB_CLIENT_SECRET}`).toString('base64')}`,
      accept: 'application/vnd.github+json',
      'user-agent': 'Sisoda',
    },
    body: JSON.stringify({ access_token: token.data.access_token }),
    signal: AbortSignal.timeout(5_000),
  }).then(
    (res) => res.ok || log.warn({ status: res.status }, 'revoking the GitHub token failed'),
    (err: unknown) => log.warn({ err }, 'revoking the GitHub token failed'),
  );
  return {
    providerUserId: String(profile.id),
    name: profile.login,
    url: profile.html_url.startsWith('https://github.com/') ? profile.html_url : null,
  };
}

const STEAM_LOGIN = 'https://steamcommunity.com/openid/login';
const OPENID_NS = 'http://specs.openid.net/auth/2.0';

// OpenID 2.0: Steam signs the answer; asking it back with check_authentication proves the signature.
async function linkSteam(params: Record<string, string>, state: string): Promise<Linked> {
  if (params['openid.mode'] !== 'id_res' || params['openid.op_endpoint'] !== STEAM_LOGIN) throw failed();
  const returnTo = new URL(params['openid.return_to'] ?? '', env.PUBLIC_URL);
  if (`${returnTo.origin}${returnTo.pathname}` !== callbackUrl('STEAM') || returnTo.searchParams.get('state') !== state) throw failed();
  const steamId = /^https:\/\/steamcommunity\.com\/openid\/id\/(\d{17})$/.exec(params['openid.claimed_id'] ?? '')?.[1];
  if (!steamId || params['openid.identity'] !== params['openid.claimed_id']) throw failed();
  // Steam vouches only for the fields it signed, so the ones we rely on must be among them.
  const signed = new Set((params['openid.signed'] ?? '').split(','));
  if (!['op_endpoint', 'claimed_id', 'identity', 'return_to', 'response_nonce'].every((field) => signed.has(field))) throw failed();
  const check = new URLSearchParams(Object.entries(params).filter(([key]) => key.startsWith('openid.')));
  check.set('openid.mode', 'check_authentication');
  const res = await fetch(STEAM_LOGIN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: check,
    signal: AbortSignal.timeout(5_000),
  });
  if (!res.ok || !/^is_valid:true$/m.test(await res.text())) throw failed();
  const url = `https://steamcommunity.com/profiles/${steamId}`;
  // The public profile XML names the account without a Web API key; the id stands in if it fails.
  const xml = await fetch(`${url}/?xml=1`, { signal: AbortSignal.timeout(5_000) })
    .then((r) => (r.ok ? r.text() : ''))
    .catch(() => '');
  const name = /<steamID><!\[CDATA\[(.*?)\]\]><\/steamID>/s.exec(xml)?.[1]?.trim();
  return { providerUserId: steamId, name: (name || steamId).slice(0, 100), url };
}

function startUrl(provider: Exclude<ConnectionProvider, 'LASTFM'>, state: string) {
  switch (provider) {
    case 'SPOTIFY': {
      const url = new URL('https://accounts.spotify.com/authorize');
      url.search = new URLSearchParams({
        client_id: env.SPOTIFY_CLIENT_ID,
        response_type: 'code',
        redirect_uri: callbackUrl('SPOTIFY'),
        scope: 'user-read-currently-playing',
        state,
      }).toString();
      return url.toString();
    }
    case 'GITHUB': {
      const url = new URL('https://github.com/login/oauth/authorize');
      url.search = new URLSearchParams({ client_id: env.GITHUB_CLIENT_ID, redirect_uri: callbackUrl('GITHUB'), scope: '', state, allow_signup: 'false' }).toString();
      return url.toString();
    }
    case 'STEAM': {
      const returnTo = `${callbackUrl('STEAM')}?state=${state}`;
      const url = new URL(STEAM_LOGIN);
      url.search = new URLSearchParams({
        'openid.ns': OPENID_NS,
        'openid.mode': 'checkid_setup',
        'openid.return_to': returnTo,
        'openid.realm': env.PUBLIC_URL,
        'openid.identity': `${OPENID_NS}/identifier_select`,
        'openid.claimed_id': `${OPENID_NS}/identifier_select`,
      }).toString();
      return url.toString();
    }
  }
}

const finishBody = z.object({ params: z.record(z.string().max(100), z.string().max(2048)) });

export async function connectionRoutes(app: FastifyInstance) {
  if (isLeader) {
    const stopPolling = startListeningPolls(app.log);
    app.addHook('onClose', async () => stopPolling());
  }

  // Last.fm links by name, not through a sign-in page.
  const enabled = (provider: ConnectionProvider): provider is Exclude<ConnectionProvider, 'LASTFM'> =>
    provider !== 'LASTFM' && availableProviders().includes(provider);

  app.get('/api/connections', async (request): Promise<ConnectionsResponse> => {
    const user = await requireUser(request);
    const rows = await prisma.userConnection.findMany({ where: { userId: user.id }, orderBy: { provider: 'asc' } });
    return { available: availableProviders(), connections: rows.map(toConnection) };
  });

  app.post('/api/connections/:provider/start', { config: perUserLimit(10, '10 minutes') }, async (request): Promise<ConnectionStartResponse> => {
    const user = await requireUser(request);
    if (user.isBot) throw new ApiError(403, 'FORBIDDEN', 'Botlar hesap bağlayamaz.');
    const { provider } = parse(providerParams, request.params);
    if (!enabled(provider)) throw notAvailable();
    const state = randomBytes(24).toString('base64url');
    await redis.set(stateKey(state), JSON.stringify({ userId: user.id, provider }), 'EX', STATE_SECONDS);
    return { url: startUrl(provider, state) };
  });

  app.post('/api/connections/:provider/finish', { config: perUserLimit(10, '10 minutes') }, async (request) => {
    const user = await requireUser(request);
    const { provider } = parse(providerParams, request.params);
    if (!enabled(provider)) throw notAvailable();
    const { params } = parse(finishBody, request.body);
    const state = params.state ?? '';
    const saved = state ? await redis.getdel(stateKey(state)) : null;
    const started = saved ? z.object({ userId: z.string(), provider: z.enum(connectionProviders) }).safeParse(JSON.parse(saved)) : null;
    if (!started?.success || started.data.userId !== user.id || started.data.provider !== provider) {
      throw new ApiError(400, 'VALIDATION', 'Bağlantı isteğinin süresi doldu. Tekrar dene.');
    }
    let linked: Linked;
    try {
      if (provider === 'STEAM') linked = await linkSteam(params, state);
      else if (!params.code) throw failed();
      else linked = provider === 'SPOTIFY' ? await linkSpotify(params.code) : await linkGithub(params.code, request.log);
    } catch (err) {
      if (err instanceof ApiError) throw err;
      request.log.warn({ err, provider }, 'linking a connection failed');
      throw failed();
    }
    const data = {
      providerUserId: linked.providerUserId,
      name: linked.name,
      url: linked.url,
      refreshToken: linked.refreshToken ? encryptToken(linked.refreshToken, user.id) : null,
    };
    const row = await prisma.userConnection.upsert({
      where: { userId_provider: { userId: user.id, provider } },
      create: { userId: user.id, provider, ...data },
      update: data,
    });
    if (provider === 'SPOTIFY') await redis.del(`spotify:token:${user.id}`);
    return { connection: toConnection(row) };
  });

  app.patch('/api/connections/:provider', { config: perUserLimit(30, '1 minute') }, async (request) => {
    const user = await requireUser(request);
    const { provider } = parse(providerParams, request.params);
    const input = parse(updateConnectionSchema, request.body);
    const existing = await prisma.userConnection.findUnique({ where: { userId_provider: { userId: user.id, provider } } });
    if (!existing) throw new ApiError(404, 'NOT_FOUND', 'Bağlantı bulunamadı.');
    const row = await prisma.userConnection.update({ where: { id: existing.id }, data: input });
    if (!row.showActivity && provider === 'SPOTIFY') await clearListening('spotify', user.id, request.log);
    if (!row.showActivity && provider === 'LASTFM') await clearListening('lastfm', user.id, request.log);
    return { connection: toConnection(row) };
  });

  app.post('/api/connections/lastfm', { config: perUserLimit(10, '10 minutes') }, async (request) => {
    const user = await requireUser(request);
    if (user.isBot) throw new ApiError(403, 'FORBIDDEN', 'Botlar hesap bağlayamaz.');
    if (!lastfmEnabled) throw notAvailable();
    const { username } = parse(lastfmConnectSchema, request.body);
    let profile: Awaited<ReturnType<typeof lastfmProfile>>;
    try {
      profile = await lastfmProfile(username);
    } catch (err) {
      if (lastfmUserGone(err)) throw new ApiError(404, 'NOT_FOUND', 'Bu adla bir Last.fm hesabı bulunamadı.');
      request.log.warn({ err }, 'looking up a Last.fm user failed');
      throw failed();
    }
    const data = { providerUserId: profile.name.toLowerCase(), name: profile.name, url: profile.url, refreshToken: null };
    const row = await prisma.userConnection.upsert({
      where: { userId_provider: { userId: user.id, provider: 'LASTFM' } },
      create: { userId: user.id, provider: 'LASTFM', ...data },
      update: data,
    });
    // Show the song right away instead of on the next poll.
    if (row.showActivity && user.shareActivity) {
      await redis.del(lastfmUserBackoffKey(user.id));
      await refreshLastfm(user.id, row.name, request.log).catch((err: unknown) => request.log.warn({ err }, 'reading Last.fm now playing failed'));
    }
    return { connection: toConnection(row) };
  });

  app.delete('/api/connections/:provider', async (request, reply) => {
    const user = await requireUser(request);
    const { provider } = parse(providerParams, request.params);
    await prisma.userConnection.deleteMany({ where: { userId: user.id, provider } });
    if (provider === 'SPOTIFY') {
      await redis.del(`spotify:token:${user.id}`);
      await clearListening('spotify', user.id, request.log);
    }
    if (provider === 'LASTFM') await clearListening('lastfm', user.id, request.log);
    return reply.status(204).send();
  });
}
