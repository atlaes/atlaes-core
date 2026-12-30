-- Every submission pack the law firm got, as a numbered version (launch
-- handover v1.2 ch. 11 and ch. 03): which file, with which Aktenzeichen,
-- what it contained, when the firm got it, why it was replaced and which
-- one was posted. The claim keeps pointing at the current file; nothing on
-- existing claims changes. New table and a copy of what is known today.
-- Idempotent.
CREATE TABLE IF NOT EXISTS "claims"."submission_pack_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid NOT NULL,
	"law_firm_id" uuid,
	"version" integer NOT NULL,
	"s3_key" varchar(500) NOT NULL,
	"law_firm_ref" varchar(100),
	"manifest" jsonb,
	"generated_at" timestamp with time zone NOT NULL,
	"generated_by" uuid,
	"first_downloaded_at" timestamp with time zone,
	"superseded_at" timestamp with time zone,
	"superseded_by" uuid,
	"superseded_reason" varchar(30),
	"superseded_note" text,
	"posted_recorded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."submission_pack_versions" ADD CONSTRAINT "submission_pack_versions_claim_id_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "claims"."claims"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."submission_pack_versions" ADD CONSTRAINT "submission_pack_versions_law_firm_id_law_firms_id_fk" FOREIGN KEY ("law_firm_id") REFERENCES "shared"."law_firms"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."submission_pack_versions" ADD CONSTRAINT "submission_pack_versions_generated_by_users_id_fk" FOREIGN KEY ("generated_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "claims"."submission_pack_versions" ADD CONSTRAINT "submission_pack_versions_superseded_by_users_id_fk" FOREIGN KEY ("superseded_by") REFERENCES "shared"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "submission_pack_versions_claim_version_uq" ON "claims"."submission_pack_versions" ("claim_id","version");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "submission_pack_versions_claim_key_uq" ON "claims"."submission_pack_versions" ("claim_id","s3_key");
--> statement-breakpoint
-- One pack at most is the current one.
CREATE UNIQUE INDEX IF NOT EXISTS "submission_pack_versions_current_uq" ON "claims"."submission_pack_versions" ("claim_id") WHERE "superseded_at" IS NULL;
--> statement-breakpoint
-- Packs replaced by a changed Aktenzeichen are named in the case history,
-- the current one on the claim. Packs discarded another way left no name.
INSERT INTO "claims"."submission_pack_versions"
	("claim_id", "law_firm_id", "version", "s3_key", "law_firm_ref", "manifest", "generated_at", "first_downloaded_at", "superseded_at", "superseded_reason", "posted_recorded_at")
SELECT p."claim_id", p."law_firm_id",
	row_number() OVER (PARTITION BY p."claim_id" ORDER BY p."superseded_at" NULLS LAST, p."generated_at"),
	p."s3_key", p."law_firm_ref", p."manifest", p."generated_at", p."first_downloaded_at", p."superseded_at", p."superseded_reason", p."posted_recorded_at"
FROM (
	SELECT DISTINCT ON (o."claim_id", o."s3_key") o.* FROM (
		SELECT c."id" AS "claim_id", c."law_firm_id",
			c."submission_pack_s3_key" AS "s3_key",
			left(c."law_firm_ref", 100) AS "law_firm_ref",
			c."submission_pack_manifest" AS "manifest",
			coalesce(c."submission_pack_generated_at", c."law_firm_downloaded_at", c."updated_at", now()) AS "generated_at",
			coalesce(greatest(c."law_firm_downloaded_at", c."submission_pack_generated_at"), c."updated_at", now()) AS "first_downloaded_at",
			NULL::timestamptz AS "superseded_at",
			NULL::varchar AS "superseded_reason",
			CASE WHEN c."law_firm_submitted_at" IS NOT NULL THEN coalesce(c."law_firm_submission_saved_at", c."law_firm_submitted_at") END AS "posted_recorded_at"
		FROM "claims"."claims" c
		WHERE c."submission_pack_s3_key" IS NOT NULL
			AND c."handling_route" = 'law_firm'
			AND coalesce(c."submission_pack_manifest"->>'route', '') <> 'direct'
		UNION ALL
		SELECT c."id", c."law_firm_id",
			w."metadata"->'supersededPack'->>'s3Key',
			left(w."metadata"->>'previousRef', 100),
			NULL::jsonb,
			coalesce((w."metadata"->'supersededPack'->>'generatedAt')::timestamptz, w."created_at"),
			coalesce((w."metadata"->'supersededPack'->>'generatedAt')::timestamptz, w."created_at"),
			w."created_at",
			'reference_changed',
			NULL::timestamptz
		FROM "claims"."claim_workflow_states" w
		JOIN "claims"."claims" c ON c."id" = w."claim_id"
		WHERE w."metadata"->'supersededPack'->>'s3Key' IS NOT NULL
	) o
	ORDER BY o."claim_id", o."s3_key", o."superseded_at" NULLS FIRST
) p
WHERE NOT EXISTS (
	SELECT 1 FROM "claims"."submission_pack_versions" v WHERE v."claim_id" = p."claim_id"
);
