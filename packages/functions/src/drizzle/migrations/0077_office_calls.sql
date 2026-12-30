-- Caller workspace (handover v1.2 ch. 04): what a logged call to the pension
-- office adds to its contact entry, and the time of an agreed call. New
-- tables only; no existing row changes. Idempotent.
CREATE TABLE IF NOT EXISTS "claims"."office_call_log" (
	"contact_id" uuid PRIMARY KEY NOT NULL,
	"claim_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"task_id" uuid,
	"action_id" varchar(100),
	"reached" boolean NOT NULL,
	"person_reached" varchar(200),
	"client_note" text,
	"corrects_contact_id" uuid,
	"next_due" date,
	"customer_task_id" uuid,
	"logged_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."office_call_plans" (
	"task_id" uuid PRIMARY KEY NOT NULL,
	"time" varchar(5),
	"agreed" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."office_call_log" ADD CONSTRAINT "office_call_log_contact_id_client_contact_log_id_fk" FOREIGN KEY ("contact_id") REFERENCES "claims"."client_contact_log"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."office_call_log" ADD CONSTRAINT "office_call_log_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."office_call_log" ADD CONSTRAINT "office_call_log_task_id_staff_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "shared"."staff_tasks"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."office_call_log" ADD CONSTRAINT "office_call_log_corrects_contact_id_client_contact_log_id_fk" FOREIGN KEY ("corrects_contact_id") REFERENCES "claims"."client_contact_log"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."office_call_log" ADD CONSTRAINT "office_call_log_customer_task_id_staff_tasks_id_fk" FOREIGN KEY ("customer_task_id") REFERENCES "shared"."staff_tasks"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."office_call_log" ADD CONSTRAINT "office_call_log_logged_by_users_id_fk" FOREIGN KEY ("logged_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."office_call_plans" ADD CONSTRAINT "office_call_plans_task_id_staff_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "shared"."staff_tasks"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "office_call_log_request_uq" ON "claims"."office_call_log" ("request_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "office_call_log_claim_idx" ON "claims"."office_call_log" ("claim_id","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "office_call_log_task_idx" ON "claims"."office_call_log" ("task_id");
