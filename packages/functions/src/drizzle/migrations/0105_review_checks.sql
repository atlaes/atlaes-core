-- The ATLAES check, answer by answer (launch handover v1.2 ch. 03): one row
-- for every answer staff give to a point of the checklist, with the files it
-- was given for. Rows are only added; the latest row of a point counts, and
-- only while its files are the current ones. Existing claims get no row:
-- the ticks saved with an earlier approval stay on the claim and stay valid.
-- One new table. Idempotent.
CREATE TABLE IF NOT EXISTS "claims"."review_checks" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"claim_id" uuid NOT NULL,
	"item" varchar(40) NOT NULL,
	"answer" varchar(10) NOT NULL,
	"note" text,
	"certified_on" date,
	"document_version" text NOT NULL,
	"answered_by" uuid,
	"answered_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."review_checks" ADD CONSTRAINT "review_checks_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."review_checks" ADD CONSTRAINT "review_checks_answered_by_users_id_fk" FOREIGN KEY ("answered_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."review_checks" ADD CONSTRAINT "review_checks_answer_check" CHECK ("answer" IN ('ok', 'not_ok', 'cleared'));
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "review_checks_claim_item_idx" ON "claims"."review_checks" ("claim_id","item","id");
