-- Absence and cover for staff tasks (handover v1.2 ch. 02 and 04), and a
-- record of every scheduled run. New tables only; nothing existing changes.
-- No person is named here: substitutes start empty. Idempotent.

-- Who usually covers for whom. No row = nobody chosen yet.
CREATE TABLE IF NOT EXISTS "shared"."staff_substitutes" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"substitute_id" uuid,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- scope 'all': away from starts_on to ends_on. scope 'calls': a manager had
-- this person's calls covered, until ended_at is set.
CREATE TABLE IF NOT EXISTS "shared"."staff_absences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"substitute_id" uuid,
	"scope" varchar(10) DEFAULT 'all' NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_by" uuid,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "shared"."scheduled_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"job" varchar(60) NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"status" varchar(10) NOT NULL,
	"error" text,
	"result" jsonb
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."staff_substitutes" ADD CONSTRAINT "staff_substitutes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "shared"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."staff_substitutes" ADD CONSTRAINT "staff_substitutes_substitute_id_users_id_fk" FOREIGN KEY ("substitute_id") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."staff_substitutes" ADD CONSTRAINT "staff_substitutes_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."staff_absences" ADD CONSTRAINT "staff_absences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "shared"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."staff_absences" ADD CONSTRAINT "staff_absences_substitute_id_users_id_fk" FOREIGN KEY ("substitute_id") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."staff_absences" ADD CONSTRAINT "staff_absences_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."staff_absences" ADD CONSTRAINT "staff_absences_ended_by_users_id_fk" FOREIGN KEY ("ended_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."staff_absences" ADD CONSTRAINT "staff_absences_scope_check" CHECK ("scope" = 'calls' OR ("scope" = 'all' AND "ends_on" IS NOT NULL));
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."staff_absences" ADD CONSTRAINT "staff_absences_dates_check" CHECK ("ends_on" IS NULL OR "ends_on" >= "starts_on");
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "staff_absences_open_idx" ON "shared"."staff_absences" ("user_id") WHERE "ended_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "scheduled_runs_job_idx" ON "shared"."scheduled_runs" ("job","started_at");
--> statement-breakpoint
-- When recording began: a job is only "missing" for times after this.
INSERT INTO "shared"."scheduled_runs" ("id", "job", "started_at", "finished_at", "status")
SELECT gen_random_uuid(), '_recording_began', now(), now(), 'ok'
WHERE NOT EXISTS (SELECT 1 FROM "shared"."scheduled_runs" WHERE "job" = '_recording_began');
