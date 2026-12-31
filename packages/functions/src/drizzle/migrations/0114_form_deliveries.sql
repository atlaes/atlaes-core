-- GPR: whether the client got their prefilled A1002 (handover v1.2 ch. 03).
-- A row when the client's account asks for the file; confirmed once the
-- browser has received it. Staff copies are not written here. Claims from
-- before have no row: their reminders use the neutral wording.
CREATE TABLE IF NOT EXISTS "claims"."client_form_deliveries" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "form" varchar(20) NOT NULL,
  "user_id" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  -- Hash of what was printed on it: another one is another version.
  "fingerprint" varchar(64) NOT NULL,
  "issued_at" timestamp with time zone DEFAULT now() NOT NULL,
  "confirmed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "client_form_deliveries_claim_idx" ON "claims"."client_form_deliveries" ("claim_id", "form", "issued_at");
