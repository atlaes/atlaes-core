-- Law firm rights per person (handover v1.2, ch. 11): filing, letters,
-- statements and payouts, independent of each other and of the member role.
-- Members that exist when this runs keep everything they can do today: the
-- column is added with DEFAULT true, which fills the existing rows. Only
-- then the payout default turns false, so a member added later never gets
-- payouts on its own. A second run adds nothing and leaves stored rights
-- untouched.
ALTER TABLE "shared"."law_firm_members" ADD COLUMN IF NOT EXISTS "right_filing" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "shared"."law_firm_members" ADD COLUMN IF NOT EXISTS "right_letters" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "shared"."law_firm_members" ADD COLUMN IF NOT EXISTS "right_statements" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "shared"."law_firm_members" ADD COLUMN IF NOT EXISTS "right_payouts" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "shared"."law_firm_members" ALTER COLUMN "right_payouts" SET DEFAULT false;
