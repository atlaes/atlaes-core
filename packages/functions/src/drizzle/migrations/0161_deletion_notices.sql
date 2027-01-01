-- The notice to a client before an inactive account is deleted (handover
-- v1.2 ch. 03). Sends nothing: without notices_start_on no notice goes out,
-- and without a notice no account is deleted. Idempotent.
ALTER TABLE "shared"."retention_settings" ADD COLUMN IF NOT EXISTS "notices_start_on" date;
--> statement-breakpoint
-- The proof of the notice stays with the log when the account is gone: days
-- and how the client was told, without the person.
ALTER TABLE "shared"."retention_deletions" ADD COLUMN IF NOT EXISTS "notice" jsonb;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "shared"."retention_notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"item_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"state" varchar(10) NOT NULL,
	"problem" varchar(20),
	"sent_at" timestamp with time zone,
	"delete_on" date,
	"handled_by" uuid,
	"handled_at" timestamp with time zone,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "retention_notices_state_ck" CHECK ("state" IN ('sending', 'sent', 'problem', 'informed', 'kept')),
	CONSTRAINT "retention_notices_date_ck" CHECK ("state" NOT IN ('sent', 'informed') OR "delete_on" IS NOT NULL)
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."retention_notices" ADD CONSTRAINT "retention_notices_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "shared"."retention_batch_items"("id") ON DELETE cascade;
EXCEPTION WHEN duplicate_object THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."retention_notices" ADD CONSTRAINT "retention_notices_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "shared"."users"("id") ON DELETE cascade;
EXCEPTION WHEN duplicate_object THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."retention_notices" ADD CONSTRAINT "retention_notices_handled_by_fk" FOREIGN KEY ("handled_by") REFERENCES "shared"."users"("id") ON DELETE set null;
EXCEPTION WHEN duplicate_object THEN null; END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "retention_notices_item_uq" ON "shared"."retention_notices" ("item_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "retention_notices_user_idx" ON "shared"."retention_notices" ("user_id");
