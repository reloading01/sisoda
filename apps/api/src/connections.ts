import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import type { Activity, Connection, ConnectionProvider } from '@sisoda/shared';
import { prisma, redis } from './db.ts';
import { env } from './env.ts';
import type { UserConnection } from './generated/prisma/client.ts';
import { clearListening, connectedUserIds, setListening } from './presence.ts';

const spotifyEnabled = env.SPOTIFY_CLIENT_ID !== '' && env.SPOTIFY_CLIENT_SECRET !== '';
const githubEnabled = env.GITHUB_CLIENT_ID !== '' && env.GITHUB_CLIENT_SECRET !== '';
export const lastfmEnabled = env.LASTFM_API_KEY !== '';

export const availableProviders = (): ConnectionProvider[] => [
  ...(spotifyEnabled ? (['SPOTIFY'] as const) : []),
  'STEAM',
  ...(githubEnabled ? (['GITHUB'] as const) : []),
  ...(lastfmEnabled ? (['LASTFM'] as const) : []),
];

export const toConnection = (row: UserConnection): Connection => ({
  provider: row.provider,
  name: row.name,
  url: row.url,
  visible: row.visible,
  showActivity: row.showActivity,
});

// Refresh tokens are only good together with the client secret, so the key comes from it: a new
// secret leaves old tokens unreadable, and those users link again.
const tokenKey = () => Buffer.from(hkdfSync('sha256', env.SPOTIFY_CLIENT_SECRET, '', 'sisoda-spotify-refresh-token', 32));

export function encryptToken(token: string, userId: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', tokenKey(), iv).setAAD(Buffer.from(userId));
  const data = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((part) => part.toString('base64url')).join('.');
}

function decryptToken(stored: string, userId: string) {
  const [iv, tag, data] = stored.split('.').map((part) => Buffer.from(part, 'base64url'));
  if (!iv || !tag || !data) throw new Error('Malformed stored token');
  const decipher = createDecipheriv('aes-256-gcm', tokenKey(), iv).setAAD(Buffer.from(userId)).setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

export const spotifyBasicAuth = () => `Basic ${Buffer.from(`${env.SPOTIFY_CLIENT_ID}:${env.SPOTIFY_CLIENT_SECRET}`).toString('base64')}`;

const tokenResponse = z.object({ access_token: z.string(), expires_in: z.number(), refresh_token: z.string().optional() });

async function spotifyAccessToken(row: UserConnection, log: FastifyBaseLogger) {
  const cacheKey = `spotify:token:${row.userId}`;
  const cached = await redis.get(cacheKey);
  if (cached) return cached;
  if (!row.refreshToken) return null;
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { authorization: spotifyBasicAuth(), 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: decryptToken(row.refreshToken, row.userId) }),
    signal: AbortSignal.timeout(5_000),
  });
  if (res.status === 400) {
    // invalid_grant: the user removed access on Spotify's side; stop polling until they link again.
    log.info({ userId: row.userId }, 'spotify refresh token rejected; dropping it');
    await prisma.userConnection.update({ where: { id: row.id }, data: { refreshToken: null } });
    return null;
  }
  if (!res.ok) throw new Error(`Spotify token refresh answered ${res.status}`);
  const token = tokenResponse.parse(await res.json());
  if (token.refresh_token) {
    await prisma.userConnection.update({ where: { id: row.id }, data: { refreshToken: encryptToken(token.refresh_token, row.userId) } });
  }
  await redis.set(cacheKey, token.access_token, 'EX', Math.max(60, token.expires_in - 60));
  return token.access_token;
}

const playingResponse = z.object({
  is_playing: z.boolean(),
  progress_ms: z.number().nullable(),
  currently_playing_type: z.string(),
  item: z
    .object({
      name: z.string(),
      duration_ms: z.number(),
      external_urls: z.object({ spotify: z.string().optional() }).optional(),
      artists: z.array(z.object({ name: z.string() })).optional(),
      album: z.object({ name: z.string() }).optional(),
    })
    .nullable(),
});

