-- Service and referral events (handover v1.2 ch. 10 "Capture from launch,
-- report after launch"). Written by services/service-events.ts only. New
-- table, nothing is filled in for older claims. Idempotent.
CREATE TABLE IF NOT EXISTS "shared"."service_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event" varchar(40) NOT NULL,
	"dedupe_key" varchar(250) NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"user_id" uuid,
	"service" varchar(30),
	"claim_id" uuid,
	"origin_service" varchar(30),
	"origin_claim_id" uuid,
	"route" varchar(10),
	"source" varchar(60) NOT NULL,
	"result" varchar(40),
	"amount_cents" bigint,
	"currency" varchar(3),
	"reference" varchar(100),
	"actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."service_events" ADD CONSTRAINT "service_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."service_events" ADD CONSTRAINT "service_events_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."service_events" ADD CONSTRAINT "service_events_origin_claim_id_claims_id_fk" FOREIGN KEY ("origin_claim_id") REFERENCES "claims"."claims"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."service_events" ADD CONSTRAINT "service_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."service_events" ADD CONSTRAINT "service_events_amount_check" CHECK (("amount_cents" IS NULL) = ("currency" IS NULL));
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "service_events_dedupe_uq" ON "shared"."service_events" ("dedupe_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "service_events_user_idx" ON "shared"."service_events" ("user_id","occurred_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "service_events_event_idx" ON "shared"."service_events" ("event","occurred_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "service_events_claim_idx" ON "shared"."service_events" ("claim_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "service_events_origin_claim_idx" ON "shared"."service_events" ("origin_claim_id");
