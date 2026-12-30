-- Internal reviews and internal decisions on a GPR claim (handover v1.2
-- ch. 02 "Internal advice"). The staff task of a request is a row in
-- shared.staff_tasks; here are the question, the passage and the answers.
-- Answers are only added, never changed. New tables only. Idempotent.
CREATE TABLE IF NOT EXISTS "shared"."internal_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid NOT NULL,
	"letter_id" uuid,
	"state" varchar(10) NOT NULL,
	"question" text,
	"passage" text,
	"requested_by" uuid,
	"reviewer_id" uuid,
	"advice_from" varchar(200),
	"advice_on" date,
	"advice_channel" varchar(20),
	"request_key" varchar(100),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "shared"."internal_review_answers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"review_id" uuid NOT NULL,
	"answer" text NOT NULL,
	"answered_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."internal_reviews" ADD CONSTRAINT "internal_reviews_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."internal_reviews" ADD CONSTRAINT "internal_reviews_letter_id_law_firm_letters_id_fk" FOREIGN KEY ("letter_id") REFERENCES "claims"."law_firm_letters"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."internal_reviews" ADD CONSTRAINT "internal_reviews_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."internal_reviews" ADD CONSTRAINT "internal_reviews_reviewer_id_users_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."internal_reviews" ADD CONSTRAINT "internal_reviews_state_check" CHECK ("state" IN ('open', 'answered', 'recorded'));
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."internal_review_answers" ADD CONSTRAINT "internal_review_answers_review_id_internal_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "shared"."internal_reviews"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."internal_review_answers" ADD CONSTRAINT "internal_review_answers_answered_by_users_id_fk" FOREIGN KEY ("answered_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "internal_reviews_request_key_uq" ON "shared"."internal_reviews" ("request_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "internal_reviews_claim_idx" ON "shared"."internal_reviews" ("claim_id","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "internal_reviews_letter_idx" ON "shared"."internal_reviews" ("letter_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "internal_review_answers_review_idx" ON "shared"."internal_review_answers" ("review_id","created_at");
