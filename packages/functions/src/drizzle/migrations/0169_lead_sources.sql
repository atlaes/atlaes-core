-- Where each lead and claim came from, linked by ids up to the collected fee
-- (Johannes, 30 Dec 2026). One new, empty table; existing leads, accounts and
-- claims are neither changed nor filled in.
CREATE TABLE IF NOT EXISTS "gpr"."lead_sources" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "lead_id" uuid REFERENCES "gpr"."leads"("id") ON DELETE CASCADE,
  "claim_id" uuid REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "user_id" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "first_lead_id" uuid REFERENCES "gpr"."leads"("id") ON DELETE SET NULL,
  "first_seen_at" timestamp with time zone,
  "landing_page" varchar(500),
  "referrer" varchar(255),
  "utm_source" varchar(255),
  "utm_medium" varchar(255),
  "utm_campaign" varchar(255),
  "utm_term" varchar(255),
  "utm_content" varchar(255),
  "utm_id" varchar(255),
  "via" varchar(100),
  "entry_path" varchar(200),
  "widget_placement" varchar(100),
  "paid_click" varchar(20),
  "last_content_page" varchar(200),
  "start_kind" varchar(20),
  "start_placement" varchar(255),
  "started_at" timestamp with time zone,
  "outcome" varchar(20),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "lead_sources_owner_check" CHECK (num_nonnulls("lead_id", "claim_id") = 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "lead_sources_lead_uq" ON "gpr"."lead_sources" ("lead_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "lead_sources_claim_uq" ON "gpr"."lead_sources" ("claim_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lead_sources_user_idx" ON "gpr"."lead_sources" ("user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lead_sources_first_lead_idx" ON "gpr"."lead_sources" ("first_lead_id");
