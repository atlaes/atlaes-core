-- Launch handover ch. 12: the refund a manager expects on an order, for the
-- pipeline figures only. Append-only; the last row per claim counts, and one
-- without an amount takes the staff value back. Empty at deploy.
CREATE TABLE IF NOT EXISTS "claims"."refund_estimates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "amount_eur" numeric(12, 2) CHECK ("amount_eur" > 0),
  "reason" text NOT NULL,
  "created_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "refund_estimates_claim_idx" ON "claims"."refund_estimates" ("claim_id", "created_at");
