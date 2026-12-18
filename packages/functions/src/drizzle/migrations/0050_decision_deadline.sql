-- Formal objection deadline (refund decision & payout release spec v1.5,
-- 18 Dec 2026). The deadline is never calculated: ATLAES records the
-- notification date and the deadline Vividius verified. NULL = not
-- verified; the client is told to check the decision itself.
--  * notification_date: verified by Vividius, separate from received_at.
--  * deadline_verified_at / deadline_verified_by: when and by whom the two
--    dates were entered.
-- Rows written before this hold a calculated objection_deadline
-- (received_at + 1 month). They stay as they are, but without
-- deadline_verified_at they are never shown or treated as the deadline.
ALTER TABLE "claims"."payout_decisions" ALTER COLUMN "objection_deadline" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "claims"."payout_decisions" ADD COLUMN IF NOT EXISTS "notification_date" date;--> statement-breakpoint
ALTER TABLE "claims"."payout_decisions" ADD COLUMN IF NOT EXISTS "deadline_verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "claims"."payout_decisions" ADD COLUMN IF NOT EXISTS "deadline_verified_by" uuid;
