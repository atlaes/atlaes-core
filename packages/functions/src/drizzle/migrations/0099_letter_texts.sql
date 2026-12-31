-- Reading DRV letters (handover v1.2 ch. 05): the text of a letter page by
-- page, its English working translation, and who checked the German original
-- instead. New table only. Letters from before have no row: nothing about
-- them changes and no task is opened for them. Idempotent.
CREATE TABLE IF NOT EXISTS "claims"."letter_texts" (
	"letter_id" uuid PRIMARY KEY NOT NULL,
	"pages" jsonb,
	"reading" jsonb,
	"read_attempts" integer DEFAULT 0 NOT NULL,
	"read_after" timestamp with time zone,
	"check_required" boolean DEFAULT false NOT NULL,
	"translation_status" varchar(20) DEFAULT 'waiting' NOT NULL,
	"translation_attempts" integer DEFAULT 0 NOT NULL,
	"translation" jsonb,
	"translation_error" text,
	"translation_started_at" timestamp with time zone,
	"translated_at" timestamp with time zone,
	"original_outcome" varchar(20),
	"original_note" text,
	"original_checked_by" uuid,
	"original_checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."letter_texts" ADD CONSTRAINT "letter_texts_letter_id_law_firm_letters_id_fk" FOREIGN KEY ("letter_id") REFERENCES "claims"."law_firm_letters"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."letter_texts" ADD CONSTRAINT "letter_texts_original_checked_by_users_id_fk" FOREIGN KEY ("original_checked_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "letter_texts_status_idx" ON "claims"."letter_texts" ("translation_status","updated_at");
--> statement-breakpoint
-- The job is new: it is only "missing" for planned times after this.
INSERT INTO "shared"."scheduled_runs" ("id", "job", "started_at", "finished_at", "status")
SELECT gen_random_uuid(), '_recording_began:letter_reading', now(), now(), 'ok'
WHERE NOT EXISTS (SELECT 1 FROM "shared"."scheduled_runs" WHERE "job" = '_recording_began:letter_reading');
