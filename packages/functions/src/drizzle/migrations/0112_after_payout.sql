-- Launch handover ch. 08 and 09: the review invitation (one per claim, off
-- until a manager sets a start date), clients who want none, and the
-- confirmation document of a completed payout (off until a manager switches
-- it on). Nothing is created or sent for existing cases.
CREATE TABLE IF NOT EXISTS "claims"."review_invitations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "release_id" uuid REFERENCES "claims"."payout_releases"("id") ON DELETE SET NULL,
  "destination" varchar(20) NOT NULL,
  "url" varchar(500) NOT NULL,
  "bcc" varchar(255),
  "opening" varchar(12) NOT NULL,
  "status" varchar(10) NOT NULL,
  "attempts" integer DEFAULT 1 NOT NULL,
  "sent_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "review_invitations_claim_uq" ON "claims"."review_invitations" ("claim_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."review_opt_outs" (
  "user_id" uuid PRIMARY KEY NOT NULL REFERENCES "shared"."users"("id") ON DELETE CASCADE,
  "note" text NOT NULL,
  "created_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."refund_confirmations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "release_id" uuid NOT NULL REFERENCES "claims"."payout_releases"("id") ON DELETE CASCADE,
  "version" integer NOT NULL,
  "template_version" varchar(40) NOT NULL,
  "facts" jsonb,
  "status" varchar(10) NOT NULL,
  "error" text,
  "document_id" uuid REFERENCES "shared"."documents"("id"),
  "file_name" varchar(120) NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "ready_at" timestamp with time zone,
  "withdrawn_at" timestamp with time zone,
  "withdrawn_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "withdrawn_reason" varchar(300)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "refund_confirmations_version_uq" ON "claims"."refund_confirmations" ("release_id", "version");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "refund_confirmations_live_uq" ON "claims"."refund_confirmations" ("release_id") WHERE "status" <> 'withdrawn';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "refund_confirmations_claim_idx" ON "claims"."refund_confirmations" ("claim_id");
