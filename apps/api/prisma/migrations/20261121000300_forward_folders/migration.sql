-- Forwarded messages: a snapshot of the original; search also covers the forwarded text.
ALTER TABLE "messages" ADD COLUMN "forward" JSONB;
ALTER TABLE "messages" ALTER COLUMN "search" SET EXPRESSION AS (
  to_tsvector('turkish'::regconfig, content || ' ' || COALESCE(forward ->> 'content', ''))
);

-- Server rail order and folders, per user.
ALTER TABLE "users" ADD COLUMN "server_layout" JSONB NOT NULL DEFAULT '[]';
