/**
 * What the payment provider's operator does in the payment portal (launch
 * task 114): set up the recipient, book the whole amount, confirm the
 * dispatch. The work itself happens at the provider; nothing here calls it,
 * and none of its payment numbers is stored.
 *
 * Every call looks the payout up again among the cleared ones (state.ts), so
 * an old link, a search or a copy button shows nothing of a payout that was
 * stopped, changed or sent. Recording changes nothing when it is repeated.
 * The log says who opened which payout, never what the account is.
 */

import { and, asc, desc, eq, gte, inArray, isNull, or } from 'drizzle-orm';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  payoutReleases,
  type PayoutAccount,
} from '../../drizzle/schema/payout';
import { auditLogs } from '../../drizzle/schema/shared';
import {
  summitfxAllocations,
  summitfxBookings,
  summitfxDispatches,
  summitfxQuestions,
  summitfxSetups,
  type SummitfxDispatch,
} from '../../drizzle/schema/summitfx';
import { db } from '../../utils/db';
import { addDays } from '../client-updates/schedule';
import { blankBankDetails } from '../old-process/bank-details';
import {
  OpsSettingsService,
  type SummitFxPortalSetting,
} from '../ops-settings';
import { PayoutEmailService } from '../payout-emails';
import { PayoutFlowError, PayoutFlowService, type Actor } from '../payout-flow';
import { lockRelease } from '../payout-flow/bank-change';
import { normaliseCurrency } from '../payout-flow/currency-routing';
import { isIsoDate, todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { PayoutEscrowService } from '../payout-flow/escrow';
import {
  beneficiaryRows,
  maskedBeneficiary,
} from '../payout-flow/release-detail';
import { PayoutSummaryService } from '../payout-flow/summary';
import { countryCode } from '../payout-flow/transfermate-sheet';
import { syncQuestionTask } from './questions';
import {
  accountOf,
  clearedStates,
  earliestDispatch,
  openSteps,
  queuesOf,
  type PortalState,
} from './state';

const cents = (v: unknown) => Math.round(Number(v ?? 0) * 100);

const unavailable = () =>
  new PayoutFlowError(
    'This payout is not open for you. Do not carry it out. If you have already sent it, please tell Germany Pension Refund.',
    404,
    'not_available'
  );

export interface BookingInput {
  instructionVersion: number;
  bookedOn: IsoDate;
  /** Every funding transfer the operator saw arrive in full. */
  allocations: { lineId: string; amountEur: number }[];
  receiptConfirmed: true;
}

export interface DispatchInput {
  instructionVersion: number;
  /** Dispatches of this payout before this one, as the page showed it. */
  attempt: number;
  /** The euros exchanged: always the full amount. */
  amountEur: number;
  amount: number;
  currency: string;
  sentOn: IsoDate;
  expectedArrival: IsoDate | null;
  recipientConfirmed: true;
}

const itemOf = (s: PortalState, attempt: number) => {
  const t = s.transfer;
  const reviewed = (s.release.reviewReasons ?? []).map((r) => r.kind);
  return {
    releaseId: s.release.id,
    payoutId: s.release.id.slice(0, 8),
    instructionVersion: s.release.instructionVersion,
    recipient: maskedBeneficiary(accountOf(s))!,
    /** Another person than the client, approved by customer service. */
    thirdParty: reviewed.includes('holder_not_client'),
    recipientChanged: s.replacedSetup && !s.setup,
    amountEur: s.dueCents / 100,
    queues: queuesOf(s),
    steps: openSteps(s),
    setUpOn: s.setup ? todayBerlin(s.setup.setUpAt) : null,
    funding: {
      receivedEur: t?.sent ?? 0,
      remainingEur: Math.max(0, s.dueCents - cents(t?.sent)) / 100,
      completedOn: t?.completedOn ?? null,
      transfers: s.lines.map((l) => ({
        lineId: l.id,
        part: l.part,
        parts: l.parts,
        amountEur: Number(l.amount),
        paidOn: l.status === 'paid' ? l.paidOn : null,
        expectedOn: l.status === 'paid' ? null : (l.plannedOn ?? null),
        reference: l.reference,
      })),
    },
    bookedOn: s.booking?.bookedOn ?? null,
    earliestDispatch: earliestDispatch(s),
    /** The payment came back and is sent once more. */
    sendAgain: !!s.retryFrom,
    attempt,
    question: s.question
      ? {
          message: s.question.message,
          askedOn: todayBerlin(s.question.askedAt),
        }
      : null,
    answers: s.questions
      .filter((q) => q.resolvedAt && q.answer)
      .map((q) => ({
        message: q.message,
        answer: q.answer!,
        answeredOn: todayBerlin(q.resolvedAt!),
      })),
  };
};
export type PortalItem = ReturnType<typeof itemOf>;

const found = (query: string | undefined, texts: (string | null)[]) => {
  const q = (query ?? '').trim().toLowerCase();
  return !q || texts.some((t) => (t ?? '').toLowerCase().includes(q));
};

async function attemptsOf(
  ids: string[],
  exec: Pick<typeof db, 'select'> = db
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!ids.length) return out;
  const rows = await exec
    .select({ releaseId: summitfxDispatches.releaseId })
    .from(summitfxDispatches)
    .where(inArray(summitfxDispatches.releaseId, ids));
  for (const r of rows) out.set(r.releaseId, (out.get(r.releaseId) ?? 0) + 1);
  return out;
}

