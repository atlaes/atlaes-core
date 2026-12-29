-- Staff roles inside the admin (handover v1.2 ch. 02): manager,
-- case_manager or caller, one row per admin user. No row means manager, so
-- applying this changes nobody's access; a manager sets the roles in the
-- admin afterwards. A table of its own rather than a column on shared.users,
-- so sign-in never depends on it.
-- Idempotent.
CREATE TABLE IF NOT EXISTS "shared"."staff_roles" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"role" varchar(20) NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."staff_roles" ADD CONSTRAINT "staff_roles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "shared"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."staff_roles" ADD CONSTRAINT "staff_roles_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."staff_roles" ADD CONSTRAINT "staff_roles_role_check" CHECK ("role" IN ('manager', 'case_manager', 'caller'));
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
-- A waiting release whose funds differed from the published decision: only
-- a manager may match it, also after the decision was corrected.
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "match_held_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "match_held_by" uuid;
--> statement-breakpoint
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "match_held_reason" text;
--> statement-breakpoint
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "match_note" text;
--> statement-breakpoint
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "match_evidence_document_id" uuid;
--> statement-breakpoint
ALTER TABLE "claims"."payout_decisions" ADD COLUMN IF NOT EXISTS "award_approved_by" uuid;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."payout_releases" ADD CONSTRAINT "payout_releases_match_evidence_document_id_documents_id_fk" FOREIGN KEY ("match_evidence_document_id") REFERENCES "shared"."documents"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
-- Releases already waiting with such a difference. As in the code: not when
-- the decision agrees with a waiting release or was matched to another one,
-- not for a further award nobody explained yet, and never for bAV.
WITH latest AS (
	SELECT DISTINCT ON (d."claim_id") d.*
	FROM "claims"."payout_decisions" d
	WHERE d."published_at" IS NOT NULL
	ORDER BY d."claim_id", d."created_at" DESC
), payable AS (
	SELECT l."id", l."claim_id",
		CASE
			WHEN NOT EXISTS (SELECT 1 FROM "claims"."payout_releases" s WHERE s."claim_id" = l."claim_id" AND s."status" = 'signed') THEN l."refund_amount_eur"
			WHEN l."award_basis" = 'additional' AND l."prior_award_eur" > 0 AND l."refund_amount_eur" > 0 THEN l."refund_amount_eur"
			WHEN l."award_basis" = 'cumulative' AND l."prior_award_eur" > 0 AND l."refund_amount_eur" > l."prior_award_eur" THEN l."refund_amount_eur" - l."prior_award_eur"
		END AS "amount"
	FROM latest l
	INNER JOIN "claims"."claims" c ON c."id" = l."claim_id"
	WHERE c."case_type" IS DISTINCT FROM 'bav_cashout'
)
UPDATE "claims"."payout_releases" r
SET "match_held_at" = now(),
	"match_held_reason" = 'The decision said €' || round(p."amount", 2) || ', but €' || round(r."amount_received_eur", 2) || ' arrived.'
FROM payable p
WHERE p."claim_id" = r."claim_id"
	AND p."amount" IS NOT NULL
	AND r."status" = 'open' AND r."matched_at" IS NULL AND r."match_held_at" IS NULL
	AND NOT EXISTS (
		SELECT 1 FROM "claims"."payout_releases" o
		WHERE o."claim_id" = r."claim_id" AND o."status" <> 'cancelled'
			AND (
				(o."decision_id" = p."id" AND (o."matched_at" IS NOT NULL OR o."status" = 'signed'))
				OR (o."status" = 'open' AND o."matched_at" IS NULL AND o."amount_received_eur" = p."amount")
			)
	);
