ALTER TABLE "poll_options" ADD COLUMN "starts_at" TIMESTAMP(3);
ALTER TABLE "polls" ADD COLUMN "event_id" UUID;
ALTER TABLE "polls" ADD CONSTRAINT "polls_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "server_events"("id") ON DELETE SET NULL ON UPDATE CASCADE;