/**
 * Runs `work` with the payout locked and still cleared, and only on the
 * instruction the page showed.
 */
async function withPayout<T>(
  releaseId: string,
  instructionVersion: number,
  work: (tx: any, s: PortalState) => Promise<T>
): Promise<T> {
  const [seen] = await clearedStates(db, releaseId);
  if (!seen) throw unavailable();
  return db.transaction(async (tx: any) => {
    await lockRelease(tx, seen.claim.id, releaseId);
    const [s] = await clearedStates(tx, releaseId);
    return work(tx, checked(s, instructionVersion));
  });
}

function checked(
  s: PortalState | undefined,
  instructionVersion: number
): PortalState {
  if (!s) throw unavailable();
  if (s.release.instructionVersion !== instructionVersion)
    throw new PayoutFlowError(
      'The payment instruction has changed. Reload the page and set up the new recipient.',
      409,
      'instruction_changed'
    );
  return s;
}

function notWaiting(s: PortalState): void {
  if (s.question)
    throw new PayoutFlowError(
      'This payout waits for an answer from customer service.',
      409,
      'details_needed'
    );
}

const day = (value: string, what: string): IsoDate => {
  if (!isIsoDate(value)) throw new PayoutFlowError(`Enter ${what}`);
  return value;
};

/** Why this booking cannot be recorded; null = it can. */
export function bookingProblem(
  s: Pick<PortalState, 'setup' | 'transfer' | 'dueCents'>,
  input: Pick<BookingInput, 'bookedOn' | 'allocations'>,
  today: IsoDate
): string | null {
  if (!s.setup) return 'Mark the recipient as set up first.';
  const parts = s.transfer?.parts ?? [];
  if (!s.transfer?.completedOn)
    return 'The funding is not complete yet. Book the payment once every transfer has arrived.';
  const ids = new Set(input.allocations.map((a) => a.lineId));
  if (ids.size !== input.allocations.length)
    return 'A funding transfer is listed twice.';
  if (
    ids.size !== parts.length ||
    parts.some((p) => {
      const a = input.allocations.find((x) => x.lineId === p.id);
      return !a || cents(a.amountEur) !== cents(p.amount);
    })
  )
    return 'Confirm every funding transfer of this payout with its full amount. Transfers of other payouts cannot be used.';
  const total = parts.reduce((sum, p) => sum + cents(p.amount), 0);
  if (total !== s.dueCents)
    return `The funding adds up to EUR ${(total / 100).toFixed(2)}, but EUR ${(s.dueCents / 100).toFixed(2)} is to be paid. Use “Details needed”.`;
  if (input.bookedOn < s.transfer.completedOn)
    return `The booking cannot be before the last funding transfer (${s.transfer.completedOn}).`;
  if (input.bookedOn > today) return 'The booking date is in the future.';
  return null;
}

