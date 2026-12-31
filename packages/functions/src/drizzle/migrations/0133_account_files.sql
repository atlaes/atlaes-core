-- Launch handover ch. 02 "Manage customer documents": a file staff put into
-- the client's account. The file itself is a claim document (role
-- 'account_file'); a withdrawn or replaced one is an earlier version
-- (0076), with who, when and why. This table adds what neither records: the
-- name the client sees, who published it, and the request it came with, so
-- that a repeated request publishes nothing twice. No existing row changes.
CREATE TABLE IF NOT EXISTS "claims"."account_files" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "document_id" uuid NOT NULL REFERENCES "shared"."documents"("id") ON DELETE CASCADE,
  "title" varchar(120) NOT NULL,
  "sha256" char(64) NOT NULL,
  "request_key" uuid NOT NULL,
  "published_to" varchar(255) NOT NULL,
  "published_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "published_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "account_files_document_uq" ON "claims"."account_files" ("document_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "account_files_request_uq" ON "claims"."account_files" ("claim_id", "request_key");
