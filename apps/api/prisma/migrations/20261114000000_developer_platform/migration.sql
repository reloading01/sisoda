-- AlterTable
ALTER TABLE "messages" ADD COLUMN "rich_embeds" JSONB,
ADD COLUMN "components" JSONB,
ADD COLUMN "command_name" TEXT,
ADD COLUMN "command_user_id" UUID;

-- AlterTable
ALTER TABLE "roles" ADD COLUMN "bot_id" UUID;

-- CreateTable
CREATE TABLE "bot_commands" (
    "id" UUID NOT NULL,
    "bot_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "options" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "bot_commands_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "bot_commands_bot_id_name_key" ON "bot_commands"("bot_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "roles_server_id_bot_id_key" ON "roles"("server_id", "bot_id");

-- AddForeignKey
ALTER TABLE "roles" ADD CONSTRAINT "roles_bot_id_fkey" FOREIGN KEY ("bot_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bot_commands" ADD CONSTRAINT "bot_commands_bot_id_fkey" FOREIGN KEY ("bot_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
