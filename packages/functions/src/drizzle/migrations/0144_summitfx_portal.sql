-- Portal of the payment provider's operator (launch task 114): who may sign
-- in, and what they recorded per payout. Six new tables; no payout, claim or
-- account that exists changes. No account number is stored in any of them.
-- Idempotent.
CREATE TABLE IF NOT EXISTS "claims"."summitfx_operators" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"invited_by" uuid,
	"invited_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_by" uuid,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."summitfx_setups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid NOT NULL,
	"release_id" uuid NOT NULL,
	"instruction_version" integer NOT NULL,
	"set_up_by" uuid,
	"set_up_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."summitfx_bookings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid NOT NULL,
	"release_id" uuid NOT NULL,
	"instruction_version" integer NOT NULL,
	"booked_on" date NOT NULL,
	"total_eur" numeric(12, 2) NOT NULL,
	"booked_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by" uuid,
	"void_reason" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."summitfx_allocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_id" uuid NOT NULL,
	"payout_line_id" uuid NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"paid_on" date NOT NULL,
	"paid_at" timestamp with time zone,
	"active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."summitfx_dispatches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid NOT NULL,
	"release_id" uuid NOT NULL,
	"instruction_version" integer NOT NULL,
	"booking_id" uuid NOT NULL,
	"amount_eur" numeric(12, 2) NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"currency" varchar(3) NOT NULL,
	"sent_on" date NOT NULL,
	"expected_arrival" date,
	"operator_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."summitfx_questions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid NOT NULL,
	"release_id" uuid NOT NULL,
	"instruction_version" integer NOT NULL,
	"message" text NOT NULL,
	"asked_by" uuid,
	"asked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answer" text,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."summitfx_operators" ADD CONSTRAINT "summitfx_operators_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "shared"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."summitfx_operators" ADD CONSTRAINT "summitfx_operators_invited_by_fk" FOREIGN KEY ("invited_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."summitfx_operators" ADD CONSTRAINT "summitfx_operators_removed_by_fk" FOREIGN KEY ("removed_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."summitfx_setups" ADD CONSTRAINT "summitfx_setups_claim_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."summitfx_setups" ADD CONSTRAINT "summitfx_setups_release_id_fk" FOREIGN KEY ("release_id") REFERENCES "claims"."payout_releases"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."summitfx_setups" ADD CONSTRAINT "summitfx_setups_set_up_by_fk" FOREIGN KEY ("set_up_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."summitfx_bookings" ADD CONSTRAINT "summitfx_bookings_claim_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."summitfx_bookings" ADD CONSTRAINT "summitfx_bookings_release_id_fk" FOREIGN KEY ("release_id") REFERENCES "claims"."payout_releases"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."summitfx_bookings" ADD CONSTRAINT "summitfx_bookings_booked_by_fk" FOREIGN KEY ("booked_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."summitfx_bookings" ADD CONSTRAINT "summitfx_bookings_voided_by_fk" FOREIGN KEY ("voided_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."summitfx_dispatches" ADD CONSTRAINT "summitfx_dispatches_claim_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."summitfx_dispatches" ADD CONSTRAINT "summitfx_dispatches_release_id_fk" FOREIGN KEY ("release_id") REFERENCES "claims"."payout_releases"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."summitfx_dispatches" ADD CONSTRAINT "summitfx_dispatches_operator_id_fk" FOREIGN KEY ("operator_id") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."summitfx_questions" ADD CONSTRAINT "summitfx_questions_claim_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."summitfx_questions" ADD CONSTRAINT "summitfx_questions_release_id_fk" FOREIGN KEY ("release_id") REFERENCES "claims"."payout_releases"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."summitfx_questions" ADD CONSTRAINT "summitfx_questions_asked_by_fk" FOREIGN KEY ("asked_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."summitfx_questions" ADD CONSTRAINT "summitfx_questions_resolved_by_fk" FOREIGN KEY ("resolved_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."summitfx_allocations" ADD CONSTRAINT "summitfx_allocations_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "claims"."summitfx_bookings"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."summitfx_dispatches" ADD CONSTRAINT "summitfx_dispatches_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "claims"."summitfx_bookings"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "summitfx_operators_user_uq" ON "claims"."summitfx_operators" ("user_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "summitfx_setups_version_uq" ON "claims"."summitfx_setups" ("release_id","instruction_version");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "summitfx_bookings_live_uq" ON "claims"."summitfx_bookings" ("release_id") WHERE "voided_at" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "summitfx_allocations_live_uq" ON "claims"."summitfx_allocations" ("payout_line_id") WHERE "active";
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "summitfx_allocations_booking_idx" ON "claims"."summitfx_allocations" ("booking_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "summitfx_dispatches_operator_idx" ON "claims"."summitfx_dispatches" ("operator_id","sent_on");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "summitfx_dispatches_release_idx" ON "claims"."summitfx_dispatches" ("release_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "summitfx_questions_open_uq" ON "claims"."summitfx_questions" ("release_id") WHERE "resolved_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "summitfx_questions_release_idx" ON "claims"."summitfx_questions" ("release_id","asked_at");
