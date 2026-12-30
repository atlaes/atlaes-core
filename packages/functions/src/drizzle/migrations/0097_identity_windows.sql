-- GPR, order first: one row per order for the identity step (handover v1.2
-- ch. 03, 03-10 to 03-12). When the "it's time to prepare" e-mail went out
-- and for which filing date, what the client answered to "Has anything
-- changed?", and when staff had checked a reported change. No rows are
-- written for orders that exist already: they keep the step as it is.
CREATE TABLE IF NOT EXISTS "claims"."identity_windows" (
  "claim_id" uuid PRIMARY KEY REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  -- It had to wait for its day: stored, so a new setting or an earlier date
  -- does not let it skip the questions.
  "waited" boolean DEFAULT false NOT NULL,
  "invited_at" timestamp with time zone,
  "invited_file_from" date,
  "answered_at" timestamp with time zone,
  "answered_file_from" date,
  "answers_version" varchar(40),
  "changes" jsonb,
  "checked_at" timestamp with time zone,
  "checked_by" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "check_note" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
