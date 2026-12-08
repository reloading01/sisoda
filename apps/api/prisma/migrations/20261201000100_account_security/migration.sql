-- AlterEnum
ALTER TYPE "EmailTokenType" ADD VALUE 'CHANGE_EMAIL';

-- CreateEnum
CREATE TYPE "FriendRequestPrivacy" AS ENUM ('EVERYONE', 'FRIENDS_OF_FRIENDS', 'SERVER_MEMBERS', 'NOBODY');

-- CreateEnum
CREATE TYPE "ProfileVisibility" AS ENUM ('EVERYONE', 'FRIENDS', 'SERVER_MEMBERS');

-- CreateEnum
CREATE TYPE "DndScheduleState" AS ENUM ('ACTIVE', 'SKIPPED');

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "deactivated_at" TIMESTAMP(3),
ADD COLUMN     "dnd_end" INTEGER,
ADD COLUMN     "dnd_schedule_state" "DndScheduleState",
ADD COLUMN     "dnd_start" INTEGER,
ADD COLUMN     "dnd_time_zone" TEXT,
ADD COLUMN     "friend_request_privacy" "FriendRequestPrivacy" NOT NULL DEFAULT 'EVERYONE',
ADD COLUMN     "pending_email" TEXT,
ADD COLUMN     "profile_visibility" "ProfileVisibility" NOT NULL DEFAULT 'EVERYONE',
ADD COLUMN     "suspended_until" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "passkey_credentials" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "credential_id" TEXT NOT NULL,
    "public_key" BYTEA NOT NULL,
    "counter" BIGINT NOT NULL DEFAULT 0,
    "transports" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "name" TEXT NOT NULL,
    "backed_up" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMP(3),

    CONSTRAINT "passkey_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "known_devices" (
    "user_id" UUID NOT NULL,
    "device_hash" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "known_devices_pkey" PRIMARY KEY ("user_id","device_hash")
);

-- CreateIndex
CREATE UNIQUE INDEX "passkey_credentials_credential_id_key" ON "passkey_credentials"("credential_id");

-- CreateIndex
CREATE INDEX "passkey_credentials_user_id_idx" ON "passkey_credentials"("user_id");

-- AddForeignKey
ALTER TABLE "passkey_credentials" ADD CONSTRAINT "passkey_credentials_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "known_devices" ADD CONSTRAINT "known_devices_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
