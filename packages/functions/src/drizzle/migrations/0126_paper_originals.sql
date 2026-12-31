-- Launch handover ch. 03: power of attorney and payment declaration signed
-- by hand and posted to the law firm. No row is created for an existing
-- claim, so none waits for originals because of this migration.
CREATE TABLE IF NOT EXISTS "claims"."paper_originals" (
  "claim_id" uuid PRIMARY KEY NOT NULL REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "needed" boolean NOT NULL,
  "source" varchar(10) NOT NULL,
  "reason" text,
  "decided_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "decided_at" timestamp with time zone DEFAULT now() NOT NULL,
  "decided_for" jsonb,
  "poa_state" varchar(10) DEFAULT 'awaited' NOT NULL,
  "poa_received_on" date,
  "poa_recorded_at" timestamp with time zone,
  "poa_print" varchar(64),
  "payment_state" varchar(10) DEFAULT 'awaited' NOT NULL,
  "payment_received_on" date,
  "payment_recorded_at" timestamp with time zone,
  "payment_print" varchar(64),
  "problem_note" text,
  "asked_at" timestamp with time zone,
  "client_prints" jsonb,
  "completed_on" date,
  "completed_at" timestamp with time zone,
  "completed_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "receipt_mail_status" varchar(10),
  "receipt_mail_attempts" integer DEFAULT 0 NOT NULL,
  "receipt_mail_taken_at" timestamp with time zone,
  "receipt_mail_sent_at" timestamp with time zone,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- A test database may hold the table of an earlier draft without these.
ALTER TABLE "claims"."paper_originals"
  ADD COLUMN IF NOT EXISTS "decided_for" jsonb,
  ADD COLUMN IF NOT EXISTS "poa_print" varchar(64),
  ADD COLUMN IF NOT EXISTS "payment_print" varchar(64),
  ADD COLUMN IF NOT EXISTS "client_prints" jsonb,
  ADD COLUMN IF NOT EXISTS "receipt_mail_taken_at" timestamp with time zone;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."paper_original_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "claim_id" uuid REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "law_firm_id" uuid REFERENCES "shared"."law_firms"("id") ON DELETE SET NULL,
  "event" varchar(20) NOT NULL,
  "papers" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "received_on" date,
  "reference" varchar(40),
  "note" text,
  "actor_id" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "paper_original_events_claim_idx" ON "claims"."paper_original_events" ("claim_id");
