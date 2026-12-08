-- CreateEnum
CREATE TYPE "DiscordImportStatus" AS ENUM ('PENDING', 'RUNNING', 'DONE', 'FAILED');

-- AlterTable
ALTER TABLE "messages" ADD COLUMN     "imported_avatar_url" TEXT,
ADD COLUMN     "imported_id" TEXT,
ADD COLUMN     "imported_reactions" JSONB;

-- CreateTable
CREATE TABLE "discord_imports" (
    "id" UUID NOT NULL,
    "server_id" UUID NOT NULL,
    "channel_id" UUID,
    "requested_by_id" UUID,
    "status" "DiscordImportStatus" NOT NULL DEFAULT 'PENDING',
    "file_key" TEXT,
    "file_name" TEXT NOT NULL,
    "file_size" INTEGER NOT NULL,
    "source_channel" TEXT,
    "bytes_read" INTEGER NOT NULL DEFAULT 0,
    "imported" INTEGER NOT NULL DEFAULT 0,
    "duplicates" INTEGER NOT NULL DEFAULT 0,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "limit_reached" BOOLEAN NOT NULL DEFAULT false,
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "discord_imports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "discord_imports_server_id_created_at_idx" ON "discord_imports"("server_id", "created_at");

-- CreateIndex
CREATE INDEX "discord_imports_status_idx" ON "discord_imports"("status");

-- One import at a time per server.
CREATE UNIQUE INDEX "discord_imports_one_active_per_server" ON "discord_imports"("server_id") WHERE "status" IN ('PENDING', 'RUNNING');

-- CreateIndex
CREATE UNIQUE INDEX "messages_channel_id_imported_id_key" ON "messages"("channel_id", "imported_id");

-- AddForeignKey
ALTER TABLE "discord_imports" ADD CONSTRAINT "discord_imports_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "servers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discord_imports" ADD CONSTRAINT "discord_imports_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discord_imports" ADD CONSTRAINT "discord_imports_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
