-- AlterTable
ALTER TABLE "messages" ADD COLUMN "call_participant_ids" UUID[] DEFAULT ARRAY[]::UUID[];
ALTER TABLE "messages" ADD COLUMN "call_ended_at" TIMESTAMP(3);