/** Why this dispatch cannot be recorded; null = it can. */
export function dispatchProblem(
  s: Pick<PortalState, 'booking' | 'retryFrom' | 'dueCents'>,
  account: Pick<PayoutAccount, 'currency'>,
  input: Pick<
    DispatchInput,
    'amountEur' | 'amount' | 'currency' | 'sentOn' | 'expectedArrival'
  >,
  today: IsoDate
): string | null {
  const from = earliestDispatch(s);
  if (!from) return 'Record the booking first.';
  if (cents(input.amountEur) !== s.dueCents)
    return `The full amount of EUR ${(s.dueCents / 100).toFixed(2)} has to be exchanged.`;
  const currency = normaliseCurrency(account.currency);
  if (normaliseCurrency(input.currency) !== currency)
    return `This payout is in ${currency}.`;
  if (!(input.amount > 0)) return 'Enter the amount sent.';
  if (input.sentOn < from)
    return `The payment cannot have been sent before ${from}.`;
  if (input.sentOn > today) return 'The date is in the future.';
  if (input.expectedArrival && input.expectedArrival < input.sentOn)
    return 'The expected arrival is before the day the payment was sent.';
  return null;
}

/** The recorded dispatch says the same as this request. */
const sameDispatch = (d: SummitfxDispatch, i: DispatchInput) =>
  d.instructionVersion === i.instructionVersion &&
  cents(d.amount) === cents(i.amount) &&
  d.currency === normaliseCurrency(i.currency) &&
  d.sentOn === i.sentOn &&
  (d.expectedArrival ?? null) === (i.expectedArrival ?? null);

class AlreadyDispatched extends Error {}

export class SummitFxPortalService {
  /** Throws when the setting cannot be read: the portal then stays shut. */
  static setting(): Promise<SummitFxPortalSetting> {
    return OpsSettingsService.summitFxPortal({ fresh: true });
  }

  // ------------------------------------------------------------- reading

  static async list(actor: Actor, query?: string) {
    const states = await clearedStates();
    const attempts = await attemptsOf(states.map((s) => s.release.id));
    const items = states
      .filter((s) =>
        found(query, [
          s.release.id,
          accountOf(s).accountHolder,
          ...s.lines.map((l) => l.reference),
        ])
      )
      .map((s) => itemOf(s, attempts.get(s.release.id) ?? 0));
    await db.insert(auditLogs).values({
      userId: actor.id,
      action: 'summitfx_list_opened',
      resource: 'summitfx_portal',
      // Not the search text: it can be a name.
      details: {
        releaseIds: items.map((i) => i.releaseId),
        search: !!query?.trim(),
      },
    });
    return {
      today: todayBerlin(),
      items,
      stopped: await this.stopped(states),
    };
  }

  /**
   * Payouts the operator has begun and must not carry out now: on hold, a
   * new instruction under way, or cancelled lately. The ID only.
   */
  private static async stopped(cleared: PortalState[]): Promise<string[]> {
    const open = new Set(cleared.map((s) => s.release.id));
    const begun: { id: string }[] = await db
      .selectDistinct({ id: payoutReleases.id })
      .from(payoutReleases)
      .innerJoin(
        summitfxSetups,
        eq(summitfxSetups.releaseId, payoutReleases.id)
      )
      .where(
        and(
          isNull(payoutReleases.onwardTransferDate),
          or(
            inArray(payoutReleases.status, ['open', 'signed']),
            gte(
              payoutReleases.updatedAt,
              new Date(Date.now() - 30 * 86_400_000)
            )
          )
        )
      );
    return begun
      .filter((r) => !open.has(r.id))
      .map((r) => r.id.slice(0, 8))
      .sort();
  }

  /** One payout: active, or in the operator's own history. */
  static async one(
    actor: Actor,
    releaseId: string,
    historyDays: number
  ): Promise<
    { today: IsoDate } & ({ item: PortalItem } | { sent: HistoryItem })
  > {
    const today = todayBerlin();
    const [s] = await clearedStates(db, releaseId);
    if (s) {
      await PayoutFlowService.audit(
        actor,
        'summitfx_payout_opened',
        s.claim.id,
        { releaseId, instructionVersion: s.release.instructionVersion }
      );
      const attempts = await attemptsOf([releaseId]);
      return { today, item: itemOf(s, attempts.get(releaseId) ?? 0) };
    }
    const [sent] = await this.ownDispatches(actor, historyDays, releaseId);
    if (!sent) throw unavailable();
    await PayoutFlowService.audit(
      actor,
      'summitfx_payout_opened',
      sent.d.claimId,
      { releaseId, instructionVersion: sent.d.instructionVersion, sent: true }
    );
    return { today, sent: historyItem(sent) };
  }

