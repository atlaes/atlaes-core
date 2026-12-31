/**
 * Payout customers (launch handover ch. 08, task 110): a person whose
 * mandate is from before the platform and whose decision or credit has
 * arrived. Staff create the account and one case for the payout, on demand.
 * No order, agreement, partner credit, filing or service event follows, and
 * nothing is sent to the person here.
 *
 * The first credit is booked with the terms staff checked, in one
 * transaction: terms, assignment and fee are saved together or not at all.
 */

import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../utils/db';
import { claimsTable, claimWorkflowStates } from '../../drizzle/schema/claims';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import {
  mandateTerms,
  payoutCustomers,
  type MandateTerms,
  type PayoutCustomerRow,
} from '../../drizzle/schema/payout-customers';
import { payoutReleases } from '../../drizzle/schema/payout';
import { statementLines } from '../../drizzle/schema/payout-queue';
import { auditLogs, profiles, users } from '../../drizzle/schema/shared';
import { toCountryCode } from '../invoicing/country';
import { LawFirmLettersService, type Actor } from '../law-firm-letters';
import { LawFirmService } from '../law-firm';
import { payoutFeeConfig } from '../payout-flow/config';
import { isIsoDate, todayBerlin } from '../payout-flow/deadlines';
import { StaffRolesService } from '../staff-roles';
import { StatementImportService } from '../statement-import';
import { deregistrationSurchargeFor } from '../drv-pack/fee';
import { findRecords, isSameCustomer, type FoundRecords } from './matches';
import {
  bookingTerms,
  mandateTermsOf,
  staffText,
  termsConflict,
  termsExceptions,
  termsSchema,
} from './terms';

export class PayoutCustomerError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 = 400,
    readonly code?: string,
    readonly details?: object
  ) {
    super(message);
  }
}

const name = z.string().trim().min(1).max(100);
const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null);
const country = z
  .string()
  .trim()
  .min(2)
  .max(100)
  .refine((v) => !!toCountryCode(v), 'Unknown country');

export const sourceSchema = z.union([
  z.object({ letterId: z.string().uuid() }).strict(),
  z.object({ lineId: z.string().uuid() }).strict(),
]);
export type CustomerSource = z.output<typeof sourceSchema>;

export const personSchema = z.object({
  firstName: name,
  lastName: name,
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email()
    .max(255)
    .nullish()
    .transform((v) => v || null),
  vsnr: optional(20),
  az: optional(100),
  mandateRef: optional(100),
  /** A survivor's payout: the late insured person. */
  insured: z.object({ firstName: name, lastName: name }).strict().nullish(),
});

export const customerSchema = personSchema
  .extend({
    source: sourceSchema,
    email: z.string().trim().toLowerCase().email().max(255),
    address: z
      .object({
        /** Street and house number. */
        line1: z.string().trim().min(3).max(255),
        line2: optional(255),
        postalCode: z.string().trim().min(1).max(20),
        city: z.string().trim().min(1).max(100),
        country,
      })
      .strict(),
    billingConfirmed: z.literal(true, {
      errorMap: () => ({
        message: 'Confirm the name and address for the invoice',
      }),
    }),
    /** For the statistics; null is the answer "unknown", so never left out. */
    originalSubmissionDate: z
      .string()
      .refine(isIsoDate, 'Enter a date')
      .refine((d) => d <= todayBerlin(), 'The date is in the future')
      .nullable(),
    citizenship: country.nullable(),
    residence: country.nullable(),
    /** The records shown to staff before they decided to create a new one. */
    seen: z.array(z.string().uuid()).max(200).default([]),
    matchReason: staffText(1000).nullish(),
    /** The person's account that is there already, and how staff know. */
    account: z
      .object({
        userId: z.string().uuid(),
        reason: staffText(1000),
      })
      .strict()
      .nullish(),
    /**
     * The item was used for another person and is free again: their case,
     * confirmed by staff.
     */
    earlierCase: z.string().uuid().nullish(),
  })
  .strict();
export type CustomerInput = z.output<typeof customerSchema>;

