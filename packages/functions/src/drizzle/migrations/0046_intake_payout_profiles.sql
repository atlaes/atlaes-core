-- GPR intake payout step (Johannes, Slack 16 Dec 2026, GPR-Payout-Fields-v2)
-- and previous surnames (same day, V0901 section 2):
--  * bank_routing_code: the local clearing code the currency profile asks
--    for (BSB, IFSC, ACH routing number, sort code, …). AUD keeps writing
--    "bsb" too, which older readers still use.
--  * bank_account_type: Resident / Non-Resident (INR, IDR profiles).
--  * requested_currency: the client's own currency choice. preferred_currency
--    holds the proposed transfer currency, which is EUR when the requested
--    one can't be paid out (the EUR fallback).
--  * bank_details_deferred_at: the client chose "Add bank details later";
--    the release step then asks for the account.
--  * former_names: other previous surnames (V0901 "Frühere Namen"); the
--    surname at birth goes in the existing birth_name.
ALTER TABLE "claims"."claims" ADD COLUMN IF NOT EXISTS "bank_routing_code" varchar(40);--> statement-breakpoint
ALTER TABLE "claims"."claims" ADD COLUMN IF NOT EXISTS "bank_account_type" varchar(20);--> statement-breakpoint
ALTER TABLE "claims"."claims" ADD COLUMN IF NOT EXISTS "requested_currency" varchar(10);--> statement-breakpoint
ALTER TABLE "claims"."claims" ADD COLUMN IF NOT EXISTS "bank_details_deferred_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "claims"."claims" ADD COLUMN IF NOT EXISTS "former_names" varchar(255);
