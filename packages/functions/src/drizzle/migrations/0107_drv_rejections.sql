-- Rejections by the pension office (launch handover v1.2 ch. 06): the record
-- with its reason, next step, objection deadline and what was decided about
-- it, and its history. New tables only: no claim, letter, task or date that
-- exists changes. The log entry says when it started: letters from before
-- that get no review and no alert. Idempotent.
CREATE TABLE IF NOT EXISTS "claims"."drv_rejections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"letter_id" uuid,
	"document_id" uuid,
	"claim_id" uuid,
	"state" varchar(20) NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"decision_date" date,
	"office_reference" varchar(200),
	"filed_on" date,
	"filing_reference" varchar(200),
	"reason" varchar(40),
	"reason_note" text,
	"next_action" varchar(40),
	"next_action_note" text,
	"owner_id" uuid,
	"next_date" date,
	"resubmit_from" date,
	"needed_from_client" text,
	"closing_approved_by" uuid,
	"closing_approved_at" timestamp with time zone,
	"recorded_by" uuid,
	"recorded_at" timestamp with time zone,
	"dismissed_reason" text,
	"duplicate_of" uuid,
	"notification_date" date,
	"objection_deadline" date,
	"deadline_verified_at" timestamp with time zone,
	"deadline_verified_by" uuid,
	"disposition" varchar(30),
	"disposition_reason" text,
	"disposition_at" timestamp with time zone,
	"disposition_by" uuid,
	"objection_filed_on" date,
	"objection_evidence_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."drv_rejection_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rejection_id" uuid NOT NULL,
	"action" varchar(40) NOT NULL,
	"details" jsonb,
	"actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."drv_rejections" ADD CONSTRAINT "drv_rejections_duplicate_of_drv_rejections_id_fk" FOREIGN KEY ("duplicate_of") REFERENCES "claims"."drv_rejections"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."drv_rejections" ADD CONSTRAINT "drv_rejections_letter_id_law_firm_letters_id_fk" FOREIGN KEY ("letter_id") REFERENCES "claims"."law_firm_letters"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."drv_rejections" ADD CONSTRAINT "drv_rejections_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."drv_rejections" ADD CONSTRAINT "drv_rejections_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "shared"."documents"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."drv_rejections" ADD CONSTRAINT "drv_rejections_objection_evidence_id_documents_id_fk" FOREIGN KEY ("objection_evidence_id") REFERENCES "shared"."documents"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."drv_rejections" ADD CONSTRAINT "drv_rejections_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."drv_rejections" ADD CONSTRAINT "drv_rejections_closing_approved_by_users_id_fk" FOREIGN KEY ("closing_approved_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."drv_rejections" ADD CONSTRAINT "drv_rejections_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."drv_rejections" ADD CONSTRAINT "drv_rejections_deadline_verified_by_users_id_fk" FOREIGN KEY ("deadline_verified_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."drv_rejections" ADD CONSTRAINT "drv_rejections_disposition_by_users_id_fk" FOREIGN KEY ("disposition_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."drv_rejection_events" ADD CONSTRAINT "drv_rejection_events_rejection_id_drv_rejections_id_fk" FOREIGN KEY ("rejection_id") REFERENCES "claims"."drv_rejections"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."drv_rejection_events" ADD CONSTRAINT "drv_rejection_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "drv_rejections_letter_uq" ON "claims"."drv_rejections" ("letter_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "drv_rejections_claim_idx" ON "claims"."drv_rejections" ("claim_id","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "drv_rejection_events_rejection_idx" ON "claims"."drv_rejection_events" ("rejection_id","created_at");
--> statement-breakpoint
INSERT INTO "shared"."audit_logs" ("action", "resource")
SELECT 'drv_rejections_started', 'drv_rejection'
WHERE NOT EXISTS (SELECT 1 FROM "shared"."audit_logs" WHERE "action" = 'drv_rejections_started');
