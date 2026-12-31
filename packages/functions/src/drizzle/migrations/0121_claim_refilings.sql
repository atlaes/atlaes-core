-- Launch handover ch. 06, resubmission: the preparation of a second
-- application after a recorded rejection, up to its release to the law firm
-- and its posting. Empty table; no claim or rejection is changed.
CREATE TABLE IF NOT EXISTS "claims"."claim_refilings" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "rejection_id" uuid NOT NULL REFERENCES "claims"."drv_rejections"("id") ON DELETE CASCADE,
  "version" integer DEFAULT 1 NOT NULL,
  "state" varchar(20) DEFAULT 'preparing' NOT NULL,
  "contacted_on" date,
  "contact_channel" varchar(20),
  "contact_answers" text,
  "changes" varchar(20),
  "declaration_requested" boolean,
  "contact_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "reviewed_at" timestamp with time zone,
  "reviewed_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "review_note" text,
  "document_ids" uuid[] DEFAULT '{}' NOT NULL,
  "full_pack_reason" text,
  "letter_text" text,
  "contents" jsonb,
  "pack_s3_key" varchar(500),
  "released_at" timestamp with time zone,
  "released_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "downloaded_at" timestamp with time zone,
  "filing_id" uuid REFERENCES "claims"."claim_filings"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "claim_refilings_state_check" CHECK ("state" IN ('preparing', 'released', 'filed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "claim_refilings_rejection_uq" ON "claims"."claim_refilings" ("rejection_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "claim_refilings_released_uq" ON "claims"."claim_refilings" ("claim_id") WHERE "state" = 'released';
