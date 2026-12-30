import {
  pgSchema,
  uuid,
  varchar,
  boolean,
  timestamp,
  jsonb,
  text,
  integer,
  decimal,
  date,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';

export const shared = pgSchema('shared');

export const users = shared.table('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: varchar('email', { length: 255 }).unique().notNull(),
  emailVerified: boolean('email_verified').default(false),
  passwordHash: varchar('password_hash', { length: 255 }),
  authProvider: varchar('auth_provider', { length: 50 }),
  authProviderId: varchar('auth_provider_id', { length: 255 }),
  mfaEnabled: boolean('mfa_enabled').default(false),
  mfaSecret: varchar('mfa_secret', { length: 255 }),
  role: varchar('role', { length: 20 }).default('user'),
  // Logout: refresh tokens issued before this are refused (0038).
  sessionsRevokedAt: timestamp('sessions_revoked_at', { withTimezone: true }),
  // Referral partner the account came through (services/partners.ts,
  // migration 0040). Set once, never overwritten; staff corrections are
  // audited (partner_attribution_corrected).
  partner: varchar('partner', { length: 40 }),
  // Placement within the partner and the evidence behind the credit:
  // { touches, resolution } (services/partner-attribution.ts, 0043).
  placement: varchar('placement', { length: 100 }),
  attribution: jsonb('attribution'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

export const profiles = shared.table('profiles', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  firstName: varchar('first_name', { length: 100 }).notNull(),
  lastName: varchar('last_name', { length: 100 }).notNull(),
  dateOfBirth: date('date_of_birth'),
  nationality: varchar('nationality', { length: 2 }),
  phone: varchar('phone', { length: 20 }),
  addressLine1: varchar('address_line1', { length: 255 }),
  addressLine2: varchar('address_line2', { length: 255 }),
  city: varchar('city', { length: 100 }),
  postalCode: varchar('postal_code', { length: 20 }),
  country: varchar('country', { length: 2 }),
  metadata: jsonb('metadata').default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
});

export const documents = shared.table('documents', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  fileName: varchar('file_name', { length: 255 }).notNull(),
  fileType: varchar('file_type', { length: 50 }).notNull(),
  fileSize: integer('file_size').notNull(),
  s3Key: varchar('s3_key', { length: 500 }).notNull(),
  documentType: varchar('document_type', { length: 50 }), // 'passport', 'payslip', 'vbl_letter', etc.
  ocrData: jsonb('ocr_data'),
  ocrConfidence: decimal('ocr_confidence', { precision: 3, scale: 2 }),
  status: varchar('status', { length: 50 }).default('pending'), // 'pending', 'processing', 'completed', 'failed'
  retentionPolicy: varchar('retention_policy', { length: 20 }).default(
    'permanent'
  ), // 'permanent', 'temporary'
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  // The automatic check could not confirm the file and the client went on
  // (migration 0083, services/unchecked-uploads); cleared by checkedAt.
  uncheckedReason: varchar('unchecked_reason', { length: 40 }),
  checkedAt: timestamp('checked_at', { withTimezone: true }),
  checkedBy: uuid('checked_by').references(() => users.id, {
    onDelete: 'set null',
  }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
});

export const signatures = shared.table('signatures', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  signatureData: text('signature_data').notNull(), // Base64 encoded PNG
  s3Key: varchar('s3_key', { length: 500 }),
  isActive: boolean('is_active').default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
});

/**
 * Sign-in links already used (utils/link-tokens.ts): one row per link
 * (`jti` of its token), kept until the link would have expired anyway.
 */
export const usedLinkTokens = shared.table('used_link_tokens', {
  jti: varchar('jti', { length: 64 }).primaryKey(),
  usedAt: timestamp('used_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
});

export const auditLogs = shared.table('audit_logs', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').references(() => users.id),
  action: varchar('action', { length: 100 }).notNull(),
  resource: varchar('resource', { length: 100 }),
  resourceId: uuid('resource_id'),
  details: jsonb('details'),
  ipAddress: varchar('ip_address', { length: 45 }),
  userAgent: text('user_agent'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
});

// Partner introductions known before (or apart from) a visit to the site:
// staff records (an All About Berlin e-mail, an Afarly case) and rows of the
// old Wix-era Leads / V0900 / Wegzug sheets. Keyed by e-mail; an account
// with that e-mail takes the earliest one (services/partners.ts). Imported
// rows keep their sheet identity in legacy_id, so a re-import adds nothing.
// Johannes, 16 Dec 2026, § 3 and § 5.3 (0045).
export const partnerIntroductions = shared.table('partner_introductions', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: varchar('email', { length: 255 }).notNull(),
  partner: varchar('partner', { length: 40 }),
  placement: varchar('placement', { length: 100 }),
  // email | partner_case | manual (staff) · legacy_lead | legacy_guide (import)
  channel: varchar('channel', { length: 30 }).notNull(),
  source: varchar('source', { length: 20 }).notNull(), // staff | legacy_import
  introducedAt: timestamp('introduced_at', { withTimezone: true }).notNull(),
  // Shared reference the partner can reconcile by (AAB-E-001, Afarly case).
  reference: varchar('reference', { length: 100 }),
  legacyId: varchar('legacy_id', { length: 120 }),
  // { touch, resolution } for imported rows; the evidence text for staff.
  attribution: jsonb('attribution'),
  evidence: text('evidence'),
  createdBy: uuid('created_by'),
  userId: uuid('user_id').references(() => users.id),
  appliedAt: timestamp('applied_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
});

// Partner law firms that handle claims routed with handling_route =
// 'law_firm'. The data model allows many firms; the UI assumes one
// (Vividius, seeded by migration 0010) for now.
export const lawFirms = shared.table('law_firms', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  contactEmail: varchar('contact_email', { length: 255 }),
  // On file for admins only. Nothing is sent here: the platform does not
  // e-mail the firm on its own (services/email.ts).
  notificationEmail: varchar('notification_email', { length: 255 }),
  street: varchar('street', { length: 255 }),
  postalCode: varchar('postal_code', { length: 20 }),
  city: varchar('city', { length: 100 }),
  country: varchar('country', { length: 2 }).default('DE'),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
});

// Which users belong to which firm. A user belongs to at most one firm
// (unique user_id); users with a membership carry role = 'law_firm'.
// Created by ops from the admin only — never by email domain.
export const LAW_FIRM_MEMBER_ROLES = ['member', 'firm_admin'] as const;
export type LawFirmMemberRole = (typeof LAW_FIRM_MEMBER_ROLES)[number];

// What one person at the firm may use in the portal (0064). Independent of
// each other and of the role; `payouts` is meant for one named person.
export const LAW_FIRM_RIGHTS = [
  'filing', // released cases, pack download, posting date
  'letters', // DRV letters and Bescheide
  'statements', // bank statement upload, incoming funds
  'payouts', // payout queue, transfers, payout documents
] as const;
export type LawFirmRight = (typeof LAW_FIRM_RIGHTS)[number];
export type LawFirmRights = Record<LawFirmRight, boolean>;

export const lawFirmMembers = shared.table('law_firm_members', {
  id: uuid('id').defaultRandom().primaryKey(),
  lawFirmId: uuid('law_firm_id')
    .notNull()
    .references(() => lawFirms.id),
  userId: uuid('user_id')
    .notNull()
    .unique()
    .references(() => users.id),
  role: varchar('role', { length: 20 }).notNull().default('member'),
  rightFiling: boolean('right_filing').notNull().default(true),
  rightLetters: boolean('right_letters').notNull().default(true),
  rightStatements: boolean('right_statements').notNull().default(true),
  rightPayouts: boolean('right_payouts').notNull().default(false),
  invitedBy: uuid('invited_by').references(() => users.id),
  active: boolean('active').notNull().default(true),
  // Set on the member's first magic-link sign-in; null = invited, not in yet.
  firstSignInAt: timestamp('first_sign_in_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
});

// Relations
export const usersRelations = relations(users, ({ one, many }) => ({
  profile: one(profiles),
  documents: many(documents),
  signatures: many(signatures),
  auditLogs: many(auditLogs),
}));

export const profilesRelations = relations(profiles, ({ one }) => ({
  user: one(users, {
    fields: [profiles.userId],
    references: [users.id],
  }),
}));

export const documentsRelations = relations(documents, ({ one }) => ({
  user: one(users, {
    fields: [documents.userId],
    references: [users.id],
  }),
}));

export const signaturesRelations = relations(signatures, ({ one }) => ({
  user: one(users, {
    fields: [signatures.userId],
    references: [users.id],
  }),
}));

export const auditLogsRelations = relations(auditLogs, ({ one }) => ({
  user: one(users, {
    fields: [auditLogs.userId],
    references: [users.id],
  }),
}));

export const lawFirmsRelations = relations(lawFirms, ({ many }) => ({
  members: many(lawFirmMembers),
}));

export const lawFirmMembersRelations = relations(lawFirmMembers, ({ one }) => ({
  firm: one(lawFirms, {
    fields: [lawFirmMembers.lawFirmId],
    references: [lawFirms.id],
  }),
  user: one(users, {
    fields: [lawFirmMembers.userId],
    references: [users.id],
  }),
}));

/**
 * Employer directory (migration 0062): suggestions for the employer
 * question of the GPR and CompanyPension intake. Claims store the name as
 * text and never reference a row here; a listed employer is no evidence of
 * pension entitlement.
 */
export const employers = shared.table(
  'employers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: varchar('name', { length: 255 }).notNull(),
    cityHint: varchar('city_hint', { length: 100 }),
    /** Other names the employer is found by. */
    aliases: text('aliases')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** Type (utils/employers.ts); null = not recorded. */
    kind: varchar('kind', { length: 30 }),
    /** Id in the client's file, for a repeat import (migration 0091). */
    seedId: varchar('seed_id', { length: 100 }),
    /** Name in that file, kept when staff rename the entry. */
    seedName: varchar('seed_name', { length: 255 }),
    /** Set when staff add or change the entry: imports then leave it. */
    staffEditedAt: timestamp('staff_edited_at', { withTimezone: true }),
    /** False hides it from the suggestions. */
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => ({
    nameIdx: uniqueIndex('employers_name_idx').on(sql`lower(${t.name})`),
    seedIdIdx: uniqueIndex('employers_seed_id_uq').on(t.seedId),
  })
);
