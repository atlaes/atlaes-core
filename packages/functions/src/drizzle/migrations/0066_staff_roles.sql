-- Staff roles inside the admin (handover v1.2 ch. 02): manager,
-- case_manager or caller, one row per admin user. No row means the default
-- of utils/staff-roles.ts (manager for everyone except the named case
-- manager), so nobody loses access when this is applied. A table of its own
-- rather than a column on shared.users, so sign-in never depends on it.
-- Idempotent.
CREATE TABLE IF NOT EXISTS "shared"."staff_roles" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"role" varchar(20) NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."staff_roles" ADD CONSTRAINT "staff_roles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "shared"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."staff_roles" ADD CONSTRAINT "staff_roles_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."staff_roles" ADD CONSTRAINT "staff_roles_role_check" CHECK ("role" IN ('manager', 'case_manager', 'caller'));
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
