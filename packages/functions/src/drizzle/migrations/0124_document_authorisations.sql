-- "Sign again" (launch task 58, handover ch. 03 and 05): which version of
-- each document the client authorised with their signature, and which one
-- waits for it. Every claim signed today gets one row per document of its
-- route with the details as they are now, so its pack stays as it is and
-- nobody has to do anything. Only adds rows; no claim, date, owner or state changes. Runs
-- twice without effect: a claim that has a row for a document is skipped.
CREATE TABLE IF NOT EXISTS "claims"."document_authorisations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "paper" varchar(20) NOT NULL,
  "version" integer NOT NULL,
  "state" varchar(12) NOT NULL,
  "source" varchar(12) NOT NULL,
  "details" jsonb NOT NULL,
  "completed" jsonb,
  "signature_id" uuid REFERENCES "shared"."signatures"("id") ON DELETE SET NULL,
  "signer_id" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "authorised_at" timestamp with time zone,
  "confirmation_text" text,
  "shown_s3_key" varchar(500),
  "signed_s3_key" varchar(500),
  "document_id" uuid REFERENCES "shared"."documents"("id") ON DELETE SET NULL,
  "note" text,
  "confirmed_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "request_id" uuid REFERENCES "claims"."client_requests"("id") ON DELETE SET NULL,
  "requested_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "superseded_at" timestamp with time zone,
  "superseded_reason" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "document_authorisations_paper_check" CHECK ("paper" IN ('a1310', 'poa', 'reply', 'direct_forms')),
  CONSTRAINT "document_authorisations_state_check" CHECK ("state" IN ('waiting', 'authorised', 'superseded')),
  CONSTRAINT "document_authorisations_source_check" CHECK ("source" IN ('order', 'existing', 'online', 'paper')),
  CONSTRAINT "document_authorisations_signed_check" CHECK ("state" <> 'authorised' OR "authorised_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "document_authorisations_version_uq" ON "claims"."document_authorisations" ("claim_id", "paper", "version");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "document_authorisations_current_uq" ON "claims"."document_authorisations" ("claim_id", "paper") WHERE "state" = 'authorised';
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "document_authorisations_waiting_uq" ON "claims"."document_authorisations" ("claim_id", "paper") WHERE "state" = 'waiting';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "document_authorisations_request_idx" ON "claims"."document_authorisations" ("request_id");
--> statement-breakpoint
-- Since when a document prints what it prints now (filled by the code).
CREATE TABLE IF NOT EXISTS "claims"."document_contents" (
  "claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "paper" varchar(20) NOT NULL,
  "content_key" varchar(64) NOT NULL,
  "since" timestamp with time zone NOT NULL,
  CONSTRAINT "document_contents_pk" PRIMARY KEY ("claim_id", "paper")
);
--> statement-breakpoint
-- A document that waits for a new signature after a correction of the
-- client's details is recorded as replaced: it stays as open as it is. One
-- that staff confirmed with a scan is recorded with that scan.
INSERT INTO "claims"."document_authorisations"
  ("claim_id", "paper", "version", "state", "source", "details", "signature_id", "signer_id", "authorised_at", "document_id", "superseded_at", "superseded_reason")
SELECT
  c."id", p."paper", 1,
  CASE WHEN w."waits" THEN 'superseded' ELSE 'authorised' END,
  CASE WHEN n."entry" IS NULL OR w."waits" THEN 'existing' ELSE 'paper' END,
  -- What the replaced one said is not known any more.
  CASE WHEN w."waits" THEN '{}'::jsonb ELSE jsonb_build_object(
    'firstName', c."first_name",
    'lastName', c."last_name",
    'birthName', c."birth_name",
    'formerNames', c."former_names",
    'dateOfBirth', c."date_of_birth",
    'placeOfBirth', c."place_of_birth",
    'nationality', c."nationality",
    'sex', c."sex",
    'passportNumber', c."passport_number",
    'currentAddressLine1', c."current_address_line1",
    'currentAddressLine2', c."current_address_line2",
    'currentPostalCode', c."current_postal_code",
    'currentCity', c."current_city",
    'currentCountry', c."current_country",
    'vsnr', c."vsnr",
    'germanContributionMonths', c."german_contribution_months",
    'moveOutDate', c."move_out_date",
    'germanStreet', c."german_street",
    'germanPostalCode', c."german_postal_code",
    'germanCity', c."german_city"
  ) END || CASE WHEN w."waits" OR p."paper" <> 'direct_forms' THEN '{}'::jsonb ELSE jsonb_build_object(
    'phone', c."phone",
    'bankName', c."bank_name",
    'iban', c."iban",
    'swiftBic', c."swift_bic",
    'accountNumber', c."account_number",
    'bsb', c."bsb",
    'bankRoutingCode', c."bank_routing_code",
    'requestedCurrency', c."requested_currency",
    'preferredCurrency', c."preferred_currency",
    'bankStreet', c."bank_street",
    'bankCity', c."bank_city",
    'bankPostalCode', c."bank_postal_code",
    'bankCountry', c."bank_country",
    'v0901Answers', c."v0901_answers",
    'postalAgent', (SELECT o."value" FROM "shared"."ops_settings" o WHERE o."key" = 'postal_agent')
  ) END,
  CASE WHEN n."entry" IS NULL OR w."waits" THEN s."id" END,
  c."user_id",
  CASE WHEN n."entry" IS NULL OR w."waits" THEN coalesce(s."created_at", c."submitted_at", now())
       ELSE (n."entry" ->> 'settledAt')::timestamptz END,
  d."id",
  CASE WHEN w."waits" THEN now() END,
  CASE WHEN w."waits" THEN 'The details were corrected before versions were kept' END
FROM "claims"."claims" c
JOIN "shared"."signatures" s ON s."id" = c."signature_id"
-- Only the documents of the route the claim has now.
JOIN (VALUES ('a1310'), ('poa'), ('reply'), ('direct_forms')) AS p("paper")
  ON (p."paper" = 'direct_forms') = (coalesce(c."handling_route", 'law_firm') = 'direct')
-- The last correction that named the document.
LEFT JOIN LATERAL (
  SELECT e."entry"
  FROM "claims"."identity_corrections" i
  CROSS JOIN LATERAL jsonb_array_elements(i."signed_documents") AS e("entry")
  WHERE i."claim_id" = c."id" AND i."person" = 'applicant' AND e."entry" ->> 'key' = p."paper"
    -- A later online signature covers it.
    AND i."created_at" >= s."created_at"
  ORDER BY i."created_at" DESC
  LIMIT 1
) n ON true
CROSS JOIN LATERAL (
  SELECT n."entry" IS NOT NULL AND n."entry" ->> 'settledAt' IS NULL AS "waits"
) w
LEFT JOIN "shared"."documents" d ON d."id"::text = n."entry" ->> 'evidenceDocumentId'
WHERE coalesce(c."status", 'draft') <> 'draft'
  AND coalesce(c."case_type", CASE WHEN c."pension_type" = 'private' THEN 'bav' WHEN c."application_id" IS NOT NULL THEN 'drv_refund' ELSE 'vbl' END) = 'drv_refund'
  AND NOT EXISTS (
    SELECT 1 FROM "claims"."document_authorisations" a
    WHERE a."claim_id" = c."id" AND a."paper" = p."paper"
  )
ON CONFLICT DO NOTHING;
