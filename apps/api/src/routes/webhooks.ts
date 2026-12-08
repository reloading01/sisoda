import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AVATAR_MAX_BYTES,
  createWebhookSchema,
  editWebhookMessageSchema,
  executeWebhookQuerySchema,
  executeWebhookSchema,
  Permission,
  slackWebhookSchema,
  updateWebhookWithTokenSchema,
  updateWebhookSchema,
  WEBHOOKS_PER_CHANNEL,
  type MessageResponse,
  type WebhookInfo,
  type WebhookResponse,
  type WebhookSecretResponse,
  type WebhooksResponse,
} from '@sisoda/shared';
import { audit } from '../audit.ts';
import { embedTexts, enforceAutoMod } from '../automod.ts';
import { hashToken, ipKey, noteAuthFailure, perUserLimit, publicUserSelect, requireUser, sameHash, toPublicUser } from '../auth.ts';
import { assertCanWrite, assertNotArchived, channelRooms, emitThreadUpserted, loadChannelAccess, type ChannelAccess } from '../channels.ts';
import { overLimit, prisma, secondsLeft } from '../db.ts';
import { env } from '../env.ts';
import { ApiError, parse, rateLimited } from '../errors.ts';
import { embedImageKeys, prepareEmbeds } from '../embeds.ts';
import { deleteFiles, fileUrl, putFile } from '../files.ts';
import { storeWebhookAvatar } from '../previews.ts';
import { emitToBots, io } from '../realtime.ts';
import { cropOf, readUpload, toSquareWebp } from '../uploads.ts';
import { Prisma } from '../generated/prisma/client.ts';
import { can, permissionsIn, requireMember } from '../permissions.ts';
import { cleanContent, emitMessage, messageInclude, schedulePreviews, toMessages } from './messages.ts';

const id = z.uuid({ error: 'Geçersiz kimlik.' });
const serverParams = z.object({ serverId: id });
const channelParams = z.object({ channelId: id });
const webhookParams = z.object({ webhookId: id });
const executeParams = z.object({ webhookId: id, token: z.string().min(1).max(128) });
const webhookMessageParams = executeParams.extend({ messageId: id });
// Token URLs carry their secret, so they are limited per IP; each webhook has its own limits on top.
const tokenLimit = { rateLimit: { max: 120, timeWindow: '1 minute', keyGenerator: ipKey } };

const MANAGE = Permission.VIEW_CHANNEL | Permission.MANAGE_WEBHOOKS;
const NO_MANAGE = 'Webhook yönetme iznin yok.';

// Per webhook, counted only after the token checked out, so knowing a webhook's id (it is in every
// message it posts) is not enough to use up its limit.
const limits = [
  { suffix: 'minute', max: 30, windowMs: 60_000 },
  { suffix: 'burst', max: 5, windowMs: 2_000 },
];
// Hashed against when the webhook id is unknown so both failures cost the same.
const dummyHash = hashToken('');

const webhookInclude = { createdBy: { select: publicUserSelect } } satisfies Prisma.WebhookInclude;
type WebhookRow = Prisma.WebhookGetPayload<{ include: typeof webhookInclude }>;

const toWebhookInfo = (row: WebhookRow): WebhookInfo => ({
  id: row.id,
  serverId: row.serverId,
  channelId: row.channelId,
  name: row.name,
  avatarUrl: row.avatarKey ? fileUrl(row.avatarKey) : null,
  createdBy: row.createdBy && toPublicUser(row.createdBy),
  createdAt: row.createdAt.toISOString(),
});

const newToken = () => randomBytes(32).toString('base64url');
const webhookUrl = (webhookId: string, token: string) => `${env.PUBLIC_URL}/api/webhooks/${webhookId}/${token}`;
const webhookNotFound = () => new ApiError(404, 'NOT_FOUND', 'Webhook bulunamadı.');
const invalidWebhook = () => new ApiError(401, 'UNAUTHORIZED', 'Webhook adresi geçersiz.');

