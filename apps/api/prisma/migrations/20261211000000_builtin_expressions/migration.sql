-- Emoji and stickers without a server are Sisoda's own set.
ALTER TABLE "server_emojis" ALTER COLUMN "server_id" DROP NOT NULL;
ALTER TABLE "stickers" ALTER COLUMN "server_id" DROP NOT NULL;
