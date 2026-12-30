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
UPDATE "claims"."statement_imports" i
SET "period_from" = l.first_day, "period_to" = l.last_day, "period_source" = 'rows'
FROM (
	SELECT "import_id", min("value_date") AS first_day, max("value_date") AS last_day
	FROM "claims"."statement_lines"
	WHERE "value_date" IS NOT NULL
	GROUP BY "import_id"
) l
WHERE l."import_id" = i."id" AND i."period_source" IS NULL AND i."file_hash" IS NULL;
