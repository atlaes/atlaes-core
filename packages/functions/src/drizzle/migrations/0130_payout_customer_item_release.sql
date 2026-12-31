-- Launch task 110: a manager frees a decision or credit that was entered for
-- the wrong payout customer and never booked. Existing rows do not change.
ALTER TABLE "claims"."payout_customers" ADD COLUMN IF NOT EXISTS "item_released_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "claims"."payout_customers" ADD COLUMN IF NOT EXISTS "item_released_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "claims"."payout_customers" ADD COLUMN IF NOT EXISTS "item_release_reason" text;