// Webhooks post into server text channels only (not threads, voice chats or DMs).
async function manageableChannel(channelId: string, userId: string) {
  const access = await loadChannelAccess(channelId, userId);
  if (access.type !== 'TEXT' || !access.serverId) {
    throw new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { channelId: 'Webhook yalnızca metin kanalına eklenebilir.' });
  }
  assertCanWrite(access, MANAGE, NO_MANAGE);
  return access as ChannelAccess & { serverId: string };
}

async function assertRoom(channelId: string) {
  if ((await prisma.webhook.count({ where: { channelId } })) >= WEBHOOKS_PER_CHANNEL) {
    throw new ApiError(409, 'CONFLICT', `Bir kanalda en fazla ${WEBHOOKS_PER_CHANNEL} webhook olabilir.`);
  }
}

// The caller must manage webhooks in the webhook's current channel.
async function loadManagedWebhook(webhookId: string, userId: string) {
  const row = await prisma.webhook.findUnique({ where: { id: webhookId }, include: webhookInclude });
  if (!row) throw webhookNotFound();
  await manageableChannel(row.channelId, userId);
  return row;
}

async function authenticateWebhook(request: FastifyRequest) {
  const { webhookId, token } = parse(executeParams, request.params);
  const row = await prisma.webhook.findUnique({
    where: { id: webhookId },
    include: { channel: { select: webhookChannelSelect } },
  });
  const valid = sameHash(row?.tokenHash ?? dummyHash, hashToken(token));
  if (!row || !valid) {
    await noteAuthFailure(request);
    throw invalidWebhook();
  }
  return row;
}

type AuthenticatedWebhook = Awaited<ReturnType<typeof authenticateWebhook>>;

const webhookChannelSelect = {
  id: true,
  type: true,
  serverId: true,
  userLimit: true,
  slowModeSeconds: true,
  parentId: true,
  archivedAt: true,
  lockedAt: true,
  ownerId: true,
  nsfw: true,
  parent: { select: { nsfw: true } },
} satisfies Prisma.ChannelSelect;
type WebhookChannel = Prisma.ChannelGetPayload<{ select: typeof webhookChannelSelect }>;

// For broadcasting only; writes check the archive before they get here.
// A thread is as age-restricted as its parent, so live posts skip unconfirmed viewers there too.
const webhookAccess = ({ parent, nsfw, ...channel }: Omit<WebhookChannel, 'lockedAt'>): ChannelAccess => ({
  lockedAt: null,
  archived: false,
  ...channel,
  nsfw: parent?.nsfw ?? nsfw,
  recipientIds: [],
  permissions: 0n,
  authz: null,
  block: null,
});

// Bots managing webhooks hear about every change in the channel.
const webhooksChanged = (row: { serverId: string; channelId: string }) =>
  emitToBots(row.serverId, Permission.MANAGE_WEBHOOKS, 'webhooks:updated', { serverId: row.serverId, channelId: row.channelId });

// Sends out a stored webhook-style message (a webhook's, or a published announcement copy).
export async function broadcastWebhookMessage(
  channel: Omit<WebhookChannel, 'lockedAt'>,
  row: Prisma.MessageGetPayload<{ include: typeof messageInclude }>,
  log: FastifyBaseLogger,
) {
  const access = webhookAccess(channel);
  const [message] = await toMessages([row], null);
  if (!message) throw new Error('message serialization failed');
  await emitMessage('message:created', access, message);
  if (!row.suppressEmbeds) schedulePreviews(access, message.id, row.content, log);
  return message;
}

