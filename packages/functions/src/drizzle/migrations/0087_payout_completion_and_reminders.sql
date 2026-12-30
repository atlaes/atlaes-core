-- Payout completion and signing reminders (launch handover v1.2 ch. 08
-- and 09). No existing payout is completed here: that needs the start date
-- in Settings. Unsigned payouts the client was already invited to keep the
-- old reminders (days 7 and 14, follow-up on day 30). Idempotent.
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "completed_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "completion_reason" varchar(20);
--> statement-breakpoint
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "completion" jsonb;
--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM information_schema.columns
		WHERE table_schema = 'claims' AND table_name = 'payout_releases' AND column_name = 'old_reminders'
	) THEN
		ALTER TABLE "claims"."payout_releases" ADD COLUMN "old_reminders" boolean DEFAULT false NOT NULL;
		UPDATE "claims"."payout_releases" SET "old_reminders" = true
			WHERE "status" = 'open' AND "invited_at" IS NOT NULL;
	END IF;
END $$;
--> statement-breakpoint
-- Saved settings that still hold exactly the old GPR defaults follow the
-- new ones; anything a manager chose stays. CompanyPension is untouched.
UPDATE "shared"."ops_settings"
	SET "value" = jsonb_set(jsonb_set("value", '{gpr,reminderDays}', '[3, 7, 14]'), '{gpr,followUpDays}', '21')
	WHERE "key" = 'payout_timers'
		AND "value"->'gpr'->'reminderDays' = '[7, 14]'::jsonb
		AND "value"->'gpr'->'followUpDays' = '30'::jsonb;
