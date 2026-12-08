-- Media channels, image alt text, /tts messages and trusted link domains. Additive only.
ALTER TYPE "ChannelType" ADD VALUE 'MEDIA';

ALTER TABLE "attachments" ADD COLUMN "description" TEXT;

ALTER TABLE "messages" ADD COLUMN "tts" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "users" ADD COLUMN "trusted_domains" TEXT[] DEFAULT ARRAY[]::TEXT[];
