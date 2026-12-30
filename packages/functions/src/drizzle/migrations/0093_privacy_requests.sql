-- Privacy requests (handover v1.2 ch. 03 "Individual requests") and the
-- periods of the privacy rules, which a manager sets and confirms. The staff
-- task of a request is a row in shared.staff_tasks. New tables only; a
-- request stays when its claim, lead or account goes. Idempotent.
CREATE TABLE IF NOT EXISTS "shared"."privacy_periods" (
	"key" varchar(40) PRIMARY KEY NOT NULL,
	"amount" integer NOT NULL,
	"confirmed_at" timestamp with time zone,
	"confirmed_by" uuid,
	"confirmed_note" text,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "shared"."privacy_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" varchar(30) NOT NULL,
	"status" varchar(30) DEFAULT 'new' NOT NULL,
	"claim_id" uuid,
	"lead_id" uuid,
	"user_id" uuid,
	"person_name" varchar(255),
	"person_email" varchar(255),
	"received_on" date NOT NULL,
	"received_via" varchar(20) NOT NULL,
	"detail" text,
	"identity_status" varchar(20) DEFAULT 'pending' NOT NULL,
	"identity_note" text,
	"identity_checked_by" uuid,
	"identity_checked_at" timestamp with time zone,
	"response_due_on" date NOT NULL,
	"action_taken" text,
	"exceptions" text,
	"outstanding_work" text,
	"completion_evidence" text,
	"response_text" text,
	"response_sent_on" date,
	"response_channel" varchar(20),
	"outcome" varchar(30),
	"deletion_authorised_at" timestamp with time zone,
	"deletion_authorised_by" uuid,
	"deletion_authorised_note" text,
	"completed_at" timestamp with time zone,
	"completed_by" uuid,
	"created_by" uuid,
	"request_key" varchar(100),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "shared"."privacy_request_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"action" varchar(40) NOT NULL,
	"actor_id" uuid,
	"detail" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."privacy_periods" ADD CONSTRAINT "privacy_periods_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."privacy_periods" ADD CONSTRAINT "privacy_periods_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."privacy_requests" ADD CONSTRAINT "privacy_requests_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."privacy_requests" ADD CONSTRAINT "privacy_requests_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "gpr"."leads"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."privacy_requests" ADD CONSTRAINT "privacy_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."privacy_requests" ADD CONSTRAINT "privacy_requests_identity_checked_by_users_id_fk" FOREIGN KEY ("identity_checked_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."privacy_requests" ADD CONSTRAINT "privacy_requests_deletion_authorised_by_users_id_fk" FOREIGN KEY ("deletion_authorised_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."privacy_requests" ADD CONSTRAINT "privacy_requests_completed_by_users_id_fk" FOREIGN KEY ("completed_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."privacy_requests" ADD CONSTRAINT "privacy_requests_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."privacy_request_events" ADD CONSTRAINT "privacy_request_events_request_id_privacy_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "shared"."privacy_requests"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."privacy_request_events" ADD CONSTRAINT "privacy_request_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."privacy_requests" ADD CONSTRAINT "privacy_requests_kind_check" CHECK ("kind" IN ('deletion', 'access', 'correction', 'consent_withdrawal'));
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."privacy_requests" ADD CONSTRAINT "privacy_requests_status_check" CHECK ("status" IN ('new', 'waiting_for_person', 'in_progress', 'completed'));
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "privacy_requests_request_key_uq" ON "shared"."privacy_requests" ("request_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "privacy_requests_claim_idx" ON "shared"."privacy_requests" ("claim_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "privacy_requests_lead_idx" ON "shared"."privacy_requests" ("lead_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "privacy_requests_user_idx" ON "shared"."privacy_requests" ("user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "privacy_requests_status_idx" ON "shared"."privacy_requests" ("status","response_due_on");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "privacy_request_events_request_idx" ON "shared"."privacy_request_events" ("request_id","created_at");