export const creditSchema = z
  .object({
    claimId: z.string().uuid(),
    terms: termsSchema,
    /** Why the payment belongs to this customer. */
    note: z.string().trim().min(3).max(1000),
    confirmOtherCase: z.boolean().optional(),
    reassignmentReason: z.string().trim().max(1000).nullish(),
    separateReason: z.string().trim().min(3).max(500).optional(),
    duplicateEvidence: z.string().trim().min(3).max(1000).optional(),
    earlierCase: z.string().uuid().optional(),
  })
  .strict();
export type CreditInput = z.output<typeof creditSchema>;

export const releaseSchema = z.object({ reason: staffText(1000) }).strict();

type Letter = typeof lawFirmLetters.$inferSelect;
type Line = typeof statementLines.$inferSelect;
interface Source {
  letter: Letter | null;
  line: Line | null;
  firmId: string | null;
}

async function loadSource(
  s: CustomerSource,
  executor: any,
  /** In a transaction: a booking of the same credit waits, or is seen. */
  lock = false
): Promise<Source> {
  if ('letterId' in s) {
    const [letter] = await executor
      .select()
      .from(lawFirmLetters)
      .where(eq(lawFirmLetters.id, s.letterId));
    if (!letter) throw new PayoutCustomerError('Letter not found', 404);
    return { letter, line: null, firmId: letter.lawFirmId };
  }
  const query = executor
    .select()
    .from(statementLines)
    .where(eq(statementLines.id, s.lineId));
  const [line] = await (lock ? query.for('update') : query);
  if (!line) throw new PayoutCustomerError('Payment not found', 404);
  return { letter: null, line, firmId: line.lawFirmId };
}

/** Only a decision or a credit that nobody has dealt with. */
function assertFree(
  { letter, line }: Source,
  /** The undone case it was used for: its letter may move on. */
  freedFrom: string | null = null
): void {
  if (letter) {
    if (letter.letterType !== 'refund_decision')
      throw new PayoutCustomerError(
        'A payout customer is created from a refund decision. This letter is of another type.',
        409,
        'not_a_decision'
      );
    if (letter.claimId && letter.claimId !== freedFrom)
      throw new PayoutCustomerError(
        'This letter is filed to a case already.',
        409,
        'source_taken'
      );
    if (
      letter.status === 'outside' ||
      letter.status === 'dismissed' ||
      letter.nextStepStatus === 'done'
    )
      throw new PayoutCustomerError(
        'This letter is dealt with already.',
        409,
        'source_taken'
      );
  }
  if (line && line.status !== 'unmatched')
    throw new PayoutCustomerError(
      'This payment is no longer under Needs attention.',
      409,
      'source_taken'
    );
}

interface UsedFor {
  row: PayoutCustomerRow;
  claim: typeof claimsTable.$inferSelect;
  email: string | null;
  name: string;
}
async function bySource(
  { letter, line }: Source,
  executor: any
): Promise<UsedFor | null> {
  const [found] = await executor
    .select({ row: payoutCustomers, claim: claimsTable, email: users.email })
    .from(payoutCustomers)
    .innerJoin(claimsTable, eq(claimsTable.id, payoutCustomers.claimId))
    .leftJoin(users, eq(users.id, claimsTable.userId))
    .where(
      letter
        ? eq(payoutCustomers.letterId, letter.id)
        : eq(payoutCustomers.statementLineId, line!.id)
    );
  if (!found) return null;
  const { firstName, lastName } = found.claim;
  return { ...found, name: `${firstName ?? ''} ${lastName ?? ''}`.trim() };
}

const cameBack = async (s: CustomerSource) =>
  'lineId' in s && (await StatementImportService.wasBookedBefore(s.lineId));

const statuses = async (claimId: string, executor: any): Promise<string[]> =>
  (
    await executor
      .select({ status: payoutReleases.status })
      .from(payoutReleases)
      .where(eq(payoutReleases.claimId, claimId))
  ).map((r: { status: string }) => r.status);

