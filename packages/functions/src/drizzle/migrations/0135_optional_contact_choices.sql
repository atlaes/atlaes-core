-- Launch handover ch. 10, "Optional invitations and scheduling": what a
-- client said about optional e-mails, for all their claims. Rows are only
-- added; the newest one counts. No row means "not asked", and nothing
-- optional is sent. Nothing is written for existing clients.
CREATE TABLE IF NOT EXISTS "claims"."optional_contact_choices" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "shared"."users"("id") ON DELETE CASCADE,
  "choice" varchar(12) NOT NULL,
  "source" varchar(30) NOT NULL,
  -- The wording the client agreed to; a permission without it is refused.
  "text_version" varchar(60),
  "note" text,
  "created_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "optional_contact_choices_text_chk" CHECK ("choice" <> 'given' OR "text_version" IS NOT NULL)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "optional_contact_choices_user_idx" ON "claims"."optional_contact_choices" ("user_id", "created_at");
