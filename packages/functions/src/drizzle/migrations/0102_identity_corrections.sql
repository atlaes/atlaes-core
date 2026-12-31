-- Corrections of name, birth date and passport details by staff (launch
-- handover v1.2 ch. 03): whose details, old and new values, reason, evidence,
-- and which signed documents need a new signature. Rows are not deleted or
-- rewritten; only "signed_documents" is completed as new papers arrive.
-- Existing claims get no row. One new table. Idempotent.
CREATE TABLE IF NOT EXISTS "claims"."identity_corrections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid NOT NULL,
	"person" varchar(20) NOT NULL,
	"changes" jsonb NOT NULL,
	"reason" text NOT NULL,
	"evidence_document_id" uuid,
	"stage" varchar(20) NOT NULL,
	"affected_documents" jsonb NOT NULL,
	"signed_documents" jsonb NOT NULL,
	"hold_id" uuid,
	"superseded_version" integer,
	"corrected_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."identity_corrections" ADD CONSTRAINT "identity_corrections_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."identity_corrections" ADD CONSTRAINT "identity_corrections_evidence_document_id_documents_id_fk" FOREIGN KEY ("evidence_document_id") REFERENCES "shared"."documents"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."identity_corrections" ADD CONSTRAINT "identity_corrections_hold_id_correction_holds_id_fk" FOREIGN KEY ("hold_id") REFERENCES "claims"."correction_holds"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."identity_corrections" ADD CONSTRAINT "identity_corrections_corrected_by_users_id_fk" FOREIGN KEY ("corrected_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."identity_corrections" ADD CONSTRAINT "identity_corrections_values_check" CHECK ("person" IN ('applicant', 'deceased') AND "stage" IN ('before_release', 'with_firm', 'posted', 'closed'));
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "identity_corrections_claim_idx" ON "claims"."identity_corrections" ("claim_id","created_at");
