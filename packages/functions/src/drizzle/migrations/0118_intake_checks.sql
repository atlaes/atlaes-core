-- Intake checks (17 Dec list): one row per GPR claim started from now on.
-- A claim without a row was started before; none of the checks (national ID,
-- expired passport, PO box, state pension abroad) apply to it. The row also
-- keeps the answer to "Do you pay into the state pension system of ...?".
CREATE TABLE IF NOT EXISTS "claims"."intake_checks" (
  "claim_id" uuid PRIMARY KEY NOT NULL REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "local_pension" varchar(20),
  "local_pension_country" varchar(2),
  "answered_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
