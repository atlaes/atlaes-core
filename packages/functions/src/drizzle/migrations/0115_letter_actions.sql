-- Launch handover ch. 05: several actions on one DRV letter, each with its
-- own person or period, dates, proof and result. Starts empty: a letter
-- without actions keeps the single next step, and closed letters stay closed.
CREATE TABLE IF NOT EXISTS "claims"."letter_actions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "letter_id" uuid NOT NULL REFERENCES "claims"."law_firm_letters"("id") ON DELETE CASCADE,
  "claim_id" uuid REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "kind" varchar(30) NOT NULL,
  "required" boolean DEFAULT true NOT NULL,
  "title" varchar(160) NOT NULL,
  "person" varchar(20),
  "period" varchar(120),
  "instructions" text,
  "office_deadline" date,
  "status" varchar(12) DEFAULT 'open' NOT NULL,
  "outcome" text,
  "evidence" text,
  "client_request_id" uuid REFERENCES "claims"."client_requests"("id") ON DELETE SET NULL,
  "contact_log_id" uuid REFERENCES "claims"."client_contact_log"("id") ON DELETE SET NULL,
  "created_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "settled_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "settled_at" timestamp with time zone,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "letter_actions_letter_idx" ON "claims"."letter_actions" ("letter_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "letter_actions_claim_idx" ON "claims"."letter_actions" ("claim_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "letter_actions_request_uq" ON "claims"."letter_actions" ("client_request_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."letter_action_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "action_id" uuid NOT NULL REFERENCES "claims"."letter_actions"("id") ON DELETE CASCADE,
  "event" varchar(20) NOT NULL,
  "actor_id" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "text" text,
  "details" jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "letter_action_events_action_idx" ON "claims"."letter_action_events" ("action_id", "created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."letter_action_links" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "action_id" uuid NOT NULL REFERENCES "claims"."letter_actions"("id") ON DELETE CASCADE,
  "letter_id" uuid NOT NULL REFERENCES "claims"."law_firm_letters"("id") ON DELETE CASCADE,
  "role" varchar(10) NOT NULL,
  "deadline" date,
  "note" text,
  "created_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "letter_action_links_uq" ON "claims"."letter_action_links" ("action_id", "letter_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "letter_action_links_letter_idx" ON "claims"."letter_action_links" ("letter_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."letter_reviews" (
  "letter_id" uuid PRIMARY KEY NOT NULL REFERENCES "claims"."law_firm_letters"("id") ON DELETE CASCADE,
  "reviewed_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "note" text NOT NULL,
  "reviewed_at" timestamp with time zone DEFAULT now() NOT NULL
);
