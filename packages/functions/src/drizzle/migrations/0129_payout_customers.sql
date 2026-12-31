-- Launch task 110: a customer and case that staff create for the payout of a
-- mandate from before the platform, and the check of its terms before the
-- first credit is booked. Existing cases and payouts do not change.
ALTER TABLE "claims"."claims" ADD COLUMN IF NOT EXISTS "payout_only" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "fee_config" jsonb;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."payout_customers" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "started_from" varchar(10) NOT NULL,
  "letter_id" uuid REFERENCES "claims"."law_firm_letters"("id") ON DELETE SET NULL,
  "statement_line_id" uuid REFERENCES "claims"."statement_lines"("id") ON DELETE SET NULL,
  "mandate_ref" varchar(100),
  "original_submission_date" date,
  "citizenship" varchar(2),
  "residence" varchar(2),
  "account" varchar(10) NOT NULL,
  "account_reason" text,
  "matches" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "match_reason" text,
  "created_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payout_customers_claim_uq" ON "claims"."payout_customers" ("claim_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payout_customers_letter_uq" ON "claims"."payout_customers" ("letter_id") WHERE "letter_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payout_customers_line_uq" ON "claims"."payout_customers" ("statement_line_id") WHERE "statement_line_id" IS NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."mandate_terms" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "statement_line_id" uuid REFERENCES "claims"."statement_lines"("id") ON DELETE SET NULL,
  "release_id" uuid NOT NULL REFERENCES "claims"."payout_releases"("id") ON DELETE CASCADE,
  "terms" jsonb NOT NULL,
  "exception" boolean DEFAULT false NOT NULL,
  "verified_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "verified_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "mandate_terms_release_uq" ON "claims"."mandate_terms" ("release_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mandate_terms_claim_idx" ON "claims"."mandate_terms" ("claim_id");
