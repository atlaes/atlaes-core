-- Order first, then identity (handover v1.2 ch. 03, to-do 42).
-- "order_flow" says which step order a GPR claim follows: 'order_first' =
-- the client orders before the certified A1002 is uploaded. NULL = started
-- before this change: those drafts keep the old order (A1002 first).
ALTER TABLE "claims"."claims" ADD COLUMN IF NOT EXISTS "order_flow" varchar(20);
--> statement-breakpoint
-- The one record of "this person has ordered": one row per claim.
CREATE TABLE IF NOT EXISTS "claims"."refund_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"placed_at" timestamp with time zone NOT NULL,
	"terms_version" varchar(40),
	"terms_accepted_at" timestamp with time zone,
	"terms_accepted_ip" varchar(45),
	"terms_text_version" varchar(40),
	"consequences_text_version" varchar(40),
	"early_start" boolean,
	"source" varchar(20) DEFAULT 'client' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."refund_orders" ADD CONSTRAINT "refund_orders_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."refund_orders" ADD CONSTRAINT "refund_orders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "shared"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "refund_orders_claim_uq" ON "claims"."refund_orders" ("claim_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "refund_orders_user_idx" ON "claims"."refund_orders" ("user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "refund_orders_placed_idx" ON "claims"."refund_orders" ("placed_at");
--> statement-breakpoint
-- GPR claims submitted before: the submission was the order. The early-start
-- choice was never asked, so it stays unknown (NULL).
INSERT INTO "claims"."refund_orders" ("claim_id", "user_id", "placed_at", "terms_version", "terms_accepted_at", "terms_accepted_ip", "source")
SELECT c."id", c."user_id", c."submitted_at", c."terms_version", c."terms_accepted_at", c."terms_accepted_ip", 'backfill'
FROM "claims"."claims" c
WHERE c."submitted_at" IS NOT NULL
	AND (
		c."case_type" = 'drv_refund'
		OR (c."case_type" IS NULL AND c."pension_type" IS DISTINCT FROM 'private' AND c."application_id" IS NOT NULL)
	)
ON CONFLICT DO NOTHING;
