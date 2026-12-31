-- Why terms that start in the past were entered later (launch task 138).
ALTER TABLE "shared"."partner_terms" ADD COLUMN IF NOT EXISTS "backdated_reason" text;
