-- The payment instruction names the holder of the managed-conversion
-- collection account. Saving the account does not confirm who holds it, so
-- staff record that separately (addendum of 21 Dec 2026 to spec v1.5).
-- Existing accounts start unconfirmed; changing the holder or the IBAN
-- clears the confirmation again.
ALTER TABLE "shared"."payout_accounts" ADD COLUMN IF NOT EXISTS "holder_verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "shared"."payout_accounts" ADD COLUMN IF NOT EXISTS "holder_verified_by" uuid;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."payout_accounts" ADD CONSTRAINT "payout_accounts_holder_verified_by_users_id_fk" FOREIGN KEY ("holder_verified_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
