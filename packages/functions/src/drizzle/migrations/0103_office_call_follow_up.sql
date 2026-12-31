-- What a logged pension office call leads to (GPR launch, tasks 64 and 65):
-- which enquiry it belonged to and the how-manieth failed try in a row it
-- was, the task that suggests a letter, what the caller proposed for the
-- client, the task that tells the case manager, and the update that carried
-- the caller's sentence. Calls logged before keep nulls: they are never
-- counted, and their sentences never go into a draft. Idempotent.
ALTER TABLE "claims"."office_call_log" ADD COLUMN IF NOT EXISTS "enquiry_key" varchar(120);
--> statement-breakpoint
ALTER TABLE "claims"."office_call_log" ADD COLUMN IF NOT EXISTS "failed_in_row" integer;
--> statement-breakpoint
ALTER TABLE "claims"."office_call_log" ADD COLUMN IF NOT EXISTS "letter_task_id" uuid REFERENCES "shared"."staff_tasks"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "claims"."office_call_log" ADD COLUMN IF NOT EXISTS "client_update" varchar(10);
--> statement-breakpoint
ALTER TABLE "claims"."office_call_log" ADD COLUMN IF NOT EXISTS "update_task_id" uuid REFERENCES "shared"."staff_tasks"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "claims"."office_call_log" ADD COLUMN IF NOT EXISTS "told_in_task_id" uuid REFERENCES "claims"."client_update_tasks"("id") ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "office_call_log_enquiry_idx" ON "claims"."office_call_log" ("enquiry_key", "created_at");
--> statement-breakpoint
-- The account now shows a next-update date once an e-mail promised it. The
-- dates clients can see today stay visible: they are kept here, once. The
-- claims themselves are not touched, and a second run adds nothing.
DO $$ BEGIN
	IF to_regclass('claims.shown_update_dates') IS NULL THEN
		CREATE TABLE "claims"."shown_update_dates" (
			"claim_id" uuid PRIMARY KEY REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
			"next_update_date" date NOT NULL
		);
		INSERT INTO "claims"."shown_update_dates" ("claim_id", "next_update_date")
			SELECT "id", "next_client_update_due" FROM "claims"."claims"
			WHERE "next_client_update_due" IS NOT NULL;
	END IF;
END $$;
