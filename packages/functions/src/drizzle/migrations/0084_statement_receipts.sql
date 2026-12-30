-- Bank statements (handover v1.2 ch. 07 and 11): receiving a file is kept
-- apart from processing it, a repeated file is recognised, and each import
-- knows its period and what the file held. Existing imports count as
-- processed; no line, booking or case changes. Idempotent.
ALTER TABLE "claims"."statement_imports" ADD COLUMN IF NOT EXISTS "file_hash" varchar(64);
--> statement-breakpoint
-- not_stored | received | needs_columns | failed | done
ALTER TABLE "claims"."statement_imports" ADD COLUMN IF NOT EXISTS "state" varchar(20) DEFAULT 'done' NOT NULL;
--> statement-breakpoint
ALTER TABLE "claims"."statement_imports" ADD COLUMN IF NOT EXISTS "error" text;
--> statement-breakpoint
-- firm | staff
ALTER TABLE "claims"."statement_imports" ADD COLUMN IF NOT EXISTS "uploaded_via" varchar(10) DEFAULT 'firm' NOT NULL;
--> statement-breakpoint
ALTER TABLE "claims"."statement_imports" ADD COLUMN IF NOT EXISTS "processed_at" timestamp with time zone;
--> statement-breakpoint
-- Counted in the file itself; null for imports from before this migration.
ALTER TABLE "claims"."statement_imports" ADD COLUMN IF NOT EXISTS "file_rows" integer;
--> statement-breakpoint
ALTER TABLE "claims"."statement_imports" ADD COLUMN IF NOT EXISTS "file_total" numeric(14, 2);
--> statement-breakpoint
-- The period covered: from the rows, the head of the file, or staff.
ALTER TABLE "claims"."statement_imports" ADD COLUMN IF NOT EXISTS "period_from" date;
--> statement-breakpoint
ALTER TABLE "claims"."statement_imports" ADD COLUMN IF NOT EXISTS "period_to" date;
--> statement-breakpoint
ALTER TABLE "claims"."statement_imports" ADD COLUMN IF NOT EXISTS "period_source" varchar(10);
--> statement-breakpoint
ALTER TABLE "claims"."statement_imports" ADD COLUMN IF NOT EXISTS "period_note" text;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "statement_imports_firm_file_uq" ON "claims"."statement_imports" ("law_firm_id","file_hash") WHERE "file_hash" IS NOT NULL;
--> statement-breakpoint
-- By the booking dates in the kept rows, else the value dates; no day after
-- the upload. make_date() + days never fails on a day like 30.02.
UPDATE "claims"."statement_imports" i
SET "period_from" = p.first_day, "period_to" = p.last_day, "period_source" = p.source
FROM (
	SELECT "import_id",
		coalesce(min(booked), min("value_date") FILTER (WHERE NOT has_booking)) AS first_day,
		coalesce(max(booked), max("value_date") FILTER (WHERE NOT has_booking)) AS last_day,
		CASE WHEN bool_or(has_booking) THEN 'rows' ELSE 'value_days' END AS source
	FROM (
		SELECT d."import_id", d.has_booking,
			CASE WHEN d.booked <= d.uploaded THEN d.booked END AS booked,
			CASE WHEN d."value_date" <= d.uploaded THEN d."value_date" END AS "value_date"
		FROM (
			SELECT l."import_id", l."value_date", b.booked,
				(u."created_at" AT TIME ZONE 'Europe/Berlin')::date AS uploaded,
				bool_or(b.booked IS NOT NULL) OVER (PARTITION BY l."import_id") AS has_booking
			FROM "claims"."statement_lines" l
			JOIN "claims"."statement_imports" u ON u."id" = l."import_id"
			LEFT JOIN LATERAL (
				SELECT max(CASE
					WHEN de IS NOT NULL THEN make_date(CASE WHEN length(de[3]) = 2 THEN 2000 ELSE 0 END + de[3]::int, de[2]::int, 1) + (de[1]::int - 1)
					ELSE make_date(iso[1]::int, iso[2]::int, 1) + (iso[3]::int - 1)
				END) AS booked
				FROM (
					SELECT regexp_match(trim(e.value), '^(0?[1-9]|[12]\d|3[01])[./](0?[1-9]|1[0-2])[./](\d{2}|20\d{2})$') AS de,
						regexp_match(trim(e.value), '^(20\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])') AS iso
					FROM jsonb_each_text(CASE WHEN jsonb_typeof(l."raw") = 'object' THEN l."raw" ELSE '{}'::jsonb END) e
					WHERE lower(trim(e.key)) IN ('buchungstag', 'buchungsdatum', 'booking date')
				) m
				WHERE de IS NOT NULL OR iso IS NOT NULL
			) b ON true
		) d
	) r
	GROUP BY "import_id"
) p
WHERE p."import_id" = i."id" AND p.first_day IS NOT NULL AND i."period_source" IS NULL AND i."file_hash" IS NULL;
