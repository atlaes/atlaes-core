-- Several employers per claim and the staff side of the employer directory
-- (handover v1.2 ch. 10 "Optional employer entry and directory").
-- Additive and idempotent. Existing claims keep employer_name and get no
-- list: the app shows employer_name where the list is empty.
ALTER TABLE "claims"."claims" ADD COLUMN IF NOT EXISTS "employer_names" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "shared"."employers" ADD COLUMN IF NOT EXISTS "kind" varchar(30);--> statement-breakpoint
ALTER TABLE "shared"."employers" ADD COLUMN IF NOT EXISTS "seed_id" varchar(100);--> statement-breakpoint
ALTER TABLE "shared"."employers" ADD COLUMN IF NOT EXISTS "staff_edited_at" timestamp with time zone;--> statement-breakpoint
-- The name a row was imported under. 0062 left out the seed ids of the
-- client's file, so a repeat import finds a renamed row by this. Filled
-- once, with the column: every row until now is from the import.
DO $$ BEGIN
 IF NOT EXISTS (
  SELECT 1 FROM information_schema.columns
  WHERE table_schema = 'shared' AND table_name = 'employers' AND column_name = 'seed_name'
 ) THEN
  ALTER TABLE "shared"."employers" ADD COLUMN "seed_name" varchar(255);
  UPDATE "shared"."employers" SET "seed_name" = "name";
 END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "employers_seed_id_uq" ON "shared"."employers" ("seed_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "shared"."employer_scheme_evidence" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employer_id" uuid NOT NULL,
	"scheme" varchar(30) NOT NULL,
	"scheme_name" varchar(255),
	"status" varchar(10) NOT NULL,
	"source" varchar(500) NOT NULL,
	"verified_on" date NOT NULL,
	"note" text,
	"recorded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"withdrawn_by" uuid,
	"withdrawn_reason" text
);--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."employer_scheme_evidence" ADD CONSTRAINT "employer_scheme_evidence_employer_id_employers_id_fk" FOREIGN KEY ("employer_id") REFERENCES "shared"."employers"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."employer_scheme_evidence" ADD CONSTRAINT "employer_scheme_evidence_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."employer_scheme_evidence" ADD CONSTRAINT "employer_scheme_evidence_withdrawn_by_users_id_fk" FOREIGN KEY ("withdrawn_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."employer_scheme_evidence" ADD CONSTRAINT "employer_scheme_evidence_status_check" CHECK ("status" IN ('observed', 'confirmed'));
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "employer_scheme_evidence_employer_idx" ON "shared"."employer_scheme_evidence" ("employer_id","created_at");
