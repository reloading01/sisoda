-- CreateEnum
CREATE TYPE "ServerExportStatus" AS ENUM ('PENDING', 'RUNNING', 'READY', 'FAILED');

-- AlterTable
ALTER TABLE "servers" ADD COLUMN     "public_archive" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "server_exports" (
    "id" UUID NOT NULL,
    "server_id" UUID NOT NULL,
    "requested_by_id" UUID,
    "status" "ServerExportStatus" NOT NULL DEFAULT 'PENDING',
    "key" TEXT,
    "size" BIGINT,
    "included_files" INTEGER NOT NULL DEFAULT 0,
    "skipped_files" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3),

    CONSTRAINT "server_exports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "server_exports_server_id_created_at_idx" ON "server_exports"("server_id", "created_at");

-- CreateIndex
CREATE INDEX "server_exports_status_idx" ON "server_exports"("status");

-- One export at a time per server.
CREATE UNIQUE INDEX "server_exports_one_active_per_server" ON "server_exports"("server_id") WHERE "status" IN ('PENDING', 'RUNNING');

-- AddForeignKey
ALTER TABLE "server_exports" ADD CONSTRAINT "server_exports_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "servers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "server_exports" ADD CONSTRAINT "server_exports_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
