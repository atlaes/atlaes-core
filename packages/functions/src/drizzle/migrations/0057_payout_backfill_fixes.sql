-- Corrections to the backfills of 0049 to 0055, before their first
-- production run (21 Dec 2026). No schema change.
--
-- 0049 linked every invited or signed release to the latest published
-- decision, also one published after the client was invited or signed. Such
-- a decision would count as paid out. The release belongs to the decision
-- that was published at the time; without one the link stays empty and the
-- signature date decides (services/payout-flow/additional-award.ts).
UPDATE "claims"."payout_releases" r
SET "decision_id" = (
	SELECT d."id" FROM "claims"."payout_decisions" d
	WHERE d."claim_id" = r."claim_id"
		AND d."published_at" <= COALESCE(r."signed_at", r."invited_at")
	ORDER BY d."created_at" DESC
	LIMIT 1
)
FROM "claims"."payout_decisions" linked
WHERE linked."id" = r."decision_id"
	AND r."matched_by" = 'backfill'
	AND linked."published_at" > COALESCE(r."signed_at", r."invited_at");--> statement-breakpoint
-- "Payment has not arrived" tasks are now one per report. Without the new
-- key staff would get the same alert twice (GPR only).
UPDATE "claims"."payout_tasks" t
SET "dedupe_key" = t."dedupe_key" || ':' || to_char(r."receipt_status_at" AT TIME ZONE 'Europe/Berlin', 'YYYY-MM-DD')
FROM "claims"."payout_releases" r, "claims"."claims" c
WHERE t."dedupe_key" = 'not_received:' || r."id"
	AND c."id" = r."claim_id"
	AND c."case_type" IS DISTINCT FROM 'bav_cashout'
	AND r."receipt_status_at" IS NOT NULL;--> statement-breakpoint
-- Missing documents staff had already dealt with are not reopened by the
-- new escalation.
UPDATE "claims"."payout_tasks"
SET "escalated_at" = COALESCE("resolved_at", now())
WHERE "kind" IN ('missing_funds', 'missing_decision')
	AND "status" = 'done'
	AND "escalated_at" IS NULL;
