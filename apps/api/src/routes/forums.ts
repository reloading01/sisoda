import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  createForumPostSchema,
  FORUM_POSTS_PAGE,
  forumPostsQuerySchema,
  Permission,
  updateForumSchema,
  type ForumPost,
  type ForumPostResponse,
  type ForumPostsResponse,
  type ForumSettings,
  type ForumSettingsResponse,
  isForumType,
} from '@sisoda/shared';
import { audit } from '../audit.ts';
import { enforceAutoMod } from '../automod.ts';
import { perUserLimit, publicUserSelect, requireUser, toPublicUser } from '../auth.ts';
import {
  assertAgeConfirmed,
  assertCanWrite,
  channelRooms,
  loadChannelAccess,
  managesThreads,
  threadSummarySelect,
  toThreadSummary,
} from '../channels.ts';
import { prisma, redis } from '../db.ts';
import { ApiError, parse } from '../errors.ts';
import { fileUrl } from '../files.ts';
import { Prisma } from '../generated/prisma/client.ts';
import { invalidateAuthz, requirePermission } from '../permissions.ts';
import { io } from '../realtime.ts';
import { claimSlowModeSlot, createMessage, NO_SEND } from './messages.ts';

const PREVIEW_LENGTH = 300;

const id = z.uuid({ error: 'Geçersiz kimlik.' });
const forumParams = z.object({ channelId: id });
const postParams = z.object({ channelId: id, postId: id });

const invalid = (field: string, message: string) =>
  new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { [field]: message });
const postNotFound = () => new ApiError(404, 'NOT_FOUND', 'Gönderi bulunamadı.');

const forumPostSelect = {
  ...threadSummarySelect,
  createdAt: true,
  pinnedAt: true,
  owner: { select: publicUserSelect },
  postTags: { select: { tagId: true }, orderBy: { tag: { position: 'asc' } } },
  starterMessage: {
    select: {
      content: true,
      attachments: {
        where: { OR: [{ contentType: { startsWith: 'image/' } }, { contentType: { startsWith: 'video/' } }] },
        orderBy: { createdAt: 'asc' },
        take: 1,
        select: { key: true, width: true, height: true, contentType: true, description: true },
      },
    },
  },
} satisfies Prisma.ChannelSelect;
type ForumPostRow = Prisma.ChannelGetPayload<{ select: typeof forumPostSelect }>;

const toForumPost = (row: ForumPostRow): ForumPost => {
  const image = row.starterMessage?.attachments[0];
  return {
    ...toThreadSummary(row),
    author: row.owner && toPublicUser(row.owner),
    createdAt: row.createdAt.toISOString(),
    tagIds: row.postTags.map((t) => t.tagId),
    pinned: row.pinnedAt !== null,
    preview: row.starterMessage?.content.slice(0, PREVIEW_LENGTH) ?? '',
    thumbnail: image
      ? {
          url: fileUrl(image.key),
          width: image.width,
          height: image.height,
          video: image.contentType.startsWith('video/'),
          description: image.description,
        }
      : null,
  };
};

// Every forum post change goes to everyone who can see the forum.
export async function emitForumPost(threadId: string) {
  const row = await prisma.channel.findUnique({
    where: { id: threadId },
    select: { ...forumPostSelect, serverId: true, parent: { select: { type: true } } },
  });
  if (!row?.serverId || !row.parentId || !isForumType(row.parent?.type)) return;
  io.to(await channelRooms({ id: row.parentId, serverId: row.serverId, recipientIds: [] })).emit('forumPost:upserted', {
    serverId: row.serverId,
    post: toForumPost(row),
  });
}

// Post lists carry each post's title, opening text and cover image, so an age limit applies to them too.
async function loadForum(channelId: string, user: { id: string; isBot: boolean; ageConfirmedAt: Date | null }) {
  const forum = await loadChannelAccess(channelId, user.id);
  if (!isForumType(forum.type) || !forum.serverId) throw new ApiError(400, 'VALIDATION', 'Bu kanal bir forum değil.');
  assertAgeConfirmed(forum, user);
  return { ...forum, serverId: forum.serverId };
}

// Media channels always show as a gallery.
async function forumSettings(channelId: string, media: boolean): Promise<ForumSettings> {
  const [settings, tags] = await Promise.all([
    prisma.forumSettings.findUnique({ where: { channelId } }),
    prisma.forumTag.findMany({ where: { channelId }, orderBy: [{ position: 'asc' }, { id: 'asc' }] }),
  ]);
  return {
    channelId,
    guidelines: settings?.guidelines ?? null,
    defaultSort: settings?.defaultSort ?? 'LATEST_ACTIVITY',
    defaultLayout: media ? 'GALLERY' : (settings?.defaultLayout ?? 'LIST'),
    requireTag: settings?.requireTag ?? false,
    tags: tags.map((t) => ({ id: t.id, name: t.name, emoji: t.emoji, moderated: t.moderated })),
  };
}

