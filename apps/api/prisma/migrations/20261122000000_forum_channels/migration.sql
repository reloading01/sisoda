-- Forum channels: posts are threads of the forum, with tags, pinning and locking.
ALTER TYPE "ChannelType" ADD VALUE 'FORUM';

CREATE TYPE "ForumSortOrder" AS ENUM ('LATEST_ACTIVITY', 'CREATION_DATE');
CREATE TYPE "ForumLayout" AS ENUM ('LIST', 'GALLERY');

ALTER TABLE "channels" ADD COLUMN "locked_at" TIMESTAMP(3),
ADD COLUMN "pinned_at" TIMESTAMP(3);

CREATE INDEX "channels_parent_id_idx" ON "channels"("parent_id");

CREATE TABLE "forum_settings" (
    "channel_id" UUID NOT NULL,
    "guidelines" TEXT,
    "default_sort" "ForumSortOrder" NOT NULL DEFAULT 'LATEST_ACTIVITY',
    "default_layout" "ForumLayout" NOT NULL DEFAULT 'LIST',
    "require_tag" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "forum_settings_pkey" PRIMARY KEY ("channel_id")
);

CREATE TABLE "forum_tags" (
    "id" UUID NOT NULL,
    "channel_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "emoji" TEXT,
    "moderated" BOOLEAN NOT NULL DEFAULT false,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "forum_tags_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "forum_post_tags" (
    "thread_id" UUID NOT NULL,
    "tag_id" UUID NOT NULL,

    CONSTRAINT "forum_post_tags_pkey" PRIMARY KEY ("thread_id","tag_id")
);

CREATE INDEX "forum_tags_channel_id_idx" ON "forum_tags"("channel_id");
CREATE INDEX "forum_post_tags_tag_id_idx" ON "forum_post_tags"("tag_id");

ALTER TABLE "forum_settings" ADD CONSTRAINT "forum_settings_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "forum_tags" ADD CONSTRAINT "forum_tags_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "forum_post_tags" ADD CONSTRAINT "forum_post_tags_thread_id_fkey" FOREIGN KEY ("thread_id") REFERENCES "channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "forum_post_tags" ADD CONSTRAINT "forum_post_tags_tag_id_fkey" FOREIGN KEY ("tag_id") REFERENCES "forum_tags"("id") ON DELETE CASCADE ON UPDATE CASCADE;
