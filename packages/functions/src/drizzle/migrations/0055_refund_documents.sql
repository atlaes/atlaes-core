-- Outstanding refund documents (refund decision & payout release spec v1.5,
-- part C, 18 Dec 2026): what staff did about a missing Bescheid or payment,
-- and when its task was escalated.
CREATE TABLE IF NOT EXISTS "claims"."refund_follow_ups" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "item_key" varchar(200) NOT NULL,
  "action" varchar(1000),
  "owner" varchar(100),
  "next_follow_up_on" date,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "refund_follow_ups_claim_idx" ON "claims"."refund_follow_ups" ("claim_id");--> statement-breakpoint
ALTER TABLE "claims"."payout_tasks" ADD COLUMN IF NOT EXISTS "escalated_at" timestamp with time zone;
