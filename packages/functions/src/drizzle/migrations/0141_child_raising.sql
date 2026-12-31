-- The V0800/V0805 questionnaire in the client's account (launch task 89).
-- New tables only; safe to run twice; nothing changes for existing claims.
CREATE TABLE IF NOT EXISTS "claims"."child_raising_questionnaires" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "request_id" uuid NOT NULL REFERENCES "claims"."client_requests"("id") ON DELETE CASCADE,
  "letter_id" uuid REFERENCES "claims"."law_firm_letters"("id") ON DELETE SET NULL,
  "answers" jsonb NOT NULL,
  "revision" integer DEFAULT 1 NOT NULL,
  "wording" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "returned" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "child_raising_questionnaires_claim_uq" ON "claims"."child_raising_questionnaires" ("claim_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "child_raising_questionnaires_request_uq" ON "claims"."child_raising_questionnaires" ("request_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."child_raising_versions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "questionnaire_id" uuid NOT NULL REFERENCES "claims"."child_raising_questionnaires"("id") ON DELETE CASCADE,
  "version" integer NOT NULL,
  "answers" jsonb NOT NULL,
  "by_client" boolean NOT NULL,
  "actor_id" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "channel" varchar(10) NOT NULL,
  "note" text,
  "changes" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "child_raising_versions_uq" ON "claims"."child_raising_versions" ("questionnaire_id", "version");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."child_raising_evidence" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "questionnaire_id" uuid NOT NULL REFERENCES "claims"."child_raising_questionnaires"("id") ON DELETE CASCADE,
  "child_key" varchar(20) NOT NULL,
  "kind" varchar(30) NOT NULL,
  "document_id" uuid NOT NULL REFERENCES "shared"."documents"("id") ON DELETE CASCADE,
  "by_client" boolean NOT NULL,
  "added_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "removed_at" timestamp with time zone,
  "removed_reason" text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "child_raising_evidence_idx" ON "claims"."child_raising_evidence" ("questionnaire_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."child_raising_forms" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "questionnaire_id" uuid NOT NULL REFERENCES "claims"."child_raising_questionnaires"("id") ON DELETE CASCADE,
  "form_key" varchar(30) NOT NULL,
  "kind" varchar(10) NOT NULL,
  "version" integer NOT NULL,
  "edition" varchar(20),
  "state" varchar(12) NOT NULL,
  "content" jsonb NOT NULL,
  "content_hash" varchar(64) NOT NULL,
  "not_placed" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "shown_s3_key" varchar(500),
  "document_id" uuid REFERENCES "shared"."documents"("id") ON DELETE SET NULL,
  "confirmation_text" text,
  "signature_id" uuid REFERENCES "shared"."signatures"("id") ON DELETE SET NULL,
  "signer_id" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "authorised_at" timestamp with time zone,
  "parent_request_id" uuid REFERENCES "claims"."client_requests"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "superseded_at" timestamp with time zone,
  "superseded_reason" text,
  CONSTRAINT "child_raising_forms_state_check" CHECK ("state" IN ('waiting', 'authorised', 'superseded'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "child_raising_forms_version_uq" ON "claims"."child_raising_forms" ("questionnaire_id", "form_key", "version");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "child_raising_forms_current_uq" ON "claims"."child_raising_forms" ("questionnaire_id", "form_key") WHERE "state" <> 'superseded';
