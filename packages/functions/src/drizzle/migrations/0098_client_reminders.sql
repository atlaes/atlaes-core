-- GPR: reminders for unfinished applications (handover v1.2 ch. 03, 03-9):
-- which e-mail went out when, the client's stop link and the staff pause.
-- One row per claim and kind, so no e-mail can go out twice; later kinds of
-- reminders on a claim can use the same tables. Nothing is written for
-- applications that exist already.
CREATE TABLE IF NOT EXISTS "claims"."client_reminder_sends" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "kind" varchar(40) NOT NULL,
  -- The client activity the reminder was counted from.
  "activity_at" timestamp with time zone,
  "copy_version" varchar(40),
  "sent_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "client_reminder_sends_claim_kind_unique" ON "claims"."client_reminder_sends" ("claim_id", "kind");
--> statement-breakpoint
-- Paused by staff while they are in contact, per application.
CREATE TABLE IF NOT EXISTS "claims"."client_reminder_pauses" (
  "claim_id" uuid PRIMARY KEY REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "paused_at" timestamp with time zone,
  "resumed_at" timestamp with time zone,
  "changed_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- The client's stop, per person: it outlives the application it came from.
CREATE TABLE IF NOT EXISTS "claims"."client_reminder_stops" (
  "user_id" uuid PRIMARY KEY REFERENCES "shared"."users"("id") ON DELETE CASCADE,
  -- In the stop link of the e-mails; it does nothing else.
  "stop_token" varchar(64) NOT NULL,
  "stopped_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "client_reminder_stops_token_unique" ON "claims"."client_reminder_stops" ("stop_token");
--> statement-breakpoint
-- The job is new: it is only "missing" for planned times after this.
INSERT INTO "shared"."scheduled_runs" ("id", "job", "started_at", "finished_at", "status")
SELECT gen_random_uuid(), '_recording_began:application_reminders', now(), now(), 'ok'
WHERE NOT EXISTS (SELECT 1 FROM "shared"."scheduled_runs" WHERE "job" = '_recording_began:application_reminders');
