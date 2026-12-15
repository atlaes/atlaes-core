-- ATLAES check before the law firm (services/claim-review.ts): a claim on
-- the law-firm route no longer goes to the firm at submission. Ops check
-- the documents and approve it first; an approved claim with a later
-- earliest filing date (file_from) is released on that day.
ALTER TABLE "claims"."claims" ADD COLUMN IF NOT EXISTS "review_status" varchar(20);--> statement-breakpoint
ALTER TABLE "claims"."claims" ADD COLUMN IF NOT EXISTS "review_status_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "claims"."claims" ADD COLUMN IF NOT EXISTS "review_approved_by" uuid;--> statement-breakpoint
ALTER TABLE "claims"."claims" ADD COLUMN IF NOT EXISTS "review_checklist" jsonb;--> statement-breakpoint
ALTER TABLE "claims"."claims" ADD COLUMN IF NOT EXISTS "review_note" text;--> statement-breakpoint
ALTER TABLE "claims"."claims" ADD COLUMN IF NOT EXISTS "file_from" date;--> statement-breakpoint
ALTER TABLE "claims"."claims" ADD COLUMN IF NOT EXISTS "file_from_confirm_sent_at" timestamp with time zone;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "claims"."claims" ADD CONSTRAINT "claims_review_approved_by_users_id_fk" FOREIGN KEY ("review_approved_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "claims_review_status_idx" ON "claims"."claims" USING btree ("review_status");--> statement-breakpoint
-- Cases the firm already downloaded or submitted stay with the firm: they
-- count as checked.
UPDATE "claims"."claims" SET "review_status" = 'approved', "review_status_at" = now()
WHERE "status" <> 'draft'
  AND "review_status" IS NULL
  AND coalesce("handling_route", case when coalesce("case_type", case when "pension_type" = 'private' then 'bav_cashout' when "application_id" is not null then 'drv_refund' else 'vbl_refund' end) in ('bav_cashout', 'drv_refund') then 'law_firm' else 'direct' end) = 'law_firm'
  AND ("law_firm_downloaded_at" IS NOT NULL OR "law_firm_submitted_at" IS NOT NULL);--> statement-breakpoint
-- Open cases the firm has not downloaded yet go back to ATLAES for the
-- check: no longer visible to the firm until approved.
INSERT INTO "claims"."claim_workflow_states" ("claim_id", "state", "previous_state", "triggered_by", "metadata")
SELECT "id", coalesce("workflow_state", "status", 'submitted'), coalesce("workflow_state", "status", 'submitted'), 'system',
  jsonb_build_object('type', 'review_pullback', 'wasReleased', "law_firm_released_at" IS NOT NULL)
FROM "claims"."claims"
WHERE "status" IN ('submitted', 'processing')
  AND "review_status" IS NULL
  AND coalesce("handling_route", case when coalesce("case_type", case when "pension_type" = 'private' then 'bav_cashout' when "application_id" is not null then 'drv_refund' else 'vbl_refund' end) in ('bav_cashout', 'drv_refund') then 'law_firm' else 'direct' end) = 'law_firm';--> statement-breakpoint
UPDATE "claims"."claims" SET
  "review_status" = 'pending',
  "review_status_at" = now(),
  "law_firm_released_at" = NULL,
  "law_firm_released_by" = NULL,
  "law_firm_rereleased_until" = NULL
WHERE "status" IN ('submitted', 'processing')
  AND "review_status" IS NULL
  AND coalesce("handling_route", case when coalesce("case_type", case when "pension_type" = 'private' then 'bav_cashout' when "application_id" is not null then 'drv_refund' else 'vbl_refund' end) in ('bav_cashout', 'drv_refund') then 'law_firm' else 'direct' end) = 'law_firm';;--> statement-breakpoint
-- Pulled-back DRV refunds keep the earliest filing date the client's
-- eligibility check gave (PROCEED_FROM_DATE), as new submissions do.
UPDATE "claims"."claims" c SET "file_from" = l."file_from"
FROM "shared"."users" u,
  LATERAL (
    SELECT "file_from", "result" FROM "gpr"."leads"
    WHERE "type" = 'gpr-elig-signup' AND "email" = lower(trim(u."email"))
    ORDER BY "created_at" DESC LIMIT 1
  ) l
WHERE u."id" = c."user_id"
  AND c."review_status" = 'pending'
  AND c."file_from" IS NULL
  AND coalesce(c."case_type", case when c."pension_type" = 'private' then 'bav_cashout' when c."application_id" is not null then 'drv_refund' else 'vbl_refund' end) = 'drv_refund'
  AND l."result" = 'PROCEED_FROM_DATE'
  AND l."file_from" > current_date;
