-- One introduction per refund, with every change of it, and the first day
-- each step of a refund was reached (launch task 139). Three new tables. No
-- claim, account or introduction that exists changes. Safe to run twice.
CREATE TABLE IF NOT EXISTS "claims"."refund_introductions" (
	"claim_id" uuid PRIMARY KEY NOT NULL,
	"partner" varchar(40),
	"placement" varchar(100),
	"introduced_at" timestamp with time zone,
	"origin" varchar(20) NOT NULL,
	"matched_by" varchar(30),
	"reference" varchar(500),
	"signals" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."refund_introduction_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid NOT NULL,
	"previous" jsonb NOT NULL,
	"next" jsonb NOT NULL,
	"reason" text NOT NULL,
	"evidence" text,
	"actor_id" uuid,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."refund_milestones" (
	"claim_id" uuid NOT NULL,
	"milestone" varchar(20) NOT NULL,
	"reached_on" date NOT NULL,
	"reference" varchar(200),
	"gross_eur" numeric(12, 2),
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "refund_milestones_claim_id_milestone_pk" PRIMARY KEY("claim_id","milestone")
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."refund_introductions" ADD CONSTRAINT "refund_introductions_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."refund_introduction_changes" ADD CONSTRAINT "refund_introduction_changes_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."refund_milestones" ADD CONSTRAINT "refund_milestones_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."refund_introduction_changes" ADD CONSTRAINT "refund_introduction_changes_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "refund_introduction_changes_claim_idx" ON "claims"."refund_introduction_changes" ("claim_id");
