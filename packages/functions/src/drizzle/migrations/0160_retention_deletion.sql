-- Retention rules, part (b): deletion with a log (handover v1.2 ch. 03).
-- Nothing is deleted by this migration. Live deletion is OFF: without a row
-- in retention_settings, or with live_deletion false, no code deletes a row
-- or a file. The log holds counts and reasons, no personal data. Idempotent.
CREATE TABLE IF NOT EXISTS "shared"."retention_settings" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"live_deletion" boolean DEFAULT false NOT NULL,
	"live_deletion_changed_at" timestamp with time zone,
	"live_deletion_changed_by" uuid,
	"live_deletion_reason" text,
	CONSTRAINT "retention_settings_one_row" CHECK ("id" = 1)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "shared"."retention_deletions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" varchar(10) NOT NULL,
	"batch_id" uuid,
	"item_id" uuid,
	"class" varchar(40),
	"result" varchar(10) NOT NULL,
	"reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"files" integer DEFAULT 0 NOT NULL,
	"attempts" integer DEFAULT 1 NOT NULL,
	"actor_id" uuid,
	"attempted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "retention_deletions_kind_ck" CHECK ("kind" IN ('retention', 'test_data')),
	CONSTRAINT "retention_deletions_result_ck" CHECK ("result" IN ('deleted', 'skipped', 'failed')),
	CONSTRAINT "retention_deletions_deleted_ck" CHECK (("result" = 'deleted') = ("deleted_at" IS NOT NULL))
);
--> statement-breakpoint
-- Files whose rows are gone. The key may contain a file name: it is cleared
-- as soon as the file is deleted.
CREATE TABLE IF NOT EXISTS "shared"."retention_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"deletion_id" uuid NOT NULL,
	"object_key" varchar(1000),
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" varchar(100),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "retention_files_key_ck" CHECK (("deleted_at" IS NULL) = ("object_key" IS NOT NULL))
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."retention_settings" ADD CONSTRAINT "retention_settings_changed_by_fk" FOREIGN KEY ("live_deletion_changed_by") REFERENCES "shared"."users"("id") ON DELETE set null;
EXCEPTION WHEN duplicate_object THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."retention_deletions" ADD CONSTRAINT "retention_deletions_actor_id_fk" FOREIGN KEY ("actor_id") REFERENCES "shared"."users"("id") ON DELETE set null;
EXCEPTION WHEN duplicate_object THEN null; END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."retention_files" ADD CONSTRAINT "retention_files_deletion_id_fk" FOREIGN KEY ("deletion_id") REFERENCES "shared"."retention_deletions"("id") ON DELETE restrict;
EXCEPTION WHEN duplicate_object THEN null; END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "retention_deletions_item_uq" ON "shared"."retention_deletions" ("item_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "retention_deletions_batch_idx" ON "shared"."retention_deletions" ("batch_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "retention_files_waiting_idx" ON "shared"."retention_files" ("deletion_id") WHERE "deleted_at" IS NULL;
