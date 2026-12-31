-- Launch handover ch. 06: one row per application that really went to the
-- pension office. What was posted before becomes the first filing of its
-- claim. The claims themselves are only read: no date, owner or state
-- changes. Safe to run twice: a claim that has a first filing keeps it.
CREATE TABLE IF NOT EXISTS "claims"."claim_filings" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "number" integer NOT NULL,
  "filed_on" date NOT NULL,
  "route" varchar(20),
  "channel" varchar(40),
  "reference" varchar(100),
  "pack_s3_key" varchar(500),
  "released_at" timestamp with time zone,
  "downloaded_at" timestamp with time zone,
  "evidence_document_id" uuid REFERENCES "shared"."documents"("id") ON DELETE SET NULL,
  "evidence_note" text,
  "answered_rejections" uuid[] DEFAULT '{}' NOT NULL,
  "recorded_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "claim_filings_number_check" CHECK ("number" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "claim_filings_claim_number_uq" ON "claims"."claim_filings" ("claim_id", "number");
--> statement-breakpoint
INSERT INTO "claims"."claim_filings" (
  "claim_id", "number", "filed_on", "route", "channel", "reference",
  "pack_s3_key", "released_at", "downloaded_at", "recorded_by", "recorded_at"
)
SELECT
  c."id",
  1,
  coalesce(
    c."submission_date",
    (coalesce(c."law_firm_submitted_at", c."submission_dispatched_at") AT TIME ZONE 'Europe/Berlin')::date
  ),
  CASE
    WHEN c."law_firm_submitted_at" IS NOT NULL THEN 'law_firm'
    WHEN c."submission_dispatched_at" IS NOT NULL THEN 'direct'
    ELSE c."handling_route"
  END,
  CASE
    WHEN c."law_firm_submitted_at" IS NOT NULL THEN c."law_firm_submission_channel"
    ELSE c."submission_dispatch_method"
  END,
  c."law_firm_ref",
  c."submission_pack_s3_key",
  coalesce(c."law_firm_released_at", c."direct_pack_released_at"),
  c."law_firm_downloaded_at",
  (SELECT u."id" FROM "shared"."users" u WHERE u."id" = c."submission_dispatch_recorded_by"),
  coalesce(c."law_firm_submission_saved_at", c."submission_dispatch_recorded_at", c."law_firm_submitted_at", now())
FROM "claims"."claims" c
WHERE c."submission_date" IS NOT NULL
   OR c."law_firm_submitted_at" IS NOT NULL
   OR c."submission_dispatched_at" IS NOT NULL
ON CONFLICT ("claim_id", "number") DO NOTHING;
