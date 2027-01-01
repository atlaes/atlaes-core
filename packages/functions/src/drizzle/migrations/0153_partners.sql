-- Partners in the database (launch task 138): the fixed list of the code with
-- its links, placements, sources and websites; the agreed terms (empty: they
-- are not known yet); and the hold on a disputed introduction. Four new
-- tables. No lead, account, claim or introduction changes. Safe to run twice:
-- what a manager edited or removed stays as it is.
CREATE TABLE IF NOT EXISTS "shared"."partners" (
	"id" varchar(40) PRIMARY KEY NOT NULL,
	"label" varchar(100) NOT NULL,
	"kind" varchar(10) NOT NULL,
	"inactive_since" timestamp with time zone,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "shared"."partner_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" varchar(20) NOT NULL,
	"value" varchar(255) NOT NULL,
	"medium" varchar(255) DEFAULT '' NOT NULL,
	"partner" varchar(40) NOT NULL,
	"placement" varchar(100) NOT NULL,
	"review" varchar(300),
	"removed_at" timestamp with time zone,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "shared"."partner_terms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"partner" varchar(40) NOT NULL,
	"placement" varchar(100),
	"rate_percent" numeric(5, 2),
	"rate_eur" numeric(10, 2),
	"counted_event" varchar(20),
	"starts_on" date,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"withdrawn_by" uuid,
	"withdrawn_reason" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "claims"."partner_holds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"source" varchar(10) NOT NULL,
	"opened_by" uuid,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	"resolution" text,
	"counts" varchar(10)
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."partners" ADD CONSTRAINT "partners_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."partners" ADD CONSTRAINT "partners_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."partner_links" ADD CONSTRAINT "partner_links_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."partner_terms" ADD CONSTRAINT "partner_terms_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."partner_terms" ADD CONSTRAINT "partner_terms_withdrawn_by_users_id_fk" FOREIGN KEY ("withdrawn_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."partner_holds" ADD CONSTRAINT "partner_holds_opened_by_users_id_fk" FOREIGN KEY ("opened_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."partner_holds" ADD CONSTRAINT "partner_holds_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."partner_links" ADD CONSTRAINT "partner_links_partner_partners_id_fk" FOREIGN KEY ("partner") REFERENCES "shared"."partners"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shared"."partner_terms" ADD CONSTRAINT "partner_terms_partner_partners_id_fk" FOREIGN KEY ("partner") REFERENCES "shared"."partners"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."partner_holds" ADD CONSTRAINT "partner_holds_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "partner_links_value_uq" ON "shared"."partner_links" ("kind","value","medium");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "partner_terms_partner_idx" ON "shared"."partner_terms" ("partner");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "partner_holds_open_uq" ON "claims"."partner_holds" ("claim_id") WHERE "resolved_at" is null;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "partner_holds_claim_idx" ON "claims"."partner_holds" ("claim_id");
--> statement-breakpoint
INSERT INTO "shared"."partners" ("id", "label", "kind") VALUES
	('simplegermany', 'Simple Germany', 'paid'),
	('allaboutberlin', 'All About Berlin', 'paid'),
	('globepravasi', 'Globe Pravasi', 'paid'),
	('vanakkamgermany', 'Vanakkam Germany', 'paid'),
	('mylifeingermany', 'My Life in Germany', 'track'),
	('phoebe', 'Phoebe', 'paid'),
	('creet', 'Creet', 'paid'),
	('settleinberlin', 'Settle In Berlin', 'paid'),
	('expatsnetwork', 'Expats network', 'paid'),
	('philippinenurses', 'Philippine Nurses Germany', 'paid'),
	('afarly', 'Afarly', 'paid'),
	('dvag', 'Valladolid (DVAG)', 'manual'),
	('expatica', 'Expatica', 'track'),
	('iamexpat', 'IamExpat', 'track'),
	('projektnjemacka', 'Projekt Njemačka', 'track')
ON CONFLICT ("id") DO NOTHING;
--> statement-breakpoint
INSERT INTO "shared"."partner_links" ("kind", "value", "medium", "partner", "placement", "review") VALUES
	('entry_path', '/Simple_Germany', '', 'simplegermany', 'simplegermany-cpc', NULL),
	('entry_path', '/simple_germany_blog', '', 'simplegermany', 'simplegermany-blog', NULL),
	('entry_path', '/simple_germany_youtube', '', 'simplegermany', 'simplegermany-youtube', NULL),
	('entry_path', '/globepravasi', '', 'globepravasi', 'globepravasi', NULL),
	('entry_path', '/vg', '', 'vanakkamgermany', 'vg-youtube', NULL),
	('entry_path', '/mlg', '', 'mylifeingermany', 'mlg-blog', NULL),
	('entry_path', '/phoebe-ig', '', 'phoebe', 'phoebe-instagram', NULL),
	('entry_path', '/phoebe-yt', '', 'phoebe', 'phoebe-youtube', NULL),
	('entry_path', '/expats', '', 'expatsnetwork', 'berlinexpats', NULL),
	('placement', 'simplegermany', '', 'simplegermany', 'simplegermany', NULL),
	('placement', 'aab', '', 'allaboutberlin', 'aab', NULL),
	('placement', 'allaboutberlin', '', 'allaboutberlin', 'allaboutberlin', NULL),
	('placement', 'globepravasi', '', 'globepravasi', 'globepravasi', NULL),
	('placement', 'vg', '', 'vanakkamgermany', 'vg', NULL),
	('placement', 'mlg', '', 'mylifeingermany', 'mlg', NULL),
	('placement', 'phoebe', '', 'phoebe', 'phoebe', NULL),
	('placement', 'creet', '', 'creet', 'creet', NULL),
	('placement', 'refundsib', '', 'settleinberlin', 'refundsib', NULL),
	('placement', 'settleinberlin', '', 'settleinberlin', 'settleinberlin', NULL),
	('placement', 'png', '', 'philippinenurses', 'png', NULL),
	('placement', 'afarly', '', 'afarly', 'afarly', NULL),
	('utm_source_medium', 'simplegermany', 'cpc', 'simplegermany', 'simplegermany-cpc', NULL),
	('utm_source_medium', 'simplegermany', 'blog', 'simplegermany', 'simplegermany-blog', NULL),
	('utm_source_medium', 'simplegermany', 'youtube', 'simplegermany', 'simplegermany-youtube', NULL),
	('utm_source_medium', 'phoebe', 'instagram', 'phoebe', 'phoebe-instagram', NULL),
	('utm_source_medium', 'phoebe', 'youtube', 'phoebe', 'phoebe-youtube', NULL),
	('utm_source', 'simplegermany', '', 'simplegermany', 'simplegermany-cpc', NULL),
	('utm_source', 'allaboutberlin', '', 'allaboutberlin', 'aab', NULL),
	('utm_source', 'aab', '', 'allaboutberlin', 'aab', NULL),
	('utm_source', 'globepravasi', '', 'globepravasi', 'globepravasi', NULL),
	('utm_source', 'pravasi', '', 'globepravasi', 'globepravasi', NULL),
	('utm_source', 'vg', '', 'vanakkamgermany', 'vg-youtube', NULL),
	('utm_source', 'vanakkamgermany', '', 'vanakkamgermany', 'vg-youtube', NULL),
	('utm_source', 'mlg', '', 'mylifeingermany', 'mlg-blog', NULL),
	('utm_source', 'phoebe', '', 'phoebe', 'phoebe', NULL),
	('utm_source', 'creet', '', 'creet', 'creet', NULL),
	('utm_source', 'creed', '', 'creet', 'creet', NULL),
	('utm_source', 'berlinexpats', '', 'expatsnetwork', 'berlinexpats', NULL),
	('utm_source', 'stuttgartexpats', '', 'expatsnetwork', 'stuttgartexpats', NULL),
	('utm_source', 'png', '', 'philippinenurses', 'png', NULL),
	('utm_source', 'settleinberlin', '', 'settleinberlin', 'settleinberlin', NULL),
	('utm_source', 'sib', '', 'settleinberlin', 'settleinberlin', NULL),
	('utm_source', 'afarly', '', 'afarly', 'afarly', NULL),
	('utm_source', 'expatica', '', 'expatica', 'expatica', NULL),
	('utm_source', 'iamexpat', '', 'iamexpat', 'iamexpat', NULL),
	('utm_source', 'projektnjemacka', '', 'projektnjemacka', 'projektnjemacka', NULL),
	('landing_page', '/phoebe', '', 'phoebe', 'phoebe-page', NULL),
	('landing_page', '/creet', '', 'creet', 'creet-page', NULL),
	('landing_page', '/refundsib', '', 'settleinberlin', 'refundsib-page', NULL),
	('referrer_domain', 'simplegermany.com', '', 'simplegermany', 'simplegermany-untagged', 'Untagged link from simplegermany.com'),
	('referrer_domain', 'allaboutberlin.com', '', 'allaboutberlin', 'aab-untagged', 'Untagged link from allaboutberlin.com'),
	('referrer_domain', 'iamexpat.de', '', 'iamexpat', 'iamexpat', NULL),
	('referrer_domain', 'iamexpat.com', '', 'iamexpat', 'iamexpat', NULL),
	('referrer_domain', 'projektnjemacka.com', '', 'projektnjemacka', 'projektnjemacka', NULL),
	('referrer_domain', 'expatica.com', '', 'expatica', 'expatica', NULL)
ON CONFLICT ("kind", "value", "medium") DO NOTHING;
