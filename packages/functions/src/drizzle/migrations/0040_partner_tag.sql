-- Referral partner tag (GPR_Creet_Page_NewPlatform_Brief 2026-12-02 § 3):
-- every lead, account and claim that starts on a partner page (/creet,
-- /refundsib, /phoebe) carries the partner for its whole life, so ops can
-- count referrals, signed agreements, pending cases, completed refunds and
-- fees per partner and quarter (GET /api/admin/partners/report).
ALTER TABLE "gpr"."leads" ADD COLUMN IF NOT EXISTS "partner" varchar(40);--> statement-breakpoint
ALTER TABLE "shared"."users" ADD COLUMN IF NOT EXISTS "partner" varchar(40);--> statement-breakpoint
ALTER TABLE "claims"."claims" ADD COLUMN IF NOT EXISTS "partner" varchar(40);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "leads_partner_created_idx" ON "gpr"."leads" USING btree ("partner","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "claims_partner_idx" ON "claims"."claims" USING btree ("partner");
