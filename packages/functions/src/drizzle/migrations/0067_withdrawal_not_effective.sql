-- A withdrawal (Widerruf) that was not effective, e.g. received after the
-- 14 days: a manager records it with a reason, and the claim goes on. The
-- withdrawal itself stays on file. Empty = the withdrawal counts, as before.
-- Idempotent.
ALTER TABLE "claims"."contract_withdrawals" ADD COLUMN IF NOT EXISTS "not_effective_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "claims"."contract_withdrawals" ADD COLUMN IF NOT EXISTS "not_effective_by" uuid;
--> statement-breakpoint
ALTER TABLE "claims"."contract_withdrawals" ADD COLUMN IF NOT EXISTS "not_effective_reason" text;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."contract_withdrawals" ADD CONSTRAINT "contract_withdrawals_not_effective_by_users_id_fk" FOREIGN KEY ("not_effective_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
