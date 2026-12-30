import {
  date,
  index,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import type { EmployerScheme, EvidenceStatus } from '../../utils/employers';
import { employers, shared, users } from './shared';

/**
 * What is known about the pension scheme of an employer in the directory
 * (migration 0091, handover v1.2 ch. 10). Evidence about the employer, not
 * about a client: it proves no entitlement and allows no e-mail. Entries
 * are withdrawn, never changed or deleted.
 */
export const employerSchemeEvidence = shared.table(
  'employer_scheme_evidence',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    employerId: uuid('employer_id')
      .notNull()
      .references(() => employers.id, { onDelete: 'cascade' }),
    scheme: varchar('scheme', { length: 30 }).notNull().$type<EmployerScheme>(),
    // The provider or fund, e.g. "ZVK Köln".
    schemeName: varchar('scheme_name', { length: 255 }),
    status: varchar('status', { length: 10 }).notNull().$type<EvidenceStatus>(),
    source: varchar('source', { length: 500 }).notNull(),
    verifiedOn: date('verified_on').notNull(),
    note: text('note'),
    recordedBy: uuid('recorded_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
    withdrawnBy: uuid('withdrawn_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    withdrawnReason: text('withdrawn_reason'),
  },
  (t) => ({
    employerIdx: index('employer_scheme_evidence_employer_idx').on(
      t.employerId,
      t.createdAt
    ),
  })
);
