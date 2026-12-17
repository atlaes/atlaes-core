-- GPR partner attribution (Johannes, 16 Dec 2026, "GPR partner attribution
-- and invoice statements" § 1): every lead, account and claim keeps the
-- visits that led to it and the credited partner + placement, decided once
-- by services/partner-attribution.ts and kept for the life of the case.
-- Depends on 0042 being applied first (merge order: #154, then this).
ALTER TABLE "gpr"."leads" ADD COLUMN IF NOT EXISTS "attribution" jsonb;--> statement-breakpoint
ALTER TABLE "shared"."users" ADD COLUMN IF NOT EXISTS "placement" varchar(100);--> statement-breakpoint
ALTER TABLE "shared"."users" ADD COLUMN IF NOT EXISTS "attribution" jsonb;--> statement-breakpoint
ALTER TABLE "claims"."claims" ADD COLUMN IF NOT EXISTS "placement" varchar(100);--> statement-breakpoint
-- /refundsib is the Settle In Berlin page: one partner id from now on.
UPDATE "gpr"."leads" SET "partner" = 'settleinberlin' WHERE "partner" = 'refundsib';--> statement-breakpoint
UPDATE "shared"."users" SET "partner" = 'settleinberlin' WHERE "partner" = 'refundsib';--> statement-breakpoint
UPDATE "claims"."claims" SET "partner" = 'settleinberlin' WHERE "partner" = 'refundsib';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "users_partner_idx" ON "shared"."users" USING btree ("partner");
