-- The old accent color was only ever drawn as the banner fallback; a rename keeps every value.
ALTER TABLE "users" RENAME COLUMN "accent_color" TO "banner_color";

-- AlterTable
ALTER TABLE "users" ADD COLUMN "display_name" TEXT,
ADD COLUMN "pronouns" TEXT,
ADD COLUMN "theme_primary" TEXT,
ADD COLUMN "theme_accent" TEXT,
ADD COLUMN "profile_links" JSONB NOT NULL DEFAULT '[]';
