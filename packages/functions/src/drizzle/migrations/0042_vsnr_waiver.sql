-- Ops can allow a DRV pack without the insurance number (VSNR): some
-- clients have none and the DRV finds the account by name, birth data and
-- the last German address (services/law-firm-pack.ts drvPackClientFromClaim).
ALTER TABLE "claims"."claims" ADD COLUMN IF NOT EXISTS "vsnr_waived_at" timestamp with time zone;
