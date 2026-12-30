-- Uploads the automatic check could not confirm (handover v1.2 ch. 03,
-- to-do 49): the client may go on, staff look at the file themselves.
-- "unchecked_reason" NULL = nothing to look at. Existing files stay as they
-- are.
ALTER TABLE "shared"."documents" ADD COLUMN IF NOT EXISTS "unchecked_reason" varchar(40);
--> statement-breakpoint
ALTER TABLE "shared"."documents" ADD COLUMN IF NOT EXISTS "checked_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "shared"."documents" ADD COLUMN IF NOT EXISTS "checked_by" uuid;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."documents" ADD CONSTRAINT "documents_checked_by_users_id_fk" FOREIGN KEY ("checked_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
-- Eligibility leads (to-dos 39 and 40): who answered a free review, and
-- when a filing-date reminder was stopped because the person ordered.
ALTER TABLE "gpr"."leads" ADD COLUMN IF NOT EXISTS "replied_by" uuid;
--> statement-breakpoint
ALTER TABLE "gpr"."leads" ADD COLUMN IF NOT EXISTS "reminder_stopped_at" timestamp with time zone;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "gpr"."leads" ADD CONSTRAINT "leads_replied_by_users_id_fk" FOREIGN KEY ("replied_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
