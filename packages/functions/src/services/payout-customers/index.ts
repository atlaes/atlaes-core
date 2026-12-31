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
import { statementLines } from '../../drizzle/schema/payout-queue';
import { auditLogs, profiles, users } from '../../drizzle/schema/shared';
import { toCountryCode } from '../invoicing/country';
import { LawFirmLettersService } from '../law-firm-letters';
import { LawFirmService } from '../law-firm';
import { payoutFeeConfig } from '../payout-flow/config';
import { isIsoDate, todayBerlin } from '../payout-flow/deadlines';
import { StaffRolesService } from '../staff-roles';
import { StatementImportService } from '../statement-import';
import { findRecords, type FoundRecords } from './matches';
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
  })
  .strict();
export type CreditInput = z.output<typeof creditSchema>;

type Letter = typeof lawFirmLetters.$inferSelect;
type Line = typeof statementLines.$inferSelect;
interface Source {
  letter: Letter | null;
  line: Line | null;
  firmId: string | null;
}

async function loadSource(s: CustomerSource, executor: any): Promise<Source> {
  if ('letterId' in s) {
    const [letter] = await executor
      .select()
      .from(lawFirmLetters)
      .where(eq(lawFirmLetters.id, s.letterId));
    if (!letter) throw new PayoutCustomerError('Letter not found', 404);
    return { letter, line: null, firmId: letter.lawFirmId };
  }
  const [line] = await executor
    .select()
    .from(statementLines)
    .where(eq(statementLines.id, s.lineId));
  if (!line) throw new PayoutCustomerError('Payment not found', 404);
  return { letter: null, line, firmId: line.lawFirmId };
}

/** Only a decision or a credit that nobody has dealt with. */
function assertFree({ letter, line }: Source): void {
  if (letter) {
    if (letter.letterType !== 'refund_decision')
      throw new PayoutCustomerError(
        'A payout customer is created from a refund decision. This letter is of another type.',
        409,
        'not_a_decision'
      );
    if (letter.claimId)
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

async function bySource(
  { letter, line }: Source,
  executor: any
): Promise<PayoutCustomerRow | null> {
  const [row] = await executor
    .select()
    .from(payoutCustomers)
    .where(
      letter
        ? eq(payoutCustomers.letterId, letter.id)
        : eq(payoutCustomers.statementLineId, line!.id)
    );
  return row ?? null;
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
    const existing = await bySource(s, db);
    if (!existing) assertFree(s);
    const cfg = payoutFeeConfig();
    const read = s.letter?.extracted ?? null;
    return {
      existing: existing && { claimId: existing.claimId },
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
      terms: { ratePercent: cfg.rate * 100, capEur: cfg.capEur },
    };
  }

  static findRecords(
    person: z.output<typeof personSchema>
  ): Promise<FoundRecords> {
    return findRecords(person, db);
  }

  /**
   * Creates the customer, or answers with the one this decision or credit
   * was used for before (second click, retry after a failed booking).
   */
  static async create(
    input: CustomerInput,
    actor: { id: string }
  ): Promise<{ claimId: string; created: boolean }> {
    const maySplit = await StaffRolesService.staffCan(
      actor.id,
      'money.approve_difference'
    );
    const fallback = await LawFirmService.getDefaultFirm();
    let result: { claimId: string; created: boolean };
    try {
      result = await db.transaction(async (tx: any) => {
        // One at a time: two people with the same customer find each other.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext('payout-customers'))`
        );
        const source = await loadSource(input.source, tx);
        const before = await bySource(source, tx);
        if (before) return { claimId: before.claimId, created: false };
        assertFree(source);
        const lawFirmId = source.firmId ?? fallback?.id;
        if (!lawFirmId)
          throw new PayoutCustomerError('No active law firm is set up', 409);

        const found = await findRecords(input, tx);
        this.assertDecided(input, found, maySplit);
        const account = await this.account(tx, input);
        return {
          claimId: await this.insert(tx, {
            input,
            source,
            found,
            lawFirmId,
            account,
            actorId: actor.id,
          }),
          created: true,
        };
      });
    } catch (error) {
      // Somebody registered with the address in the same moment.
      if (isTaken(error))
        throw new PayoutCustomerError(ADDRESS_IN_USE, 409, 'address_in_use');
      throw error;
    }
    if ('letterId' in input.source)
      await this.fileLetter(input.source.letterId, result.claimId, actor);
    return result;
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
    claimId: string,
    actor: { id: string }
  ): Promise<void> {
    const [letter] = await db
      .select({ claimId: lawFirmLetters.claimId })
      .from(lawFirmLetters)
      .where(eq(lawFirmLetters.id, letterId));
    if (letter?.claimId) return;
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
    const [row] = await db
      .select()
      .from(payoutCustomers)
      .where(eq(payoutCustomers.claimId, claimId));
    if (!row) return null;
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
