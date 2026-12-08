import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  displayNameOf,
  forwardMessageSchema,
  MENTION_PATTERN,
  ROLE_MENTION_PATTERN,
  decodeRoleMentions,
  Permission,
  type Attachment,
  type ForwardResponse,
  type Message,
  type MessageForward,
  type PublicUser,
} from '@sisoda/shared';
import { perUserLimit, publicUserSelect, requireUser } from '../auth.ts';
import { assertAgeConfirmed, assertCanContact, assertCanWrite, isDm, loadChannelAccess, type ChannelAccess } from '../channels.ts';
import { prisma } from '../db.ts';
import { ApiError, parse } from '../errors.ts';
import { copyFile, deleteFiles } from '../files.ts';
import { requirePermission } from '../permissions.ts';
import { BLOCKED_DM, cleanContent, createMessage, loadMessage, NO_SEND } from './messages.ts';

// Stored in messages.forward; the author is looked up when serializing so name changes show.
export interface StoredForward {
  content: string;
  authorId: string | null;
  webhookName: string | null;
  createdAt: string;
  sourceChannelName: string | null;
  sourceServerName: string | null;
  source: MessageForward['source'];
}

export const toMessageForward = (stored: StoredForward, attachments: Attachment[], users: Map<string, PublicUser>): MessageForward => ({
  content: stored.content,
  author: (stored.authorId && users.get(stored.authorId)) || null,
  webhookName: stored.webhookName,
  createdAt: stored.createdAt,
  sourceChannelName: stored.sourceChannelName,
  sourceServerName: stored.sourceServerName,
  source: stored.source,
  attachments,
});

const id = z.uuid({ error: 'Geçersiz kimlik.' });
const messageParams = z.object({ channelId: id, messageId: id });

// Known users and roles become plain "@name" text, so the copy never pings and reads right outside the
// original server; unknown ids stay tokens and show as an unknown user or role.
export async function plainMentions(content: string) {
  const ids = [...new Set([...content.matchAll(MENTION_PATTERN)].map((m) => m[1] ?? ''))];
  const roleIds = [...new Set([...content.matchAll(ROLE_MENTION_PATTERN)].map((m) => m[1] ?? ''))].filter((value) => id.safeParse(value).success);
  if (ids.length === 0 && roleIds.length === 0) return content;
  const [users, roles] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: ids } }, select: publicUserSelect }),
    prisma.role.findMany({ where: { id: { in: roleIds } }, select: { id: true, name: true } }),
  ]);
  const byId = new Map(users.map((u) => [u.id, u]));
  const named = content.replace(MENTION_PATTERN, (token, userId: string) => {
    const user = byId.get(userId);
    return user ? `@${displayNameOf(user)}` : token;
  });
  return decodeRoleMentions(named, new Map(roles.map((r) => [r.id, r])));
}

async function snapshotOf(channel: ChannelAccess, row: Awaited<ReturnType<typeof loadMessage>>): Promise<StoredForward> {
  // Forwarding a forward passes the original on, not the wrapper.
  if (row.forward) return row.forward as unknown as StoredForward;
  const { name, server } = await prisma.channel.findUniqueOrThrow({
    where: { id: channel.id },
    select: { name: true, server: { select: { name: true } } },
  });
  return {
    // Spoiler markup stays as written; a poll travels as its question.
    content: await plainMentions(cleanContent(row.poll ? row.poll.question : row.content)),
    authorId: row.authorId,
    webhookName: row.webhookName,
    createdAt: row.createdAt.toISOString(),
    sourceChannelName: name || null,
    sourceServerName: server?.name ?? null,
    source: { serverId: channel.serverId, channelId: channel.id, parentId: channel.parentId, messageId: row.id },
  };
}

// Copies files into another channel as unclaimed rows for `use` to claim; if it fails, the copies go.
export async function withCopiedFiles<T>(
  files: Awaited<ReturnType<typeof loadMessage>>['attachments'],
  channelId: string,
  uploaderId: string,
  log: FastifyBaseLogger,
  use: (attachmentIds: string[]) => Promise<T>,
) {
  const copies = files.map((file, i) => ({
    channelId,
    uploaderId,
    key: `attachments/${randomUUID()}`,
    filename: file.filename,
    contentType: file.contentType,
    size: file.size,
    width: file.width,
    height: file.height,
    isVoiceMessage: file.isVoiceMessage,
    durationMs: file.durationMs,
    // Keeps the original order, which messages list by creation time.
    createdAt: new Date(Date.now() + i),
  }));
  let attachmentIds: string[] = [];
  try {
    await Promise.all(copies.map((copy, i) => copyFile(files[i]!.key, copy.key)));
    attachmentIds = (await prisma.attachment.createManyAndReturn({ data: copies, select: { id: true } })).map((a) => a.id);
    return await use(attachmentIds);
  } catch (error) {
    if (attachmentIds.length > 0) await prisma.attachment.deleteMany({ where: { id: { in: attachmentIds }, messageId: null } });
    await deleteFiles(
      copies.map((c) => c.key),
      log,
    );
    throw error;
  }
}

export async function forwardRoutes(app: FastifyInstance) {
  app.post(
    '/api/channels/:channelId/messages/:messageId/forward',
    { config: perUserLimit(10, '1 minute') },
    async (request, reply): Promise<ForwardResponse> => {
      const user = await requireUser(request);
      const { channelId, messageId } = parse(messageParams, request.params);
      const { channelIds, comment } = parse(forwardMessageSchema, request.body);
      const source = await loadChannelAccess(channelId, user.id);
      assertAgeConfirmed(source, user);
      const original = await loadMessage(channelId, messageId);
      const snapshot = await snapshotOf(source, original);
      const files = original.attachments;
      if (!snapshot.content && files.length === 0) throw new ApiError(400, 'VALIDATION', 'Bu mesaj iletilemez.');

      // Every target is checked before anything is sent, so a refusal sends nothing.
      const targets: ChannelAccess[] = [];
      for (const targetId of channelIds) {
        const target = await loadChannelAccess(targetId, user.id);
        assertCanWrite(target, Permission.SEND_MESSAGES, NO_SEND);
        if (files.length > 0) requirePermission(target.permissions, Permission.ATTACH_FILES, 'Bu kanala dosya gönderme iznin yok.');
        await assertCanContact(target, user.id, BLOCKED_DM);
        targets.push(target);
      }

      const messages: Message[] = [];
      for (const target of targets) {
        messages.push(
          await withCopiedFiles(files, target.id, user.id, request.log, (attachmentIds) =>
            createMessage(
              target,
              user.id,
              {
                content: comment ?? '',
                attachmentIds,
                forward: {
                  ...snapshot,
                  // A DM's location means nothing to the people of a server channel.
                  source: snapshot.source?.serverId === null && !isDm(target) ? null : snapshot.source,
                },
              },
              request.log,
            ),
          ),
        );
      }
      reply.status(201);
      return { messages };
    },
  );
}
