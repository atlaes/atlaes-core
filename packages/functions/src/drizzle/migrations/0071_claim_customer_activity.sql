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
-- Existing sign-ups, first those whose client got another e-mail from staff
-- since: the audit log has the old address. The first change after the
-- sign-up names the account that had the address then; a sign-up made after
-- the change is somebody else's. A link that is already there stays.
UPDATE "gpr"."leads" l
SET "user_id" = m."user_id"
FROM (
	SELECT DISTINCT ON (l2."id") l2."id" AS "lead_id", c."user_id"
	FROM "gpr"."leads" l2
	JOIN "shared"."audit_logs" a
		ON a."action" = 'claim_client_details_updated'
		AND lower(a."details"->'before'->>'email') = lower(l2."email")
		AND a."created_at" >= l2."created_at"
	JOIN "claims"."claims" c ON c."id" = a."resource_id"
	JOIN "shared"."users" u ON u."id" = c."user_id"
	WHERE l2."user_id" IS NULL
		AND l2."type" = 'gpr-elig-signup'
	ORDER BY l2."id", a."created_at", a."id"
) m
WHERE l."id" = m."lead_id"
	AND l."user_id" IS NULL;--> statement-breakpoint
-- Then the account that has the address now.
UPDATE "gpr"."leads" l
SET "user_id" = u."id"
FROM "shared"."users" u
WHERE l."user_id" IS NULL
	AND l."type" = 'gpr-elig-signup'
	AND lower(u."email") = lower(l."email");
