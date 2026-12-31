-- Orders on which the client has not answered for a long time (launch task
-- 144, handover ch. 03 "Inactive orders"): one review per order, for a
-- manager. Nothing is opened here; the daily job does nothing until a
-- manager sets the start date in the settings.
CREATE TABLE IF NOT EXISTS "claims"."inactive_order_reviews" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  -- open, answered (the client moved again), ended (the claim ended), decided
  "state" varchar(12) DEFAULT 'open' NOT NULL,
  -- Goes up with every change; a stale page is refused.
  "version" integer DEFAULT 1 NOT NULL,
  -- The facts on the day it was opened.
  "owed_since" date NOT NULL,
  "counted_from" date NOT NULL,
  "months" integer NOT NULL,
  "owed" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "opened_at" timestamp with time zone DEFAULT now() NOT NULL,
  -- NULL: the daily job.
  "opened_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  -- Opened by a person: how the client was reminded.
  "opened_note" text,
  "closed_at" timestamp with time zone,
  -- continue or end. A record only: it changes nothing on the claim.
  "decision" varchar(10),
  "reason" text,
  "terms_basis" text,
  "effective_on" date,
  "decided_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "decided_at" timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "inactive_order_reviews_claim_uq" ON "claims"."inactive_order_reviews" ("claim_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "inactive_order_reviews_state_idx" ON "claims"."inactive_order_reviews" ("state");
--> statement-breakpoint
-- The job is new: it is only "missing" for planned times after this.
INSERT INTO "shared"."scheduled_runs" ("id", "job", "started_at", "finished_at", "status")
SELECT gen_random_uuid(), '_recording_began:inactive_orders', now(), now(), 'ok'
WHERE NOT EXISTS (SELECT 1 FROM "shared"."scheduled_runs" WHERE "job" = '_recording_began:inactive_orders');