const POLL_MS = 30_000;
const LISTENING_TTL_SECONDS = 90;
const backoffKey = 'spotify:backoff';

type Listening = Extract<Activity, { type: 'LISTENING' }>;

async function currentTrack(row: UserConnection, log: FastifyBaseLogger): Promise<Listening | null> {
  const token = await spotifyAccessToken(row, log);
  if (!token) return null;
  const res = await fetch('https://api.spotify.com/v1/me/player/currently-playing', {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(5_000),
  });
  if (res.status === 204) return null;
  if (res.status === 429) {
    const wait = Number(res.headers.get('retry-after')) || 60;
    await redis.set(backoffKey, '1', 'EX', wait);
    throw new Error(`Spotify rate limit, waiting ${wait} s`);
  }
  if (res.status === 401) {
    await redis.del(`spotify:token:${row.userId}`);
    return null;
  }
  if (!res.ok) throw new Error(`Spotify currently-playing answered ${res.status}`);
  const playing = playingResponse.parse(await res.json());
  if (!playing.is_playing || playing.currently_playing_type !== 'track' || !playing.item) return null;
  const startedAt = Date.now() - (playing.progress_ms ?? 0);
  return {
    type: 'LISTENING',
    source: 'SPOTIFY',
    track: playing.item.name.slice(0, 200),
    artists: (playing.item.artists ?? []).map((a) => a.name).join(', ').slice(0, 200),
    album: playing.item.album?.name.slice(0, 200) ?? null,
    url: playing.item.external_urls?.spotify?.startsWith('https://open.spotify.com/') ? playing.item.external_urls.spotify : null,
    startedAt: new Date(startedAt).toISOString(),
    endsAt: new Date(startedAt + playing.item.duration_ms).toISOString(),
  };
}

// One request per connected listener every 30 s, one after another, pausing everyone on a 429.
async function pollSpotify(log: FastifyBaseLogger) {
  if (await redis.exists(backoffKey)) return;
  const online = new Set(await connectedUserIds());
  if (online.size === 0) return;
  const rows = await prisma.userConnection.findMany({
    where: { provider: 'SPOTIFY', showActivity: true, refreshToken: { not: null }, userId: { in: [...online] }, user: { shareActivity: true } },
  });
  for (const row of rows) {
    try {
      await setListening('spotify', row.userId, await currentTrack(row, log), LISTENING_TTL_SECONDS, log);
    } catch (err) {
      log.warn({ err, userId: row.userId }, 'spotify poll failed');
      if (await redis.exists(backoffKey)) return;
    }
  }
}

class LastfmError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

// Last.fm answers errors as { error, message }, often with HTTP 200.
async function lastfm(method: string, params: Record<string, string>) {
  const url = new URL(env.LASTFM_API_URL);
  url.search = new URLSearchParams({ method, ...params, api_key: env.LASTFM_API_KEY, format: 'json' }).toString();
  const res = await fetch(url, { headers: { 'user-agent': 'Sisoda' }, signal: AbortSignal.timeout(5_000) });
  const body = (await res.json().catch(() => null)) as unknown;
  const failure = z.object({ error: z.number(), message: z.string().optional() }).safeParse(body);
  if (failure.success) throw new LastfmError(failure.data.error, failure.data.message ?? 'Last.fm error');
  if (!res.ok || body === null) throw new LastfmError(0, `Last.fm answered ${res.status}`);
  return body;
}

// 6: no such user; 17: the user keeps their listening private.
export const lastfmUserGone = (err: unknown) => err instanceof LastfmError && (err.code === 6 || err.code === 17);

const lastfmUrl = (url: string | undefined) => (url?.startsWith('https://www.last.fm/') ? url : null);

