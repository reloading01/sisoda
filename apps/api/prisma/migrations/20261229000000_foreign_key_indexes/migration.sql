-- Deleting a message or channel looks these columns up through their foreign keys; unindexed, each lookup scans the table.
-- CreateIndex
CREATE INDEX "attachments_channel_id_idx" ON "attachments"("channel_id");

-- CreateIndex
CREATE INDEX "channel_read_states_channel_id_idx" ON "channel_read_states"("channel_id");

-- CreateIndex
CREATE INDEX "inbox_items_message_id_idx" ON "inbox_items"("message_id");

-- CreateIndex
CREATE INDEX "message_reminders_message_id_idx" ON "message_reminders"("message_id");

-- CreateIndex
CREATE INDEX "messages_reply_to_id_idx" ON "messages"("reply_to_id");

-- CreateIndex
CREATE INDEX "saved_messages_message_id_idx" ON "saved_messages"("message_id");
