/**
 * The values read from a DRV letter and what staff confirmed or corrected
 * of them (handover v1.2 ch. 05). A read value is a suggestion: it is shown,
 * and nothing follows from it. Only a person's decision here has effects,
 * and only these three:
 *
 *  - the kind sets the letter's type, which the next steps go by. Away from
 *    "rejection" needs `decision.override_type` and a reason, as recording
 *    such a letter as a decision does.
 *  - the deadline becomes the formal deadline of the letter's staff task.
 *    The task's own due date stays, and the client gets no date. Actions
 *    that took the old date over get the corrected one.
 *  - the issue date orders the letters about one action: the newest one's
 *    deadline counts (services/letter-actions/deadline.ts).
 *
 * Another pension office is recorded for the reader of the letter only; the
 * office of the claim is changed on the claim.
 */

import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../utils/db';
import { whenTableExists } from '../../utils/missing-table';
import { auditLogs, users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import {
  letterFacts,
  type LetterFactField,
  type LetterFactRow,
  type LetterTextRow,
  type OriginalOutcome,
  type TranslationStatus,
} from '../../drizzle/schema/letter-texts';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { can, type StaffRole } from '../../utils/staff-roles';
import { DRV_OFFICES } from '../drv-refund-decision-extraction';
import { OpsSettingsService } from '../ops-settings';
import { isIsoDate } from '../payout-flow/deadlines';
import { letterDated, letterDeadlineCorrected } from '../letter-actions/state';
import { StaffTaskSources } from '../staff-tasks/sources';
import { lockTask, updateFacts } from '../staff-tasks/store';
import type { LetterRow } from './filing';
import {
  covered,
  isCheckRequired,
  isUnderstood,
  isWaiting,
  mayCheckOriginal,
  needsLegibleCopy,
  pagesToConfirm,
  textOf,
  textsOf,
} from './original-check';
import {
  isBlank,
  isReadable,
  LETTER_KINDS,
  LETTER_STATES,
  readLetterFacts,
  REQUEST_PERSONS,
  TYPE_OF_KIND,
  type LetterReading,
} from './read-facts';

const day = z.string().refine(isIsoDate, 'Use a date (YYYY-MM-DD)').nullable();
const short = (max: number) => z.string().trim().max(max);

export const factInput = z.intersection(
  z.discriminatedUnion('field', [
    z.object({ field: z.literal('kind'), value: z.enum(LETTER_KINDS) }),
    z.object({ field: z.literal('state'), value: z.enum(LETTER_STATES) }),
    z.object({ field: z.literal('deadline'), value: day }),
    z.object({
      field: z.literal('office'),
      value: z.enum(DRV_OFFICES).nullable(),
    }),
    z.object({
      field: z.literal('requests'),
      value: z
        .array(
          z.object({
            item: short(200).min(1, 'Name what is requested'),
            person: z.enum(REQUEST_PERSONS),
            mandatory: z.boolean(),
            needs: z.array(short(40)).max(5).default([]),
          })
        )
        .max(40),
    }),
    z.object({ field: z.literal('issue_date'), value: day }),
    z.object({ field: z.literal('reply_date'), value: day }),
    // That the letter belongs to the case it was matched to.
    z.object({ field: z.literal('case'), value: z.string().uuid() }),
  ]),
  z.object({ note: short(2000).nullish() })
);
export type FactInput = z.output<typeof factInput>;

/** What the reading says about a field; undefined: it is never read. */
function suggestionFor(
  reading: LetterReading | null,
  field: LetterFactField
): unknown {
  if (!reading) return null;
  switch (field) {
    case 'kind':
      return reading.kind;
    case 'state':
      return reading.state;
    case 'deadline':
      return reading.deadline;
    case 'office':
      return reading.office;
    case 'requests':
      return reading.requests.map(({ item, person, mandatory, needs }) => ({
        item,
        person,
        mandatory,
        needs,
      }));
    case 'issue_date':
      return reading.issueDate;
    // The reply is ours, and the case comes from the matching.
    case 'reply_date':
    case 'case':
      return null;
  }
}

const factsOf = (letterIds: string[]) =>
  letterIds.length
    ? whenTableExists<LetterFactRow[]>(
        () =>
          db
            .select()
            .from(letterFacts)
            .where(inArray(letterFacts.letterId, letterIds))
            .orderBy(asc(letterFacts.decidedAt), asc(letterFacts.id)),
        []
      )
    : Promise.resolve([]);

/** The date on the letter, only when a person confirmed or entered it. */
export async function confirmedLetterDate(
  letterId: string
): Promise<string | null> {
  const last = (await factsOf([letterId]))
    .filter((f) => f.field === 'issue_date')
    .at(-1);
  return (last?.value as string | null | undefined) ?? null;
}

const isOpen = (l: Pick<LetterRow, 'status' | 'nextStepStatus'>) =>
  l.status === 'needs_review' || l.nextStepStatus === 'pending';

// ------------------------------------------------------------------ queue

/** What the queue shows on the card of a letter. */
export interface LetterBadge {
  /** Answer by, as read or as confirmed; also before a case is assigned. */
  deadline: string | null;
  deadlineConfirmed: boolean;
  /** Null: nothing holds the letter up. */
  original: 'needed' | 'legible_copy' | 'translating' | null;
  /** No text was found on them: to confirm as blank before closing. */
  blankPages: number[];
}

export async function letterBadges(
  letters: LetterRow[]
): Promise<Map<string, LetterBadge>> {
  const ids = letters.map((l) => l.id);
  const [texts, facts, setting] = await Promise.all([
    textsOf(ids),
    factsOf(ids),
    OpsSettingsService.letterTranslationIfKnown(),
  ]);
  const out = new Map<string, LetterBadge>();
  for (const l of letters) {
    const text = texts.get(l.id);
    const decided = facts
      .filter((f) => f.letterId === l.id && f.field === 'deadline')
      .at(-1);
    if (!text && !decided) continue;
    const ruled =
      !!text &&
      isCheckRequired(text, setting) &&
      isOpen(l) &&
      l.status !== 'outside' &&
      (await covered(l));
    const held = ruled && (!isUnderstood(text) || needsLegibleCopy(text));
    out.set(l.id, {
      deadline: decided
        ? (decided.value as string | null)
        : (text?.reading?.deadline ?? null),
      deadlineConfirmed: !!decided,
      original: !held
        ? null
        : text.originalOutcome === 'legible_copy'
          ? 'legible_copy'
          : // Could not be read so far: a reader need not wait for the retry.
            isWaiting(text) && !text.translationError
            ? 'translating'
            : 'needed',
      blankPages: ruled ? pagesToConfirm(text) : [],
    });
  }
  return out;
}

// ----------------------------------------------------------------- review

export interface ReviewPage {
  /** Null: the letter was read before texts were kept per page. */
  page: number | null;
  original: string;
  readable: boolean;
  /** No text was found on it, e.g. the empty back of a scan. */
  blank: boolean;
  translation: string | null;
  problems: string[];
}

export interface FactView {
  field: LetterFactField;
  suggested: unknown;
  /** The last decision; null: only the suggestion. */
  decided: { value: unknown; corrected: boolean } | null;
  /** Every decision, the last first. */
  history: {
    value: unknown;
    corrected: boolean;
    note: string | null;
    by: string | null;
    at: string;
  }[];
}

export interface LetterReview {
  pages: ReviewPage[];
  reading: LetterReading | null;
  facts: FactView[];
  translation: {
    /** Null: a letter from before translations. */
    status: TranslationStatus | null;
    attempts: number;
    error: string | null;
    enabled: boolean;
    /** The check of the original is the rule for this letter. */
    checkRequired: boolean;
    /** Turned on since: staff can ask for it. */
    mayRequest: boolean;
  };
  original: {
    outcome: OriginalOutcome;
    note: string | null;
    by: string | null;
    at: string;
  } | null;
  /** This person may confirm the German original. */
  mayCheckOriginal: boolean;
  offices: readonly string[];
  /** The office the claim has now, to compare. */
  claimOffice: string | null;
}

const FIELDS: LetterFactField[] = [
  'kind',
  'state',
  'deadline',
  'office',
  'requests',
  'issue_date',
  'reply_date',
  'case',
];

function pagesOf(
  text: LetterTextRow | null,
  ocrText: string | null
): ReviewPage[] {
  if (!text?.pages)
    return ocrText
      ? [
          {
            page: null,
            original: ocrText,
            readable: true,
            blank: false,
            translation: null,
            problems: [],
          },
        ]
      : [];
  return text.pages.map((p) => {
    const t = text.translation?.find((x) => x.page === p.page);
    return {
      page: p.page,
      original: p.text,
      readable: isReadable(p.text),
      blank: isBlank(p.text),
      translation: t?.text || null,
      problems: t?.problems ?? [],
    };
  });
}

export async function letterReview(
  letter: LetterRow,
  viewer: { id: string; role: StaffRole }
): Promise<LetterReview> {
  const claimId = letter.claimId ?? letter.knownClaimId;
  const [text, facts, setting, mayCheck, claim] = await Promise.all([
    textOf(db, letter.id),
    factsOf([letter.id]),
    OpsSettingsService.letterTranslationIfKnown(),
    mayCheckOriginal(viewer.id, viewer.role),
    claimId
      ? db
          .select({ office: claimsTable.drvOffice })
          .from(claimsTable)
          .where(eq(claimsTable.id, claimId))
      : [],
  ]);
  const people = [
    ...new Set(
      [text?.originalCheckedBy, ...facts.map((f) => f.decidedBy)].filter(
        (x): x is string => !!x
      )
    ),
  ];
  const names = new Map<string, string>(
    people.length
      ? (
          await db
            .select({ id: users.id, email: users.email })
            .from(users)
            .where(inArray(users.id, people))
        ).map((u: { id: string; email: string }) => [u.id, u.email])
      : []
  );
  const who = (id: string | null) => (id ? (names.get(id) ?? null) : null);
  const reading =
    text?.reading ??
    (letter.ocrText ? readLetterFacts([letter.ocrText]) : null);
  return {
    pages: pagesOf(text, letter.ocrText),
    reading,
    facts: FIELDS.map((field) => {
      const history = facts.filter((f) => f.field === field).reverse();
      return {
        field,
        suggested: suggestionFor(reading, field),
        decided: history[0]
          ? { value: history[0].value, corrected: history[0].corrected }
          : null,
        history: history.map((f) => ({
          value: f.value,
          corrected: f.corrected,
          note: f.note,
          by: who(f.decidedBy),
          at: f.decidedAt.toISOString(),
        })),
      };
    }),
    translation: {
      status: text?.translationStatus ?? null,
      attempts: text?.translationAttempts ?? 0,
      error: text?.translationError ?? null,
      enabled: !!setting?.enabled,
      checkRequired: !!text && isCheckRequired(text, setting),
      mayRequest: !!setting?.enabled && text?.translationStatus === 'off',
    },
    original:
      text?.originalOutcome && text.originalCheckedAt
        ? {
            outcome: text.originalOutcome,
            note: text.originalNote,
            by: who(text.originalCheckedBy),
            at: text.originalCheckedAt.toISOString(),
          }
        : null,
    mayCheckOriginal: mayCheck,
    offices: DRV_OFFICES,
    claimOffice: claim[0]?.office ?? null,
  };
}

// --------------------------------------------------------------- decision

export class FactError extends Error {
  constructor(
    message: string,
    readonly status: 403 | 404 | 409,
    readonly code?: string
  ) {
    super(message);
  }
}

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Staff confirm the read value, correct it, or say the letter has none. */
export async function decideFact(
  letterId: string,
  input: FactInput,
  actor: { id: string; role: StaffRole }
): Promise<void> {
  await db.transaction(async (tx: any) => {
    const [letter]: LetterRow[] = await tx
      .select()
      .from(lawFirmLetters)
      .where(eq(lawFirmLetters.id, letterId))
      .for('update');
    if (!letter) throw new FactError('Letter not found', 404);
    // The reply goes out after the letter was handled, and the date on it may
    // still order the deadlines of an open action.
    if (
      !isOpen(letter) &&
      input.field !== 'reply_date' &&
      input.field !== 'issue_date'
    )
      throw new FactError(
        'This letter is closed. Its details can no longer be changed.',
        409
      );
    const note = input.note?.trim() || null;
    const text = await textOf(tx, letterId);
    if (input.field === 'case' && input.value !== letter.claimId)
      throw new FactError(
        'The letter is on another case now. Please reload.',
        409
      );
    const suggested =
      input.field === 'case'
        ? letter.claimId
        : suggestionFor(
            text?.reading ??
              (letter.ocrText ? readLetterFacts([letter.ocrText]) : null),
            input.field
          );
    if (input.field === 'kind') {
      const letterType = TYPE_OF_KIND[input.value];
      if (letter.letterType === 'rejection' && letterType !== 'rejection') {
        if (!can(actor.role, 'decision.override_type'))
          throw new FactError(
            'This letter reads as a rejection. Only a manager can record it as something else.',
            403,
            'role_forbidden'
          );
        if (!note)
          throw new FactError(
            'Say why this letter is not a rejection.',
            409,
            'reason_required'
          );
      }
      // On the client's copy of a decision the claim decides.
      if (
        letterType !== letter.letterType &&
        letter.channel !== 'client_decision'
      ) {
        await tx
          .update(lawFirmLetters)
          .set({ letterType, updatedAt: new Date() })
          .where(eq(lawFirmLetters.id, letterId));
        await StaffTaskSources.letterChanged(tx, letterId, {
          actorId: actor.id,
          reason: 'The kind of the letter was corrected',
        });
      }
    }
    if (input.field === 'deadline') {
      await deadlineOnTask(tx, letterId, input.value, actor.id);
      const [last]: LetterFactRow[] = await tx
        .select()
        .from(letterFacts)
        .where(
          and(
            eq(letterFacts.letterId, letterId),
            eq(letterFacts.field, 'deadline')
          )
        )
        .orderBy(desc(letterFacts.decidedAt), desc(letterFacts.id))
        .limit(1);
      await letterDeadlineCorrected(
        tx,
        letterId,
        (last ? last.value : suggested) as string | null,
        input.value,
        { actorId: actor.id, reason: note ?? 'Corrected in the review' }
      );
    }
    await tx.insert(letterFacts).values({
      letterId,
      field: input.field,
      suggested,
      value: input.value,
      corrected: !same(suggested, input.value),
      note,
      decidedBy: actor.id,
    });
    await tx.insert(auditLogs).values({
      userId: actor.id,
      action: 'drv_letter_fact_decided',
      resource: 'law_firm_letter',
      resourceId: letterId,
      details: {
        field: input.field,
        suggested,
        value: input.value,
        note,
      },
    });
    if (input.field === 'issue_date')
      await letterDated(tx, letterId, {
        actorId: actor.id,
        reason: 'Date on the letter, confirmed by staff',
      });
  });
}

/**
 * The confirmed deadline on the task of the letter. Taking it back only
 * removes the date that was confirmed here, never one staff set themselves.
 */
async function deadlineOnTask(
  tx: any,
  letterId: string,
  deadline: string | null,
  actorId: string
): Promise<void> {
  const [found] = await tx
    .select({ id: staffTasks.id })
    .from(staffTasks)
    .where(eq(staffTasks.dedupeKey, `drv_letter:${letterId}`))
    .limit(1);
  const task = found ? await lockTask(tx, found.id) : null;
  if (!task || task.status !== 'open') return;
  if (!deadline) {
    const [last]: LetterFactRow[] = (
      await tx
        .select()
        .from(letterFacts)
        .where(eq(letterFacts.letterId, letterId))
        .orderBy(asc(letterFacts.decidedAt))
    )
      .filter((f: LetterFactRow) => f.field === 'deadline')
      .slice(-1);
    if (!last?.value || last.value !== task.hardDeadline) return;
  }
  await updateFacts(
    tx,
    task,
    actorId,
    { hardDeadline: deadline },
    'Deadline of the letter, confirmed by staff'
  );
}
