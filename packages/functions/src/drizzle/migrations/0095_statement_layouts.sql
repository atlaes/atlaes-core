-- What staff confirmed about the columns of a bank statement, one row per
-- law firm and layout (its exact heading row), so that a manager can see and
-- withdraw it. Before, the answers were only in the imports that used them:
-- the newest of each layout is taken over, and every import that used the
-- layout is linked to it. A withdrawn answer is never revived by a second
-- run. Idempotent.
CREATE TABLE IF NOT EXISTS "claims"."statement_layouts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"law_firm_id" uuid NOT NULL REFERENCES "shared"."law_firms"("id"),
	"layout" text NOT NULL,
	"layout_hash" varchar(32) NOT NULL,
	"column_map" jsonb NOT NULL,
	"confirmed_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
	"confirmed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"withdrawn_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
	"withdrawn_at" timestamp with time zone,
	"withdraw_reason" text,
	"correction" jsonb
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "statement_layouts_active_uq" ON "claims"."statement_layouts" ("law_firm_id","layout_hash") WHERE "withdrawn_at" IS NULL;
--> statement-breakpoint
ALTER TABLE "claims"."statement_imports" ADD COLUMN IF NOT EXISTS "layout_id" uuid REFERENCES "claims"."statement_layouts"("id") ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "statement_imports_layout_idx" ON "claims"."statement_imports" ("layout_id");
--> statement-breakpoint
INSERT INTO "claims"."statement_layouts" ("law_firm_id", "layout", "layout_hash", "column_map", "confirmed_at")
SELECT DISTINCT ON (i."law_firm_id", i."column_map" ->> 'layout')
	i."law_firm_id", i."column_map" ->> 'layout', md5(i."column_map" ->> 'layout'), i."column_map",
	coalesce(i."processed_at", i."created_at", now())
FROM "claims"."statement_imports" i
WHERE i."state" = 'done' AND i."column_map" ->> 'layout' IS NOT NULL
	AND NOT EXISTS (
		SELECT 1 FROM "claims"."statement_layouts" l
		WHERE l."law_firm_id" = i."law_firm_id" AND l."layout_hash" = md5(i."column_map" ->> 'layout')
	)
ORDER BY i."law_firm_id", i."column_map" ->> 'layout', i."processed_at" DESC NULLS LAST;
--> statement-breakpoint
UPDATE "claims"."statement_imports" i
SET "layout_id" = l."id"
FROM "claims"."statement_layouts" l
WHERE i."layout_id" IS NULL AND i."state" = 'done'
	AND l."law_firm_id" = i."law_firm_id" AND l."layout_hash" = md5(i."column_map" ->> 'layout')
	AND l."withdrawn_at" IS NULL;
