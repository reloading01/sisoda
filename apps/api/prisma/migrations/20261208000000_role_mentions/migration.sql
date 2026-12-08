-- AlterTable
ALTER TABLE "messages" ADD COLUMN "mention_role_ids" UUID[] DEFAULT ARRAY[]::UUID[];

-- AlterTable
ALTER TABLE "roles" ADD COLUMN "mentionable" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "notification_settings" ADD COLUMN "suppress_roles" BOOLEAN NOT NULL DEFAULT false;
