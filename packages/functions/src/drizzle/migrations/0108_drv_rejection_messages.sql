-- The explanation of a rejection for the client (launch handover v1.2 ch.
-- 06): draft, e-mail, account text and the pension office's PDF, released
-- together when it is sent. New table only; nothing is written or sent for
-- rejections from before. Idempotent.
CREATE TABLE IF NOT EXISTS "claims"."drv_rejection_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rejection_id" uuid NOT NULL,
	"claim_id" uuid NOT NULL,
	"rejection_version" integer NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"kind" varchar(40) NOT NULL,
	"text_version" varchar(40) NOT NULL,
	"status" varchar(20) DEFAULT 'draft' NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"account_heading" text NOT NULL,
	"account_body" text NOT NULL,
	"promised_date" date,
	"document_id" uuid,
	"closes_claim" boolean DEFAULT false NOT NULL,
	"last_error" text,
	"sending_at" timestamp with time zone,
	"sent_to" varchar(255),
	"sent_at" timestamp with time zone,
	"sent_by" uuid,
	"client_update_task_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."drv_rejection_messages" ADD CONSTRAINT "drv_rejection_messages_rejection_id_drv_rejections_id_fk" FOREIGN KEY ("rejection_id") REFERENCES "claims"."drv_rejections"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."drv_rejection_messages" ADD CONSTRAINT "drv_rejection_messages_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."drv_rejection_messages" ADD CONSTRAINT "drv_rejection_messages_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "shared"."documents"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."drv_rejection_messages" ADD CONSTRAINT "drv_rejection_messages_sent_by_users_id_fk" FOREIGN KEY ("sent_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."drv_rejection_messages" ADD CONSTRAINT "drv_rejection_messages_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "drv_rejection_messages_claim_idx" ON "claims"."drv_rejection_messages" ("claim_id","sent_at");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "drv_rejection_messages_open_uq" ON "claims"."drv_rejection_messages" ("rejection_id") WHERE "status" in ('draft', 'sending');
