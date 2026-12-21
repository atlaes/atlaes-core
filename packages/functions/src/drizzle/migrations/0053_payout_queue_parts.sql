-- Law-firm payout queue (refund decision & payout release spec v1.5, part C,
-- 18 Dec 2026): transfers over the daily limit in parts on separate banking
-- days, the staff request for a priority payout, and other debits that use
-- the same daily limit.
ALTER TABLE "claims"."payout_lines" ADD COLUMN IF NOT EXISTS "part" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "claims"."payout_lines" ADD COLUMN IF NOT EXISTS "parts" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "claims"."payout_lines" ADD COLUMN IF NOT EXISTS "planned_on" date;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payout_lines_release_kind_part_uq" ON "claims"."payout_lines" ("payout_release_id", "kind", "part");--> statement-breakpoint
DROP INDEX IF EXISTS "claims"."payout_lines_release_kind_uq";--> statement-breakpoint
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "priority_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "priority_requested_by" uuid REFERENCES "shared"."users"("id");--> statement-breakpoint
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "priority_reason" varchar(300);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."law_firm_debits" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "law_firm_id" uuid NOT NULL REFERENCES "shared"."law_firms"("id"),
  "paid_on" date NOT NULL,
  "amount" numeric(12, 2) NOT NULL,
  "note" varchar(200),
  "created_by" uuid REFERENCES "shared"."users"("id"),
  "created_at" timestamp with time zone DEFAULT now(),
  "removed_at" timestamp with time zone,
  "removed_by" uuid REFERENCES "shared"."users"("id")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "law_firm_debits_firm_day_idx" ON "claims"."law_firm_debits" ("law_firm_id", "paid_on");
