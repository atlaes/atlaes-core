-- "Handled outside platform" (handover v1.2 ch. 05): who took over a letter
-- or a payment that belongs to a case outside the platform, by when, and
-- the acknowledgement. The letter or statement line itself stays where it
-- is, with the status 'outside'. A reversed row is history. New table only.
-- Idempotent.
CREATE TABLE IF NOT EXISTS "claims"."outside_handoffs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"letter_id" uuid,
	"statement_line_id" uuid,
	"external_reference" varchar(200) NOT NULL,
	"responsible_person" varchar(200) NOT NULL,
	"deadline" date,
	"no_deadline_reason" text,
	"handoff_note" text NOT NULL,
	"previous" jsonb,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"acknowledged_at" timestamp with time zone,
	"acknowledged_by" uuid,
	"acknowledged_note" text,
	"reversed_at" timestamp with time zone,
	"reversed_by" uuid,
	"reversed_reason" text
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."outside_handoffs" ADD CONSTRAINT "outside_handoffs_letter_id_law_firm_letters_id_fk" FOREIGN KEY ("letter_id") REFERENCES "claims"."law_firm_letters"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."outside_handoffs" ADD CONSTRAINT "outside_handoffs_statement_line_id_statement_lines_id_fk" FOREIGN KEY ("statement_line_id") REFERENCES "claims"."statement_lines"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."outside_handoffs" ADD CONSTRAINT "outside_handoffs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."outside_handoffs" ADD CONSTRAINT "outside_handoffs_acknowledged_by_users_id_fk" FOREIGN KEY ("acknowledged_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."outside_handoffs" ADD CONSTRAINT "outside_handoffs_reversed_by_users_id_fk" FOREIGN KEY ("reversed_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."outside_handoffs" ADD CONSTRAINT "outside_handoffs_one_item_check" CHECK (("letter_id" IS NULL) <> ("statement_line_id" IS NULL));
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."outside_handoffs" ADD CONSTRAINT "outside_handoffs_deadline_check" CHECK ("deadline" IS NOT NULL OR "no_deadline_reason" IS NOT NULL);
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "outside_handoffs_letter_uq" ON "claims"."outside_handoffs" ("letter_id") WHERE "reversed_at" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "outside_handoffs_line_uq" ON "claims"."outside_handoffs" ("statement_line_id") WHERE "reversed_at" IS NULL;
