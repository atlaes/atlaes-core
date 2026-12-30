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
	"import_note" text,
	"emailed_round" integer DEFAULT 0 NOT NULL,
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
ALTER TABLE "claims"."client_task_documents" ADD COLUMN IF NOT EXISTS "removed_at" timestamp with time zone;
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
-- Row by row, so that no value in one old task can stop the migration: what
-- cannot be read becomes empty (or gets a stand-in), and the raw value goes
-- into "import_note" for staff. Count them afterwards:
--   SELECT count(*) FROM claims.client_requests WHERE import_note IS NOT NULL
DO $$
DECLARE
	"r" record;
	"j" jsonb;
	"v_note" text;
	"v_id" uuid;
	"v_spare" uuid;
	"v_text" text;
	"v_due" date;
	"v_created" timestamptz;
	"v_received" timestamptz;
	"v_noted" integer := 0;
	"v_failed" integer := 0;
BEGIN
	FOR "r" IN
		SELECT "id", "open_customer_task" AS "task" FROM "claims"."claims"
		WHERE jsonb_typeof("open_customer_task") <> 'null'
	LOOP
		BEGIN
			"j" := "r"."task";
			"v_note" := '';
			-- Written before 28 Sep 2026: JSON inside a JSON string.
			IF jsonb_typeof("j") = 'string' THEN
				BEGIN
					"j" := ("j" #>> '{}')::jsonb;
				EXCEPTION WHEN OTHERS THEN
					NULL;
				END;
				CONTINUE WHEN jsonb_typeof("j") = 'null';
			END IF;
			IF jsonb_typeof("j") <> 'object' THEN
				"v_note" := 'task ' || ("r"."task" #>> '{}') || '; ';
				"j" := '{}'::jsonb;
			END IF;
			"v_due" := NULL;
			"v_received" := NULL;
			-- The same stand-in on every run.
			"v_spare" := md5('open_customer_task:' || "r"."id"::text)::uuid;
			BEGIN
				"v_id" := ("j"->>'id')::uuid;
			EXCEPTION WHEN OTHERS THEN
				"v_id" := NULL;
			END;
			IF "v_id" IS NULL OR EXISTS (
				SELECT 1 FROM "claims"."client_requests" "c"
				WHERE "c"."id" = "v_id" AND "c"."claim_id" <> "r"."id"
			) THEN
				"v_id" := "v_spare";
				"v_note" := "v_note" || 'id ' || coalesce("j"->>'id', '(none)') || '; ';
			END IF;
			"v_text" := nullif(btrim(coalesce("j"->>'text', '')), '');
			IF "v_text" IS NULL THEN
				"v_text" := 'Upload requested documents';
				"v_note" := "v_note" || 'no text; ';
			END IF;
			IF coalesce("j"->>'dueDate', '') <> '' THEN
				BEGIN
					IF "j"->>'dueDate' !~ '^\d{4}-\d{2}-\d{2}$' THEN
						RAISE EXCEPTION 'not a date';
					END IF;
					"v_due" := ("j"->>'dueDate')::date;
				EXCEPTION WHEN OTHERS THEN
					"v_due" := NULL;
					"v_note" := "v_note" || 'due date ' || ("j"->>'dueDate') || '; ';
				END;
			END IF;
			BEGIN
				"v_created" := coalesce(nullif("j"->>'createdAt', '')::timestamptz, now());
			EXCEPTION WHEN OTHERS THEN
				"v_created" := now();
				"v_note" := "v_note" || 'created ' || ("j"->>'createdAt') || '; ';
			END;
			IF coalesce("j"->>'documentsReceivedAt', '') <> '' THEN
				BEGIN
					"v_received" := ("j"->>'documentsReceivedAt')::timestamptz;
				EXCEPTION WHEN OTHERS THEN
					-- The client did answer; only the time is unknown.
					"v_received" := now();
					"v_note" := "v_note" || 'received ' || ("j"->>'documentsReceivedAt') || '; ';
				END;
			END IF;
			INSERT INTO "claims"."client_requests" (
				"id", "claim_id", "kind", "text", "button", "document_role", "due_date",
				"state", "contact_log_id", "import_note", "created_at", "received_at"
			) VALUES (
				"v_id",
				"r"."id",
				CASE
					WHEN "j"->>'source' = 'review' THEN 'correction'
					WHEN "j"->>'contactLogId' IS NOT NULL THEN 'drv_request'
					ELSE 'evidence'
				END,
				"v_text",
				left(coalesce(nullif("j"->>'button', ''), 'Upload requested documents'), 60),
				left("j"->>'documentRole', 50),
				"v_due",
				CASE WHEN "v_received" IS NULL THEN 'open' ELSE 'received' END,
				(SELECT "c"."id" FROM "claims"."client_contact_log" "c" WHERE "c"."id"::text = lower("j"->>'contactLogId')),
				nullif(rtrim("v_note", '; '), ''),
				"v_created",
				"v_received"
			) ON CONFLICT DO NOTHING;
			IF FOUND AND "v_note" <> '' THEN
				"v_noted" := "v_noted" + 1;
			END IF;
		EXCEPTION WHEN OTHERS THEN
			"v_failed" := "v_failed" + 1;
			RAISE WARNING 'open_customer_task of claim % not taken over: %', "r"."id", SQLERRM;
		END;
	END LOOP;
	RAISE NOTICE 'open_customer_task: % taken over with a note, % not taken over', "v_noted", "v_failed";
END $$;
--> statement-breakpoint
INSERT INTO "claims"."client_request_events" ("request_id", "round", "action", "text", "created_at")
SELECT "r"."id", 1, 'opened', "r"."text", "r"."created_at"
FROM "claims"."client_requests" "r"
WHERE NOT EXISTS (
	SELECT 1 FROM "claims"."client_request_events" "e" WHERE "e"."request_id" = "r"."id"
);
