-- Voice session recaps, question of the day, birthdays and newcomer greeters. Additive only.
-- AlterTable
ALTER TABLE "users" ADD COLUMN     "birthday_day" SMALLINT,
ADD COLUMN     "birthday_month" SMALLINT,
ADD COLUMN     "birthday_visible" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "servers" ADD COLUMN     "birthday_channel_id" UUID,
ADD COLUMN     "birthday_last_date" TEXT,
ADD COLUMN     "question_builtin_index" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "question_channel_id" UUID,
ADD COLUMN     "question_language" TEXT NOT NULL DEFAULT 'tr',
ADD COLUMN     "question_last_date" TEXT,
ADD COLUMN     "question_minute" INTEGER NOT NULL DEFAULT 720,
ADD COLUMN     "ritual_time_zone" TEXT NOT NULL DEFAULT 'Europe/Istanbul';

-- AlterTable
ALTER TABLE "server_members" ADD COLUMN     "greeted_at" TIMESTAMP(3),
ADD COLUMN     "greeted_by_id" UUID;

-- AlterTable
ALTER TABLE "messages" ADD COLUMN     "voice_recap" JSONB;

-- AlterTable
ALTER TABLE "roles" ADD COLUMN     "greeter" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "daily_questions" (
    "id" UUID NOT NULL,
    "server_id" UUID NOT NULL,
    "author_id" UUID,
    "text" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "asked_at" TIMESTAMP(3),

    CONSTRAINT "daily_questions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "daily_questions_server_id_status_idx" ON "daily_questions"("server_id", "status");

-- AddForeignKey
ALTER TABLE "servers" ADD CONSTRAINT "servers_question_channel_id_fkey" FOREIGN KEY ("question_channel_id") REFERENCES "channels"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "servers" ADD CONSTRAINT "servers_birthday_channel_id_fkey" FOREIGN KEY ("birthday_channel_id") REFERENCES "channels"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "server_members" ADD CONSTRAINT "server_members_greeted_by_id_fkey" FOREIGN KEY ("greeted_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "daily_questions" ADD CONSTRAINT "daily_questions_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "servers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "daily_questions" ADD CONSTRAINT "daily_questions_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

