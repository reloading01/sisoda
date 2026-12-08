-- AlterTable
ALTER TABLE "users" ADD COLUMN "banner_key" TEXT,
ADD COLUMN "accent_color" TEXT;

-- AlterTable
ALTER TABLE "servers" ADD COLUMN "banner_key" TEXT;

-- CreateTable
CREATE TABLE "user_notes" (
    "author_id" UUID NOT NULL,
    "target_id" UUID NOT NULL,
    "note" TEXT NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_notes_pkey" PRIMARY KEY ("author_id","target_id")
);

-- AddForeignKey
ALTER TABLE "user_notes" ADD CONSTRAINT "user_notes_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_notes" ADD CONSTRAINT "user_notes_target_id_fkey" FOREIGN KEY ("target_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