// The tags a post may end up with: all from this forum, at least one when the forum asks for it, and
// moderated ones added or taken off only by members who manage threads.
export async function checkPostTags(forumId: string, permissions: bigint, next: string[], previous: string[]) {
  const [tags, settings] = await Promise.all([
    prisma.forumTag.findMany({ where: { channelId: forumId }, select: { id: true, moderated: true } }),
    prisma.forumSettings.findUnique({ where: { channelId: forumId }, select: { requireTag: true } }),
  ]);
  const byId = new Map(tags.map((t) => [t.id, t]));
  if (next.some((tagId) => !byId.has(tagId))) throw invalid('tagIds', 'Etiket bulunamadı.');
  if (settings?.requireTag && next.length === 0 && tags.length > 0) throw invalid('tagIds', 'Bu forumda en az bir etiket seçmelisin.');
  const changed = [...next.filter((t) => !previous.includes(t)), ...previous.filter((t) => !next.includes(t))];
  if (!managesThreads(permissions) && changed.some((tagId) => byId.get(tagId)?.moderated)) {
    throw new ApiError(403, 'FORBIDDEN', 'Bu etiketi yalnızca moderatörler kullanabilir.');
  }
}

const likePattern = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export async function forumRoutes(app: FastifyInstance) {
  app.get('/api/channels/:channelId/forum', async (request): Promise<ForumSettingsResponse> => {
    const user = await requireUser(request);
    const { channelId } = parse(forumParams, request.params);
    const forum = await loadForum(channelId, user);
    return { forum: await forumSettings(channelId, forum.type === 'MEDIA') };
  });

  app.patch('/api/channels/:channelId/forum', { config: perUserLimit(20, '1 minute') }, async (request): Promise<ForumSettingsResponse> => {
    const user = await requireUser(request);
    const { channelId } = parse(forumParams, request.params);
    const forum = await loadForum(channelId, user);
    requirePermission(forum.permissions, Permission.MANAGE_CHANNELS, 'Bu kanalı yönetme iznin yok.');
    const input = parse(updateForumSchema, request.body);
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;
      const { guidelines, defaultSort, defaultLayout, requireTag } = input;
      const settings = { guidelines, defaultSort, defaultLayout, requireTag };
      await tx.forumSettings.upsert({ where: { channelId }, create: { channelId, ...settings }, update: settings });
      if (input.tags) {
        const existing = new Set((await tx.forumTag.findMany({ where: { channelId }, select: { id: true } })).map((t) => t.id));
        if (input.tags.some((tag) => tag.id !== undefined && !existing.has(tag.id))) throw invalid('tags', 'Etiket bulunamadı.');
        const kept = input.tags.flatMap((tag) => (tag.id ? [tag.id] : []));
        await tx.forumTag.deleteMany({ where: { channelId, id: { notIn: kept } } });
        for (const [position, tag] of input.tags.entries()) {
          const data = { name: tag.name, emoji: tag.emoji, moderated: tag.moderated, position };
          if (tag.id) await tx.forumTag.update({ where: { id: tag.id }, data });
          else await tx.forumTag.create({ data: { channelId, ...data } });
        }
      }
      const final = await tx.forumSettings.findUniqueOrThrow({ where: { channelId }, select: { requireTag: true } });
      if (final.requireTag && (await tx.forumTag.count({ where: { channelId } })) === 0) {
        throw invalid('requireTag', 'Etiket zorunlu olacaksa önce en az bir etiket ekle.');
      }
    });
    const { name } = await prisma.channel.findUniqueOrThrow({ where: { id: channelId }, select: { name: true } });
    await audit(forum.serverId, user.id, 'CHANNEL_UPDATE', channelId, { name, forum: Object.keys(input) });
    const settings = await forumSettings(channelId, forum.type === 'MEDIA');
    io.to(await channelRooms(forum)).emit('forum:updated', { serverId: forum.serverId, forum: settings });
    return { forum: settings };
  });

  app.get('/api/channels/:channelId/posts', async (request): Promise<ForumPostsResponse> => {
    const user = await requireUser(request);
    const { channelId } = parse(forumParams, request.params);
    await loadForum(channelId, user);
    const query = parse(forumPostsQuerySchema, request.query);
    const sort =
      query.sort ??
      (await prisma.forumSettings.findUnique({ where: { channelId }, select: { defaultSort: true } }))?.defaultSort ??
      'LATEST_ACTIVITY';
    const order =
      sort === 'CREATION_DATE'
        ? Prisma.sql`c.created_at DESC`
        : Prisma.sql`COALESCE((SELECT max(m.created_at) FROM messages m WHERE m.channel_id = c.id), c.created_at) DESC`;
    const rows = await prisma.$queryRaw<{ id: string }[]>`
      SELECT c.id FROM channels c
      WHERE c.parent_id = ${channelId}::uuid AND c.type = 'THREAD'
        ${
          query.tagIds?.length
            ? Prisma.sql`AND EXISTS (SELECT 1 FROM forum_post_tags t WHERE t.thread_id = c.id AND t.tag_id = ANY(${query.tagIds}::uuid[]))`
            : Prisma.empty
        }
        ${
          query.q
            ? Prisma.sql`AND (c.name ILIKE ${likePattern(query.q)}
                OR EXISTS (SELECT 1 FROM messages m WHERE m.channel_id = c.id AND m.search @@ websearch_to_tsquery('turkish', ${query.q})))`
            : Prisma.empty
        }
      ORDER BY c.pinned_at IS NULL, c.pinned_at DESC, ${order}, c.id DESC
      LIMIT ${FORUM_POSTS_PAGE + 1} OFFSET ${query.offset}`;
    const ids = rows.slice(0, FORUM_POSTS_PAGE).map((r) => r.id);
    const posts = await prisma.channel.findMany({ where: { id: { in: ids } }, select: forumPostSelect });
    const byId = new Map(posts.map((p) => [p.id, p]));
    return {
      posts: ids.flatMap((postId) => {
        const row = byId.get(postId);
        return row ? [toForumPost(row)] : [];
      }),
      hasMore: rows.length > FORUM_POSTS_PAGE,
    };
  });

  app.get('/api/channels/:channelId/posts/:postId', async (request): Promise<ForumPostResponse> => {
    const user = await requireUser(request);
    const { channelId, postId } = parse(postParams, request.params);
    await loadForum(channelId, user);
    const row = await prisma.channel.findFirst({ where: { id: postId, parentId: channelId, type: 'THREAD' }, select: forumPostSelect });
    if (!row) throw postNotFound();
    return { post: toForumPost(row) };
  });

  app.post('/api/channels/:channelId/posts', { config: perUserLimit(10, '1 minute') }, async (request, reply): Promise<ForumPostResponse> => {
    const user = await requireUser(request);
    const { channelId } = parse(forumParams, request.params);
    const forum = await loadForum(channelId, user);
    assertCanWrite(forum, Permission.SEND_MESSAGES, NO_SEND);
    requirePermission(forum.permissions, Permission.CREATE_THREADS, 'Bu forumda gönderi açma iznin yok.');
    const input = parse(createForumPostSchema, request.body);
    if (input.attachmentIds.length > 0) {
      requirePermission(forum.permissions, Permission.ATTACH_FILES, 'Bu kanala dosya gönderme iznin yok.');
    }
    if (forum.type === 'MEDIA') {
      const media = await prisma.attachment.count({
        where: {
          id: { in: input.attachmentIds },
          uploaderId: user.id,
          channelId,
          messageId: null,
          OR: [{ contentType: { startsWith: 'image/' } }, { contentType: { startsWith: 'video/' } }],
        },
      });
      if (media === 0) throw invalid('attachmentIds', 'Medya kanalındaki gönderiye en az bir resim ya da video ekle.');
    }
    await checkPostTags(channelId, forum.permissions, input.tagIds, []);
    await enforceAutoMod(forum, { userId: user.id }, [input.title], 'text', request.log);
    // Slow mode counts posts in the forum; the post's own replies follow the same pace.
    const slowModeKey = await claimSlowModeSlot(forum, user.id);
    let threadId: string | null = null;
    try {
      threadId = await prisma.$transaction(async (tx) => {
        const thread = await tx.channel.create({
          data: {
            serverId: forum.serverId,
            parentId: channelId,
            ownerId: user.id,
            name: input.title,
            type: 'THREAD',
            slowModeSeconds: forum.slowModeSeconds,
            postTags: { createMany: { data: input.tagIds.map((tagId) => ({ tagId })) } },
          },
          select: { id: true },
        });
        // Files are uploaded to the forum before the post exists; they move into it with the body.
        if (input.attachmentIds.length > 0) {
          const { count } = await tx.attachment.updateMany({
            where: { id: { in: input.attachmentIds }, uploaderId: user.id, channelId, messageId: null },
            data: { channelId: thread.id },
          });
          if (count !== new Set(input.attachmentIds).size) throw invalid('attachmentIds', 'Ekler bulunamadı ya da zaten kullanılmış.');
        }
        return thread.id;
      });
      // Before the body goes out: notifications compute thread permissions from the cached parent map.
      invalidateAuthz(forum.serverId);
      const thread = await loadChannelAccess(threadId, user.id);
      const message = await createMessage(
        { ...thread, slowModeSeconds: 0 },
        user.id,
        { content: input.content, attachmentIds: input.attachmentIds },
        request.log,
      );
      await prisma.channel.update({ where: { id: threadId }, data: { starterMessageId: message.id } });
    } catch (error) {
      if (slowModeKey) await redis.del(slowModeKey);
      if (threadId) {
        const failedId = threadId;
        await prisma.$transaction([
          prisma.attachment.updateMany({ where: { channelId: failedId, messageId: null }, data: { channelId } }),
          prisma.channel.deleteMany({ where: { id: failedId } }),
        ]);
        invalidateAuthz(forum.serverId);
      }
      throw error;
    }
    await emitForumPost(threadId);
    const row = await prisma.channel.findUniqueOrThrow({ where: { id: threadId }, select: forumPostSelect });
    reply.status(201);
    return { post: toForumPost(row) };
  });
}
