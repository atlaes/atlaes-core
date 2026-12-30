-- What staff confirmed or corrected of the values read from a DRV letter
-- (kind, deadline, office, requests, dates). One row per decision; the last
-- one of a field counts, the others are its history. New table only.
-- Idempotent.
CREATE TABLE IF NOT EXISTS "claims"."letter_facts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"letter_id" uuid NOT NULL,
	"field" varchar(20) NOT NULL,
	"suggested" jsonb,
	"value" jsonb,
	"corrected" boolean NOT NULL,
	"note" text,
	"decided_by" uuid,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."letter_facts" ADD CONSTRAINT "letter_facts_letter_id_law_firm_letters_id_fk" FOREIGN KEY ("letter_id") REFERENCES "claims"."law_firm_letters"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."letter_facts" ADD CONSTRAINT "letter_facts_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "letter_facts_letter_idx" ON "claims"."letter_facts" ("letter_id","field","decided_at");
