-- Earlier versions of a claim's documents (handover v1.2 ch. 06 "Preserve
-- previous versions internally"). claims.claim_documents keeps only what is
-- current, so nothing that reads it changes; what a new file replaced is
-- moved here. New table only. Idempotent.
CREATE TABLE IF NOT EXISTS "claims"."claim_document_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"document_role" varchar(50) NOT NULL,
	"added_at" timestamp with time zone,
	"superseded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"superseded_by" uuid,
	"replaced_by_document_id" uuid,
	"request_id" uuid,
	"reason" text
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."claim_document_versions" ADD CONSTRAINT "claim_document_versions_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."claim_document_versions" ADD CONSTRAINT "claim_document_versions_document_id_fk" FOREIGN KEY ("document_id") REFERENCES "shared"."documents"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."claim_document_versions" ADD CONSTRAINT "claim_document_versions_superseded_by_users_id_fk" FOREIGN KEY ("superseded_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."claim_document_versions" ADD CONSTRAINT "claim_document_versions_replaced_by_document_id_fk" FOREIGN KEY ("replaced_by_document_id") REFERENCES "shared"."documents"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."claim_document_versions" ADD CONSTRAINT "claim_document_versions_request_id_fk" FOREIGN KEY ("request_id") REFERENCES "claims"."client_requests"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "claim_document_versions_claim_idx" ON "claims"."claim_document_versions" ("claim_id","superseded_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "claim_document_versions_document_idx" ON "claims"."claim_document_versions" ("document_id");
