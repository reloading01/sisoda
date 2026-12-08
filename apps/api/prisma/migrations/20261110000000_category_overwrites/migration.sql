-- CreateTable
CREATE TABLE "category_permission_overwrites" (
    "id" UUID NOT NULL,
    "category_id" UUID NOT NULL,
    "role_id" UUID,
    "user_id" UUID,
    "allow" BIGINT NOT NULL DEFAULT 0,
    "deny" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "category_permission_overwrites_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "category_permission_overwrites_category_id_role_id_key" ON "category_permission_overwrites"("category_id", "role_id");

-- CreateIndex
CREATE UNIQUE INDEX "category_permission_overwrites_category_id_user_id_key" ON "category_permission_overwrites"("category_id", "user_id");

-- AddForeignKey
ALTER TABLE "category_permission_overwrites" ADD CONSTRAINT "category_permission_overwrites_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "category_permission_overwrites" ADD CONSTRAINT "category_permission_overwrites_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "category_permission_overwrites" ADD CONSTRAINT "category_permission_overwrites_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- An overwrite targets exactly one role or one member.
ALTER TABLE "category_permission_overwrites" ADD CONSTRAINT "category_permission_overwrites_one_target"
  CHECK (("role_id" IS NULL) <> ("user_id" IS NULL));
