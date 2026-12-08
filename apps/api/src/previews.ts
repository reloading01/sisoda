import { createHash, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import zlib from 'node:zlib';
import type { FastifyBaseLogger } from 'fastify';
import sharp from 'sharp';
import { KLIPY_MEDIA_URL, type LinkEmbed } from '@sisoda/shared';
import { isPublicAddress } from '@sisoda/shared/net';
import { prisma, redis } from './db.ts';
import { env } from './env.ts';
import { deleteFiles, fileUrl, putFile } from './files.ts';

const USER_AGENT = 'SisodaBot/1.0 (+link previews)';
const FETCH_TIMEOUT_MS = 5_000;
const MAX_REDIRECTS = 3;
const PAGE_MAX_BYTES = 1024 * 1024;
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const IMAGE_MAX_SIZE = 640;
const CACHE_MS = 24 * 60 * 60 * 1000;
const MAX_LINKS = 3;
const MAX_CONCURRENT = 4;
const MAX_QUEUED = 200;

class FetchRefused extends Error {}

// Resolves once and refuses the host if any of its addresses is non-public, so a DNS answer mixing
// public and private addresses can't be used to reach the inside.
async function vetUrl(raw: string, signal: AbortSignal) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FetchRefused('bad url');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new FetchRefused('protocol');
  if (url.username || url.password) throw new FetchRefused('credentials');
  const port = url.port === '' ? (url.protocol === 'https:' ? 443 : 80) : Number(url.port);
  if (port !== 80 && port !== 443) throw new FetchRefused('port');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const resolved = isIP(host)
    ? Promise.resolve([{ address: host, family: isIP(host) }])
    : lookup(host, { all: true }).catch(() => []);
  const addresses = await Promise.race([
    resolved,
    new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new FetchRefused('timeout')), { once: true })),
  ]);
  if (addresses.length === 0 || !addresses.every((a) => isPublicAddress(a.address))) throw new FetchRefused('address');
  const pinned = addresses[0] as { address: string; family: number };
  return { url, port, address: pinned.address, family: pinned.family };
}

interface FetchResult {
  url: string;
  contentType: string;
  charset: string | null;
  body: Buffer;
}

function requestOnce(
  target: Awaited<ReturnType<typeof vetUrl>>,
  accept: string,
  maxBytes: number,
  truncate: boolean,
  types: (type: string) => boolean,
  signal: AbortSignal,
  send: { body: string; headers: Record<string, string> } | undefined,
): Promise<{ status: number; location: string | null; contentType: string; charset: string | null; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const client = target.url.protocol === 'https:' ? https : http;
    const req = client.request(
      {
        protocol: target.url.protocol,
        hostname: target.url.hostname.replace(/^\[|\]$/g, ''),
        port: target.port,
        path: `${target.url.pathname}${target.url.search}`,
        method: send ? 'POST' : 'GET',
        headers: {
          'user-agent': USER_AGENT,
          accept,
          'accept-encoding': 'gzip, deflate, br',
          'accept-language': 'tr,en;q=0.8',
          ...(send && { 'content-length': String(Buffer.byteLength(send.body)), ...send.headers }),
        },
        // Connects to the address that was vetted; the hostname is only used for SNI, the
        // certificate check and the Host header.
        lookup: (_hostname, options, callback) => {
          if (options.all) callback(null, [{ address: target.address, family: target.family }]);
          else callback(null, target.address, target.family);
        },
        signal,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const header = res.headers['content-type'] ?? '';
        const contentType = header.split(';')[0]?.trim().toLowerCase() ?? '';
        const charset = /charset=["']?([\w-]+)/i.exec(header)?.[1] ?? null;
        if (status >= 300 && status < 400) {
          res.resume();
          resolve({ status, location: res.headers.location ?? null, contentType, charset, body: Buffer.alloc(0) });
          return;
        }
        // Only successful responses of the expected kind are read at all.
        if (status !== 200 || !types(contentType)) {
          req.destroy();
          resolve({ status, location: null, contentType, charset, body: Buffer.alloc(0) });
          return;
        }
        const encoding = (res.headers['content-encoding'] ?? '').toLowerCase();
        const stream =
          encoding === 'gzip' || encoding === 'x-gzip'
            ? res.pipe(zlib.createGunzip())
            : encoding === 'deflate'
              ? res.pipe(zlib.createInflate())
              : encoding === 'br'
                ? res.pipe(zlib.createBrotliDecompress())
                : res;
        const chunks: Buffer[] = [];
        let size = 0;
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          resolve({ status, location: null, contentType, charset, body: Buffer.concat(chunks) });
          req.destroy();
        };
        stream.on('data', (chunk: Buffer) => {
          if (done) return;
          // Counts decoded bytes, so a compressed bomb stops at the same limit.
          size += chunk.length;
          if (size > maxBytes) {
            if (!truncate) {
              done = true;
              req.destroy();
              reject(new FetchRefused('too large'));
              return;
            }
            chunks.push(chunk.subarray(0, chunk.length - (size - maxBytes)));
            finish();
            return;
          }
          chunks.push(chunk);
        });
        stream.on('end', finish);
        stream.on('error', (err) => {
          if (!done) reject(err);
        });
      },
    );
    req.on('error', reject);
    req.end(send?.body);
  });
}

