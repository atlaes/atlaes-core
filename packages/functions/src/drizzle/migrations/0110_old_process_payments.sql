-- Refunds that were paid, or are being paid, by the process before the
-- platform. Entered or imported by staff; a payout of the same person waits
-- until a manager decided. Starts empty, so nothing is blocked. Idempotent.
CREATE TABLE IF NOT EXISTS "claims"."old_process_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"first_name" varchar(255) NOT NULL,
	"last_name" varchar(255) NOT NULL,
	"vsnr" varchar(20),
	"law_firm_ref" varchar(100),
	"amount" numeric(12, 2),
	"received_on" date,
	"reference" text,
	"note" text,
	"dedupe_hash" varchar(64) NOT NULL,
	"source" varchar(10) DEFAULT 'manual' NOT NULL,
	"created_by" uuid REFERENCES "shared"."users"("id") ON DELETE set null,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	"removed_by" uuid REFERENCES "shared"."users"("id") ON DELETE set null,
	"removed_reason" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "old_process_payments_dedupe_uq" ON "claims"."old_process_payments" ("dedupe_hash") WHERE "removed_at" IS NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."old_process_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigserial NOT NULL,
	"entry_id" uuid NOT NULL REFERENCES "claims"."old_process_payments"("id") ON DELETE cascade,
	"claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE cascade,
	"decision" varchar(10) NOT NULL,
	"release_id" uuid REFERENCES "claims"."payout_releases"("id") ON DELETE set null,
	"statement_line_id" uuid REFERENCES "claims"."statement_lines"("id") ON DELETE set null,
	"reason" text NOT NULL,
	"decided_by" uuid REFERENCES "shared"."users"("id") ON DELETE set null,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "old_process_decisions_entry_idx" ON "claims"."old_process_decisions" ("entry_id","claim_id");
