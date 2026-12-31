-- Launch handover ch. 10: planned and sent optional e-mails (company
-- pension, income tax, referral). One row per occasion; the first due date
-- stays, a later one is kept beside it with its reason. Empty until the
-- e-mails themselves are built.
CREATE TABLE IF NOT EXISTS "claims"."optional_emails" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "shared"."users"("id") ON DELETE CASCADE,
  "claim_id" uuid REFERENCES "claims"."claims"("id") ON DELETE SET NULL,
  "kind" varchar(30) NOT NULL,
  "dedupe_key" varchar(200) NOT NULL,
  "due_on" date NOT NULL,
  "planned_on" date NOT NULL,
  "moved_reason" varchar(20),
  "status" varchar(10) DEFAULT 'planned' NOT NULL,
  "cancel_reason" varchar(200),
  "permission_id" uuid REFERENCES "claims"."optional_contact_choices"("id") ON DELETE SET NULL,
  "text_version" varchar(60),
  "attempts" integer DEFAULT 0 NOT NULL,
  "sending_at" timestamp with time zone,
  "sent_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "optional_emails_dedupe_uq" ON "claims"."optional_emails" ("dedupe_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "optional_emails_user_idx" ON "claims"."optional_emails" ("user_id", "status");
