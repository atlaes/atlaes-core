-- Yearly settlement of small refunds (handover v1.2 ch. 07): which mandates
-- the law firm's yearly invoice has settled. What is still owed is read from
-- the funds receipts, so nothing is backfilled. One row per claim, ever. The
-- record outlives a deleted claim or staff account. Idempotent.
CREATE TABLE IF NOT EXISTS "claims"."small_refund_settlements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid,
	"year" integer NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"reference" varchar(100) NOT NULL,
	"settled_by" uuid,
	"settled_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."small_refund_settlements" ADD CONSTRAINT "small_refund_settlements_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."small_refund_settlements" ADD CONSTRAINT "small_refund_settlements_settled_by_users_id_fk" FOREIGN KEY ("settled_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "small_refund_settlements_claim_uq" ON "claims"."small_refund_settlements" ("claim_id");
