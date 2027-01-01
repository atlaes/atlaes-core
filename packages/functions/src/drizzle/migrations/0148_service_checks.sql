-- Launch handover ch. 10, "Other refunds from Germany" (task 129): one check
-- of another German pension per request, started by the client or by staff,
-- with its files, findings and history. The refund claim it came from is not
-- changed by it. New tables only; no existing row changes.
CREATE TABLE IF NOT EXISTS "claims"."service_checks" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "shared"."users"("id") ON DELETE CASCADE,
  "claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "employer" varchar(255),
  "employer_key" varchar(255) DEFAULT '' NOT NULL,
  "employer_id" uuid REFERENCES "shared"."employers"("id") ON DELETE SET NULL,
  "scheme" varchar(20) DEFAULT 'unknown' NOT NULL,
  "requested_via" varchar(20) NOT NULL,
  -- From when on the client may see it; null: only staff.
  "shown_at" timestamp with time zone,
  "review_since" timestamp with time zone,
  "next_action" text,
  "next_action_on" date,
  "decision_followed_up_at" timestamp with time zone,
  "next_step_wanted_at" timestamp with time zone,
  "linked_claim_id" uuid REFERENCES "claims"."claims"("id") ON DELETE SET NULL,
  "closed_at" timestamp with time zone,
  "closed_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "close_reason" text,
  "created_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "service_checks_open_uq" ON "claims"."service_checks" ("user_id", "employer_key", "scheme") WHERE "closed_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "service_checks_claim_idx" ON "claims"."service_checks" ("claim_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."service_check_findings" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "check_id" uuid NOT NULL REFERENCES "claims"."service_checks"("id") ON DELETE CASCADE,
  "outcome" varchar(20) NOT NULL,
  "needs_decision" boolean DEFAULT false NOT NULL,
  "heading" varchar(200) NOT NULL,
  "body" text NOT NULL,
  "internal_note" text,
  "text_version" varchar(60) NOT NULL,
  "published_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "published_at" timestamp with time zone DEFAULT now() NOT NULL,
  -- "Show to the client", while the setting was on; null: only staff.
  "shown_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "service_check_findings_check_idx" ON "claims"."service_check_findings" ("check_id", "published_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."service_check_documents" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "check_id" uuid NOT NULL REFERENCES "claims"."service_checks"("id") ON DELETE CASCADE,
  "document_id" uuid NOT NULL REFERENCES "shared"."documents"("id") ON DELETE CASCADE,
  "sha256" char(64) NOT NULL,
  "added_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "service_check_documents_file_uq" ON "claims"."service_check_documents" ("check_id", "sha256");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "service_check_documents_document_idx" ON "claims"."service_check_documents" ("document_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."service_check_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "check_id" uuid NOT NULL REFERENCES "claims"."service_checks"("id") ON DELETE CASCADE,
  "action" varchar(40) NOT NULL,
  "note" text,
  "by_client" boolean DEFAULT false NOT NULL,
  "actor_id" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "service_check_events_check_idx" ON "claims"."service_check_events" ("check_id", "created_at");
--> statement-breakpoint
-- "Maybe later" on the card: no contact permission and no refusal.
CREATE TABLE IF NOT EXISTS "claims"."service_card_choices" (
  "user_id" uuid PRIMARY KEY NOT NULL REFERENCES "shared"."users"("id") ON DELETE CASCADE,
  "later_at" timestamp with time zone DEFAULT now() NOT NULL
);
