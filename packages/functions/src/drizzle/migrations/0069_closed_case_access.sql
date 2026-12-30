-- Closed cases (handover v1.2 ch. 02 and 08): a case manager sees no
-- restricted files and only masked bank data on them. A row here is a
-- manager giving the ordinary access back for one claim; it counts until
-- ended_at is set. No row = restricted once the claim is closed, so nothing
-- is backfilled. The claim itself is not changed or reopened.
-- Idempotent.
CREATE TABLE IF NOT EXISTS "claims"."closed_case_access" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"granted_by" uuid,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_by" uuid,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."closed_case_access" ADD CONSTRAINT "closed_case_access_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."closed_case_access" ADD CONSTRAINT "closed_case_access_granted_by_users_id_fk" FOREIGN KEY ("granted_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."closed_case_access" ADD CONSTRAINT "closed_case_access_ended_by_users_id_fk" FOREIGN KEY ("ended_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "closed_case_access_active_uq" ON "claims"."closed_case_access" ("claim_id") WHERE "ended_at" IS NULL;