  /**
   * The recipient's full details, or one of them to copy. Logged before
   * anything is shown; the payout remembers that its account went out, so a
   * later bank change says that SummitFX may still hold the old one.
   */
  static async recipient(
    actor: Actor,
    releaseId: string,
    input: { instructionVersion: number; field?: string }
  ): Promise<{ rows: { label: string; value: string }[] }> {
    const { personalDetails } = await this.setting();
    return withPayout(releaseId, input.instructionVersion, async (tx, s) => {
      const all = [
        ...beneficiaryRows(accountOf(s)),
        ...(personalDetails ? personalRows(s) : []),
      ];
      const rows = input.field
        ? all.filter((r) => r.label === input.field)
        : all;
      if (!rows.length) throw unavailable();
      await tx
        .update(payoutReleases)
        .set({ providerListedAt: new Date() })
        .where(eq(payoutReleases.id, releaseId));
      await PayoutFlowService.audit(
        actor,
        input.field ? 'summitfx_recipient_copied' : 'summitfx_recipient_shown',
        s.claim.id,
        {
          releaseId,
          instructionVersion: s.release.instructionVersion,
          ...(input.field ? { field: input.field } : {}),
        },
        tx
      );
      return { rows };
    });
  }

  // ----------------------------------------------------------- recording

  /** "Mark recipient as set up"; before or after the funding. */
  static async setUp(
    actor: Actor,
    releaseId: string,
    instructionVersion: number
  ): Promise<{ recorded: boolean }> {
    return withPayout(releaseId, instructionVersion, async (tx, s) => {
      if (s.setup) return { recorded: false };
      notWaiting(s);
      await tx.insert(summitfxSetups).values({
        claimId: s.claim.id,
        releaseId,
        instructionVersion,
        setUpBy: actor.id,
      });
      await PayoutFlowService.audit(
        actor,
        'summitfx_recipient_set_up',
        s.claim.id,
        { releaseId, instructionVersion },
        tx
      );
      return { recorded: true };
    });
  }

  /** Date, operator and allocations in one step. Nobody is notified. */
  static async book(
    actor: Actor,
    releaseId: string,
    input: BookingInput
  ): Promise<{ recorded: boolean }> {
    const bookedOn = day(input.bookedOn, 'the booking date');
    return withPayout(releaseId, input.instructionVersion, async (tx, s) => {
      if (s.booking) {
        if (s.booking.bookedOn === bookedOn) return { recorded: false };
        throw new PayoutFlowError(
          `This payout is already booked on ${s.booking.bookedOn}. If that is wrong, ask customer service.`,
          409,
          'already_booked'
        );
      }
      notWaiting(s);
      const problem = bookingProblem(s, input, todayBerlin());
      if (problem) throw new PayoutFlowError(problem, 409, 'booking_refused');
      if (s.staleBooking)
        await voidRow(tx, s.staleBooking.id, null, 'The funding has changed');
      const used = await tx
        .select({ id: summitfxAllocations.id })
        .from(summitfxAllocations)
        .where(
          and(
            inArray(
              summitfxAllocations.payoutLineId,
              s.lines.map((l) => l.id)
            ),
            eq(summitfxAllocations.active, true)
          )
        );
      if (used.length)
        throw new PayoutFlowError(
          'A funding transfer is already used by another booking.',
          409,
          'booking_refused'
        );
      const [booking] = await tx
        .insert(summitfxBookings)
        .values({
          claimId: s.claim.id,
          releaseId,
          instructionVersion: s.release.instructionVersion,
          bookedOn,
          totalEur: (s.dueCents / 100).toFixed(2),
          bookedBy: actor.id,
        })
        .returning();
      await tx.insert(summitfxAllocations).values(
        s.lines.map((l) => ({
          bookingId: booking.id,
          payoutLineId: l.id,
          amount: l.amount,
          paidOn: l.paidOn!,
          paidAt: l.paidAt,
        }))
      );
      await PayoutFlowService.audit(
        actor,
        'summitfx_payment_booked',
        s.claim.id,
        {
          releaseId,
          instructionVersion: s.release.instructionVersion,
          bookingId: booking.id,
          bookedOn,
          totalEur: booking.totalEur,
          transfers: s.lines.length,
        },
        tx
      );
      return { recorded: true };
    });
  }

