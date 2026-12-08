-- CreateEnum
CREATE TYPE "MediaFilter" AS ENUM ('OFF', 'NO_ROLES', 'ALL');

-- CreateEnum
CREATE TYPE "EventRecurrence" AS ENUM ('NONE', 'DAILY', 'WEEKLY', 'MONTHLY');

-- CreateEnum
CREATE TYPE "AppealStatus" AS ENUM ('OPEN', 'ACCEPTED', 'REJECTED');

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "age_confirmed_at" TIMESTAMP(3),
ADD COLUMN     "tag_server_id" UUID;

-- AlterTable
ALTER TABLE "servers" ADD COLUMN     "ban_appeals" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "default_notification_level" "NotificationLevel" NOT NULL DEFAULT 'MENTIONS',
ADD COLUMN     "dms_paused_until" TIMESTAMP(3),
ADD COLUMN     "invites_paused_until" TIMESTAMP(3),
ADD COLUMN     "join_messages" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "media_filter" "MediaFilter" NOT NULL DEFAULT 'OFF',
ADD COLUMN     "onboarding" JSONB,
ADD COLUMN     "onboarding_enabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "raid_detected_at" TIMESTAMP(3),
ADD COLUMN     "system_channel_id" UUID,
ADD COLUMN     "tag" TEXT,
ADD COLUMN     "verification_level" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "server_members" ADD COLUMN     "guide_steps_done" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "onboarded_at" TIMESTAMP(3),
ADD COLUMN     "onboarding_option_ids" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "channels" ADD COLUMN     "nsfw" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "messages" ADD COLUMN     "system_type" TEXT,
ADD COLUMN     "system_variant" INTEGER;

-- AlterTable
ALTER TABLE "roles" ADD COLUMN     "color2" TEXT,
ADD COLUMN     "icon_emoji" TEXT,
ADD COLUMN     "icon_key" TEXT;

-- AlterTable
ALTER TABLE "server_events" ADD COLUMN     "cover_key" TEXT,
ADD COLUMN     "recurrence" "EventRecurrence" NOT NULL DEFAULT 'NONE';

-- CreateTable
CREATE TABLE "ban_appeals" (
    "id" UUID NOT NULL,
    "server_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "text" TEXT NOT NULL,
    "status" "AppealStatus" NOT NULL DEFAULT 'OPEN',
    "response" TEXT,
    "resolved_by_id" UUID,
    "resolved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ban_appeals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "server_daily_stats" (
    "server_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "joins" INTEGER NOT NULL DEFAULT 0,
    "leaves" INTEGER NOT NULL DEFAULT 0,
    "voice_seconds" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "server_daily_stats_pkey" PRIMARY KEY ("server_id","day")
);

-- CreateIndex
CREATE INDEX "ban_appeals_server_id_status_idx" ON "ban_appeals"("server_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ban_appeals_server_id_user_id_key" ON "ban_appeals"("server_id", "user_id");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_tag_server_id_fkey" FOREIGN KEY ("tag_server_id") REFERENCES "servers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "servers" ADD CONSTRAINT "servers_system_channel_id_fkey" FOREIGN KEY ("system_channel_id") REFERENCES "channels"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ban_appeals" ADD CONSTRAINT "ban_appeals_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "servers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ban_appeals" ADD CONSTRAINT "ban_appeals_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ban_appeals" ADD CONSTRAINT "ban_appeals_resolved_by_id_fkey" FOREIGN KEY ("resolved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "server_daily_stats" ADD CONSTRAINT "server_daily_stats_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "servers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Insights start from the join dates of the current members, bots left out (timestamps are UTC).
INSERT INTO "server_daily_stats" ("server_id", "day", "joins")
SELECT sm."server_id", sm."joined_at"::date, count(*)::int
FROM "server_members" sm
JOIN "users" u ON u."id" = sm."user_id"
WHERE NOT u."is_bot"
GROUP BY 1, 2;
