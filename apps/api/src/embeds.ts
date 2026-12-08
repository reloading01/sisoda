import type { FastifyBaseLogger } from 'fastify';
import type { EmbedInput, MessageEmbed } from '@sisoda/shared';
import { redis } from './db.ts';
import { deleteFiles, fileUrl } from './files.ts';
import { Prisma } from './generated/prisma/client.ts';
import { storeEmbedImage, type StoredImage } from './previews.ts';
import { cleanContent } from './routes/messages.ts';

// What messages.rich_embeds holds: MessageEmbed with our own file keys in place of image URLs.
export interface StoredEmbed {
  title: string | null;
  description: string | null;
  url: string | null;
  color: string | null;
  author: { name: string; url: string | null; iconKey: string | null } | null;
  fields: { name: string; value: string; inline: boolean }[];
  image: StoredImage | null;
  thumbnail: StoredImage | null;
  footer: { text: string; iconKey: string | null } | null;
  timestamp: string | null;
}

// Copies every image into storage before the message is saved; one that can't be fetched is dropped.
export async function prepareEmbeds(embeds: EmbedInput[], log: FastifyBaseLogger): Promise<StoredEmbed[]> {
  const urls = new Set(embeds.flatMap((e) => [e.imageUrl, e.thumbnailUrl, e.author?.iconUrl, e.footer?.iconUrl].filter((u) => u !== undefined)));
  const images = new Map(await Promise.all([...urls].map(async (url) => [url, await storeEmbedImage(url, log)] as const)));
  const image = (url: string | undefined) => (url === undefined ? null : (images.get(url) ?? null));
  return embeds.map((e) => ({
    title: e.title === undefined ? null : cleanContent(e.title),
    description: e.description === undefined ? null : cleanContent(e.description),
    url: e.url ?? null,
    color: e.color ?? null,
    author: e.author ? { name: cleanContent(e.author.name), url: e.author.url ?? null, iconKey: image(e.author.iconUrl)?.key ?? null } : null,
    fields: (e.fields ?? []).map((f) => ({ name: cleanContent(f.name), value: cleanContent(f.value), inline: f.inline })),
    image: image(e.imageUrl),
    thumbnail: image(e.thumbnailUrl),
    footer: e.footer ? { text: cleanContent(e.footer.text), iconKey: image(e.footer.iconUrl)?.key ?? null } : null,
    timestamp: e.timestamp ? new Date(e.timestamp).toISOString() : null,
  }));
}

export const embedImageKeys = (richEmbeds: unknown) =>
  ((richEmbeds ?? []) as StoredEmbed[])
    .flatMap((e) => [e.image?.key, e.thumbnail?.key, e.author?.iconKey, e.footer?.iconKey])
    .filter((key): key is string => typeof key === 'string');

export async function embedImageKeysWhere(db: Prisma.TransactionClient, where: Prisma.MessageWhereInput) {
  const rows = await db.message.findMany({ where: { ...where, richEmbeds: { not: Prisma.DbNull } }, select: { richEmbeds: true } });
  return rows.flatMap((row) => embedImageKeys(row.richEmbeds));
}

// Ephemeral messages aren't stored, so their images are kept for a day and then swept.
const EPHEMERAL_IMAGES = 'ephemeral-embed-images';
const EPHEMERAL_IMAGE_MS = 24 * 60 * 60 * 1000;

export async function prepareEphemeralEmbeds(embeds: EmbedInput[], log: FastifyBaseLogger) {
  const stored = await prepareEmbeds(embeds, log);
  const keys = embedImageKeys(stored);
  const expiresAt = Date.now() + EPHEMERAL_IMAGE_MS;
  if (keys.length > 0) await redis.zadd(EPHEMERAL_IMAGES, ...keys.flatMap((key) => [expiresAt, key]));
  return toMessageEmbeds(stored);
}

export async function deleteExpiredEmbedImages(log: FastifyBaseLogger) {
  const keys = await redis.zrangebyscore(EPHEMERAL_IMAGES, 0, Date.now());
  if (keys.length === 0) return;
  await redis.zrem(EPHEMERAL_IMAGES, ...keys);
  await deleteFiles(keys, log);
}

const toImage = (image: StoredImage | null) => image && { url: fileUrl(image.key), width: image.width, height: image.height };

export function toMessageEmbeds(stored: StoredEmbed[]): MessageEmbed[] {
  return stored.map((e) => ({
    ...e,
    author: e.author && { name: e.author.name, url: e.author.url, iconUrl: e.author.iconKey && fileUrl(e.author.iconKey) },
    image: toImage(e.image),
    thumbnail: toImage(e.thumbnail),
    footer: e.footer && { text: e.footer.text, iconUrl: e.footer.iconKey && fileUrl(e.footer.iconKey) },
  }));
}
