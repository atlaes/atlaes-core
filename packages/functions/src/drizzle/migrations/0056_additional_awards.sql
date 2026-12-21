-- Additional awards (refund decision & payout release spec v1.5, 18 Dec
-- 2026): what the amount of a further decision stands for, and the fees
-- already charged when its release was recorded.
ALTER TABLE "claims"."payout_decisions" ADD COLUMN IF NOT EXISTS "award_basis" varchar(20);--> statement-breakpoint
ALTER TABLE "claims"."payout_decisions" ADD COLUMN IF NOT EXISTS "prior_award_eur" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "previous_release_id" uuid REFERENCES "claims"."payout_releases"("id");--> statement-breakpoint
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "prior_fees" jsonb;--> statement-breakpoint
-- Open GPR releases recorded after a signed one carry full fees. Linking
-- them without prior fees holds them for staff (figures check); signed
-- payouts stay as they are.
UPDATE "claims"."payout_releases" r
SET "previous_release_id" = (
  SELECT p."id" FROM "claims"."payout_releases" p
  WHERE p."claim_id" = r."claim_id" AND p."status" = 'signed'
  ORDER BY p."signed_at" DESC NULLS LAST LIMIT 1
)
FROM "claims"."claims" c
WHERE c."id" = r."claim_id"
  AND r."status" = 'open'
  AND r."previous_release_id" IS NULL
  AND c."case_type" IS DISTINCT FROM 'bav_cashout';