/** No money is on the case now, and the item itself is not used. */
const unbooked = async (
  { letter, line }: Source,
  claimId: string,
  executor: any
): Promise<boolean> =>
  (!line || line.status === 'unmatched') &&
  letter?.nextStepStatus !== 'done' &&
  (await statuses(claimId, executor)).every((s) => s === 'cancelled');

/**
 * The money of the customer this item was used for was taken back (wrong
 * assignment, or a cancelled payout), or a manager released the item, which
 * was never booked: it may go to somebody else, once that is confirmed.
 */
async function isFree(
  { letter, line }: Source,
  used: Pick<UsedFor, 'row'>,
  /** The payment came back from a case once (never undone, so read early). */
  bookedBefore: boolean,
  executor: any
): Promise<boolean> {
  if (line)
    return (
      line.status === 'unmatched' && (bookedBefore || !!used.row.itemReleasedAt)
    );
  if (letter!.nextStepStatus === 'done') return false;
  const past = await statuses(used.row.claimId, executor);
  return (
    past.every((s) => s === 'cancelled') &&
    (past.length > 0 || !!used.row.itemReleasedAt)
  );
}

const isTaken = (e: unknown) => {
  const x = e as { code?: string; cause?: { code?: string } };
  return x?.code === '23505' || x?.cause?.code === '23505';
};
const ADDRESS_IN_USE =
  'This e-mail address belongs to an account already. Check with the person that it is theirs and confirm it, or enter another address.';

export class PayoutCustomersService {
  /** What the form starts with. Staff check every value. */
  static async context(source: CustomerSource) {
    const s = await loadSource(source, db);
    const used = await bySource(s, db);
    const free = !!used && (await isFree(s, used, await cameBack(source), db));
    if (!used) assertFree(s);
    const cfg = payoutFeeConfig();
    const read = s.letter?.extracted ?? null;
    return {
      existing: used && {
        claimId: used.row.claimId,
        name: used.name,
        /** Taken back or released: it may go to another person. */
        free,
        /** Never booked: a manager can release it for another person. */
        releasable: !free && (await unbooked(s, used.row.claimId, db)),
      },
      prefill: {
        name: read?.name ?? null,
        vsnr: read?.vsnr?.[0] ?? null,
        az: read?.az?.[0] ?? null,
      },
      line: s.line && {
        amount: Number(s.line.amount),
        valueDate: s.line.valueDate,
        reference: s.line.reference,
        payer: s.line.payer,
      },
      /** A starting value only, never proof of what was agreed. */
      terms: {
        ratePercent: cfg.rate * 100,
        capEur: cfg.capEur,
        lawFirmFeeEur: cfg.lawFirmFeeEur,
        deregistrationEur: deregistrationSurchargeFor(true, cfg),
      },
    };
  }

  static findRecords(
    person: z.output<typeof personSchema>
  ): Promise<FoundRecords> {
    return findRecords(person, db);
  }

