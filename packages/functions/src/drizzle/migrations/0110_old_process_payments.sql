-- Refunds that were paid, or are being paid, by the process before the
-- platform. Entered or imported by staff; a payout of the same person waits
-- until a manager decided. Starts empty, so nothing is blocked. Idempotent.
CREATE TABLE IF NOT EXISTS "claims"."old_process_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"law_firm_id" uuid NOT NULL REFERENCES "shared"."law_firms"("id") ON DELETE cascade,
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
	"decision" varchar(10),
	"decision_reason" text,
	"decided_by" uuid REFERENCES "shared"."users"("id") ON DELETE set null,
	"decided_at" timestamp with time zone,
	"removed_at" timestamp with time zone,
	"removed_by" uuid REFERENCES "shared"."users"("id") ON DELETE set null,
	"removed_reason" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "old_process_payments_dedupe_uq" ON "claims"."old_process_payments" ("law_firm_id","dedupe_hash") WHERE "removed_at" IS NULL;
