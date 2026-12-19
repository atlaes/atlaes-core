-- Report a missing period or amount (refund decision & payout release spec
-- v1.5, screen 1a, 18 Dec 2026). A report is saved as a draft while the
-- client writes it and uploads files one by one, then submitted once.
--  * status 'draft' (besides open | done): not visible to staff. At most one
--    draft per decision.
--  * no_evidence: the client stated they have no evidence of the deduction
--    at the moment (the explicit alternative to an upload).
--  * submitted_at: when the report was submitted. Rows written before this
--    were submitted when they were created.
ALTER TABLE "claims"."payout_customer_inputs" ADD COLUMN IF NOT EXISTS "no_evidence" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "claims"."payout_customer_inputs" ADD COLUMN IF NOT EXISTS "submitted_at" timestamp with time zone;--> statement-breakpoint
UPDATE "claims"."payout_customer_inputs" SET "submitted_at" = "created_at" WHERE "submitted_at" IS NULL AND "status" <> 'draft';--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payout_customer_inputs_draft_uq" ON "claims"."payout_customer_inputs" ("decision_id") WHERE "status" = 'draft';