// GET with SSRF protection: public addresses only, ports 80/443, each redirect re-validated, one
// time budget for the whole chain. truncate: keep the first maxBytes instead of failing.
// With send it POSTs instead and follows no redirects.
export async function safeFetch(
  raw: string,
  options: {
    accept: string;
    maxBytes: number;
    truncate: boolean;
    types: (type: string) => boolean;
    send?: { body: string; headers: Record<string, string> };
    timeoutMs?: number;
  },
): Promise<FetchResult | null> {
  const signal = AbortSignal.timeout(options.timeoutMs ?? FETCH_TIMEOUT_MS);
  let current = raw;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    let target;
    try {
      target = await vetUrl(current, signal);
    } catch (err) {
      if (err instanceof FetchRefused) return null;
      throw err;
    }
    let res;
    try {
      res = await requestOnce(target, options.accept, options.maxBytes, options.truncate, options.types, signal, options.send);
    } catch (err) {
      if (err instanceof FetchRefused || signal.aborted || isNetworkError(err)) return null;
      throw err;
    }
    if (res.location !== null) {
      if (options.send) return null;
      try {
        current = new URL(res.location, target.url).href;
      } catch {
        return null;
      }
      continue;
    }
    if (res.status !== 200 || !options.types(res.contentType)) return null;
    return { url: target.url.href, contentType: res.contentType, charset: res.charset, body: res.body };
  }
  return null;
}

// Failures of the remote side (refused, reset, TLS, DNS, bad encoding) just mean "no preview".
const isNetworkError = (err: unknown) =>
  err instanceof Error && ('code' in err || err.name === 'AbortError' || err.name === 'TimeoutError');

// This site's own pages would only preview as the bare app shell; invite links get a card in the client.
const ownOrigin = new URL(env.PUBLIC_URL).origin;

// Links in code blocks or inline code are shown literally, and <link> opts out of a preview.
function extractUrls(content: string) {
  const text = content
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/<https?:\/\/[^\s>]+>/gi, ' ');
  const urls: string[] = [];
  for (const match of text.matchAll(/https?:\/\/[^\s<>"'`]+/gi)) {
    const candidate = match[0].replace(/[.,;:!?)\]}*_~]+$/, '');
    let url: URL;
    try {
      url = new URL(candidate);
    } catch {
      continue;
    }
    url.hash = '';
    // A KLIPY GIF is shown from KLIPY itself; its terms forbid copying the media.
    if (url.origin === ownOrigin || url.href.length > 2048 || urls.includes(url.href) || KLIPY_MEDIA_URL.test(url.href)) continue;
    urls.push(url.href);
    if (urls.length === MAX_LINKS) break;
  }
  return urls;
}

