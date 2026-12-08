import { z } from 'zod';
import type { PublicUser } from './auth.js';
import { createThreadSchema, type ThreadSummary } from './community.js';
import { ATTACHMENTS_PER_MESSAGE, messageContentSchema, reactionEmojiSchema } from './messages.js';

// Forum channels: every post is a thread of the forum whose first message is the post body.
export const FORUM_TAGS_MAX = 20;
export const FORUM_POST_TAGS_MAX = 5;
export const FORUM_GUIDELINES_MAX = 4000;
export const FORUM_TAG_NAME_MAX = 20;
export const FORUM_POSTS_PAGE = 25;

export const forumSortOrders = ['LATEST_ACTIVITY', 'CREATION_DATE'] as const;
export type ForumSortOrder = (typeof forumSortOrders)[number];
export const forumLayouts = ['LIST', 'GALLERY'] as const;
export type ForumLayout = (typeof forumLayouts)[number];

export interface ForumTag {
  id: string;
  name: string;
  emoji: string | null;
  // Only members who manage threads may put it on a post (or take it off).
  moderated: boolean;
}

export interface ForumSettings {
  channelId: string;
  guidelines: string | null;
  defaultSort: ForumSortOrder;
  defaultLayout: ForumLayout;
  requireTag: boolean;
  tags: ForumTag[];
}

const forumTagInputSchema = z.object({
  // Present for a tag that already exists; posts keep it through renames.
  id: z.uuid().optional(),
  name: z
    .string()
    .trim()
    .min(1, { error: 'Etiket adını yaz.' })
    .max(FORUM_TAG_NAME_MAX, { error: `Etiket adı en fazla ${FORUM_TAG_NAME_MAX} karakter olabilir.` }),
  emoji: reactionEmojiSchema.nullable().default(null),
  moderated: z.boolean().default(false),
});

// tags is the complete list in display order: tags left out are removed from the forum and its posts.
export const updateForumSchema = z
  .object({
    guidelines: z
      .string()
      .trim()
      .max(FORUM_GUIDELINES_MAX, { error: `Kurallar en fazla ${FORUM_GUIDELINES_MAX} karakter olabilir.` })
      .transform((text) => text || null)
      .nullable(),
    defaultSort: z.enum(forumSortOrders),
    defaultLayout: z.enum(forumLayouts),
    requireTag: z.boolean(),
    tags: z
      .array(forumTagInputSchema)
      .max(FORUM_TAGS_MAX, { error: `Bir forumda en fazla ${FORUM_TAGS_MAX} etiket olabilir.` })
      .refine((tags) => new Set(tags.map((t) => t.name.toLocaleLowerCase('tr-TR'))).size === tags.length, {
        error: 'Aynı adla iki etiket olamaz.',
      }),
  })
  .partial()
  .refine((value) => Object.values(value).some((v) => v !== undefined), { error: 'Değişiklik yok.' });
export type UpdateForumInput = z.input<typeof updateForumSchema>;

export const forumPostTitleSchema = createThreadSchema.shape.name;
export const forumPostTagIdsSchema = z
  .array(z.uuid())
  .max(FORUM_POST_TAGS_MAX, { error: `Bir gönderide en fazla ${FORUM_POST_TAGS_MAX} etiket olabilir.` })
  .transform((ids) => [...new Set(ids)]);

export const createForumPostSchema = z.object({
  title: forumPostTitleSchema,
  content: messageContentSchema.default(''),
  attachmentIds: z.array(z.uuid()).max(ATTACHMENTS_PER_MESSAGE).default([]),
  tagIds: forumPostTagIdsSchema.default([]),
});
export type CreateForumPostInput = z.input<typeof createForumPostSchema>;

export const forumPostsQuerySchema = z.object({
  sort: z.enum(forumSortOrders).optional(),
  // Comma separated; a post matches when it has any of them.
  tagIds: z
    .string()
    .transform((value) => [...new Set(value.split(',').filter(Boolean))])
    .pipe(z.array(z.uuid()).max(FORUM_TAGS_MAX))
    .optional(),
  q: z.string().trim().max(100).optional(),
  offset: z.coerce.number().int().min(0).max(5000).default(0),
});

export interface ForumPost extends ThreadSummary {
  author: PublicUser | null;
  createdAt: string;
  tagIds: string[];
  pinned: boolean;
  // The start of the post body as plain markdown source; empty when the body is gone or files only.
  preview: string;
  // The first image or video of the post body, for the gallery layout.
  thumbnail: { url: string; width: number | null; height: number | null; video: boolean; description: string | null } | null;
}

export interface ForumSettingsResponse {
  forum: ForumSettings;
}
export interface ForumPostResponse {
  post: ForumPost;
}
export interface ForumPostsResponse {
  // Pinned posts first, then in the requested order.
  posts: ForumPost[];
  hasMore: boolean;
}
