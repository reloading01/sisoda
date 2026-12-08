ALTER TABLE "users"
  ADD COLUMN "send_typing" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "show_voice_status" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "allow_group_dms" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "allow_calls" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "allow_server_invites" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "suppress_everyone" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "suppress_roles" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "email_new_login" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "email_event_reminders" BOOLEAN NOT NULL DEFAULT true;
