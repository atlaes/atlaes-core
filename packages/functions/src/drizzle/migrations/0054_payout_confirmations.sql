-- Transfer status and payment confirmation (refund decision & payout release
-- spec v1.5, screens 5 and 6, 18 Dec 2026): evidence of a transfer stays
-- private until staff publish it, and a delay update replaces the estimate.
CREATE TABLE IF NOT EXISTS "claims"."payout_confirmations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "release_id" uuid NOT NULL REFERENCES "claims"."payout_releases"("id") ON DELETE CASCADE,
  "part" integer DEFAULT 1 NOT NULL,
  "document_id" uuid NOT NULL REFERENCES "shared"."documents"("id"),
  "sha256" varchar(64) NOT NULL,
  "amount" numeric(14, 2) NOT NULL,
  "currency" varchar(3) NOT NULL,
  "reference" varchar(140) NOT NULL,
  "transfer_date" date NOT NULL,
  "rate" numeric(18, 8),
  "charges_eur" numeric(12, 2),
  "uploaded_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "published_at" timestamp with time zone,
  "published_by" uuid,
  "withdrawn_at" timestamp with time zone,
  "withdrawn_by" uuid
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payout_confirmations_release_part_uq" ON "claims"."payout_confirmations" ("release_id", "part") WHERE "withdrawn_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payout_confirmations_sha_idx" ON "claims"."payout_confirmations" ("sha256");--> statement-breakpoint
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "delay_reason" varchar(300);--> statement-breakpoint
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "delay_update_by" date;--> statement-breakpoint
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "delay_set_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "delay_set_by" uuid;