export async function lastfmProfile(username: string) {
  const { user } = z
    .object({ user: z.object({ name: z.string().min(1).max(100), url: z.string().optional() }) })
    .parse(await lastfm('user.getInfo', { user: username }));
  return { name: user.name, url: lastfmUrl(user.url) };
}

const recentTracks = z.object({
  recenttracks: z.object({
    // A single track comes as an object instead of a list.
    track: z.preprocess(
      (value) => (Array.isArray(value) ? value : value ? [value] : []),
      z.array(
        z.object({
          name: z.string(),
          url: z.string().optional(),
          artist: z.object({ '#text': z.string() }),
          album: z.object({ '#text': z.string() }).optional(),
          '@attr': z.object({ nowplaying: z.string() }).optional(),
        }),
      ),
    ),
  }),
});

async function lastfmNowPlaying(username: string): Promise<Listening | null> {
  const { recenttracks } = recentTracks.parse(await lastfm('user.getRecentTracks', { user: username, limit: '1' }));
  const track = recenttracks.track.find((t) => t['@attr']?.nowplaying === 'true');
  if (!track?.name) return null;
  return {
    type: 'LISTENING',
    source: 'LASTFM',
    track: track.name.slice(0, 200),
    artists: track.artist['#text'].slice(0, 200),
    album: track.album?.['#text'].slice(0, 200) || null,
    url: lastfmUrl(track.url),
    // Last.fm tells neither progress nor length; setListening keeps the first sighting's time.
    startedAt: new Date().toISOString(),
    endsAt: null,
  };
}

const lastfmBackoffKey = 'lastfm:backoff';
export const lastfmUserBackoffKey = (userId: string) => `lastfm:backoff:${userId}`;
// Last.fm suspends keys that make "several calls per second"; one a second stays well under that.
const LASTFM_GAP_MS = 1_000;

export async function refreshLastfm(userId: string, username: string, log: FastifyBaseLogger) {
  try {
    await setListening('lastfm', userId, await lastfmNowPlaying(username), LISTENING_TTL_SECONDS, log);
  } catch (err) {
    // A passing failure leaves the song to fade out with its TTL.
    if (!lastfmUserGone(err)) throw err;
    await clearListening('lastfm', userId, log);
    // Gone or private: ask again in an hour rather than every 30 s.
    log.info({ userId, code: (err as LastfmError).code }, 'last.fm user unreadable; pausing it');
    await redis.set(lastfmUserBackoffKey(userId), '1', 'EX', 3600);
  }
}

// Every 30 s for online users who share it, one request a second; any other error pauses all for 5 minutes.
async function pollLastfm(log: FastifyBaseLogger) {
  if (await redis.exists(lastfmBackoffKey)) return;
  const online = new Set(await connectedUserIds());
  if (online.size === 0) return;
  const rows = await prisma.userConnection.findMany({
    where: { provider: 'LASTFM', showActivity: true, userId: { in: [...online] }, user: { shareActivity: true } },
  });
  for (const row of rows) {
    if (await redis.exists(lastfmUserBackoffKey(row.userId))) continue;
    try {
      await refreshLastfm(row.userId, row.name, log);
    } catch (err) {
      log.warn({ err, userId: row.userId }, 'last.fm poll failed; pausing for 5 minutes');
      await redis.set(lastfmBackoffKey, '1', 'EX', 300);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, LASTFM_GAP_MS));
  }
}

function every(ms: number, task: (log: FastifyBaseLogger) => Promise<void>, log: FastifyBaseLogger) {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    task(log)
      .catch((err: unknown) => log.error({ err }, 'listening poll failed'))
      .finally(() => {
        running = false;
      });
  }, ms);
  return () => clearInterval(timer);
}

export function startListeningPolls(log: FastifyBaseLogger) {
  const stops = [...(spotifyEnabled ? [every(POLL_MS, pollSpotify, log)] : []), ...(lastfmEnabled ? [every(POLL_MS, pollLastfm, log)] : [])];
  return () => stops.forEach((stop) => stop());
}
