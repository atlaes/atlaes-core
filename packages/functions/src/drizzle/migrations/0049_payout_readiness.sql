-- Payout readiness (refund decision & payout release spec v1.5, 18 Dec
-- 2026). A GPR release opens to the client only once the published
-- decision is matched to the escrow credit: automatically when the amounts
-- agree to the cent, otherwise when staff confirm the match in the admin.
--  * decision_id: the decision this release pays out.
--  * matched_at / matched_by: when and how ('auto', 'backfill' or the
--    admin's user id) the match was made; null = not ready, the client sees
--    nothing of the payout yet.
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "decision_id" uuid REFERENCES "claims"."payout_decisions"("id");--> statement-breakpoint
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "matched_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "matched_by" varchar(40);--> statement-breakpoint
-- Cases already in flight keep their access: a release the client was
-- invited to or signed, or an open one whose amount equals the latest
-- published decision to the cent, is matched to that decision.
UPDATE "claims"."payout_releases" r
SET
	"decision_id" = d."id",
	"matched_at" = COALESCE(r."invited_at", r."signed_at", now()),
	"matched_by" = 'backfill'
FROM (
	SELECT DISTINCT ON ("claim_id") "id", "claim_id", "refund_amount_eur"
	FROM "claims"."payout_decisions"
	WHERE "published_at" IS NOT NULL
	ORDER BY "claim_id", "created_at" DESC
) d
WHERE d."claim_id" = r."claim_id"
	AND r."matched_at" IS NULL
	AND r."status" <> 'cancelled'
	AND (
		r."invited_at" IS NOT NULL
		OR r."status" = 'signed'
		OR d."refund_amount_eur" = r."amount_received_eur"
	);
