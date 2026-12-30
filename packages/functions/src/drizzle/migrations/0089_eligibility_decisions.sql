-- Eligibility after the order (launch handover v1.2 ch. 03): who asked for a
-- review, what a manager decided, why a claim was closed and why it was
-- opened again. Rows are only added. The status of a claim stays where it
-- is; existing claims get no row. One new table and one new
-- column on claims. Idempotent.
CREATE TABLE IF NOT EXISTS "claims"."eligibility_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid NOT NULL,
	"kind" varchar(30) NOT NULL,
	"reason" text NOT NULL,
	"next_action" text,
	"earliest_filing_date" date,
	"previous_status" varchar(50),
	"filing_state" varchar(20),
	"review_id" uuid,
	"decided_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."eligibility_decisions" ADD CONSTRAINT "eligibility_decisions_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."eligibility_decisions" ADD CONSTRAINT "eligibility_decisions_review_id_internal_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "shared"."internal_reviews"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."eligibility_decisions" ADD CONSTRAINT "eligibility_decisions_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."eligibility_decisions" ADD CONSTRAINT "eligibility_decisions_kind_check" CHECK ("kind" IN ('requested', 'eligible', 'eligible_later', 'closed_ineligible', 'closed_office_rejection', 'reopened'));
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eligibility_decisions_claim_idx" ON "claims"."eligibility_decisions" ("claim_id","created_at");
--> statement-breakpoint
-- A case ATLAES stopped after the firm downloaded the pack: it stays in the
-- portal as "Versand gesperrt" until released again (services/firm-stop.ts).
-- Empty for every existing claim.
ALTER TABLE "claims"."claims" ADD COLUMN IF NOT EXISTS "law_firm_stopped_at" timestamp with time zone;
