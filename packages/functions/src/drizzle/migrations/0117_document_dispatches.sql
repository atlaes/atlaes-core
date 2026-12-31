-- Documents forwarded to the pension office (launch handover v1.2 ch. 05):
-- one record per dispatch with its date, channel, person, proof and exactly
-- what was sent. New tables only: no request, contact, draft or date that
-- exists changes. Idempotent.
CREATE TABLE IF NOT EXISTS "claims"."document_dispatches" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "dispatch_key" uuid NOT NULL,
  "forwarded_on" date NOT NULL,
  "channel" varchar(20) NOT NULL,
  "pension_office" varchar(255) NOT NULL,
  "office_reference" varchar(200),
  "letter_id" uuid REFERENCES "claims"."law_firm_letters"("id") ON DELETE SET NULL,
  "submitted_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "submitted_by_name" varchar(255) NOT NULL,
  "notes" text,
  "contact_log_id" uuid REFERENCES "claims"."client_contact_log"("id") ON DELETE SET NULL,
  "draft_task_id" uuid REFERENCES "claims"."client_update_tasks"("id") ON DELETE SET NULL,
  "undo" jsonb,
  "access_code_expires_on" date,
  "recorded_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "voided_at" timestamp with time zone,
  "voided_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "void_reason" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "document_dispatches_key_uq" ON "claims"."document_dispatches" ("dispatch_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "document_dispatches_claim_idx" ON "claims"."document_dispatches" ("claim_id", "forwarded_on");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "document_dispatches_contact_idx" ON "claims"."document_dispatches" ("contact_log_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."document_dispatch_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "dispatch_id" uuid NOT NULL REFERENCES "claims"."document_dispatches"("id") ON DELETE CASCADE,
  "position" integer NOT NULL,
  "source" varchar(20) NOT NULL,
  "source_id" uuid NOT NULL,
  "document_id" uuid REFERENCES "shared"."documents"("id") ON DELETE SET NULL,
  "request_id" uuid REFERENCES "claims"."client_requests"("id") ON DELETE SET NULL,
  "label" varchar(120) NOT NULL,
  "file_name" varchar(255),
  "answer_text" text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "document_dispatch_items_dispatch_idx" ON "claims"."document_dispatch_items" ("dispatch_id", "position");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."document_dispatch_files" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "dispatch_id" uuid REFERENCES "claims"."document_dispatches"("id") ON DELETE CASCADE,
  "purpose" varchar(10) NOT NULL,
  "document_id" uuid NOT NULL REFERENCES "shared"."documents"("id") ON DELETE CASCADE,
  "sha256" varchar(64) NOT NULL,
  "uploaded_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "document_dispatch_files_claim_idx" ON "claims"."document_dispatch_files" ("claim_id", "sha256");
