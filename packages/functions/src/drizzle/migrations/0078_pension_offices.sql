-- Pension office directory and the contact per case (handover v1.2 ch. 04).
-- The directory starts with the 16 offices of the DRV register, without
-- numbers or hours: staff enter and verify those. Idempotent; a second run
-- adds no office whose code is there already, whatever its name is now.
CREATE TABLE IF NOT EXISTS "shared"."pension_offices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" varchar(10),
	"name" varchar(255) NOT NULL,
	"hotline" varchar(60),
	"phone_hours" text,
	"notes" text,
	"active" boolean DEFAULT true NOT NULL,
	"verified_at" timestamp with time zone,
	"verified_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."office_case_contacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid NOT NULL,
	"office" varchar(255),
	"name" varchar(200),
	"direct_line" varchar(60),
	"extension" varchar(20),
	"source" varchar(10) NOT NULL,
	"letter_id" uuid,
	"contact_id" uuid,
	"event_date" date NOT NULL,
	"confirmed_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."pension_offices" ADD CONSTRAINT "pension_offices_verified_by_users_id_fk" FOREIGN KEY ("verified_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."office_case_contacts" ADD CONSTRAINT "office_case_contacts_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."office_case_contacts" ADD CONSTRAINT "office_case_contacts_letter_id_law_firm_letters_id_fk" FOREIGN KEY ("letter_id") REFERENCES "claims"."law_firm_letters"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."office_case_contacts" ADD CONSTRAINT "office_case_contacts_contact_id_client_contact_log_id_fk" FOREIGN KEY ("contact_id") REFERENCES "claims"."client_contact_log"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."office_case_contacts" ADD CONSTRAINT "office_case_contacts_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "pension_offices_name_uq" ON "shared"."pension_offices" ("name");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "pension_offices_code_uq" ON "shared"."pension_offices" ("code");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "office_case_contacts_claim_idx" ON "claims"."office_case_contacts" ("claim_id","event_date");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "office_case_contacts_letter_uq" ON "claims"."office_case_contacts" ("claim_id","letter_id");
--> statement-breakpoint
INSERT INTO "shared"."pension_offices" ("code", "name") VALUES
	('NORD', 'Deutsche Rentenversicherung Nord'),
	('MD', 'Deutsche Rentenversicherung Mitteldeutschland'),
	('BSH', 'Deutsche Rentenversicherung Braunschweig-Hannover'),
	('WF', 'Deutsche Rentenversicherung Westfalen'),
	('HE', 'Deutsche Rentenversicherung Hessen'),
	('RHL', 'Deutsche Rentenversicherung Rheinland'),
	('BS', 'Deutsche Rentenversicherung Bayern Süd'),
	('RLP', 'Deutsche Rentenversicherung Rheinland-Pfalz'),
	('SL', 'Deutsche Rentenversicherung Saarland'),
	('NB', 'Deutsche Rentenversicherung Nordbayern'),
	('SCHW', 'Deutsche Rentenversicherung Schwaben'),
	('BW', 'Deutsche Rentenversicherung Baden-Württemberg'),
	('BB', 'Deutsche Rentenversicherung Berlin-Brandenburg'),
	('OLB', 'Deutsche Rentenversicherung Oldenburg-Bremen'),
	('KBS', 'Deutsche Rentenversicherung Knappschaft-Bahn-See'),
	('BUND', 'Deutsche Rentenversicherung Bund')
ON CONFLICT DO NOTHING;
