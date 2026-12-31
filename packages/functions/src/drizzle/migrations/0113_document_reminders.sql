-- GPR: reminders for what a client still owes (handover v1.2 ch. 03, to-dos
-- 47 and 48; also for the client dates of to-do 85). One item per thing the
-- client owes, the e-mails, and which steps of which item an e-mail covered.
-- Written by the daily job and by "I need help" / "I need more time"; the
-- migration itself writes nothing for existing claims.
CREATE TABLE IF NOT EXISTS "claims"."client_reminder_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  -- The sequence, e.g. 'a1002'.
  "kind" varchar(40) NOT NULL,
  -- What is owed, within the sequence; a request with its round.
  "subject_key" varchar(150) NOT NULL,
  "request_id" uuid REFERENCES "claims"."client_requests"("id") ON DELETE CASCADE,
  "label" varchar(200) NOT NULL,
  -- The day the client could first act on it.
  "day_zero" date NOT NULL,
  -- Not owed any more since.
  "inactive_since" date,
  -- "I need more time", and the first day the client asked for it.
  "expected_date" date,
  "more_time_first_on" date,
  -- Staff paused it until this day, or ended the pause on that one.
  "paused_until" date,
  "resumed_on" date,
  "changed_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  -- "I need help", until staff settled it.
  "help_asked_at" timestamp with time zone,
  "help_message" text,
  -- The staff task at the end of the sequence.
  "follow_up_at" timestamp with time zone,
  "follow_up_done_at" timestamp with time zone,
  "follow_up_done_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "follow_up_note" text,
  "follow_up_again_on" date,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "client_reminder_items_subject_unique" ON "claims"."client_reminder_items" ("claim_id", "kind", "subject_key");
--> statement-breakpoint
-- One e-mail per claim, sequence and day, written down before it is sent.
CREATE TABLE IF NOT EXISTS "claims"."client_reminder_messages" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "kind" varchar(40) NOT NULL,
  "sent_on" date NOT NULL,
  -- Which text, e.g. 'r1:before'.
  "variant" varchar(40) NOT NULL,
  "copy_version" varchar(40) NOT NULL,
  -- NULL: handed over, but the run ended before the answer came.
  "sent_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "client_reminder_messages_day_unique" ON "claims"."client_reminder_messages" ("claim_id", "kind", "sent_on");
--> statement-breakpoint
-- The steps an e-mail used up, per item: no step goes out twice.
CREATE TABLE IF NOT EXISTS "claims"."client_reminder_message_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "message_id" uuid NOT NULL REFERENCES "claims"."client_reminder_messages"("id") ON DELETE CASCADE,
  "item_id" uuid NOT NULL REFERENCES "claims"."client_reminder_items"("id") ON DELETE CASCADE,
  "step_key" varchar(40) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "client_reminder_message_items_step_unique" ON "claims"."client_reminder_message_items" ("item_id", "step_key");
--> statement-breakpoint
-- The job is new: it is only "missing" for planned times after this.
INSERT INTO "shared"."scheduled_runs" ("id", "job", "started_at", "finished_at", "status")
SELECT gen_random_uuid(), '_recording_began:document_reminders', now(), now(), 'ok'
WHERE NOT EXISTS (SELECT 1 FROM "shared"."scheduled_runs" WHERE "job" = '_recording_began:document_reminders');
