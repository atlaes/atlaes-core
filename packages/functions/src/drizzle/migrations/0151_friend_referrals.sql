-- Friend referrals (launch handover v1.2 ch. 10, task 131): the personal
-- code of a client, who introduced whom and when, and the reward a manager
-- decides on. Three new, empty tables: nothing changes for a client, claim
-- or partner that exists. Bank details stay in the signed payment
-- instruction; "bank_release_id" only names it. Idempotent.
CREATE TABLE IF NOT EXISTS "shared"."friend_codes" (
  "user_id" uuid PRIMARY KEY NOT NULL REFERENCES "shared"."users"("id") ON DELETE CASCADE,
  "code" varchar(12) NOT NULL UNIQUE,
  "bank_release_id" uuid REFERENCES "claims"."payout_releases"("id") ON DELETE SET NULL,
  "bank_version" integer,
  "bank_other" boolean DEFAULT false NOT NULL,
  "bank_chosen_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "shared"."friend_referrals" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "referrer_id" uuid NOT NULL REFERENCES "shared"."users"("id") ON DELETE CASCADE,
  "friend_email" varchar(255) NOT NULL,
  "friend_user_id" uuid REFERENCES "shared"."users"("id") ON DELETE CASCADE,
  "entry" varchar(12) NOT NULL,
  "introduced_at" timestamp with time zone NOT NULL,
  "day_only" boolean DEFAULT false NOT NULL,
  -- Null: only their address was given in a form; it claims nothing yet.
  "confirmed_at" timestamp with time zone,
  "note" text,
  "created_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "conflict_note" text,
  "conflict_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "conflict_at" timestamp with time zone,
  "voided_at" timestamp with time zone,
  "voided_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "void_reason" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  -- Nobody refers themself.
  CONSTRAINT "friend_referrals_self_chk" CHECK ("friend_user_id" IS NULL OR "friend_user_id" <> "referrer_id" OR "voided_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "friend_referrals_pair_uq" ON "shared"."friend_referrals" ("referrer_id", "friend_email");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "friend_referrals_email_idx" ON "shared"."friend_referrals" ("friend_email");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "friend_referrals_friend_idx" ON "shared"."friend_referrals" ("friend_user_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "shared"."friend_rewards" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "referral_id" uuid REFERENCES "shared"."friend_referrals"("id") ON DELETE SET NULL,
  "referrer_id" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "friend_user_id" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "claim_id" uuid REFERENCES "claims"."claims"("id") ON DELETE SET NULL,
  "amount_cents" integer NOT NULL,
  "min_refund_cents" integer NOT NULL,
  "refund_cents" integer NOT NULL,
  "status" varchar(10) NOT NULL,
  "hold_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "earned_at" timestamp with time zone DEFAULT now() NOT NULL,
  "decided_at" timestamp with time zone,
  "decided_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "decision_note" text,
  "settled_on" varchar(10),
  "settled_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "settled_note" text,
  -- A transfer made before the refund was cancelled, recorded afterwards.
  "ended_approval" jsonb,
  "recovery" varchar(10),
  "recovery_note" text,
  "recovery_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "recovery_at" timestamp with time zone,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- One reward per referred person and per claim, whoever introduced them.
CREATE UNIQUE INDEX IF NOT EXISTS "friend_rewards_friend_uq" ON "shared"."friend_rewards" ("friend_user_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "friend_rewards_claim_uq" ON "shared"."friend_rewards" ("claim_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "friend_rewards_referrer_idx" ON "shared"."friend_rewards" ("referrer_id");
