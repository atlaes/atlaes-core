-- Partner introductions (Johannes, 16 Dec 2026, "GPR partner attribution"
-- § 3 and § 5.3): staff-recorded introductions (All About Berlin e-mails,
-- Afarly cases) and the old Wix-era sheet leads, keyed by e-mail, so an
-- account created later still takes the first valid introduction.
-- Runs after 0044_vsnr_waiver (#154): merge #154 first.
CREATE TABLE IF NOT EXISTS "shared"."partner_introductions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" varchar(255) NOT NULL,
	"partner" varchar(40),
	"placement" varchar(100),
	"channel" varchar(30) NOT NULL,
	"source" varchar(20) NOT NULL,
	"introduced_at" timestamp with time zone NOT NULL,
	"reference" varchar(100),
	"legacy_id" varchar(120),
	"attribution" jsonb,
	"evidence" text,
	"created_by" uuid,
	"user_id" uuid,
	"applied_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now()
);--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."partner_introductions" ADD CONSTRAINT "partner_introductions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "shared"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "partner_introductions_email_idx" ON "shared"."partner_introductions" USING btree ("email");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "partner_introductions_legacy_idx" ON "shared"."partner_introductions" USING btree ("source","legacy_id") WHERE "legacy_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "partner_introductions_reference_idx" ON "shared"."partner_introductions" USING btree ("partner","reference") WHERE "reference" IS NOT NULL;
