-- AlterTable
ALTER TABLE "users" ADD COLUMN     "allow_clips" BOOLEAN NOT NULL DEFAULT true;

-- Existing servers get the permissions new servers start with: SET_VOICE_CHANNEL_STATUS (1 << 29)
-- and USE_ACTIVITIES (1 << 30).
UPDATE "roles" SET "permissions" = "permissions" | 1610612736 WHERE "is_default";
