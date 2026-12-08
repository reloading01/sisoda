-- Announcement channels, publishing their messages and following them into text channels.
ALTER TYPE "ChannelType" ADD VALUE 'ANNOUNCEMENT';

ALTER TABLE "messages" ADD COLUMN "published_at" TIMESTAMP(3),
ADD COLUMN "crosspost_of_id" UUID;

CREATE INDEX "messages_crosspost_of_id_idx" ON "messages"("crosspost_of_id");

ALTER TABLE "messages" ADD CONSTRAINT "messages_crosspost_of_id_fkey" FOREIGN KEY ("crosspost_of_id") REFERENCES "messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "channel_follows" (
    "id" UUID NOT NULL,
    "source_channel_id" UUID NOT NULL,
    "target_channel_id" UUID NOT NULL,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "channel_follows_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "channel_follows_source_channel_id_target_channel_id_key" ON "channel_follows"("source_channel_id", "target_channel_id");

CREATE INDEX "channel_follows_target_channel_id_idx" ON "channel_follows"("target_channel_id");

ALTER TABLE "channel_follows" ADD CONSTRAINT "channel_follows_source_channel_id_fkey" FOREIGN KEY ("source_channel_id") REFERENCES "channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "channel_follows" ADD CONSTRAINT "channel_follows_target_channel_id_fkey" FOREIGN KEY ("target_channel_id") REFERENCES "channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "channel_follows" ADD CONSTRAINT "channel_follows_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
