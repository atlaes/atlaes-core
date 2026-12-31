-- Launch handover ch. 09: a payment to the client that came back. One record
-- per return with the first transfer as it was; nothing is sent again before
-- a manager authorised it. Existing payouts do not change.
CREATE TABLE IF NOT EXISTS "claims"."payout_returns" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "release_id" uuid NOT NULL REFERENCES "claims"."payout_releases"("id") ON DELETE CASCADE,
  "hold_id" uuid REFERENCES "claims"."payout_release_holds"("id") ON DELETE SET NULL,
  "leg" varchar(10) NOT NULL,
  "instruction_version" integer NOT NULL,
  "transfers" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "sent_eur" numeric(12, 2) NOT NULL,
  "onward" jsonb,
  "prior" jsonb,
  "source" varchar(10) NOT NULL,
  "reason" text NOT NULL,
  "recorded_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
  "location" varchar(10),
  "returned_amount" numeric(14, 2),
  "returned_currency" varchar(3),
  "returned_on" date,
  "evidence" text,
  "atlaes_error" boolean DEFAULT false NOT NULL,
  "checked_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "checked_at" timestamp with time zone,
  "cover_on" date,
  "retry_eur" numeric(12, 2),
  "outcome" varchar(12),
  "note" text,
  "closed_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "closed_at" timestamp with time zone,
  "follow_up" jsonb NOT NULL DEFAULT '[]'::jsonb
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payout_returns_open_uq" ON "claims"."payout_returns" ("release_id") WHERE "closed_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payout_returns_claim_idx" ON "claims"."payout_returns" ("claim_id");
--> statement-breakpoint
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "return_shortfall_eur" numeric(12, 2) DEFAULT 0 NOT NULL;
