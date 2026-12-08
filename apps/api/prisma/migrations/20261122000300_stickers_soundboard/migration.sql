-- Server stickers and the voice soundboard; messages may carry one sticker.
CREATE TABLE "stickers" (
    "id" UUID NOT NULL,
    "server_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "emoji" TEXT NOT NULL,
    "description" TEXT,
    "key" TEXT NOT NULL,
    "animated" BOOLEAN NOT NULL DEFAULT false,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stickers_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "soundboard_sounds" (
    "id" UUID NOT NULL,
    "server_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "emoji" TEXT,
    "volume" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "key" TEXT NOT NULL,
    "duration_ms" INTEGER NOT NULL,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "soundboard_sounds_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "messages" ADD COLUMN "sticker_id" UUID;
ALTER TABLE "messages" ADD COLUMN "sticker_name" TEXT;

CREATE UNIQUE INDEX "stickers_server_id_name_key" ON "stickers"("server_id", "name");
CREATE UNIQUE INDEX "soundboard_sounds_server_id_name_key" ON "soundboard_sounds"("server_id", "name");
CREATE INDEX "messages_sticker_id_idx" ON "messages"("sticker_id");

ALTER TABLE "stickers" ADD CONSTRAINT "stickers_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "servers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "stickers" ADD CONSTRAINT "stickers_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "soundboard_sounds" ADD CONSTRAINT "soundboard_sounds_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "servers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "soundboard_sounds" ADD CONSTRAINT "soundboard_sounds_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "messages" ADD CONSTRAINT "messages_sticker_id_fkey" FOREIGN KEY ("sticker_id") REFERENCES "stickers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
