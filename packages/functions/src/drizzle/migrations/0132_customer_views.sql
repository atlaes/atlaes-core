-- Launch handover ch. 02 "View as customer": every start of the read-only
-- staff view of one claim (viewer, claim, time). Only hashes of the one-time
-- code and of the access are kept. Nothing is created for existing cases.
CREATE TABLE IF NOT EXISTS "claims"."customer_views" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "claim_id" uuid NOT NULL REFERENCES "claims"."claims"("id") ON DELETE CASCADE,
  "client_user_id" uuid NOT NULL REFERENCES "shared"."users"("id") ON DELETE CASCADE,
  "viewer_id" uuid REFERENCES "shared"."users"("id") ON DELETE SET NULL,
  "code_hash" varchar(64) NOT NULL,
  "token_hash" varchar(64),
  "started_at" timestamp with time zone DEFAULT now() NOT NULL,
  "opened_at" timestamp with time zone,
  "expires_at" timestamp with time zone NOT NULL,
  "ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "customer_views_code_uq" ON "claims"."customer_views" ("code_hash");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "customer_views_token_uq" ON "claims"."customer_views" ("token_hash");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "customer_views_started_idx" ON "claims"."customer_views" ("started_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "customer_views_claim_idx" ON "claims"."customer_views" ("claim_id");
