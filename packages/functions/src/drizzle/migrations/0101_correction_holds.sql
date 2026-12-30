-- Hold of a case after its release to the law firm while ATLAES corrects the
-- client's data, or stopped it for another reason after the firm had the
-- pack (launch handover v1.2 ch. 03): who held it and why, which
-- pack the firm had, what the firm answered, and how the hold ended. The
-- hold on filing itself (claims.submission_hold) is something else and is
-- not touched. Existing claims get no row. One new table. Idempotent.
CREATE TABLE IF NOT EXISTS "claims"."correction_holds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid NOT NULL,
	"cause" varchar(20) DEFAULT 'correction' NOT NULL,
	"reason" text NOT NULL,
	"filing_state" varchar(20) NOT NULL,
	"downloaded_version" integer,
	"opened_by" uuid,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"firm_answer" varchar(20),
	"copies_set_aside" boolean DEFAULT false NOT NULL,
	"posted_version" integer,
	"firm_answer_note" text,
	"firm_answered_by" uuid,
	"firm_answered_at" timestamp with time zone,
	"end_kind" varchar(20),
	"end_note" text,
	"ended_by" uuid,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."correction_holds" ADD CONSTRAINT "correction_holds_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."correction_holds" ADD CONSTRAINT "correction_holds_opened_by_users_id_fk" FOREIGN KEY ("opened_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."correction_holds" ADD CONSTRAINT "correction_holds_firm_answered_by_users_id_fk" FOREIGN KEY ("firm_answered_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."correction_holds" ADD CONSTRAINT "correction_holds_ended_by_users_id_fk" FOREIGN KEY ("ended_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."correction_holds" ADD CONSTRAINT "correction_holds_values_check" CHECK ("cause" IN ('correction', 'stopped') AND "filing_state" IN ('released', 'downloaded', 'posted') AND ("firm_answer" IS NULL OR "firm_answer" IN ('not_posted', 'posted')) AND ("end_kind" IS NULL OR "end_kind" IN ('resumed', 'settled', 'route_changed')) AND (("ended_at" IS NULL) = ("end_kind" IS NULL)));
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
-- One open hold per claim.
CREATE UNIQUE INDEX IF NOT EXISTS "correction_holds_open_uq" ON "claims"."correction_holds" ("claim_id") WHERE "ended_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "correction_holds_claim_idx" ON "claims"."correction_holds" ("claim_id","opened_at");
