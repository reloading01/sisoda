-- CreateEnum
CREATE TYPE "ConnectionProvider" AS ENUM ('SPOTIFY', 'STEAM', 'GITHUB');

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "appearance" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "share_activity" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "server_members" ADD COLUMN     "about" TEXT,
ADD COLUMN     "avatar_key" TEXT;

-- AlterTable
ALTER TABLE "channels" ADD COLUMN     "icon_key" TEXT;

-- AlterTable
ALTER TABLE "friendships" ADD COLUMN     "note" TEXT;

-- AlterTable
ALTER TABLE "user_notes" ADD COLUMN     "nickname" TEXT,
ALTER COLUMN "note" SET DEFAULT '';

-- CreateTable
CREATE TABLE "user_connections" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "provider" "ConnectionProvider" NOT NULL,
    "provider_user_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "url" TEXT,
    "visible" BOOLEAN NOT NULL DEFAULT true,
    "show_activity" BOOLEAN NOT NULL DEFAULT true,
    "refresh_token" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_connections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "user_connections_user_id_provider_key" ON "user_connections"("user_id", "provider");

-- AddForeignKey
ALTER TABLE "user_connections" ADD CONSTRAINT "user_connections_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