export async function webhookRoutes(app: FastifyInstance) {
  app.get('/api/servers/:serverId/webhooks', async (request): Promise<WebhooksResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const { authz } = await requireMember(serverId, user.id);
    const channels = await prisma.channel.findMany({ where: { serverId, type: 'TEXT' }, select: { id: true } });
    const managed = channels.filter((c) => can(permissionsIn(authz, user.id, c.id), MANAGE)).map((c) => c.id);
    if (managed.length === 0) throw new ApiError(403, 'FORBIDDEN', NO_MANAGE);
    const rows = await prisma.webhook.findMany({
      where: { serverId, channelId: { in: managed } },
      include: webhookInclude,
      orderBy: { createdAt: 'asc' },
    });
    return { webhooks: rows.map(toWebhookInfo) };
  });

  app.get('/api/channels/:channelId/webhooks', async (request): Promise<WebhooksResponse> => {
    const user = await requireUser(request);
    const { channelId } = parse(channelParams, request.params);
    await manageableChannel(channelId, user.id);
    const rows = await prisma.webhook.findMany({ where: { channelId }, include: webhookInclude, orderBy: { createdAt: 'asc' } });
    return { webhooks: rows.map(toWebhookInfo) };
  });

  app.post('/api/channels/:channelId/webhooks', async (request, reply): Promise<WebhookSecretResponse> => {
    const user = await requireUser(request);
    const { channelId } = parse(channelParams, request.params);
    const channel = await manageableChannel(channelId, user.id);
    const { name } = parse(createWebhookSchema, request.body);
    await assertRoom(channelId);
    const token = newToken();
    const row = await prisma.webhook.create({
      data: { serverId: channel.serverId, channelId, name, tokenHash: hashToken(token), createdById: user.id },
      include: webhookInclude,
    });
    await audit(channel.serverId, user.id, 'WEBHOOK_CREATE', row.id, { name, channelId });
    await webhooksChanged(row);
    reply.status(201);
    return { webhook: toWebhookInfo(row), url: webhookUrl(row.id, token) };
  });

  app.patch('/api/webhooks/:webhookId', async (request): Promise<WebhookResponse> => {
    const user = await requireUser(request);
    const { webhookId } = parse(webhookParams, request.params);
    const current = await loadManagedWebhook(webhookId, user.id);
    const input = parse(updateWebhookSchema, request.body);
    const targetId = input.channelId !== current.channelId ? input.channelId : undefined;
    if (targetId) {
      const target = await manageableChannel(targetId, user.id);
      if (target.serverId !== current.serverId) {
        throw new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { channelId: 'Webhook yalnızca aynı sunucudaki bir kanala taşınabilir.' });
      }
      await assertRoom(target.id);
    }
    const row = await prisma.webhook.update({
      where: { id: webhookId },
      data: { name: input.name, channelId: targetId },
      include: webhookInclude,
    });
    await audit(current.serverId, user.id, 'WEBHOOK_UPDATE', row.id, {
      before: { name: current.name },
      after: { name: row.name },
      ...(targetId && { from: current.channelId, to: targetId }),
    });
    await webhooksChanged(row);
    if (targetId) await webhooksChanged(current);
    return { webhook: toWebhookInfo(row) };
  });

  app.post('/api/webhooks/:webhookId/token', async (request): Promise<WebhookSecretResponse> => {
    const user = await requireUser(request);
    const { webhookId } = parse(webhookParams, request.params);
    const current = await loadManagedWebhook(webhookId, user.id);
    const token = newToken();
    const row = await prisma.webhook.update({ where: { id: webhookId }, data: { tokenHash: hashToken(token) }, include: webhookInclude });
    await audit(current.serverId, user.id, 'WEBHOOK_TOKEN_RESET', row.id, { name: row.name });
    return { webhook: toWebhookInfo(row), url: webhookUrl(row.id, token) };
  });

  app.delete('/api/webhooks/:webhookId', async (request, reply) => {
    const user = await requireUser(request);
    const { webhookId } = parse(webhookParams, request.params);
    const current = await loadManagedWebhook(webhookId, user.id);
    await prisma.webhook.delete({ where: { id: webhookId } });
    if (current.avatarKey) await deleteFiles([current.avatarKey], request.log);
    await audit(current.serverId, user.id, 'WEBHOOK_DELETE', webhookId, { name: current.name });
    await webhooksChanged(current);
    return reply.status(204).send();
  });

  // The default avatar shown on the webhook's messages.
  app.put('/api/webhooks/:webhookId/avatar', { config: perUserLimit(20, '1 hour') }, async (request): Promise<WebhookResponse> => {
    const user = await requireUser(request);
    const { webhookId } = parse(webhookParams, request.params);
    const current = await loadManagedWebhook(webhookId, user.id);
    const upload = await readUpload(request, 'avatar', AVATAR_MAX_BYTES);
    const key = `avatars/${randomUUID()}.webp`;
    await putFile(key, await toSquareWebp(upload.buffer, cropOf(upload.fields)), 'image/webp');
    const row = await prisma.webhook.update({ where: { id: webhookId }, data: { avatarKey: key }, include: webhookInclude });
    if (current.avatarKey) await deleteFiles([current.avatarKey], request.log);
    await audit(current.serverId, user.id, 'WEBHOOK_UPDATE', row.id, { name: row.name, avatar: true });
    await webhooksChanged(row);
    return { webhook: toWebhookInfo(row) };
  });

  app.delete('/api/webhooks/:webhookId/avatar', async (request): Promise<WebhookResponse> => {
    const user = await requireUser(request);
    const { webhookId } = parse(webhookParams, request.params);
    const current = await loadManagedWebhook(webhookId, user.id);
    if (!current.avatarKey) return { webhook: toWebhookInfo(current) };
    const row = await prisma.webhook.update({ where: { id: webhookId }, data: { avatarKey: null }, include: webhookInclude });
    await deleteFiles([current.avatarKey], request.log);
    await webhooksChanged(row);
    return { webhook: toWebhookInfo(row) };
  });

  app.get('/api/webhooks/:webhookId', async (request): Promise<WebhookResponse> => {
    const user = await requireUser(request);
    const { webhookId } = parse(webhookParams, request.params);
    return { webhook: toWebhookInfo(await loadManagedWebhook(webhookId, user.id)) };
  });

  // The webhook itself with only its secret: no account, so no creator is shown and it can't move.
  app.get('/api/webhooks/:webhookId/:token', { config: tokenLimit }, async (request): Promise<WebhookResponse> => {
    const webhook = await authenticateWebhook(request);
    return { webhook: { ...toWebhookInfo({ ...webhook, createdBy: null }) } };
  });

  app.patch('/api/webhooks/:webhookId/:token', { config: tokenLimit }, async (request): Promise<WebhookResponse> => {
    const webhook = await authenticateWebhook(request);
    const { name } = parse(updateWebhookWithTokenSchema, request.body);
    const row = await prisma.webhook.update({ where: { id: webhook.id }, data: { name }, include: webhookInclude });
    await audit(row.serverId, null, 'WEBHOOK_UPDATE', row.id, { before: { name: webhook.name }, after: { name } });
    await webhooksChanged(row);
    return { webhook: toWebhookInfo({ ...row, createdBy: null }) };
  });

  app.delete('/api/webhooks/:webhookId/:token', { config: tokenLimit }, async (request, reply) => {
    const webhook = await authenticateWebhook(request);
    await prisma.webhook.delete({ where: { id: webhook.id } });
    if (webhook.avatarKey) await deleteFiles([webhook.avatarKey], request.log);
    await audit(webhook.serverId, null, 'WEBHOOK_DELETE', webhook.id, { name: webhook.name });
    await webhooksChanged(webhook);
    return reply.status(204).send();
  });

  // Rate limited per webhook, counted only after the token checked out.
  async function useLimits(webhookId: string) {
    for (const limit of limits) {
      const key = `sisoda-rl-webhook:${webhookId}:${limit.suffix}`;
      if (await overLimit(key, limit.max, limit.windowMs)) throw rateLimited(await secondsLeft(key));
    }
  }

  // The webhook's channel, or a thread of it (threadId).
  // A webhook belongs to a channel, never to a thread, so its channel's archive covers its threads.
  const assertWebhookCanWrite = (webhook: AuthenticatedWebhook) => assertNotArchived({ archived: webhook.channel.archivedAt !== null });

  async function targetChannel(webhook: AuthenticatedWebhook, threadId: string | undefined): Promise<WebhookChannel> {
    assertWebhookCanWrite(webhook);
    if (!threadId) return webhook.channel;
    const thread = await prisma.channel.findFirst({ where: { id: threadId, parentId: webhook.channelId, type: 'THREAD' }, select: webhookChannelSelect });
    if (!thread) throw new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { threadId: 'Konu bu kanalda bulunamadı.' });
    if (thread.lockedAt) throw new ApiError(403, 'FORBIDDEN', 'Bu konu kilitli.');
    return thread;
  }

  async function execute(
    webhook: AuthenticatedWebhook,
    input: z.output<typeof executeWebhookSchema>,
    threadId: string | undefined,
    log: FastifyBaseLogger,
  ) {
    const channel = await targetChannel(webhook, threadId);
    const content = cleanContent(input.content);
    if (!content && !input.embeds?.length) throw new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { content: 'Mesaj boş olamaz.' });
    const webhookName = input.username ?? webhook.name;
    await enforceAutoMod(channel, { webhookName }, [content, webhookName, ...embedTexts(input.embeds)], 'text', log);
    const [richEmbeds, avatarKey] = await Promise.all([
      input.embeds?.length ? prepareEmbeds(input.embeds, log) : null,
      input.avatarUrl ? storeWebhookAvatar(input.avatarUrl, log) : null,
    ]);
    const row = await prisma.message
      .create({
        data: {
          channelId: channel.id,
          authorId: null,
          webhookId: webhook.id,
          webhookName,
          webhookAvatarKey: avatarKey,
          content,
          suppressEmbeds: input.suppressEmbeds,
          richEmbeds: richEmbeds ? (richEmbeds as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
          components: input.components?.length ? input.components : Prisma.DbNull,
        },
        include: messageInclude,
      })
      .catch(async (error: unknown) => {
        await deleteFiles(embedImageKeys(richEmbeds), log);
        throw error;
      });
    if (channel.archivedAt) await prisma.channel.update({ where: { id: channel.id }, data: { archivedAt: null } });
    const message = await broadcastWebhookMessage(channel, row, log);
    if (channel.type === 'THREAD') await emitThreadUpserted(channel.id);
    return message;
  }

  // Called by outside services: no cookies, the secret in the path is the credential. Webhook
  // messages have no author, never ping anyone and skip slow mode.
  app.post('/api/webhooks/:webhookId/:token', { config: tokenLimit }, async (request, reply): Promise<MessageResponse | undefined> => {
    const webhook = await authenticateWebhook(request);
    await useLimits(webhook.id);
    const input = parse(executeWebhookSchema, request.body);
    const { wait, threadId } = parse(executeWebhookQuerySchema, request.query);
    const message = await execute(webhook, input, threadId, request.log);
    if (wait === 'true') return { message };
    return reply.status(204).send();
  });

  // Slack's incoming webhook format: attachments become embeds. Waits like Slack does.
  app.post('/api/webhooks/:webhookId/:token/slack', { config: tokenLimit }, async (request): Promise<MessageResponse> => {
    const webhook = await authenticateWebhook(request);
    await useLimits(webhook.id);
    const slack = parse(slackWebhookSchema, request.body);
    const { threadId } = parse(executeWebhookQuerySchema, request.query);
    const embeds = (slack.attachments ?? []).map((a) => ({
      title: a.title || undefined,
      url: a.title_link,
      description: [a.pretext, a.text].filter(Boolean).join('\n') || undefined,
      color: /^#?[0-9a-fA-F]{6}$/.test(a.color ?? '') ? `#${a.color!.replace('#', '')}` : undefined,
      author: a.author_name ? { name: a.author_name, url: a.author_link, iconUrl: a.author_icon } : undefined,
      fields: a.fields?.filter((f) => f.title && f.value).map((f) => ({ name: f.title, value: f.value, inline: f.short ?? false })),
      imageUrl: a.image_url,
      thumbnailUrl: a.thumb_url,
      footer: a.footer ? { text: a.footer, iconUrl: a.footer_icon } : undefined,
      timestamp: a.ts === undefined ? undefined : new Date(Number(a.ts) * 1000).toISOString(),
    }));
    const input = parse(executeWebhookSchema, {
      content: slack.text ?? '',
      username: slack.username,
      avatarUrl: slack.icon_url,
      ...(embeds.length > 0 && { embeds: JSON.parse(JSON.stringify(embeds)) as unknown }),
    });
    return { message: await execute(webhook, input, threadId, request.log) };
  });

  async function loadWebhookMessage(request: FastifyRequest) {
    const webhook = await authenticateWebhook(request);
    const { messageId } = parse(webhookMessageParams, request.params);
    const row = await prisma.message.findFirst({ where: { id: messageId, webhookId: webhook.id }, include: messageInclude });
    if (!row) throw new ApiError(404, 'NOT_FOUND', 'Mesaj bulunamadı.');
    const channel = await prisma.channel.findUniqueOrThrow({ where: { id: row.channelId }, select: webhookChannelSelect });
    return { webhook, row, channel };
  }

  app.get('/api/webhooks/:webhookId/:token/messages/:messageId', { config: tokenLimit }, async (request): Promise<MessageResponse> => {
    const { row } = await loadWebhookMessage(request);
    return { message: (await toMessages([row], null))[0]! };
  });

  app.patch('/api/webhooks/:webhookId/:token/messages/:messageId', { config: tokenLimit }, async (request): Promise<MessageResponse> => {
    const { webhook, row, channel } = await loadWebhookMessage(request);
    assertWebhookCanWrite(webhook);
    await useLimits(webhook.id);
    const input = parse(editWebhookMessageSchema, request.body);
    const content = input.content === undefined ? row.content : cleanContent(input.content);
    const embedCount = input.embeds ? input.embeds.length : ((row.richEmbeds as unknown[] | null)?.length ?? 0);
    if (!content && embedCount === 0) throw new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { content: 'Mesaj boş olamaz.' });
    await enforceAutoMod(channel, { webhookName: row.webhookName ?? webhook.name }, [content, ...embedTexts(input.embeds)], 'text', request.log);
    const richEmbeds = input.embeds && (await prepareEmbeds(input.embeds, request.log));
    const updated = await prisma.message
      .update({
        where: { id: row.id },
        data: {
          content,
          editedAt: new Date(),
          ...(richEmbeds && { richEmbeds: richEmbeds.length ? (richEmbeds as unknown as Prisma.InputJsonValue) : Prisma.DbNull }),
          ...(input.components && { components: input.components.length ? input.components : Prisma.DbNull }),
        },
        include: messageInclude,
      })
      .catch(async (error: unknown) => {
        await deleteFiles(embedImageKeys(richEmbeds), request.log);
        throw error;
      });
    if (richEmbeds) await deleteFiles(embedImageKeys(row.richEmbeds), request.log);
    const access = webhookAccess(channel);
    const [message] = await toMessages([updated], null);
    await emitMessage('message:updated', access, message!);
    if (!updated.suppressEmbeds) schedulePreviews(access, updated.id, content, request.log);
    return { message: message! };
  });

  app.delete('/api/webhooks/:webhookId/:token/messages/:messageId', { config: tokenLimit }, async (request, reply) => {
    const { webhook, row, channel } = await loadWebhookMessage(request);
    assertWebhookCanWrite(webhook);
    await prisma.message.delete({ where: { id: row.id } });
    io.to(await channelRooms(webhookAccess(channel))).emit('message:deleted', { serverId: channel.serverId, channelId: row.channelId, messageId: row.id });
    if (channel.type === 'THREAD') await emitThreadUpserted(channel.id);
    await deleteFiles(embedImageKeys(row.richEmbeds), request.log);
    return reply.status(204).send();
  });
}
