-- Complaints to the pension office about the delay (launch handover v1.2
-- ch. 04, task 69): who decided and why, the proof that it was sent and what
-- came back. One new table: no claim, contact, task or date that exists
-- changes. Idempotent.
CREATE TABLE IF NOT EXISTS "claims"."office_complaints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid NOT NULL,
	"decision" varchar(10) NOT NULL,
	"status" varchar(20) NOT NULL,
	"reason" text NOT NULL,
	"contact_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"letter_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"follows_id" uuid,
	"decided_by" uuid,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	"proof_kind" varchar(30),
	"proof_document_id" uuid,
	"content_document_id" uuid,
	"proof_by" uuid,
	"proof_at" timestamp with time zone,
	"office" varchar(255),
	"office_reference" varchar(200),
	"channel" varchar(20),
	"sent_on" date,
	"sent_recorded_by" uuid,
	"sent_recorded_at" timestamp with time zone,
	"contact_id" uuid,
	"returned_at" timestamp with time zone,
	"returned_by" uuid,
	"return_contact_id" uuid,
	"withdrawn_at" timestamp with time zone,
	"withdrawn_by" uuid,
	"withdrawn_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."office_complaints" ADD CONSTRAINT "office_complaints_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."office_complaints" ADD CONSTRAINT "office_complaints_follows_id_office_complaints_id_fk" FOREIGN KEY ("follows_id") REFERENCES "claims"."office_complaints"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."office_complaints" ADD CONSTRAINT "office_complaints_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."office_complaints" ADD CONSTRAINT "office_complaints_proof_document_id_documents_id_fk" FOREIGN KEY ("proof_document_id") REFERENCES "shared"."documents"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."office_complaints" ADD CONSTRAINT "office_complaints_content_document_id_documents_id_fk" FOREIGN KEY ("content_document_id") REFERENCES "shared"."documents"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."office_complaints" ADD CONSTRAINT "office_complaints_proof_by_users_id_fk" FOREIGN KEY ("proof_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."office_complaints" ADD CONSTRAINT "office_complaints_sent_recorded_by_users_id_fk" FOREIGN KEY ("sent_recorded_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."office_complaints" ADD CONSTRAINT "office_complaints_contact_id_client_contact_log_id_fk" FOREIGN KEY ("contact_id") REFERENCES "claims"."client_contact_log"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."office_complaints" ADD CONSTRAINT "office_complaints_returned_by_users_id_fk" FOREIGN KEY ("returned_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."office_complaints" ADD CONSTRAINT "office_complaints_return_contact_id_client_contact_log_id_fk" FOREIGN KEY ("return_contact_id") REFERENCES "claims"."client_contact_log"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."office_complaints" ADD CONSTRAINT "office_complaints_withdrawn_by_users_id_fk" FOREIGN KEY ("withdrawn_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "office_complaints_claim_idx" ON "claims"."office_complaints" ("claim_id","decided_at");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "office_complaints_contact_uq" ON "claims"."office_complaints" ("contact_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "office_complaints_open_uq" ON "claims"."office_complaints" ("claim_id") WHERE "status" = 'decided' AND "decision" = 'file';
