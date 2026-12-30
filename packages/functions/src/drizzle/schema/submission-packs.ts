import {
  integer,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { lawFirms, users } from './shared';
import { claims, claimsTable } from './claims';

/** Why a pack was replaced or taken back. */
export const PACK_SUPERSEDE_REASONS = [
  'reference_changed',
  'pack_reset',
  'release_withdrawn',
  'route_changed',
] as const;
export type PackSupersedeReason = (typeof PACK_SUPERSEDE_REASONS)[number];

/**
 * The packs built for the law firm, one row per file (migration 0088,
 * launch handover ch. 11). `claims.submission_pack_s3_key` still names the
 * current file; the row without `superseded_at` is the same one. Written
 * through services/pack-versions.ts only. Packs of the direct route are not
 * in here.
 */
export const submissionPackVersions = claims.table(
  'submission_pack_versions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    lawFirmId: uuid('law_firm_id').references(() => lawFirms.id, {
      onDelete: 'set null',
    }),
    // 1, 2, 3 … per claim; never used twice.
    version: integer('version').notNull(),
    s3Key: varchar('s3_key', { length: 500 }).notNull(),
    // As printed in the pack.
    lawFirmRef: varchar('law_firm_ref', { length: 100 }),
    manifest: jsonb('manifest'),
    generatedAt: timestamp('generated_at', { withTimezone: true }).notNull(),
    generatedBy: uuid('generated_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    // Handed to the firm. Each fetch of the file is an audit row.
    firstDownloadedAt: timestamp('first_downloaded_at', { withTimezone: true }),
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
    supersededBy: uuid('superseded_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    supersededReason: varchar('superseded_reason', {
      length: 30,
    }).$type<PackSupersedeReason>(),
    supersededNote: text('superseded_note'),
    // Set on the version the firm posted; the posting date is on the claim.
    postedRecordedAt: timestamp('posted_recorded_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    versionUq: uniqueIndex('submission_pack_versions_claim_version_uq').on(
      t.claimId,
      t.version
    ),
    keyUq: uniqueIndex('submission_pack_versions_claim_key_uq').on(
      t.claimId,
      t.s3Key
    ),
    currentUq: uniqueIndex('submission_pack_versions_current_uq')
      .on(t.claimId)
      .where(sql`${t.supersededAt} is null`),
  })
);

export type PackVersionRow = typeof submissionPackVersions.$inferSelect;