  /**
   * The payment left for the recipient. Saved together with the payout's
   * own dispatch, so there is one of both; that one creates the summary and
   * the client's e-mail. A repeated request only makes up for a summary or
   * e-mail that did not get through the first time.
   */
  static async dispatch(
    actor: Actor,
    releaseId: string,
    input: DispatchInput
  ): Promise<{ recorded: boolean }> {
    day(input.sentOn, 'the day the payment was sent');
    if (input.expectedArrival) day(input.expectedArrival, 'a valid arrival');
    const claimId = await claimOf(releaseId);
    if (await this.repeated(actor, releaseId, claimId, input))
      return { recorded: false };
    const [seen] = await clearedStates(db, releaseId);
    checked(seen, input.instructionVersion);
    try {
      await PayoutEscrowService.recordOnwardTransfer(
        claimId,
        releaseId,
        {
          amount: input.amount,
          currency: input.currency,
          transferDate: input.sentOn,
          expectedArrival: input.expectedArrival,
          portal: async (tx) => {
            const earlier = (await attemptsOf([releaseId], tx)).get(releaseId);
            if ((earlier ?? 0) !== input.attempt) throw new AlreadyDispatched();
            const [now] = await clearedStates(tx, releaseId);
            const s = checked(now, input.instructionVersion);
            notWaiting(s);
            const problem = dispatchProblem(
              s,
              accountOf(s),
              input,
              todayBerlin()
            );
            if (problem)
              throw new PayoutFlowError(problem, 409, 'dispatch_refused');
            await tx.insert(summitfxDispatches).values({
              claimId,
              releaseId,
              instructionVersion: s.release.instructionVersion,
              bookingId: s.booking!.id,
              amountEur: (s.dueCents / 100).toFixed(2),
              amount: input.amount.toFixed(2),
              currency: normaliseCurrency(input.currency),
              sentOn: input.sentOn,
              expectedArrival: input.expectedArrival,
              operatorId: actor.id,
            });
          },
        },
        actor
      );
    } catch (error) {
      // Stopped at this very moment: the operator reads the same as after it.
      if (error instanceof PayoutFlowError && error.code === 'payout_hold')
        throw unavailable();
      if (!(error instanceof AlreadyDispatched)) throw error;
      if (await this.repeated(actor, releaseId, claimId, input))
        return { recorded: false };
      throw unavailable();
    }
    return { recorded: true };
  }

  /** True: this very dispatch is on record. */
  private static async repeated(
    actor: Actor,
    releaseId: string,
    claimId: string,
    input: DispatchInput
  ): Promise<boolean> {
    const rows: SummitfxDispatch[] = await db
      .select()
      .from(summitfxDispatches)
      .where(eq(summitfxDispatches.releaseId, releaseId))
      .orderBy(asc(summitfxDispatches.createdAt));
    const row = rows[input.attempt];
    if (!row) return false;
    if (row.operatorId !== actor.id || !sameDispatch(row, input))
      throw new PayoutFlowError(
        'This payment is already recorded as sent. If something is wrong with it, ask customer service.',
        409,
        'already_dispatched'
      );
    await PayoutSummaryService.onDispatched(releaseId, { id: actor.id });
    await PayoutEmailService.run(claimId);
    return true;
  }

  /** "Details needed": the payout waits until customer service answered. */
  static async ask(
    actor: Actor,
    releaseId: string,
    input: { instructionVersion: number; message: string }
  ): Promise<{ recorded: boolean }> {
    const message = blankBankDetails(input.message.trim());
    if (!message) throw new PayoutFlowError('Enter what is missing');
    return withPayout(releaseId, input.instructionVersion, async (tx, s) => {
      if (s.question) return { recorded: false };
      // One about a replaced instruction no longer needs an answer.
      await tx
        .update(summitfxQuestions)
        .set({ resolvedAt: new Date() })
        .where(
          and(
            eq(summitfxQuestions.releaseId, releaseId),
            isNull(summitfxQuestions.resolvedAt)
          )
        );
      const [q] = await tx
        .insert(summitfxQuestions)
        .values({
          claimId: s.claim.id,
          releaseId,
          instructionVersion: s.release.instructionVersion,
          message,
          askedBy: actor.id,
        })
        .returning();
      await PayoutFlowService.audit(
        actor,
        'summitfx_question_asked',
        s.claim.id,
        { releaseId, questionId: q.id },
        tx
      );
      await syncQuestionTask(tx, q.id, { actorId: null, reason: 'Asked' });
      return { recorded: true };
    });
  }

