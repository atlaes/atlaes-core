-- Sign-ups under Eligibility leads (handover v1.2 ch. 03): when the client
-- last did something on their own claim (a new answer, a completed step, an
-- upload, the signature, the submission). "updated_at" also moves on staff
-- edits and automatic jobs, so it cannot say who is inactive. NULL = the
-- client has not started the intake.
ALTER TABLE "claims"."claims" ADD COLUMN IF NOT EXISTS "last_customer_activity_at" timestamp with time zone;--> statement-breakpoint
-- Existing claims: the best date on file. The submission for submitted ones,
-- else the last change (which may have been made by staff). Drafts without
-- any answer stay NULL. Running it again changes nothing that has a date.
UPDATE "claims"."claims" c
SET "last_customer_activity_at" = COALESCE(c."submitted_at", c."updated_at", c."created_at")
WHERE c."last_customer_activity_at" IS NULL
	AND (
		c."submitted_at" IS NOT NULL
		OR c."claim_type" IS NOT NULL
		OR c."first_name" IS NOT NULL
		OR c."signature_id" IS NOT NULL
		OR c."completed_steps"::text LIKE '%true%'
		OR EXISTS (
			SELECT 1 FROM "claims"."claim_documents" d
			WHERE d."claim_id" = c."id"
		)
	);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "claims_user_id_idx" ON "claims"."claims" USING btree ("user_id");--> statement-breakpoint
-- The account a sign-up led to. Matching by e-mail alone loses the claim
-- when staff change the client's e-mail address.
ALTER TABLE "gpr"."leads" ADD COLUMN IF NOT EXISTS "user_id" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "leads_user_id_idx" ON "gpr"."leads" USING btree ("user_id");--> statement-breakpoint
-- Existing sign-ups: the account with the same address (both are stored in
-- lower case). A link that is already there stays.
UPDATE "gpr"."leads" l
SET "user_id" = u."id"
FROM "shared"."users" u
WHERE l."user_id" IS NULL
	AND l."type" = 'gpr-elig-signup'
	AND u."email" = l."email";
