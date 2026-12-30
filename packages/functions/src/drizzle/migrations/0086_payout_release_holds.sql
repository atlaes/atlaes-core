-- Bank change after signing (launch handover v1.2 ch. 08): a hold on one
-- release, and the signed payment instructions that were replaced. New
-- tables and columns only; no existing release is held or changed.
-- Idempotent.
CREATE TABLE IF NOT EXISTS "claims"."payout_release_holds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE cascade,
	"release_id" uuid NOT NULL REFERENCES "claims"."payout_releases"("id") ON DELETE cascade,
	"kind" varchar(20) NOT NULL,
	"reason" text NOT NULL,
	"firm_reason" varchar(200),
	"execution" varchar(20) DEFAULT 'not_started' NOT NULL,
	"placed_by" uuid REFERENCES "shared"."users"("id") ON DELETE set null,
	"placed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reconciled_by" uuid REFERENCES "shared"."users"("id") ON DELETE set null,
	"reconciled_at" timestamp with time zone,
	"reconcile_note" text,
	"reopened_by" uuid REFERENCES "shared"."users"("id") ON DELETE set null,
	"reopened_at" timestamp with time zone,
	"reopen_note" text,
	"removed_lines" jsonb,
	"lifted_by" uuid REFERENCES "shared"."users"("id") ON DELETE set null,
	"lifted_at" timestamp with time zone,
	"lift_note" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payout_release_holds_open_uq" ON "claims"."payout_release_holds" ("release_id","kind") WHERE "lifted_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payout_release_holds_claim_idx" ON "claims"."payout_release_holds" ("claim_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."payout_instructions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE cascade,
	"release_id" uuid NOT NULL REFERENCES "claims"."payout_releases"("id") ON DELETE cascade,
	"version" integer NOT NULL,
	"hold_id" uuid REFERENCES "claims"."payout_release_holds"("id") ON DELETE set null,
	"ze_document_number" varchar(40),
	"ze_document_id" uuid REFERENCES "shared"."documents"("id") ON DELETE set null,
	"ze_s3_key" varchar(500),
	"ze_sha256" varchar(64),
	"route" varchar(1),
	"account" jsonb,
	"route_choice" jsonb,
	"signed_at" timestamp with time zone,
	"signer_ip" varchar(64),
	"audit_record" jsonb,
	"superseded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"superseded_by" uuid REFERENCES "shared"."users"("id") ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payout_instructions_version_uq" ON "claims"."payout_instructions" ("release_id","version");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payout_instructions_claim_idx" ON "claims"."payout_instructions" ("claim_id");
--> statement-breakpoint
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "held_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "instruction_version" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "reopened_at" timestamp with time zone;
--> statement-breakpoint
-- The law firm marked a stopped or replaced transfer as paid: refused, but
-- kept until a manager answers it. No open answer, no second payment.
CREATE TABLE IF NOT EXISTS "claims"."payout_transfer_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE cascade,
	"release_id" uuid NOT NULL REFERENCES "claims"."payout_releases"("id") ON DELETE cascade,
	"line_id" uuid NOT NULL,
	"replaced" boolean DEFAULT false NOT NULL,
	"kind" varchar(10) NOT NULL,
	"part" integer NOT NULL,
	"parts" integer NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"paid_on" date NOT NULL,
	"reported_by" uuid REFERENCES "shared"."users"("id") ON DELETE set null,
	"reported_at" timestamp with time zone DEFAULT now() NOT NULL,
	"outcome" varchar(10),
	"note" text,
	"resolved_by" uuid REFERENCES "shared"."users"("id") ON DELETE set null,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payout_transfer_reports_open_uq" ON "claims"."payout_transfer_reports" ("line_id") WHERE "resolved_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payout_transfer_reports_release_idx" ON "claims"."payout_transfer_reports" ("release_id");
--> statement-breakpoint
-- When the SummitFX list with the account of this instruction was last
-- downloaded.
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "provider_listed_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "claims"."payout_instructions" ADD COLUMN IF NOT EXISTS "provider_listed_at" timestamp with time zone;