  /**
   * Creates the customer, or answers with the one this decision or credit
   * was used for before (second click, retry after a failed booking). That
   * only for the same person: another one is refused by name, until a
   * manager has taken the money back from the first case.
   */
  static async create(
    input: CustomerInput,
    actor: Actor
  ): Promise<{ claimId: string; created: boolean }> {
    const maySplit = await StaffRolesService.staffCan(
      actor.id,
      'money.approve_difference'
    );
    const fallback = await LawFirmService.getDefaultFirm();
    const bookedBefore = await cameBack(input.source);
    let result: { claimId: string; created: boolean };
    try {
      result = await db.transaction(async (tx: any) => {
        // One at a time: two people with the same customer find each other.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext('payout-customers'))`
        );
        const source = await loadSource(input.source, tx, true);
        const used = await bySource(source, tx);
        if (used) {
          const { claimId } = used.row;
          if (isSameCustomer(input, used)) return { claimId, created: false };
          if (!(await isFree(source, used, bookedBefore, tx)))
            throw new PayoutCustomerError(
              `This ${source.letter ? 'decision' : 'payment'} was used for another person already: ${used.name || 'a customer without a name'}. Nothing was created or booked. Open that case first. If it was entered for the wrong person, a manager releases it; if a payment was booked there by mistake, a manager takes it back on that case. After that you can use it here.`,
              409,
              'source_used',
              { existing: { claimId, name: used.name } }
            );
          if (input.earlierCase !== claimId)
            throw new PayoutCustomerError(
              `This ${source.letter ? 'decision' : 'payment'} was used for ${used.name || 'a customer without a name'} before. Nothing was created. Check whose it is, then confirm that it belongs to another person.`,
              409,
              'earlier_case',
              { existing: { claimId, name: used.name } }
            );
        }
        assertFree(source, used?.row.claimId ?? null);
        const lawFirmId = source.firmId ?? fallback?.id;
        if (!lawFirmId)
          throw new PayoutCustomerError('No active law firm is set up', 409);

        const found = await findRecords(input, tx);
        this.assertDecided(input, found, maySplit);
        const account = await this.account(tx, input);
        if (used) await this.unlink(tx, used.row, source);
        const claimId = await this.insert(tx, {
          input,
          source,
          found,
          lawFirmId,
          account,
          actorId: actor.id,
        });
        if (used)
          await tx.insert(auditLogs).values({
            userId: actor.id,
            action: 'payout_customer_source_freed',
            resource: 'claim',
            resourceId: used.row.claimId,
            details: {
              letterId: source.letter?.id ?? null,
              statementLineId: source.line?.id ?? null,
              usedNowFor: claimId,
              confirmed: true,
            },
          });
        return { claimId, created: true };
      });
    } catch (error) {
      // Somebody registered with the address in the same moment.
      if (isTaken(error))
        throw new PayoutCustomerError(ADDRESS_IN_USE, 409, 'address_in_use');
      throw error;
    }
    if ('letterId' in input.source)
      await this.fileLetter(input.source.letterId, result, actor);
    return result;
  }

  /**
   * A manager frees a decision or credit that was entered for the wrong
   * person and never booked. Nothing is booked, moved or sent; the next
   * person is created only with the confirmation of `create`.
   */
  static async releaseItem(
    claimId: string,
    reason: string,
    actor: { id: string }
  ): Promise<void> {
    await db.transaction(async (tx: any) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext('payout-customers'))`
      );
      const [row]: PayoutCustomerRow[] = await tx
        .select()
        .from(payoutCustomers)
        .where(eq(payoutCustomers.claimId, claimId));
      if (!row) throw new PayoutCustomerError('Payout customer not found', 404);
      const line = row.statementLineId
        ? (await loadSource({ lineId: row.statementLineId }, tx, true)).line
        : null;
      const letter = row.letterId
        ? (await loadSource({ letterId: row.letterId }, tx)).letter
        : null;
      const source = { letter, line, firmId: null };
      if (!(await unbooked(source, claimId, tx)))
        throw new PayoutCustomerError(
          'A payment is booked on this case, or the item is dealt with. Take the payment back on the case first.',
          409,
          'booked'
        );
      const free = line
        ? await isFree(source, { row }, await cameBack({ lineId: line.id }), tx)
        : !letter || (await isFree(source, { row }, false, tx));
      if (free)
        throw new PayoutCustomerError(
          'Nothing of this case is held any more. The item can be used for another person already.',
          409,
          'already_free'
        );
      await tx
        .update(payoutCustomers)
        .set({
          itemReleasedAt: new Date(),
          itemReleasedBy: actor.id,
          itemReleaseReason: reason,
        })
        .where(eq(payoutCustomers.id, row.id));
      await tx.insert(auditLogs).values({
        userId: actor.id,
        action: 'payout_customer_item_released',
        resource: 'claim',
        resourceId: claimId,
        details: {
          letterId: row.letterId,
          statementLineId: row.statementLineId,
          reason,
        },
      });
    });
  }

  /** The undone case keeps its record, terms and log, not the item. */
  private static async unlink(
    tx: any,
    row: PayoutCustomerRow,
    source: Source
  ): Promise<void> {
    await tx
      .update(payoutCustomers)
      .set(source.letter ? { letterId: null } : { statementLineId: null })
      .where(eq(payoutCustomers.id, row.id));
  }

  private static assertDecided(
    input: CustomerInput,
    found: FoundRecords,
    maySplit: boolean
  ): void {
    if (found.outside.length)
      throw new PayoutCustomerError(
        `This reference is handled outside the platform (${found.outside.map((o) => o.reference).join(', ')}). Take that back first, or mark this item as handled outside too.`,
        409,
        'handled_outside',
        found
      );
    const unseen = found.matches.filter((m) => !input.seen.includes(m.claimId));
    if (unseen.length)
      throw new PayoutCustomerError(
        'There are records that may be this person. Check them first.',
        409,
        'records_found',
        found
      );
    if (!found.matches.length) return;
    if (found.matches.some((m) => m.strong) && !maySplit)
      throw new PayoutCustomerError(
        'This mandate has a case already. Use that case. Only a manager can create a second record.',
        403,
        'existing_mandate',
        found
      );
    if (!input.matchReason)
      throw new PayoutCustomerError(
        'Give the reason why none of these records is this mandate.',
        400,
        'match_reason_required',
        found
      );
  }

  /** null: a new account. An existing one is only used when confirmed. */
  private static async account(
    tx: any,
    input: CustomerInput
  ): Promise<string | null> {
    const [user] = await tx
      .select()
      .from(users)
      .where(sql`lower(${users.email}) = ${input.email}`);
    if (!user) {
      if (input.account)
        throw new PayoutCustomerError(
          'The confirmed account does not have this e-mail address.',
          409,
          'account_changed'
        );
      return null;
    }
    if (user.role !== 'user' || user.deletedAt)
      throw new PayoutCustomerError(
        'This e-mail address cannot be used for a customer. Enter another one.',
        409,
        'address_not_usable'
      );
    if (input.account?.userId !== user.id) {
      const [profile] = await tx
        .select()
        .from(profiles)
        .where(eq(profiles.userId, user.id));
      throw new PayoutCustomerError(ADDRESS_IN_USE, 409, 'address_in_use', {
        account: {
          userId: user.id,
          name: profile
            ? `${profile.firstName ?? ''} ${profile.lastName ?? ''}`.trim()
            : null,
          createdAt: user.createdAt,
        },
      });
    }
    return user.id;
  }

  private static async insert(
    tx: any,
    p: {
      input: CustomerInput;
      source: Source;
      found: FoundRecords;
      lawFirmId: string;
      account: string | null;
      actorId: string;
    }
  ): Promise<string> {
    const { input, source, actorId } = p;
    let userId = p.account;
    if (!userId) {
      const [user] = await tx
        .insert(users)
        .values({
          email: input.email,
          authProvider: 'email',
          emailVerified: false,
          mfaEnabled: false,
        })
        .returning({ id: users.id });
      userId = user.id as string;
      await tx.insert(profiles).values({
        userId,
        firstName: input.firstName,
        lastName: input.lastName,
      });
    }
    const now = new Date();
    const [claim] = await tx
      .insert(claimsTable)
      .values({
        userId,
        payoutOnly: true,
        caseType: 'drv_refund',
        handlingRoute: 'law_firm',
        lawFirmId: p.lawFirmId,
        lawFirmRef: input.az,
        vsnr: input.vsnr,
        firstName: input.firstName,
        lastName: input.lastName,
        currentAddressLine1: input.address.line1,
        currentAddressLine2: input.address.line2,
        currentPostalCode: input.address.postalCode,
        currentCity: input.address.city,
        currentCountry: input.address.country,
        ...(input.insured
          ? {
              claimType: 'surviving_spouse',
              lateSpouse: {
                ...input.insured,
                ...(input.vsnr ? { svNummer: input.vsnr } : {}),
              },
            }
          : {}),
        status: 'processing',
        workflowState: 'processing',
        completedSteps: {},
        workflowHistory: [
          {
            state: 'processing',
            timestamp: now.toISOString(),
            triggeredBy: 'admin',
            note: 'Payout customer created',
          },
        ],
      })
      .returning({ id: claimsTable.id });
    await tx.insert(claimWorkflowStates).values({
      claimId: claim.id,
      state: 'processing',
      previousState: null,
      triggeredBy: 'admin',
      metadata: { source: 'payout_customer' },
    });
    await tx.insert(payoutCustomers).values({
      claimId: claim.id,
      startedFrom: source.letter ? 'letter' : 'credit',
      letterId: source.letter?.id ?? null,
      statementLineId: source.line?.id ?? null,
      mandateRef: input.mandateRef,
      originalSubmissionDate: input.originalSubmissionDate,
      citizenship: input.citizenship && toCountryCode(input.citizenship),
      residence: input.residence && toCountryCode(input.residence),
      account: p.account ? 'existing' : 'new',
      accountReason: p.account ? input.account!.reason : null,
      matches: p.found.matches.map((m) => ({
        claimId: m.claimId,
        reasons: m.reasons,
      })),
      matchReason: p.found.matches.length ? input.matchReason : null,
      createdBy: actorId,
    });
    await tx.insert(auditLogs).values({
      userId: actorId,
      action: 'payout_customer_created',
      resource: 'claim',
      resourceId: claim.id,
      details: {
        letterId: source.letter?.id ?? null,
        statementLineId: source.line?.id ?? null,
        account: p.account ? 'existing' : 'new',
        billingConfirmed: true,
        otherRecords: p.found.matches.map((m) => m.claimId),
      },
    });
    return claim.id;
  }

  /** The decision then waits on the case for "Record decision". */
  private static async fileLetter(
    letterId: string,
    { claimId, created }: { claimId: string; created: boolean },
    actor: Actor
  ): Promise<void> {
    const [letter] = await db
      .select({ claimId: lawFirmLetters.claimId })
      .from(lawFirmLetters)
      .where(eq(lawFirmLetters.id, letterId));
    // Filed by somebody since the first click: left where it is.
    if (letter?.claimId && (!created || letter.claimId === claimId)) return;
    try {
      await LawFirmLettersService.assign(
        letterId,
        claimId,
        actor,
        'Payout customer created from this decision'
      );
    } catch (error) {
      // The second click of two was faster.
      const [now] = await db
        .select({ claimId: lawFirmLetters.claimId })
        .from(lawFirmLetters)
        .where(eq(lawFirmLetters.id, letterId));
      if (now?.claimId !== claimId) throw error;
    }
  }

  /** Terms, assignment and fee of the first credit, in one transaction. */
  static async bookFirstCredit(
    lineId: string,
    input: CreditInput,
    actor: { id: string }
  ): Promise<void> {
    if (await this.booked(lineId, input.claimId)) return;
    const terms = mandateTermsOf(input.terms);
    const conflict = termsConflict(terms);
    if (conflict)
      throw new PayoutCustomerError(conflict, 400, 'terms_conflict');
    const exceptions = termsExceptions(terms, payoutFeeConfig());
    if (exceptions.length) {
      const found = `A manager decides, because ${exceptions.join(' and ')}.`;
      if (
        !(await StaffRolesService.staffCan(
          actor.id,
          'money.approve_difference'
        ))
      )
        throw new PayoutCustomerError(
          `${found} The payment stays under Needs attention until then.`,
          403,
          'manager_decides'
        );
      if (!terms.exceptionReason)
        throw new PayoutCustomerError(
          `${found} Enter the decision and its reason.`,
          400,
          'exception_reason_required'
        );
    } else terms.exceptionReason = null;
    // Booked once and back after a cancelled payout: as for every credit.
    if (
      (await StatementImportService.wasBookedBefore(lineId)) &&
      !(await StaffRolesService.staffCan(actor.id, 'money.reassign'))
    )
      throw new PayoutCustomerError(
        'This credit was booked before. Only a manager can assign it again.',
        403,
        'role_forbidden'
      );
    try {
      await StatementImportService.assign({
        lineId,
        claimId: input.claimId,
        adminId: actor.id,
        note: input.note,
        confirmOtherCase: input.confirmOtherCase,
        reassignmentReason: input.reassignmentReason,
        separateReason: input.separateReason,
        duplicateEvidence: input.duplicateEvidence,
        earlierCase: input.earlierCase,
        terms: {
          booking: bookingTerms(terms, payoutFeeConfig()),
          save: (tx, releaseId) =>
            this.saveTerms(tx, {
              claimId: input.claimId,
              lineId,
              releaseId,
              terms,
              exception: exceptions.length > 0,
              actorId: actor.id,
            }),
        },
      });
    } catch (error) {
      // The second click of two: the first one did all of it.
      if (await this.booked(lineId, input.claimId)) return;
      throw error;
    }
  }

  private static async booked(lineId: string, claimId: string) {
    const [row] = await db
      .select({ id: mandateTerms.id })
      .from(mandateTerms)
      .innerJoin(
        statementLines,
        eq(statementLines.id, mandateTerms.statementLineId)
      )
      .where(
        and(
          eq(mandateTerms.statementLineId, lineId),
          eq(mandateTerms.claimId, claimId),
          eq(statementLines.status, 'assigned'),
          eq(statementLines.claimId, claimId)
        )
      )
      .limit(1);
    return !!row;
  }

  private static async saveTerms(
    tx: any,
    p: {
      claimId: string;
      lineId: string;
      releaseId: string;
      terms: MandateTerms;
      exception: boolean;
      actorId: string;
    }
  ): Promise<void> {
    await tx.insert(mandateTerms).values({
      claimId: p.claimId,
      statementLineId: p.lineId,
      releaseId: p.releaseId,
      terms: p.terms,
      exception: p.exception,
      verifiedBy: p.actorId,
    });
    await tx
      .update(claimsTable)
      .set({
        deregistrationSurcharge: !!p.terms.deregistration,
        deregistrationSurchargeReason: p.terms.deregistration,
        deregistrationSurchargeSetBy: p.actorId,
        deregistrationSurchargeSetAt: new Date(),
      })
      .where(eq(claimsTable.id, p.claimId));
    // Free for another record once this one has its own credit.
    await tx
      .update(payoutCustomers)
      .set({ statementLineId: p.lineId })
      .where(
        and(
          eq(payoutCustomers.claimId, p.claimId),
          sql`${payoutCustomers.statementLineId} is null`,
          sql`not exists (select 1 from claims.payout_customers o where o.statement_line_id = ${p.lineId})`
        )
      );
    await tx.insert(auditLogs).values({
      userId: p.actorId,
      action: 'mandate_terms_verified',
      resource: 'claim',
      resourceId: p.claimId,
      details: {
        releaseId: p.releaseId,
        lineId: p.lineId,
        exception: p.exception,
        ...p.terms,
      },
    });
  }

  /** For the claim page; null: an ordinary case. */
  static async forClaim(claimId: string) {
    const [found] = await db
      .select({
        row: payoutCustomers,
        name: sql<string>`trim(concat_ws(' ', ${claimsTable.firstName}, ${claimsTable.lastName}))`,
      })
      .from(payoutCustomers)
      .innerJoin(claimsTable, eq(claimsTable.id, payoutCustomers.claimId))
      .where(eq(payoutCustomers.claimId, claimId));
    if (!found) return null;
    const { row } = found;
    const terms = await db
      .select({
        id: mandateTerms.id,
        releaseId: mandateTerms.releaseId,
        terms: mandateTerms.terms,
        exception: mandateTerms.exception,
        verifiedAt: mandateTerms.verifiedAt,
        verifiedBy: sql<
          string | null
        >`nullif(trim(concat_ws(' ', ${profiles.firstName}, ${profiles.lastName})), '')`,
      })
      .from(mandateTerms)
      .leftJoin(profiles, eq(profiles.userId, mandateTerms.verifiedBy))
      .where(eq(mandateTerms.claimId, claimId))
      .orderBy(desc(mandateTerms.verifiedAt));
    return {
      name: found.name,
      startedFrom: row.startedFrom,
      mandateRef: row.mandateRef,
      originalSubmissionDate: row.originalSubmissionDate,
      citizenship: row.citizenship,
      residence: row.residence,
      account: row.account,
      accountReason: row.accountReason,
      matchReason: row.matchReason,
      createdAt: row.createdAt,
      terms,
    };
  }
}
