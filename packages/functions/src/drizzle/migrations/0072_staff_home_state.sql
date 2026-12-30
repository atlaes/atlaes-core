-- Home of the staff admin (handover v1.2 ch. 02): per person the tab Home
-- opens on, and the visits behind "New since your last visit". New table
-- only; no row means My Work and nothing marked as new. Idempotent.
CREATE TABLE IF NOT EXISTS "shared"."staff_home_state" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"landing_tab" varchar(20) DEFAULT 'my_work' NOT NULL,
	"last_seen_at" timestamp with time zone,
	"previous_visit_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."staff_home_state" ADD CONSTRAINT "staff_home_state_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "shared"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."staff_home_state" ADD CONSTRAINT "staff_home_state_landing_tab_check" CHECK ("landing_tab" IN ('my_work', 'team', 'management'));
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
