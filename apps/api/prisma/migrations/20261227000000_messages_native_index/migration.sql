-- Unread lookups skip imported Discord history; without this they walk every imported row.
CREATE INDEX "messages_channel_id_id_native_idx" ON "messages"("channel_id", "id") WHERE "imported_id" IS NULL;
