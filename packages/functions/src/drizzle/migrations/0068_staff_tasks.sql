-- One task list for staff work (handover v1.2 ch. 02 and 04): owner, due
-- date, priority, history, any number of open tasks per claim. New tables
-- only; no task is created for existing cases. Idempotent.
CREATE TABLE IF NOT EXISTS "shared"."staff_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid,
	"type" varchar(40) NOT NULL,
	"title" varchar(200) NOT NULL,
	"detail" text,
	"status" varchar(10) DEFAULT 'open' NOT NULL,
	"priority" varchar(10) DEFAULT 'normal' NOT NULL,
	"owner_id" uuid,
	"due_date" date NOT NULL,
	"hard_deadline" date,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"escalated_at" timestamp with time zone,
	"source_urgent" boolean DEFAULT false NOT NULL,
	"overdue_alerted_at" timestamp with time zone,
	"source_type" varchar(30),
	"source_id" varchar(100),
	"dedupe_key" varchar(200),
	"created_by" uuid,
	"created_by_rule" varchar(60),
	"closed_at" timestamp with time zone,
	"closed_by" uuid,
	"close_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "shared"."staff_task_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"task_id" uuid NOT NULL,
	"action" varchar(30) NOT NULL,
	"actor_id" uuid,
	"from_value" text,
	"to_value" text,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."staff_tasks" ADD CONSTRAINT "staff_tasks_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."staff_tasks" ADD CONSTRAINT "staff_tasks_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."staff_tasks" ADD CONSTRAINT "staff_tasks_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."staff_tasks" ADD CONSTRAINT "staff_tasks_closed_by_users_id_fk" FOREIGN KEY ("closed_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."staff_task_events" ADD CONSTRAINT "staff_task_events_task_id_staff_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "shared"."staff_tasks"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."staff_task_events" ADD CONSTRAINT "staff_task_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."staff_tasks" ADD CONSTRAINT "staff_tasks_status_check" CHECK ("status" IN ('open', 'done', 'cancelled'));
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."staff_tasks" ADD CONSTRAINT "staff_tasks_priority_check" CHECK ("priority" IN ('normal', 'urgent'));
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "staff_tasks_dedupe_key_uq" ON "shared"."staff_tasks" ("dedupe_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "staff_tasks_claim_idx" ON "shared"."staff_tasks" ("claim_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "staff_tasks_owner_idx" ON "shared"."staff_tasks" ("status","owner_id","due_date");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "staff_tasks_source_idx" ON "shared"."staff_tasks" ("source_type","source_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "staff_task_events_task_idx" ON "shared"."staff_task_events" ("task_id","created_at");
