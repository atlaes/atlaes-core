/**
 * The text of a DRV letter page by page, its English working translation
 * and the check of the German original (0099), and what staff confirmed of
 * the values read from it (0100). Handover v1.2 ch. 05.
 *
 * Letters taken in before 0099 have no row in `letter_texts`; the rules
 * about translation do not apply to them.
 */

import {
  boolean,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import type { LetterReading } from '../../services/drv-letters/read-facts';
import { claims } from './claims';
import { lawFirmLetters } from './law-firm-letters';
import { users } from './shared';

export const TRANSLATION_STATUSES = [
  'waiting', // for the text, or for its turn
  'running',
  'done', // every page, nothing lost
  'incomplete', // a page is unreadable, or something is missing in it
  'failed', // no text or no translation at all
  'off', // translation is turned off: a German reader checks the original
] as const;
export type TranslationStatus = (typeof TRANSLATION_STATUSES)[number];

/** One page of the original; the text is empty when nothing could be read. */
export interface LetterTextPage {
  page: number;
  text: string;
}

export interface TranslatedPage {
  page: number;
  text: string;
  /** What is wrong with it, for staff; empty: complete. */
  problems: string[];
}

export const ORIGINAL_OUTCOMES = ['checked', 'legible_copy'] as const;
export type OriginalOutcome = (typeof ORIGINAL_OUTCOMES)[number];

export const letterTexts = claims.table(
  'letter_texts',
  {
    letterId: uuid('letter_id')
      .primaryKey()
      .references(() => lawFirmLetters.id, { onDelete: 'cascade' }),
    /** Null: not read yet. */
    pages: jsonb('pages').$type<LetterTextPage[]>(),
    /** Suggestions of the reading rules; never acted on by themselves. */
    reading: jsonb('reading').$type<LetterReading>(),
    /** Readings begun while there was no text yet: they are limited. */
    readAttempts: integer('read_attempts').notNull().default(0),
    /** Not read again by itself before this. */
    readAfter: timestamp('read_after', { withTimezone: true }),
    /**
     * The check of the original was already the rule when the letter came
     * in. Never set afterwards: older letters are not held up by it.
     */
    checkRequired: boolean('check_required').notNull().default(false),
    translationStatus: varchar('translation_status', { length: 20 })
      .notNull()
      .default('waiting')
      .$type<TranslationStatus>(),
    translationAttempts: integer('translation_attempts').notNull().default(0),
    translation: jsonb('translation').$type<TranslatedPage[]>(),
    translationError: text('translation_error'),
    /** Also marks whose run it is: a run taken over writes nothing. */
    translationStartedAt: timestamp('translation_started_at', {
      withTimezone: true,
    }),
    translatedAt: timestamp('translated_at', { withTimezone: true }),
    originalOutcome: varchar('original_outcome', {
      length: 20,
    }).$type<OriginalOutcome>(),
    originalNote: text('original_note'),
    originalCheckedBy: uuid('original_checked_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    originalCheckedAt: timestamp('original_checked_at', {
      withTimezone: true,
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    statusIdx: index('letter_texts_status_idx').on(
      t.translationStatus,
      t.updatedAt
    ),
  })
);
export type LetterTextRow = typeof letterTexts.$inferSelect;

export const LETTER_FACT_FIELDS = [
  'kind',
  'state',
  'deadline',
  'office',
  'requests',
  'issue_date',
  'reply_date',
  'case',
] as const;
export type LetterFactField = (typeof LETTER_FACT_FIELDS)[number];

export const letterFacts = claims.table(
  'letter_facts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    letterId: uuid('letter_id')
      .notNull()
      .references(() => lawFirmLetters.id, { onDelete: 'cascade' }),
    field: varchar('field', { length: 20 }).notNull().$type<LetterFactField>(),
    /** What the reading said at that moment. */
    suggested: jsonb('suggested'),
    /** Null: staff say the letter does not contain it. */
    value: jsonb('value'),
    corrected: boolean('corrected').notNull(),
    note: text('note'),
    decidedBy: uuid('decided_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    decidedAt: timestamp('decided_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    letterIdx: index('letter_facts_letter_idx').on(
      t.letterId,
      t.field,
      t.decidedAt
    ),
  })
);
export type LetterFactRow = typeof letterFacts.$inferSelect;
