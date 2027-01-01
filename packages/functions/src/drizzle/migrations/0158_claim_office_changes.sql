-- Launch handover ch. 12 (12-6): which pension office had a claim when. The
-- claim itself keeps only its current office. One row per recorded transfer
-- and per office saved by hand; read through services/office-times only.
-- Old rows are rebuilt from the contact history, the log of saved case
-- fields and the texts written before the first transfer. The claims are
-- only read: no office, date, owner or state changes. Safe to run twice.
CREATE TABLE IF NOT EXISTS "claims"."claim_office_changes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "kind" varchar(10) NOT NULL,
  "office" varchar(255),
  "previous_office" varchar(255),
  "effective_on" date NOT NULL,
  "dated_by" varchar(10) NOT NULL,
  "contact_id" uuid REFERENCES "claims"."client_contact_log"("id") ON DELETE CASCADE,
  "audit_log_id" uuid,
  "rebuilt" boolean DEFAULT false NOT NULL,
  "recorded_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "claim_office_changes_kind_check" CHECK ("kind" IN ('transfer', 'staff'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "claim_office_changes_claim_idx" ON "claims"."claim_office_changes" ("claim_id", "recorded_at");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "claim_office_changes_contact_uq" ON "claims"."claim_office_changes" ("contact_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "claim_office_changes_audit_uq" ON "claims"."claim_office_changes" ("audit_log_id");
--> statement-breakpoint
-- Transfers. The date of the letter if a valid one is given, else of the
-- contact. The office before: as logged with the transfer; for the first
-- one also as the last text written before it names it. Not for a transfer
-- logged after a later one: the office before it is not in the log.
WITH "moved" AS (
  SELECT
    l."id", l."claim_id", l."new_office", l."contact_date", l."details",
    l."logged_by", coalesce(l."created_at", l."contact_date"::timestamp with time zone) AS "logged_at",
    CASE
      WHEN l."details"->>'date' ~ '^[12][0-9]{3}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'
      THEN (substr(l."details"->>'date', 1, 7) || '-01')::date + substr(l."details"->>'date', 9, 2)::int - 1
    END AS "letter_date"
  FROM "claims"."client_contact_log" l
  JOIN "claims"."claims" c ON c."id" = l."claim_id"
  WHERE l."type" = 'transfer'
    AND trim(coalesce(l."new_office", '')) <> ''
    AND (c."case_type" = 'drv_refund' OR (c."case_type" IS NULL AND c."pension_type" IS DISTINCT FROM 'private' AND c."application_id" IS NOT NULL))
), "dated" AS (
  SELECT m.*,
    to_char(m."letter_date", 'YYYY-MM-DD') IS NOT DISTINCT FROM m."details"->>'date' AND m."letter_date" IS NOT NULL AS "by_letter"
  FROM "moved" m
), "ordered" AS (
  SELECT d.*, CASE WHEN d."by_letter" THEN d."letter_date" ELSE d."contact_date" END AS "moved_on"
  FROM "dated" d
)
INSERT INTO "claims"."claim_office_changes" (
  "claim_id", "kind", "office", "previous_office", "effective_on",
  "dated_by", "contact_id", "rebuilt", "recorded_by", "recorded_at"
)
SELECT
  o."claim_id",
  'transfer',
  trim(o."new_office"),
  CASE
    WHEN EXISTS (
      SELECT 1 FROM "ordered" x
      WHERE x."claim_id" = o."claim_id" AND x."logged_at" < o."logged_at" AND x."moved_on" > o."moved_on"
    ) THEN NULL
    ELSE left(coalesce(
      nullif(trim(o."details"->>'previousOffice'), ''),
      nullif(trim(o."details"->>'oldOffice'), ''),
      CASE WHEN NOT EXISTS (
        SELECT 1 FROM "ordered" x WHERE x."claim_id" = o."claim_id" AND x."logged_at" < o."logged_at"
      ) THEN (
        SELECT nullif(trim(t."variables"->>'pensionOffice'), '')
        FROM "claims"."client_update_tasks" t
        WHERE t."claim_id" = o."claim_id" AND t."created_at" < o."logged_at"
          AND nullif(trim(t."variables"->>'pensionOffice'), '') IS NOT NULL
        ORDER BY t."created_at" DESC LIMIT 1
      ) END
    ), 255)
  END,
  o."moved_on",
  CASE WHEN o."by_letter" THEN 'letter' ELSE 'contact' END,
  o."id",
  true,
  (SELECT u."id" FROM "shared"."users" u WHERE u."id" = o."logged_by"),
  o."logged_at"
FROM "ordered" o
ON CONFLICT ("contact_id") DO NOTHING;
--> statement-breakpoint
-- Offices saved by hand on the case. Skipped when the platform wrote its own
-- row for the same save.
INSERT INTO "claims"."claim_office_changes" (
  "claim_id", "kind", "office", "effective_on", "dated_by", "audit_log_id",
  "rebuilt", "recorded_by", "recorded_at"
)
SELECT
  c."id",
  'staff',
  left(nullif(trim(a."details"->>'pensionOffice'), ''), 255),
  (a."created_at" AT TIME ZONE 'Europe/Berlin')::date,
  'entry',
  a."id",
  true,
  (SELECT u."id" FROM "shared"."users" u WHERE u."id" = a."user_id"),
  a."created_at"
FROM "shared"."audit_logs" a
JOIN "claims"."claims" c ON c."id" = a."resource_id"
WHERE a."action" = 'client_updates_case_updated'
  AND a."created_at" IS NOT NULL
  AND jsonb_typeof(a."details") = 'object'
  AND a."details" ? 'pensionOffice'
  AND (c."case_type" = 'drv_refund' OR (c."case_type" IS NULL AND c."pension_type" IS DISTINCT FROM 'private' AND c."application_id" IS NOT NULL))
  AND NOT EXISTS (
    SELECT 1 FROM "claims"."claim_office_changes" h
    WHERE h."claim_id" = c."id" AND h."kind" = 'staff' AND h."audit_log_id" IS NULL
      AND h."recorded_at" BETWEEN a."created_at" - interval '1 minute' AND a."created_at" + interval '1 minute'
  )
ON CONFLICT ("audit_log_id") DO NOTHING;
