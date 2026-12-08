-- CreateTable
CREATE TABLE "automod_rules" (
    "id" UUID NOT NULL,
    "server_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "config" JSONB NOT NULL,
    "actions" JSONB NOT NULL,
    "exempt_role_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "exempt_channel_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "automod_rules_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "automod_rules_server_id_idx" ON "automod_rules"("server_id");

-- AddForeignKey
ALTER TABLE "automod_rules" ADD CONSTRAINT "automod_rules_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "servers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
