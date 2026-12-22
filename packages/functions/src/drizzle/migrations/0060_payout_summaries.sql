-- Payout handover v1.6 (22 Dec 2026): the platform writes the client's
-- Payment Summary (direct SEPA/SWIFT) or Exchange & Payment Summary
-- (managed conversion) once the transfer to the client is recorded. One
-- live summary per payout; a replacement is a new version, the old one is
-- withdrawn but kept.
CREATE TABLE IF NOT EXISTS "claims"."payout_summaries" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "release_id" uuid NOT NULL REFERENCES "claims"."payout_releases"("id") ON DELETE cascade,
  "version" integer NOT NULL,
  "kind" varchar(20) NOT NULL,
  "dispatched_on" date NOT NULL,
  "document_id" uuid REFERENCES "shared"."documents"("id"),
  "file_name" varchar(80) NOT NULL,
  "status" varchar(20) DEFAULT 'pending' NOT NULL,
  "error" text,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "ready_at" timestamp with time zone,
  "withdrawn_at" timestamp with time zone,
  "withdrawn_by" uuid,
  "withdrawn_reason" varchar(300)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payout_summaries_release_version_uq" ON "claims"."payout_summaries" ("release_id","version");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payout_summaries_live_uq" ON "claims"."payout_summaries" ("release_id") WHERE "status" IN ('pending', 'ready', 'failed');
--> statement-breakpoint
-- Handover v1.6 §7: evidence staff publish during an investigation is a
-- separate "proof of payment"; the client is e-mailed about it once.
-- Confirmations published under v1.5 stay false and send nothing.
ALTER TABLE "claims"."payout_confirmations" ADD COLUMN IF NOT EXISTS "proof" boolean DEFAULT false NOT NULL;