const urlHash = (url: string) => createHash('sha256').update(url).digest('hex');

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  laquo: '«',
  raquo: '»',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  copy: '©',
  reg: '®',
  trade: '™',
  middot: '·',
  bull: '•',
};

function decodeEntities(value: string) {
  return value.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (entity, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? entity;
  });
}

function cleanText(value: string | undefined, max: number) {
  if (!value) return null;
  const text = decodeEntities(value.replace(/<[^>]*>/g, ' '))
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function decodeHtml(body: Buffer, headerCharset: string | null) {
  const head = body.subarray(0, 4096).toString('latin1');
  const charset = headerCharset ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] ?? 'utf-8';
  try {
    return new TextDecoder(charset).decode(body);
  } catch {
    return new TextDecoder('utf-8').decode(body);
  }
}

function attributes(tag: string) {
  const attrs: Record<string, string> = {};
  for (const match of tag.matchAll(/([a-zA-Z_:][-\w:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g)) {
    const name = match[1]?.toLowerCase();
    if (name && !(name in attrs)) attrs[name] = match[3] ?? match[4] ?? match[5] ?? '';
  }
  return attrs;
}

function parseMeta(html: string) {
  const meta: Record<string, string> = {};
  const withoutScripts = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ');
  for (const match of withoutScripts.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = attributes(match[0]);
    const key = (attrs.property ?? attrs.name ?? '').toLowerCase();
    if (key && attrs.content !== undefined && !(key in meta)) meta[key] = attrs.content;
  }
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(withoutScripts)?.[1];
  return {
    title: cleanText(meta['og:title'] ?? meta['twitter:title'] ?? title, 256),
    description: cleanText(meta['og:description'] ?? meta['twitter:description'] ?? meta.description, 350),
    siteName: cleanText(meta['og:site_name'], 100),
    image: meta['og:image:secure_url'] ?? meta['og:image'] ?? meta['twitter:image'] ?? null,
  };
}

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

// Fetches a remote image and stores a re-encoded copy under key.
async function copyImage(url: string, key: string, log: FastifyBaseLogger) {
  const res = await safeFetch(url, { accept: 'image/*', maxBytes: IMAGE_MAX_BYTES, truncate: false, types: (t) => IMAGE_TYPES.has(t) });
  if (!res) return null;
  let image;
  try {
    image = await sharp(res.body, { limitInputPixels: 4096 * 4096 })
      .resize(IMAGE_MAX_SIZE, IMAGE_MAX_SIZE, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer({ resolveWithObject: true });
  } catch (err) {
    log.info({ err, url }, 'remote image unreadable');
    return null;
  }
  await putFile(key, image.data, 'image/webp');
  return { key, width: image.info.width, height: image.info.height };
}

async function storeImage(raw: string, base: string, log: FastifyBaseLogger) {
  let url: string;
  try {
    url = new URL(decodeEntities(raw), base).href;
  } catch {
    return null;
  }
  return copyImage(url, `previews/${randomUUID()}.webp`, log);
}

export type StoredImage = { key: string; width: number; height: number };

// Each message gets its own copy, deleted with it. A failed URL is remembered briefly, so a broken
// one isn't fetched on every message.
export async function storeEmbedImage(url: string, log: FastifyBaseLogger): Promise<StoredImage | null> {
  const failedKey = `embed-image-failed:${urlHash(url)}`;
  if (await redis.exists(failedKey)) return null;
  const image = await copyImage(url, `embeds/${randomUUID()}.webp`, log);
  if (!image) await redis.set(failedKey, '1', 'EX', 10 * 60);
  return image;
}

async function fetchPreview(url: string, log: FastifyBaseLogger) {
  const page = await safeFetch(url, {
    accept: 'text/html,application/xhtml+xml',
    maxBytes: PAGE_MAX_BYTES,
    truncate: true,
    types: (t) => t === 'text/html' || t === 'application/xhtml+xml',
  });
  const meta = page ? parseMeta(decodeHtml(page.body, page.charset)) : null;
  const hash = urlHash(url);
  const previous = await prisma.linkPreview.findUnique({ where: { urlHash: hash }, select: { imageKey: true } });
  if (!page || !meta || (!meta.title && !meta.description)) {
    await prisma.linkPreview.upsert({
      where: { urlHash: hash },
      create: { urlHash: hash, url, failed: true },
      update: { failed: true, fetchedAt: new Date() },
    });
    return false;
  }
  const image = meta.image ? await storeImage(meta.image, page.url, log) : null;
  const data = {
    url,
    title: meta.title,
    description: meta.description,
    siteName: meta.siteName,
    imageKey: image?.key ?? null,
    imageWidth: image?.width ?? null,
    imageHeight: image?.height ?? null,
    failed: false,
    fetchedAt: new Date(),
  };
  await prisma.linkPreview.upsert({ where: { urlHash: hash }, create: { urlHash: hash, ...data }, update: data });
  if (previous?.imageKey) await deleteFiles([previous.imageKey], log);
  return true;
}

let active = 0;
const waiting: (() => void)[] = [];
const inFlight = new Map<string, Promise<boolean>>();

// A finished task hands its slot straight to the next waiting one.
async function withSlot<T>(task: () => Promise<T>) {
  if (active >= MAX_CONCURRENT) await new Promise<void>((resolve) => waiting.push(resolve));
  else active++;
  try {
    return await task();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

// Fetches the links of a message that have no fresh cache entry; resolves to true when at least one
// new preview became available (the caller then re-sends the message).
export async function refreshPreviews(content: string, log: FastifyBaseLogger) {
  const urls = extractUrls(content);
  if (urls.length === 0) return false;
  const cached = await prisma.linkPreview.findMany({
    where: { urlHash: { in: urls.map(urlHash) }, fetchedAt: { gt: new Date(Date.now() - CACHE_MS) } },
    select: { urlHash: true },
  });
  const fresh = new Set(cached.map((c) => c.urlHash));
  const stale = urls.filter((url) => !fresh.has(urlHash(url)));
  if (stale.length === 0) return false;
  const results = await Promise.all(
    stale.map((url) => {
      let pending = inFlight.get(url);
      if (!pending) {
        // Past this backlog new links simply get no preview; they're retried on the next edit.
        if (waiting.length >= MAX_QUEUED) return false;
        pending = withSlot(() => fetchPreview(url, log)).finally(() => inFlight.delete(url));
        inFlight.set(url, pending);
      }
      return pending;
    }),
  );
  return results.some(Boolean);
}

// Embeds in the order the links appear; failed and missing previews are left out.
export async function loadEmbeds(contents: string[]) {
  const urlsByContent = contents.map(extractUrls);
  const hashes = [...new Set(urlsByContent.flat().map(urlHash))];
  const rows = hashes.length
    ? await prisma.linkPreview.findMany({ where: { urlHash: { in: hashes }, failed: false } })
    : [];
  const byHash = new Map(rows.map((r) => [r.urlHash, r]));
  return urlsByContent.map((urls) =>
    urls.flatMap((url): LinkEmbed[] => {
      const row = byHash.get(urlHash(url));
      if (!row) return [];
      return [
        {
          url: row.url,
          title: row.title,
          description: row.description,
          siteName: row.siteName,
          image:
            row.imageKey && row.imageWidth && row.imageHeight
              ? { url: fileUrl(row.imageKey), width: row.imageWidth, height: row.imageHeight }
              : null,
        },
      ];
    }),
  );
}

// Avatar overrides of webhook messages: one copy per address, shared by every message showing it and
// kept (messages outlive their webhook). Refreshed at most once a day.
export async function storeWebhookAvatar(url: string, log: FastifyBaseLogger): Promise<string | null> {
  const hash = urlHash(url);
  const key = `webhook-avatars/${hash}.webp`;
  const fresh = `webhook-avatar:${hash}`;
  if (await redis.exists(fresh)) return key;
  if (!(await copyImage(url, key, log))) return null;
  await redis.set(fresh, '1', 'EX', 24 * 60 * 60);
  return key;
}
