-- Vanity invite addresses are invite rows; a replaced one is retired and held for a cool-down.
ALTER TABLE "invites" ADD COLUMN "vanity" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "invites" ADD COLUMN "retired_at" TIMESTAMP(3);

ALTER TABLE "server_members" ADD COLUMN "via_discovery" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "server_templates" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "server_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "snapshot" JSONB NOT NULL,
    "usage_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "synced_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "server_templates_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "server_templates_code_key" ON "server_templates"("code");
CREATE UNIQUE INDEX "server_templates_server_id_key" ON "server_templates"("server_id");
ALTER TABLE "server_templates" ADD CONSTRAINT "server_templates_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "servers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "server_discovery" (
    "server_id" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "language" TEXT NOT NULL DEFAULT 'tr',
    "delisted_at" TIMESTAMP(3),
    "delist_reason" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "server_discovery_pkey" PRIMARY KEY ("server_id")
);
CREATE INDEX "server_discovery_enabled_idx" ON "server_discovery"("enabled");
ALTER TABLE "server_discovery" ADD CONSTRAINT "server_discovery_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "servers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
