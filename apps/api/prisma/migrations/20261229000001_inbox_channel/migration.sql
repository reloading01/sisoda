-- The inbox filters by channel; a copy of the message's channel spares it a join over every message.
ALTER TABLE "inbox_items" ADD COLUMN "channel_id" UUID;
UPDATE "inbox_items" i SET "channel_id" = m."channel_id" FROM "messages" m WHERE m."id" = i."message_id";
ALTER TABLE "inbox_items" ALTER COLUMN "channel_id" SET NOT NULL;

-- CreateIndex
CREATE INDEX "inbox_items_user_id_channel_id_idx" ON "inbox_items"("user_id", "channel_id");
