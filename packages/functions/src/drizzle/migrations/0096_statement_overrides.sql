-- Bank statements: what the files looked like that a saved answer was
-- confirmed on (null: not known, so the next file is confirmed again), and
-- the written reason of a manager who had a refused file booked. Idempotent.
ALTER TABLE "claims"."statement_layouts" ADD COLUMN IF NOT EXISTS "profile" jsonb;
--> statement-breakpoint
ALTER TABLE "claims"."statement_imports" ADD COLUMN IF NOT EXISTS "override_reason" text;
--> statement-breakpoint
ALTER TABLE "claims"."statement_imports" ADD COLUMN IF NOT EXISTS "override_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "claims"."statement_imports" ADD COLUMN IF NOT EXISTS "override_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "claims"."statement_imports" ADD COLUMN IF NOT EXISTS "override_details" jsonb;
