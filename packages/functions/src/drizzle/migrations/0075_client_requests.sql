-- Several open requests to a client per claim, each with its own state
-- (handover v1.2 ch. 05 and 06): corrections asked in the ATLAES check,
-- documents the pension office wants, and what staff ask for themselves.
-- Takes over claims.claims.open_customer_task, which stays in place unread.
-- The id of a request is the id the task had, so links in e-mails already
-- sent, uploaded files and staff tasks keep working. Idempotent.
CREATE TABLE IF NOT EXISTS "claims"."client_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid NOT NULL,
	"kind" varchar(30) NOT NULL,
	"title" varchar(200),
	"text" text NOT NULL,
	"accepts" varchar(10) DEFAULT 'files' NOT NULL,
	"button" varchar(60) NOT NULL,
	"document_role" varchar(50),
	"part" varchar(200),
	"due_date" date,
	"office_deadline" date,
	"state" varchar(10) DEFAULT 'open' NOT NULL,
	"round" integer DEFAULT 1 NOT NULL,
	"reopen_reason" text,
	"contact_log_id" uuid,
	"letter_id" uuid,
	"form_document_id" uuid,
	"source_key" varchar(150),
	"help_asked_at" timestamp with time zone,
	"expected_date" date,
	"requested_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"received_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"closed_by" uuid,
	"close_reason" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."client_request_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"round" integer NOT NULL,
	"action" varchar(20) NOT NULL,
	"actor_id" uuid,
	"by_client" boolean DEFAULT false NOT NULL,
	"text" text,
	"details" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "claims"."client_task_documents" ADD COLUMN IF NOT EXISTS "round" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."client_requests" ADD CONSTRAINT "client_requests_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."client_requests" ADD CONSTRAINT "client_requests_contact_log_id_fk" FOREIGN KEY ("contact_log_id") REFERENCES "claims"."client_contact_log"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."client_requests" ADD CONSTRAINT "client_requests_letter_id_fk" FOREIGN KEY ("letter_id") REFERENCES "claims"."law_firm_letters"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."client_requests" ADD CONSTRAINT "client_requests_form_document_id_fk" FOREIGN KEY ("form_document_id") REFERENCES "shared"."documents"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."client_requests" ADD CONSTRAINT "client_requests_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."client_requests" ADD CONSTRAINT "client_requests_closed_by_users_id_fk" FOREIGN KEY ("closed_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."client_requests" ADD CONSTRAINT "client_requests_state_check" CHECK ("state" IN ('open', 'received', 'accepted', 'closed'));
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."client_requests" ADD CONSTRAINT "client_requests_accepts_check" CHECK ("accepts" IN ('files', 'text', 'both'));
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."client_request_events" ADD CONSTRAINT "client_request_events_request_id_fk" FOREIGN KEY ("request_id") REFERENCES "claims"."client_requests"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."client_request_events" ADD CONSTRAINT "client_request_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "client_requests_source_key_uq" ON "claims"."client_requests" ("source_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "client_requests_claim_idx" ON "claims"."client_requests" ("claim_id","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "client_requests_state_idx" ON "claims"."client_requests" ("state");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "client_request_events_request_idx" ON "claims"."client_request_events" ("request_id","created_at");
--> statement-breakpoint
WITH "t" AS (
	SELECT "id" AS "claim_id", "open_customer_task" AS "j"
	FROM "claims"."claims"
	WHERE jsonb_typeof("open_customer_task") = 'object'
		AND "open_customer_task"->>'id' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
		AND coalesce("open_customer_task"->>'text', '') <> ''
)
INSERT INTO "claims"."client_requests" (
	"id", "claim_id", "kind", "text", "button", "document_role", "due_date",
	"state", "contact_log_id", "created_at", "received_at"
)
SELECT
	("j"->>'id')::uuid,
	"claim_id",
	CASE
		WHEN "j"->>'source' = 'review' THEN 'correction'
		WHEN "j"->>'contactLogId' IS NOT NULL THEN 'drv_request'
		ELSE 'evidence'
	END,
	"j"->>'text',
	left(coalesce(nullif("j"->>'button', ''), 'Upload requested documents'), 60),
	left("j"->>'documentRole', 50),
	CASE WHEN "j"->>'dueDate' ~ '^\d{4}-\d{2}-\d{2}$' THEN ("j"->>'dueDate')::date END,
	CASE WHEN "j"->>'documentsReceivedAt' IS NULL THEN 'open' ELSE 'received' END,
	(SELECT "c"."id" FROM "claims"."client_contact_log" "c" WHERE "c"."id"::text = lower("j"->>'contactLogId')),
	CASE WHEN "j"->>'createdAt' ~ '^\d{4}-\d{2}-\d{2}T' THEN ("j"->>'createdAt')::timestamptz ELSE now() END,
	CASE
		WHEN "j"->>'documentsReceivedAt' IS NULL THEN NULL
		WHEN "j"->>'documentsReceivedAt' ~ '^\d{4}-\d{2}-\d{2}T' THEN ("j"->>'documentsReceivedAt')::timestamptz
		ELSE now()
	END
FROM "t"
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "claims"."client_request_events" ("request_id", "round", "action", "text", "created_at")
SELECT "r"."id", 1, 'opened', "r"."text", "r"."created_at"
FROM "claims"."client_requests" "r"
WHERE NOT EXISTS (
	SELECT 1 FROM "claims"."client_request_events" "e" WHERE "e"."request_id" = "r"."id"
);
