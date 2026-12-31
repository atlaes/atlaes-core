-- Money received: what a matching rule compared before it assigned or left a
-- credit; the stop on a payout whose credit may belong to somebody else, and
-- the record of every assignment that was taken back. Existing releases are
-- not stopped. Idempotent.
ALTER TABLE "claims"."statement_lines" ADD COLUMN IF NOT EXISTS "match_evidence" jsonb;
--> statement-breakpoint
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "assignment_stopped_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "assignment_stop_kind" varchar(20);
--> statement-breakpoint
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "assignment_stop_reason" text;
--> statement-breakpoint
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "assignment_stop_uncertain" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."assignment_corrections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE cascade,
	"release_id" uuid NOT NULL REFERENCES "claims"."payout_releases"("id") ON DELETE cascade,
	"statement_line_id" uuid REFERENCES "claims"."statement_lines"("id") ON DELETE set null,
	"reason" text NOT NULL,
	"evidence" text,
	"snapshot" jsonb NOT NULL,
	"corrected_by" uuid REFERENCES "shared"."users"("id") ON DELETE set null,
	"corrected_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "assignment_corrections_release_uq" ON "claims"."assignment_corrections" ("release_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "assignment_corrections_claim_idx" ON "claims"."assignment_corrections" ("claim_id");
