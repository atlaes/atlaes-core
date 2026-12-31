-- Personal takeover of a case's client contact (GPR launch, task 70): who
-- has it, in which role they sign, since when and why, and what stood on the
-- case before, to go back to. One active row per case. Nothing is taken
-- over by this migration. Idempotent.
CREATE TABLE IF NOT EXISTS "claims"."contact_takeovers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
	"user_id" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
	"name" varchar(100) NOT NULL,
	"role" varchar(60) NOT NULL,
	"reason" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"ended_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
	"end_reason" text,
	"previous_owner" varchar(100),
	"previous_owner_email" varchar(255),
	"previous_signature" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "contact_takeovers_active_uq" ON "claims"."contact_takeovers" ("claim_id") WHERE "ended_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "contact_takeovers_claim_idx" ON "claims"."contact_takeovers" ("claim_id", "started_at");
