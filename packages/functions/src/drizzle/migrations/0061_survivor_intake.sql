-- Surviving-spouse claims (Johannes' survivor intake handover, 17 Dec 2026):
--  * late_spouse: the late spouse's details as the client confirmed them
--    from the death certificate and the late spouse's passport (names,
--    previous surnames, birth, nationality, gender, date and cause of
--    death, the V0901 9.1 accident answer, their pension insurance
--    number). The applicant's own details stay in the existing columns.
--  * marriage_certificate_issue_date: must lie after the date of death.
-- New claim document roles (death_certificate, deceased_passport,
-- marriage_certificate) are plain varchar values and need no change here.
ALTER TABLE "claims"."claims" ADD COLUMN IF NOT EXISTS "late_spouse" jsonb;--> statement-breakpoint
ALTER TABLE "claims"."claims" ADD COLUMN IF NOT EXISTS "marriage_certificate_issue_date" date;
