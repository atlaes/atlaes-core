-- One queue for DRV letters of every route (handover v1.2 ch. 05). The
-- table of the firm's bulk upload becomes that queue: letters of clients
-- and staff have no firm, and each letter keeps how it came in, its receipt
-- date, the case it was handed in for and the record it was made from.
-- Rows that exist keep their meaning (channel 'firm_bulk'); no date, owner
-- or state changes. Also: when a document a client returned was checked,
-- and one log entry for when the queue started (the transfer reads it).
-- Idempotent.
ALTER TABLE "claims"."law_firm_letters" ALTER COLUMN "law_firm_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "claims"."law_firm_letters" ADD COLUMN IF NOT EXISTS "channel" varchar(20) DEFAULT 'firm_bulk' NOT NULL;
--> statement-breakpoint
ALTER TABLE "claims"."law_firm_letters" ADD COLUMN IF NOT EXISTS "received_date" date;
--> statement-breakpoint
ALTER TABLE "claims"."law_firm_letters" ADD COLUMN IF NOT EXISTS "known_claim_id" uuid;
--> statement-breakpoint
ALTER TABLE "claims"."law_firm_letters" ADD COLUMN IF NOT EXISTS "source_type" varchar(30);
--> statement-breakpoint
ALTER TABLE "claims"."law_firm_letters" ADD COLUMN IF NOT EXISTS "source_id" uuid;
--> statement-breakpoint
ALTER TABLE "claims"."law_firm_letters" ADD COLUMN IF NOT EXISTS "email_from" varchar(255);
--> statement-breakpoint
ALTER TABLE "claims"."law_firm_letters" ADD COLUMN IF NOT EXISTS "intake_note" text;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."law_firm_letters" ADD CONSTRAINT "law_firm_letters_known_claim_id_claims_id_fk" FOREIGN KEY ("known_claim_id") REFERENCES "claims"."claims"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "law_firm_letters_source_uq" ON "claims"."law_firm_letters" ("source_type","source_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "law_firm_letters_known_claim_idx" ON "claims"."law_firm_letters" ("known_claim_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "law_firm_letters_sha_idx" ON "claims"."law_firm_letters" ("file_sha256");
--> statement-breakpoint
ALTER TABLE "claims"."client_task_documents" ADD COLUMN IF NOT EXISTS "reviewed_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "claims"."client_task_documents" ADD COLUMN IF NOT EXISTS "reviewed_by" uuid;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."client_task_documents" ADD CONSTRAINT "client_task_documents_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
INSERT INTO "shared"."audit_logs" ("action", "resource")
SELECT 'drv_letter_queue_started', 'law_firm_letter'
WHERE NOT EXISTS (SELECT 1 FROM "shared"."audit_logs" WHERE "action" = 'drv_letter_queue_started');
