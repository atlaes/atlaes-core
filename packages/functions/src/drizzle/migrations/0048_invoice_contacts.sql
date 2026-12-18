-- Lexware contact per client (18 Dec 2026). The Lexware key may create
-- contacts but not search them, so the id from POST /v1/contacts is kept
-- here and reused for the client's later invoices and credit notes.
--  * customer_key: the lower-cased name on the invoice; with user_id and
--    provider it identifies the client (a surviving-spouse claim under the
--    same account in another name gets its own contact).
CREATE TABLE IF NOT EXISTS "claims"."invoice_contacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL REFERENCES "shared"."users"("id"),
	"provider" varchar(20) NOT NULL,
	"customer_key" varchar(255) NOT NULL,
	"provider_contact_id" varchar(100) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now()
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "invoice_contacts_client_idx" ON "claims"."invoice_contacts" ("user_id","provider","customer_key");
