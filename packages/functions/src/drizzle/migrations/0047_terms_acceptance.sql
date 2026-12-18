-- Terms & Conditions acceptance (GPR intake, 18 Dec 2026). The claim start
-- screen ("Yes, I agree") and the final submit ("By submitting, you agree")
-- both record which version of the terms the client saw, when and from
-- which address; the submit overwrites the start, so the columns hold the
-- acceptance that concluded the contract. Both events also go to
-- shared.audit_logs (claim_created / claim_submitted) with the version.
--  * terms_version: the version label the page showed (TERMS_VERSION_ID in
--    apps/gpr/content/pages/terms.ts, e.g. 2026-12-17).
--  * terms_accepted_at: server time of the acceptance.
--  * terms_accepted_ip: the client address (proxy-appended X-Forwarded-For).
ALTER TABLE "claims"."claims" ADD COLUMN IF NOT EXISTS "terms_version" varchar(40);--> statement-breakpoint
ALTER TABLE "claims"."claims" ADD COLUMN IF NOT EXISTS "terms_accepted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "claims"."claims" ADD COLUMN IF NOT EXISTS "terms_accepted_ip" varchar(45);