  // ------------------------------------------------------------- history

  static async history(actor: Actor, historyDays: number, query?: string) {
    const rows = await this.ownDispatches(actor, historyDays);
    const items = rows
      .map(historyItem)
      .filter((r) => found(query, [r.releaseId, r.recipient?.holder ?? null]));
    await db.insert(auditLogs).values({
      userId: actor.id,
      action: 'summitfx_history_opened',
      resource: 'summitfx_portal',
      details: {
        releaseIds: [...new Set(items.map((i) => i.releaseId))],
        search: !!query?.trim(),
      },
    });
    return items;
  }

  /** The operator's own, until the last day of the interval. */
  private static async ownDispatches(
    actor: Actor,
    historyDays: number,
    releaseId?: string
  ): Promise<OwnDispatch[]> {
    return db
      .select({ d: summitfxDispatches, r: payoutReleases })
      .from(summitfxDispatches)
      .innerJoin(
        payoutReleases,
        eq(payoutReleases.id, summitfxDispatches.releaseId)
      )
      .innerJoin(claimsTable, eq(claimsTable.id, summitfxDispatches.claimId))
      .where(
        and(
          eq(summitfxDispatches.operatorId, actor.id),
          gte(summitfxDispatches.sentOn, addDays(todayBerlin(), -historyDays)),
          releaseId ? eq(summitfxDispatches.releaseId, releaseId) : undefined
        )
      )
      .orderBy(
        desc(summitfxDispatches.sentOn),
        desc(summitfxDispatches.createdAt)
      );
  }
}

interface OwnDispatch {
  d: SummitfxDispatch;
  r: typeof payoutReleases.$inferSelect;
}

/** Read-only, and the account by its ending only. */
const historyItem = ({ d, r }: OwnDispatch) => ({
  id: d.id,
  releaseId: d.releaseId,
  payoutId: d.releaseId.slice(0, 8),
  // The account of a later instruction is not the one that was paid.
  recipient:
    r.instructionVersion === d.instructionVersion
      ? maskedBeneficiary((r.account as PayoutAccount | null) ?? null)
      : null,
  amountEur: Number(d.amountEur),
  amount: Number(d.amount),
  currency: d.currency,
  sentOn: d.sentOn,
  expectedArrival: d.expectedArrival,
});
export type HistoryItem = ReturnType<typeof historyItem>;

async function claimOf(releaseId: string): Promise<string> {
  const [row] = await db
    .select({ claimId: payoutReleases.claimId })
    .from(payoutReleases)
    .where(eq(payoutReleases.id, releaseId));
  if (!row) throw unavailable();
  return row.claimId;
}

/** Only about the client: of a third party nothing else is known. */
function personalRows({ claim, release }: PortalState) {
  if ((release.reviewReasons ?? []).some((r) => r.kind === 'holder_not_client'))
    return [];
  const address = [
    claim.currentAddressLine1,
    claim.currentAddressLine2,
    [claim.currentPostalCode, claim.currentCity].filter(Boolean).join(' '),
    countryCode(claim.currentCountry),
  ];
  return [
    { label: 'Date of birth', value: claim.dateOfBirth ?? '' },
    { label: 'Home address', value: address.filter(Boolean).join(', ') },
  ].filter((r) => r.value);
}

/** The transfers of a void booking can be booked again. */
export async function voidRow(
  tx: any,
  bookingId: string,
  actorId: string | null,
  reason: string
): Promise<void> {
  await tx
    .update(summitfxBookings)
    .set({ voidedAt: new Date(), voidedBy: actorId, voidReason: reason })
    .where(eq(summitfxBookings.id, bookingId));
  await tx
    .update(summitfxAllocations)
    .set({ active: false })
    .where(eq(summitfxAllocations.bookingId, bookingId));
}
