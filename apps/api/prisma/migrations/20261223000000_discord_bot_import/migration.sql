-- AlterTable
ALTER TABLE "discord_imports" ADD COLUMN     "cursor" TEXT,
ADD COLUMN     "discord_channel_id" TEXT;

-- One active import per target channel instead of per server: the bot imports several channels in a row.
DROP INDEX "discord_imports_one_active_per_server";
CREATE UNIQUE INDEX "discord_imports_one_active_per_channel" ON "discord_imports"("channel_id") WHERE "status" IN ('PENDING', 'RUNNING');

-- CreateTable
CREATE TABLE "discord_guild_links" (
    "id" UUID NOT NULL,
    "server_id" UUID NOT NULL,
    "guild_id" TEXT NOT NULL,
    "guild_name" TEXT NOT NULL,
    "guild_icon" TEXT,
    "linked_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "discord_guild_links_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "discord_guild_links_server_id_key" ON "discord_guild_links"("server_id");

-- CreateIndex
CREATE INDEX "discord_guild_links_guild_id_idx" ON "discord_guild_links"("guild_id");

-- AddForeignKey
ALTER TABLE "discord_guild_links" ADD CONSTRAINT "discord_guild_links_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "servers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discord_guild_links" ADD CONSTRAINT "discord_guild_links_linked_by_id_fkey" FOREIGN KEY ("linked_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
