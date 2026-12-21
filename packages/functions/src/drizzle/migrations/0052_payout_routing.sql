-- Payout method first (refund decision & payout release spec v1.5, screens 3
-- and 3a, 18 Dec 2026): the bank country and currency the client chose, and
-- staff's confirmation that managed conversion works for them.
ALTER TABLE "claims"."payout_releases" ADD COLUMN IF NOT EXISTS "routing" jsonb;
