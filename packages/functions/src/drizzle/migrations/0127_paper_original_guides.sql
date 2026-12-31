-- The approved visual guide for the two paper originals: an uploaded file,
-- every version kept, one in force. Empty until a manager uploads one.
CREATE TABLE IF NOT EXISTS "claims"."paper_original_guides" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "s3_key" varchar(300) NOT NULL,
  "file_name" varchar(120) NOT NULL,
  "approval" varchar(300) NOT NULL,
  "uploaded_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "withdrawn_at" timestamp with time zone,
  "withdrawn_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "paper_original_guides_live_uq" ON "claims"."paper_original_guides" ((true)) WHERE "withdrawn_at" IS NULL;
