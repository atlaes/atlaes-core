-- Kontenklaerung (launch task 88). New tables only: no existing row changes.
CREATE TABLE IF NOT EXISTS "claims"."clarifications" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "letter_id" uuid REFERENCES "claims"."law_firm_letters"("id") ON DELETE SET NULL,
  "letter_action_id" uuid REFERENCES "claims"."letter_actions"("id") ON DELETE SET NULL,
  "request_id" uuid REFERENCES "claims"."client_requests"("id") ON DELETE SET NULL,
  "scope" varchar(20) NOT NULL DEFAULT 'gaps' CHECK ("scope" IN ('gaps', 'full_history')),
  "state" varchar(20) NOT NULL DEFAULT 'internal_review' CHECK ("state" IN ('internal_review', 'with_customer', 'response_received', 'ended')),
  "use_a0111" boolean NOT NULL DEFAULT false,
  "a0111_answers" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "questions_status" varchar(10) NOT NULL DEFAULT 'open',
  "questions_reason" text,
  "excerpt_document_id" uuid REFERENCES "shared"."documents"("id") ON DELETE SET NULL,
  "confirmed_flags" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "version" integer NOT NULL DEFAULT 1,
  "created_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "ended_at" timestamptz,
  "ended_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "end_reason" text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "clarifications_claim_idx" ON "claims"."clarifications" ("claim_id", "created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "clarifications_active_uq" ON "claims"."clarifications" ("claim_id") WHERE "state" <> 'ended';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "clarifications_request_idx" ON "claims"."clarifications" ("request_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "clarifications_action_idx" ON "claims"."clarifications" ("letter_action_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."clarification_periods" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "clarification_id" uuid NOT NULL REFERENCES "claims"."clarifications"("id") ON DELETE CASCADE,
  "position" integer NOT NULL,
  "from_date" date NOT NULL,
  "to_date" date NOT NULL,
  "label" varchar(200),
  "page" integer,
  "answer" varchar(10) CHECK ("answer" IN ('confirmed', 'corrected', 'unsure')),
  "corrected_from" varchar(10),
  "corrected_to" varchar(10),
  "comment" text,
  "status" varchar(10) NOT NULL DEFAULT 'open',
  "return_reason" text,
  "german_text" text,
  "version" integer NOT NULL DEFAULT 1
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "clarification_periods_of_idx" ON "claims"."clarification_periods" ("clarification_id", "position");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."clarification_intervals" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "clarification_id" uuid NOT NULL REFERENCES "claims"."clarifications"("id") ON DELETE CASCADE,
  "position" integer NOT NULL,
  "from_date" date NOT NULL,
  "to_date" date NOT NULL,
  "page" integer,
  "question" text,
  "evidence_request" text,
  "activities" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "explanation" text,
  "no_evidence" boolean NOT NULL DEFAULT false,
  "no_evidence_at" timestamptz,
  "no_evidence_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "status" varchar(10) NOT NULL DEFAULT 'open',
  "return_reason" text,
  "german_text" text,
  "version" integer NOT NULL DEFAULT 1
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "clarification_intervals_of_idx" ON "claims"."clarification_intervals" ("clarification_id", "position");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."clarification_evidence" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "interval_id" uuid NOT NULL REFERENCES "claims"."clarification_intervals"("id") ON DELETE CASCADE,
  "activity_id" uuid,
  "document_id" uuid NOT NULL REFERENCES "shared"."documents"("id") ON DELETE CASCADE,
  "selected" boolean NOT NULL DEFAULT false,
  "by_client" boolean NOT NULL DEFAULT true,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "removed_at" timestamptz
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "clarification_evidence_interval_idx" ON "claims"."clarification_evidence" ("interval_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "clarification_evidence_document_idx" ON "claims"."clarification_evidence" ("document_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."clarification_responses" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "clarification_id" uuid NOT NULL REFERENCES "claims"."clarifications"("id") ON DELETE CASCADE,
  "version" integer NOT NULL,
  "german_text" text NOT NULL,
  "items" jsonb NOT NULL,
  "form_id" uuid,
  "approved_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "approved_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "clarification_responses_version_uq" ON "claims"."clarification_responses" ("clarification_id", "version");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."clarification_forms" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "clarification_id" uuid NOT NULL REFERENCES "claims"."clarifications"("id") ON DELETE CASCADE,
  "version" integer NOT NULL,
  "edition" varchar(100) NOT NULL,
  "state" varchar(12) NOT NULL DEFAULT 'waiting' CHECK ("state" IN ('waiting', 'authorised', 'superseded')),
  "values" jsonb NOT NULL,
  "content_key" varchar(64) NOT NULL,
  "shown_document_id" uuid REFERENCES "shared"."documents"("id") ON DELETE SET NULL,
  "signed_document_id" uuid REFERENCES "shared"."documents"("id") ON DELETE SET NULL,
  "confirmation_text" text,
  "signer_id" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "authorised_at" timestamptz,
  "superseded_at" timestamptz,
  "superseded_reason" text,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "clarification_forms_version_uq" ON "claims"."clarification_forms" ("clarification_id", "version");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."clarification_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "clarification_id" uuid NOT NULL REFERENCES "claims"."clarifications"("id") ON DELETE CASCADE,
  "action" varchar(30) NOT NULL,
  "actor_id" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "by_client" boolean NOT NULL DEFAULT false,
  "text" text,
  "details" jsonb,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "clarification_events_of_idx" ON "claims"."clarification_events" ("clarification_id", "created_at");
