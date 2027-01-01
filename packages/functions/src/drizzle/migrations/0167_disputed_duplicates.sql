-- A possible duplicate credit that is passed on to a manager (handover v1.2
-- ch. 07, question 27). Only adds empty columns; no existing credit is marked.
ALTER TABLE "claims"."statement_lines" ADD COLUMN IF NOT EXISTS "duplicate_disputed_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "claims"."statement_lines" ADD COLUMN IF NOT EXISTS "duplicate_disputed_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "claims"."statement_lines" ADD COLUMN IF NOT EXISTS "duplicate_dispute_reason" text;
