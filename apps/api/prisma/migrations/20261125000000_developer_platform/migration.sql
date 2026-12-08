-- DropIndex
DROP INDEX "bot_commands_bot_id_name_key";

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "bot_client_secret_hash" TEXT,
ADD COLUMN     "bot_privacy_url" TEXT,
ADD COLUMN     "bot_privileged_intents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "bot_redirect_uris" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "bot_terms_url" TEXT;

-- AlterTable
ALTER TABLE "messages" ADD COLUMN     "silent" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "suppress_embeds" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "webhook_avatar_key" TEXT;

-- AlterTable
ALTER TABLE "webhooks" ADD COLUMN     "avatar_key" TEXT;

-- AlterTable
ALTER TABLE "bot_commands" ADD COLUMN     "description_localizations" JSONB,
ADD COLUMN     "name_localizations" JSONB,
ADD COLUMN     "server_id" UUID,
ADD COLUMN     "type" TEXT NOT NULL DEFAULT 'chatInput';

-- CreateTable
CREATE TABLE "oauth_tokens" (
    "id" UUID NOT NULL,
    "bot_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "scopes" TEXT[],
    "access_token_hash" TEXT NOT NULL,
    "refresh_token_hash" TEXT NOT NULL,
    "access_expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "oauth_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "oauth_tokens_access_token_hash_key" ON "oauth_tokens"("access_token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "oauth_tokens_refresh_token_hash_key" ON "oauth_tokens"("refresh_token_hash");

-- CreateIndex
CREATE INDEX "oauth_tokens_user_id_bot_id_idx" ON "oauth_tokens"("user_id", "bot_id");

-- CreateIndex
CREATE INDEX "bot_commands_server_id_idx" ON "bot_commands"("server_id");

-- CreateIndex
-- NULLS NOT DISTINCT: global commands (server_id NULL) must be unique per bot, type and name too.
CREATE UNIQUE INDEX "bot_commands_bot_id_server_id_type_name_key" ON "bot_commands"("bot_id", "server_id", "type", "name") NULLS NOT DISTINCT;

-- AddForeignKey
ALTER TABLE "bot_commands" ADD CONSTRAINT "bot_commands_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "servers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "oauth_tokens" ADD CONSTRAINT "oauth_tokens_bot_id_fkey" FOREIGN KEY ("bot_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "oauth_tokens" ADD CONSTRAINT "oauth_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Bots made before intents existed already received every event; keep them working by turning on the
-- privileged intents (SERVER_MEMBERS | SERVER_PRESENCES | MESSAGE_CONTENT) for them.
UPDATE "users" SET "bot_privileged_intents" = 33026 WHERE "is_bot" = true;
