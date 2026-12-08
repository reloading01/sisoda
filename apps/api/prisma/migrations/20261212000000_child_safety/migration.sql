-- CreateEnum
CREATE TYPE "ReportCategory" AS ENUM ('GENERAL', 'CHILD_SAFETY');

-- AlterTable
ALTER TABLE "reports" ADD COLUMN "category" "ReportCategory" NOT NULL DEFAULT 'GENERAL';

-- AlterTable
ALTER TABLE "users" ADD COLUMN "birth_year" INTEGER;
