-- A Feststellungsbescheid ends the Kontenklaerung only (launch task 91).
-- New empty columns: no existing row changes.
ALTER TABLE "claims"."clarifications" ADD COLUMN IF NOT EXISTS "decision_letter_id" uuid REFERENCES "claims"."law_firm_letters"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "claims"."clarifications" ADD COLUMN IF NOT EXISTS "decision_document_id" uuid REFERENCES "shared"."documents"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "claims"."clarifications" ADD COLUMN IF NOT EXISTS "decision_note" text;
--> statement-breakpoint
ALTER TABLE "claims"."clarifications" ADD COLUMN IF NOT EXISTS "discrepancy_text" text;
--> statement-breakpoint
ALTER TABLE "claims"."clarifications" ADD COLUMN IF NOT EXISTS "discrepancy_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "claims"."clarifications" ADD COLUMN IF NOT EXISTS "discrepancy_settled_at" timestamptz;
