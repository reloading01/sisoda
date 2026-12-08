-- Several Discord channels may feed one Sisoda channel; only the same source twice at once is refused.
DROP INDEX "discord_imports_one_active_per_channel";
CREATE UNIQUE INDEX "discord_imports_one_active_per_source" ON "discord_imports"("channel_id", COALESCE("discord_channel_id", '')) WHERE "status" IN ('PENDING', 'RUNNING');
