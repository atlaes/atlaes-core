-- Retention rules, part (a): last sign-in, closure dates, holds and trial
-- runs (handover v1.2 ch. 03 "Retention and privacy operations"). Nothing
-- here deletes or changes client data. New tables only; the items of a trial
-- run name records by id, without personal data. Idempotent.
CREATE TABLE IF NOT EXISTS "shared"."account_sign_ins" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"last_sign_in_at" timestamp with time zone,
	"last_session_at" timestamp with time zone,
	"recorded_since" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "shared"."retention_closures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid NOT NULL,
	"kind" varchar(30) NOT NULL,
	"closed_on" date NOT NULL,
	"evidence" text NOT NULL,
	"recorded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"withdrawn_by" uuid,
	"withdraw_reason" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "shared"."retention_holds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid,
	"user_id" uuid,
	"lead_id" uuid,
	"class" varchar(40),
	"kind" varchar(20) NOT NULL,
	"reason" text NOT NULL,
	"placed_by" uuid,
	"placed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"released_at" timestamp with time zone,
	"released_by" uuid,
	"release_reason" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "shared"."retention_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"cadence" varchar(10) NOT NULL,
	"period_key" varchar(10) NOT NULL,
	"trigger" varchar(10) NOT NULL,
	"status" varchar(10) DEFAULT 'prepared' NOT NULL,
	"as_of" date NOT NULL,
	"rules" jsonb NOT NULL,
	"prepared_by" uuid,
	"prepared_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"rechecked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "shared"."retention_batch_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch_id" uuid NOT NULL,
	"item_key" varchar(150) NOT NULL,
	"class" varchar(40) NOT NULL,
	"subject_type" varchar(10) NOT NULL,
	"subject_id" uuid NOT NULL,
	"clock_basis" varchar(40) NOT NULL,
	"clock_on" date,
	"keep_until" date,
	"records" jsonb NOT NULL,
	"state" varchar(10) NOT NULL,
	"reasons" jsonb NOT NULL,
	"set_aside_reason" text,
	"set_aside_by" uuid,
	"set_aside_at" timestamp with time zone,
	"recheck" jsonb
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."account_sign_ins" ADD CONSTRAINT "account_sign_ins_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "shared"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."retention_closures" ADD CONSTRAINT "retention_closures_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."retention_closures" ADD CONSTRAINT "retention_closures_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."retention_closures" ADD CONSTRAINT "retention_closures_withdrawn_by_users_id_fk" FOREIGN KEY ("withdrawn_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."retention_holds" ADD CONSTRAINT "retention_holds_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."retention_holds" ADD CONSTRAINT "retention_holds_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "shared"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."retention_holds" ADD CONSTRAINT "retention_holds_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "gpr"."leads"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."retention_holds" ADD CONSTRAINT "retention_holds_placed_by_users_id_fk" FOREIGN KEY ("placed_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."retention_holds" ADD CONSTRAINT "retention_holds_released_by_users_id_fk" FOREIGN KEY ("released_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."retention_batches" ADD CONSTRAINT "retention_batches_prepared_by_users_id_fk" FOREIGN KEY ("prepared_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."retention_batches" ADD CONSTRAINT "retention_batches_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."retention_batch_items" ADD CONSTRAINT "retention_batch_items_batch_id_retention_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "shared"."retention_batches"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."retention_batch_items" ADD CONSTRAINT "retention_batch_items_set_aside_by_users_id_fk" FOREIGN KEY ("set_aside_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."retention_holds" ADD CONSTRAINT "retention_holds_subject_check" CHECK (num_nonnulls("claim_id", "user_id", "lead_id") = 1);
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."retention_batches" ADD CONSTRAINT "retention_batches_status_check" CHECK ("status" IN ('prepared', 'approved', 'dismissed'));
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."retention_batch_items" ADD CONSTRAINT "retention_batch_items_state_check" CHECK ("state" IN ('eligible', 'excluded', 'set_aside', 'approved'));
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "retention_batches_automatic_uq" ON "shared"."retention_batches" ("cadence","period_key") WHERE "trigger" = 'automatic';
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "retention_batch_items_key_uq" ON "shared"."retention_batch_items" ("batch_id","item_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "retention_closures_claim_idx" ON "shared"."retention_closures" ("claim_id","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "retention_holds_claim_idx" ON "shared"."retention_holds" ("claim_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "retention_holds_user_idx" ON "shared"."retention_holds" ("user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "retention_holds_lead_idx" ON "shared"."retention_holds" ("lead_id");
--> statement-breakpoint
-- Accounts from before: their last sign-in is not known, so a missing one
-- means something from this day on only.
INSERT INTO "shared"."account_sign_ins" ("user_id")
SELECT "id" FROM "shared"."users" WHERE coalesce("role", 'user') = 'user'
ON CONFLICT ("user_id") DO NOTHING;
--> statement-breakpoint
-- The job is new: it is only "missing" for planned times after this.
INSERT INTO "shared"."scheduled_runs" ("id", "job", "started_at", "finished_at", "status")
SELECT gen_random_uuid(), '_recording_began:retention', now(), now(), 'ok'
WHERE NOT EXISTS (SELECT 1 FROM "shared"."scheduled_runs" WHERE "job" = '_recording_began:retention');
