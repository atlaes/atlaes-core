-- Objections against a rejection by the pension office (launch handover
-- v1.2 ch. 06): the client's agreement, the updates while it is pending, the
-- one review after six months and the outcome. New table only: nothing starts
-- for objections recorded before. Idempotent.
CREATE TABLE IF NOT EXISTS "claims"."drv_objections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rejection_id" uuid NOT NULL,
	"state" varchar(20) NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"agreed_on" date,
	"agreement_scope" text,
	"agreement_costs" text,
	"agreement_by" uuid,
	"agreement_at" timestamp with time zone,
	"filed_on" date,
	"started_at" timestamp with time zone,
	"review_opened_at" timestamp with time zone,
	"review_decision" varchar(20),
	"review_note" text,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"outcome" varchar(20),
	"outcome_on" date,
	"outcome_note" text,
	"outcome_by" uuid,
	"outcome_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."drv_objections" ADD CONSTRAINT "drv_objections_rejection_id_drv_rejections_id_fk" FOREIGN KEY ("rejection_id") REFERENCES "claims"."drv_rejections"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."drv_objections" ADD CONSTRAINT "drv_objections_agreement_by_users_id_fk" FOREIGN KEY ("agreement_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."drv_objections" ADD CONSTRAINT "drv_objections_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."drv_objections" ADD CONSTRAINT "drv_objections_outcome_by_users_id_fk" FOREIGN KEY ("outcome_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "drv_objections_rejection_uq" ON "claims"."drv_objections" ("rejection_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "drv_objections_state_idx" ON "claims"."drv_objections" ("state");
