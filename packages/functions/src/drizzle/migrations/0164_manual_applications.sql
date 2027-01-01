-- Applications prepared by hand (task 181): Turkish citizens who live in
-- Türkiye apply on another form than the V0901. A manager records that the
-- form was prepared, or that the V0901 is right. Only adds an empty table.
CREATE TABLE IF NOT EXISTS "claims"."manual_applications" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "outcome" varchar(20) NOT NULL,
  "form_name" varchar(40),
  "reason" text NOT NULL,
  "document_id" uuid REFERENCES "shared"."documents"("id") ON DELETE SET NULL,
  "route" varchar(20) NOT NULL,
  "content" jsonb NOT NULL,
  "recorded_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "recorded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "manual_applications_claim_idx" ON "claims"."manual_applications" ("claim_id", "recorded_at");
