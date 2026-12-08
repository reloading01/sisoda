-- AlterTable
ALTER TABLE "users" ADD COLUMN "bot_interactions_url" TEXT,
ADD COLUMN "bot_interactions_key" TEXT;

-- AlterTable
ALTER TABLE "bot_commands" ADD COLUMN "default_member_permissions" BIGINT;
