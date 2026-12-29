-- Launch safety of incoming funds and invoices (handover v1.2, ch. 07).
--
-- 1. Lexware invoices: whether the last attempt to create the voucher is
--    known to have failed. 'unknown' (also NULL) = the reply was lost, so a
--    retry has to look for the voucher in Lexware before creating one.
ALTER TABLE "claims"."invoices" ADD COLUMN IF NOT EXISTS "create_outcome" varchar(20);--> statement-breakpoint
ALTER TABLE "claims"."invoices" ADD COLUMN IF NOT EXISTS "create_attempted_at" timestamp with time zone;--> statement-breakpoint
-- Pending rows that never reached Lexware: no provider was connected, or
-- Lexware refused the request (4xx, except a timeout). A retry used to
-- write a second row, so this only holds when no earlier attempt for the
-- same document may have left a voucher behind.
UPDATE "claims"."invoices" i
SET "create_outcome" = 'not_created'
WHERE i."create_outcome" IS NULL
	AND i."status" = 'pending'
	AND i."provider_id" IS NULL
	AND (
		i."provider" = 'none'
		OR (
			i."last_error" ~ '^Lexoffice POST /(invoices|credit-notes)\S* failed: 4[0-9][0-9]'
			AND i."last_error" !~ '^Lexoffice POST \S+ failed: 408'
		)
	)
	AND NOT EXISTS (
		SELECT 1 FROM "claims"."invoices" e
		WHERE e."id" <> i."id"
			AND e."kind" = i."kind"
			AND e."provider" <> 'none'
			AND e."provider_id" IS NULL
			AND e."create_outcome" IS DISTINCT FROM 'not_created'
			AND e."created_at" <= i."created_at"
			AND CASE WHEN i."kind" = 'cancellation'
				THEN e."cancels_invoice_id" = i."cancels_invoice_id"
				ELSE e."funds_receipt_id" = i."funds_receipt_id" END
	);--> statement-breakpoint
-- 2. Statement lines shown as matched/assigned whose funds were never
--    booked (the import or the assignment was interrupted): back in front
--    of staff, without a case: only an action of staff may book them,
--    because the money may have been recorded by hand since. Such entries
--    are named in the note; earlier notes are kept. Lines of the last hour
--    are left to a running import.
--    "booking_started_at" marks a line whose automatic booking is under
--    way; only such a line is finished by a repeated upload.
ALTER TABLE "claims"."statement_lines" ADD COLUMN IF NOT EXISTS "booking_started_at" timestamp with time zone;--> statement-breakpoint
UPDATE "claims"."statement_lines" l
SET "status" = 'unmatched',
	"suggested_claim_ids" = CASE WHEN l."claim_id" IS NULL THEN l."suggested_claim_ids" ELSE jsonb_build_array(l."claim_id") END,
	"claim_id" = NULL,
	"resolution_note" = concat_ws(' ',
		nullif(l."resolution_note", ''),
		'No booking is linked to this line; it may have been recorded by hand. Check the case before you assign it.',
		(
			SELECT 'Recorded by hand with the same amount: ' || string_agg(
				'EUR ' || r."amount_received" || ', value date ' || r."value_date" || ', case '
					|| coalesce(nullif(concat_ws(' ', c."first_name", c."last_name"), ''), c."id"::text)
					|| coalesce(' (' || c."law_firm_ref" || ')', ''),
				'; ' ORDER BY r."value_date", r."id"
			) || '.'
			FROM "claims"."funds_receipts" r
			JOIN "claims"."claims" c ON c."id" = r."claim_id"
			LEFT JOIN "claims"."payout_releases" p ON p."id" = r."payout_release_id"
			WHERE r."statement_line_id" IS NULL
				AND c."law_firm_id" = l."law_firm_id"
				AND r."amount_received" = l."amount"
				AND abs(r."value_date" - l."value_date") <= 60
				AND p."status" IS DISTINCT FROM 'cancelled'
		)
	)
WHERE l."status" IN ('matched', 'assigned')
	AND coalesce(l."resolved_at", l."created_at") < now() - interval '1 hour'
	AND NOT EXISTS (
		SELECT 1 FROM "claims"."funds_receipts" r WHERE r."statement_line_id" = l."id"
	);--> statement-breakpoint
-- 3. Identical credits within one file were dropped as "already imported":
--    each is a payment of its own until staff decide otherwise.
UPDATE "claims"."statement_lines" l
SET "status" = 'unmatched',
	"claim_id" = NULL,
	"suggested_claim_ids" = CASE WHEN f."claim_id" IS NULL THEN f."suggested_claim_ids" ELSE jsonb_build_array(f."claim_id") END,
	"match_reason" = f."match_reason",
	"resolution_note" = 'Possible duplicate: another credit with the same date, amount, reference and payer is in the same statement. Check whether two payments arrived before assigning or dismissing it.'
FROM (
	SELECT DISTINCT ON ("import_id", "dedupe_hash")
		"import_id", "dedupe_hash", "line_no", "claim_id", "suggested_claim_ids", "match_reason"
	FROM "claims"."statement_lines"
	WHERE "status" NOT IN ('duplicate', 'debit', 'invalid')
	ORDER BY "import_id", "dedupe_hash", "line_no"
) f
WHERE l."status" = 'duplicate'
	AND l."amount" > 0
	AND f."import_id" = l."import_id"
	AND f."dedupe_hash" = l."dedupe_hash"
	AND f."line_no" < l."line_no";--> statement-breakpoint
UPDATE "claims"."statement_imports" i
SET "matched_count" = c."matched",
	"unmatched_count" = c."unmatched",
	"matched_total" = c."total"
FROM (
	SELECT "import_id",
		count(*) FILTER (WHERE "status" IN ('matched', 'assigned'))::int AS "matched",
		count(*) FILTER (WHERE "status" = 'unmatched')::int AS "unmatched",
		coalesce(sum("amount") FILTER (WHERE "status" IN ('matched', 'assigned')), 0) AS "total"
	FROM "claims"."statement_lines"
	GROUP BY "import_id"
) c
WHERE c."import_id" = i."id"
	AND (i."matched_count", i."unmatched_count", i."matched_total")
		IS DISTINCT FROM (c."matched", c."unmatched", c."total");
