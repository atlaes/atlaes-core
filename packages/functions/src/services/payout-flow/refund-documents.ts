/**
 * Outstanding refund documents (refund decision & payout release spec
 * v1.5, part C, 18 Dec 2026). One side of an approved GPR refund is there
 * without the other: money without a Bescheid, or a Bescheid without the
 * money. Staff only; nothing here ever reaches a client.
 *
 * Days are working days counted from the day the first item actually
 * arrived (the credit's value date, or ATLAES's receipt of the decision),
 * never from the day it was entered, so a late entry catches up at once
 * and a second upload does not restart the clock. The payout e-mail run
 * opens the task on the alert day, escalates the same task later and
 * closes it when the item is matched (payout-emails/index.ts).
 *
 * The item list is computed, not stored: only what staff did about an
 * item (claims.refund_follow_ups) is a record.
 */

import { and, desc, eq, inArray, isNotNull, isNull, ne } from 'drizzle-orm';
import { db } from '../../utils/db';
import { auditLogs, users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  payoutDecisions,
  payoutReleases,
  UPLOAD_REJECTED,
} from '../../drizzle/schema/payout';
import {
  payoutTasks,
  refundFollowUps,
} from '../../drizzle/schema/payout-emails';
import { claimCase } from '../client-updates/case-columns';
import {
  OpsSettingsService,
  type RefundDocumentsSetting,
} from '../ops-settings';
import {
  businessDayN,
  businessDaysElapsed,
  type Closures,
} from '../working-days';
import { formatLongDate } from '../client-updates/schedule';
import { isIsoDate, todayBerlin, type IsoDate } from './deadlines';
import { awardState } from './additional-award';
import { latestPublished, settledByChoice } from './decision-order';
import {
  CORRECTED_AMOUNT,
  isMatchHeld,
  rematchPending,
  rematchReason,
} from './match-hold';
import { amountsMatch, readinessGated } from './readiness';
import { newerUncheckedOf } from '../unchecked-decisions';

export type RefundItemKind = 'decision' | 'payment' | 'reconcile';
export type RefundItemPhase = 'waiting' | 'due' | 'escalated' | 'reconcile';

export const REFUND_TASK_KINDS = [
  'missing_decision',
  'missing_funds',
  'award_mismatch',
] as const;

export interface RefundItem {
  /** Dedupe key of the staff task and of the follow-up records. */
  key: string;
  kind: RefundItemKind;
  releaseId: string | null;
  /** The item that is there: when it arrived, and its amount. */
  receivedOn: IsoDate;
  amountEur: number | null;
  /** Reconciliation: the other amount, if known. */
  otherAmountEur: number | null;
  /** Reconciliation: additional amount or revised total is still open. */
  awardUnclear: boolean;
  /** Reconciliation: a newer decision waits for its check. */
  uncheckedNewer: boolean;
  /** The amounts agree now, but a manager has to match them: the reason. */
  managerReason: string | null;
  /** A newer decision ended the match: a manager matches it again. */
  rematch: string | null;
  workingDay: number;
  phase: RefundItemPhase;
  alertOn: IsoDate;
  escalateOn: IsoDate;
}

export interface RefundCase {
  claimId: string;
  today: IsoDate;
  closures: Closures;
  days: Pick<RefundDocumentsSetting, 'missingDecision' | 'missingPayment'>;
  /** Latest published decision. */
  decision: {
    id: string;
    /** What it newly pays out (an additional award: the difference). */
    refundAmountEur: string | number | null;
    /** Further decision: staff have not said what its amount stands for. */
    awardUnclear?: boolean;
    /** A newer one waits for its check (unchecked-decisions.ts). */
    uncheckedNewer?: boolean;
    /** A person matched the money to another one (`settledByChoice`). */
    settled?: boolean;
    receivedOn: IsoDate;
  } | null;
  releases: {
    id: string;
    status: string;
    valueDate: IsoDate;
    amountReceivedEur: string | number;
    decisionId: string | null;
    matched: boolean;
    /** Set while a manager has to match it (match-hold.ts). */
    heldReason?: string | null;
    /** A newer decision with another amount ended the match. */
    rematch?: string | null;
    signedOn: IsoDate | null;
  }[];
  /** Payment noted on the case without a recorded credit. */
  noted: { fundsOn: IsoDate | null; decisionOn: IsoDate | null };
}

/** What is missing in one case. Pure. */
export function refundItems(c: RefundCase): RefundItem[] {
  const live = c.releases.filter((r) => r.status !== 'cancelled');
  const waiting = live.filter((r) => r.status === 'open' && !r.matched);
  const d = c.decision;
  // A decision already behind another payout does not answer a new credit.
  // Payouts signed before the match was recorded count by their date.
  const free =
    d &&
    !live.some(
      (r) =>
        (r.matched && r.decisionId === d.id) ||
        (r.status === 'signed' &&
          (r.decisionId === d.id ||
            (!r.decisionId && !!r.signedOn && r.signedOn >= d.receivedOn)))
    )
      ? d
      : null;
  const amount = (v: string | number | null) =>
    v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);

  const build = (
    kind: RefundItemKind,
    key: string,
    releaseId: string | null,
    receivedOn: IsoDate,
    amountEur: number | null,
    otherAmountEur: number | null = null,
    managerReason: string | null = null,
    rematch: string | null = null
  ): RefundItem => {
    const days =
      kind === 'payment' ? c.days.missingPayment : c.days.missingDecision;
    const workingDay =
      receivedOn > c.today
        ? 0
        : businessDaysElapsed(receivedOn, c.today, c.closures);
    return {
      key,
      kind,
      releaseId,
      receivedOn,
      amountEur,
      otherAmountEur,
      awardUnclear: kind === 'reconcile' && !!d?.awardUnclear,
      uncheckedNewer: kind === 'reconcile' && !!d?.uncheckedNewer,
      managerReason:
        otherAmountEur !== null && amountsMatch(otherAmountEur, amountEur ?? 0)
          ? managerReason
          : null,
      rematch,
      workingDay,
      phase:
        kind === 'reconcile'
          ? 'reconcile'
          : workingDay >= days.escalateDay
            ? 'escalated'
            : workingDay >= days.alertDay
              ? 'due'
              : 'waiting',
      alertOn: businessDayN(receivedOn, days.alertDay, c.closures),
      escalateOn: businessDayN(receivedOn, days.escalateDay, c.closures),
    };
  };

  // Signed for the older decision: held until it is matched again.
  const again = live.filter((r) => r.rematch && !waiting.includes(r));
  if (waiting.length || again.length)
    return [...waiting, ...again].map((r) =>
      free || r.rematch
        ? // Both sides are there and still not matched: amounts differ or
          // are missing, or it is unclear which credit belongs to it.
          build(
            'reconcile',
            `award_mismatch:${r.id}`,
            r.id,
            r.valueDate,
            amount(r.amountReceivedEur),
            amount(free?.refundAmountEur ?? null),
            r.heldReason ?? null,
            r.rematch ?? null
          )
        : build(
            'decision',
            `missing_decision:${r.id}`,
            r.id,
            r.valueDate,
            amount(r.amountReceivedEur)
          )
    );
  // A decision that awards nothing has no payment to wait for.
  if (free && !free.settled && amount(free.refundAmountEur) !== 0)
    return [
      build(
        'payment',
        `missing_funds:${free.id}`,
        null,
        free.receivedOn,
        amount(free.refundAmountEur)
      ),
    ];
  if (!live.length && !d && c.noted.fundsOn && !c.noted.decisionOn)
    return [
      build(
        'decision',
        `missing_decision:case:${c.claimId}`,
        null,
        c.noted.fundsOn,
        null
      ),
    ];
  return [];
}

const eur = (n: number) =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'EUR' }).format(
    n
  );

/** The case's reference; never the client's name. */
export const caseReference = (claim: {
  id: string;
  lawFirmRef: string | null;
}): string => claim.lawFirmRef || claim.id.slice(0, 8).toUpperCase();

/** Staff task for an item, or null while it is only being waited for. */
export function refundTask(
  item: RefundItem,
  reference: string,
  days: RefundCase['days']
): {
  task: (typeof REFUND_TASK_KINDS)[number];
  title: string;
  detail: string;
  escalate: boolean;
} | null {
  if (item.phase === 'waiting') return null;
  const on = formatLongDate(item.receivedOn);
  if (item.kind === 'reconcile') {
    const { amountEur: got, otherAmountEur: award } = item;
    return {
      task: 'award_mismatch',
      title: item.rematch
        ? `${item.rematch.startsWith(CORRECTED_AMOUNT) ? 'Decision corrected' : 'Newer decision'}, match the payment again · ${reference}`
        : `Reconcile refund · ${reference}`,
      detail: item.rematch
        ? `${item.rematch} The credit is ${eur(got ?? 0)} of ${on}. ${item.rematch.startsWith(CORRECTED_AMOUNT) ? 'Compare the decision' : 'Compare both decisions'} with it. A manager then matches the payment again on the claim under Payout, with a reason. Until then the payout does not go on.`
        : item.uncheckedNewer
          ? `${eur(got ?? 0)} was credited on ${on}, and a newer decision waits for its check. Verify and publish it, or reject it; the payment is compared again then. No invoice and no payout message until then.`
          : item.awardUnclear
            ? `A further decision is on file for the ${eur(got ?? 0)} credited on ${on}. Record whether it states the additional amount or the revised total. No payout message goes to the client until then.`
            : award === null
              ? `The decision for the ${eur(got ?? 0)} credited on ${on} is on file without a refund amount. Enter the amount from the decision or confirm the match. No payout message goes to the client until then.`
              : item.managerReason
                ? `The decision and the credit of ${eur(got ?? 0)} on ${on} agree now, but not before the decision was corrected or replaced. ${item.managerReason} A manager has to approve the match. No payout message goes to the client until then.`
                : amountsMatch(award, got ?? 0)
                  ? `The decision and the credit of ${eur(got ?? 0)} on ${on} agree, but it is unclear which payment they belong to. Confirm the match. No payout message goes to the client until then.`
                  : `The decision awards ${eur(award)}, but ${eur(got ?? 0)} was credited on ${on}. Check both and confirm the match or correct the record. No payout message goes to the client until then.`,
      escalate: false,
    };
  }
  const full = (n: number) => `${n} working day${n === 1 ? '' : 's'}`;
  const decision = item.kind === 'decision';
  const d = decision ? days.missingDecision : days.missingPayment;
  const escalate = item.phase === 'escalated';
  return {
    task: decision ? 'missing_decision' : 'missing_funds',
    title: `Missing ${decision ? 'Bescheid' : 'payment'} · ${reference}`,
    detail: `${
      decision
        ? `Escrow payment received on ${on}. No matching refund decision after ${full(d.alertDay - 1)}. Check unmatched documents and record the next follow-up.`
        : `Refund decision received on ${on}. No matching escrow payment after ${full(d.alertDay - 1)}. Check unmatched payments before asking anyone and record the next follow-up.`
    }${escalate ? ` Unresolved on working day ${d.escalateDay}: escalated.` : ''}`,
    escalate,
  };
}

const berlin = (d: Date | null) => (d ? todayBerlin(d) : null);

type DecisionRow = typeof payoutDecisions.$inferSelect;
type ReleaseRow = typeof payoutReleases.$inferSelect;

/** Rows of one case → input of `refundItems`. */
export function refundCase(input: {
  claimId: string;
  today: IsoDate;
  closures: Closures;
  days: RefundCase['days'];
  decision: DecisionRow | null;
  releases: ReleaseRow[];
  status: string | null;
  fundsReceivedAt: Date | null;
  decisionReceivedAt: Date | null;
  uncheckedNewer?: boolean;
}): RefundCase {
  // A finished case without a recorded credit was paid out elsewhere.
  const paidElsewhere =
    input.status === 'completed' &&
    !input.releases.some((r) => r.status !== 'cancelled');
  const d = paidElsewhere ? null : input.decision;
  const award = d ? awardState(d, input.releases) : null;
  return {
    claimId: input.claimId,
    today: input.today,
    closures: input.closures,
    days: input.days,
    decision: d
      ? {
          id: d.id,
          // Already paid out: only the stated amount is left to show.
          refundAmountEur:
            award?.kind === 'paid'
              ? d.refundAmountEur
              : (award?.payableEur ?? null),
          awardUnclear: award?.kind === 'unclear',
          uncheckedNewer: !!input.uncheckedNewer,
          settled: settledByChoice(d, input.releases),
          receivedOn: d.atlaesReceivedAt ?? d.receivedAt,
        }
      : null,
    releases: input.releases.map((r) => ({
      id: r.id,
      status: r.status,
      valueDate: r.valueDate,
      amountReceivedEur: r.amountReceivedEur,
      decisionId: r.decisionId,
      matched: !!r.matchedAt && !rematchPending(r),
      rematch: rematchReason(r),
      heldReason: isMatchHeld(r) ? r.matchHeldReason : null,
      signedOn: berlin(r.signedAt),
    })),
    noted: {
      // A finished case without a recorded credit was paid out elsewhere.
      fundsOn:
        input.status === 'completed' ? null : berlin(input.fundsReceivedAt),
      decisionOn: berlin(input.decisionReceivedAt),
    },
  };
}

export interface RefundFollowUpView {
  id: string;
  /** What was done; null for a plain assignment. */
  action: string | null;
  owner: string | null;
  nextFollowUpOn: IsoDate | null;
  by: string | null;
  at: string;
}

export interface OutstandingRefund extends RefundItem {
  claimId: string;
  client: string;
  reference: string;
  owner: string | null;
  /** A file is on the case but nobody has verified it yet. */
  unverifiedUpload: boolean;
  lastFollowUp: RefundFollowUpView | null;
  nextFollowUpOn: IsoDate | null;
  /** Staff have to act today. */
  dueToday: boolean;
  history: RefundFollowUpView[];
}

export class RefundDocumentsError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 400
  ) {
    super(message);
  }
}

export class RefundDocumentsService {
  /** Every open item, the longest waiting first. */
  static async list(
    now: Date = new Date(),
    only?: string
  ): Promise<{ today: IsoDate; items: OutstandingRefund[] }> {
    const today = todayBerlin(now);
    const [decided, credited, noted] = await Promise.all([
      db
        .selectDistinct({ id: payoutDecisions.claimId })
        .from(payoutDecisions)
        .where(isNotNull(payoutDecisions.publishedAt)),
      db
        .selectDistinct({ id: payoutReleases.claimId })
        .from(payoutReleases)
        .where(
          and(
            eq(payoutReleases.status, 'open'),
            isNull(payoutReleases.matchedAt)
          )
        ),
      db
        .select({ id: claimCase.id })
        .from(claimCase)
        .where(
          and(
            isNotNull(claimCase.fundsReceivedAt),
            isNull(claimCase.decisionReceivedAt)
          )
        ),
    ]);
    let ids = [
      ...new Set([...decided, ...credited, ...noted].map((r) => r.id)),
    ];
    if (only) ids = ids.filter((id) => id === only);
    if (!ids.length) return { today, items: [] };

    const claims = (
      await db
        .select({
          id: claimCase.id,
          status: claimCase.status,
          firstName: claimCase.firstName,
          lastName: claimCase.lastName,
          lawFirmRef: claimCase.lawFirmRef,
          caseType: claimCase.caseType,
          pensionType: claimCase.pensionType,
          applicationId: claimCase.applicationId,
          handlingRoute: claimCase.handlingRoute,
          owner: claimCase.communicationOwner,
          fundsReceivedAt: claimCase.fundsReceivedAt,
          decisionReceivedAt: claimCase.decisionReceivedAt,
        })
        .from(claimCase)
        .where(inArray(claimCase.id, ids))
    ).filter(
      (c) =>
        readinessGated(c) && !['draft', 'rejected'].includes(c.status ?? '')
    );
    ids = claims.map((c) => c.id);
    if (!ids.length) return { today, items: [] };

    const [decisions, releases, entries, days, closures] = await Promise.all([
      db
        .select()
        .from(payoutDecisions)
        .where(inArray(payoutDecisions.claimId, ids))
        .orderBy(desc(payoutDecisions.createdAt)),
      db
        .select()
        .from(payoutReleases)
        .where(inArray(payoutReleases.claimId, ids)),
      db
        .select({ f: refundFollowUps, by: users.email })
        .from(refundFollowUps)
        .leftJoin(users, eq(users.id, refundFollowUps.createdBy))
        .where(inArray(refundFollowUps.claimId, ids))
        .orderBy(desc(refundFollowUps.createdAt)),
      OpsSettingsService.refundDocuments(),
      OpsSettingsService.closures(),
    ]);

    const unchecked = await newerUncheckedOf(ids);
    const items: OutstandingRefund[] = [];
    for (const claim of claims) {
      const own = decisions.filter((d) => d.claimId === claim.id);
      for (const item of refundItems(
        refundCase({
          claimId: claim.id,
          today,
          closures,
          days,
          decision: latestPublished(own),
          releases: releases.filter((r) => r.claimId === claim.id),
          status: claim.status,
          fundsReceivedAt: claim.fundsReceivedAt,
          decisionReceivedAt: claim.decisionReceivedAt,
          uncheckedNewer: unchecked.has(claim.id),
        })
      )) {
        const history = entries
          .filter((e) => e.f.itemKey === item.key)
          .map(({ f, by }) => ({
            id: f.id,
            action: f.action,
            owner: f.owner,
            nextFollowUpOn: f.nextFollowUpOn,
            by,
            at: f.createdAt.toISOString(),
          }));
        const last = history.find((h) => h.action) ?? null;
        const next = last?.nextFollowUpOn ?? null;
        items.push({
          ...item,
          claimId: claim.id,
          client:
            [claim.firstName, claim.lastName].filter(Boolean).join(' ') ||
            'Unnamed',
          reference: caseReference(claim),
          owner: history.find((h) => h.owner)?.owner ?? claim.owner ?? null,
          unverifiedUpload:
            item.uncheckedNewer ||
            (item.kind === 'decision' &&
              own.some((d) => !d.publishedAt && d.source !== UPLOAD_REJECTED)),
          lastFollowUp: last,
          nextFollowUpOn: next,
          dueToday: item.phase !== 'waiting' && (!next || next <= today),
          history,
        });
      }
    }
    items.sort(
      (a, b) =>
        a.receivedOn.localeCompare(b.receivedOn) || a.key.localeCompare(b.key)
    );
    return { today, items };
  }

  /** Items somebody has to act on today (menu badge). */
  static async dueCount(now: Date = new Date()): Promise<number> {
    return (await this.list(now)).items.filter((i) => i.dueToday).length;
  }

  /**
   * Records what was done and when to look again, or a new owner. Never
   * resolves the item: that takes the missing document or payment.
   */
  static async record(
    claimId: string,
    input: {
      key: string;
      action?: string | null;
      owner?: string | null;
      nextFollowUpOn?: string | null;
    },
    actor: { id: string },
    now: Date = new Date()
  ): Promise<void> {
    const { today, items } = await this.list(now, claimId);
    if (!items.some((i) => i.key === input.key))
      throw new RefundDocumentsError(
        'This item is no longer outstanding. Reload the list.',
        409
      );
    const action = input.action?.trim() || null;
    const owner = input.owner?.trim() || null;
    const next = input.nextFollowUpOn || null;
    if (!action && !owner)
      throw new RefundDocumentsError('Enter what was done or an owner.');
    if (action && !next)
      throw new RefundDocumentsError('Enter the date of the next follow-up.');
    if (next && (!isIsoDate(next) || next <= today))
      throw new RefundDocumentsError('The next follow-up must be after today.');
    await db.transaction(async (tx) => {
      await tx.insert(refundFollowUps).values({
        claimId,
        itemKey: input.key,
        action,
        owner,
        nextFollowUpOn: action ? next : null,
        createdBy: actor.id,
      });
      await tx.insert(auditLogs).values({
        userId: actor.id,
        action: 'refund_follow_up_recorded',
        resource: 'claim',
        resourceId: claimId,
        details: { key: input.key, action, owner, nextFollowUpOn: next },
      });
    });
  }

  /** The escalation is on the same task; true only the first time. */
  static async markEscalated(key: string, detail: string): Promise<boolean> {
    const [row] = await db
      .update(payoutTasks)
      .set({
        escalatedAt: new Date(),
        urgent: true,
        detail,
        // Marked done by hand while the item was still missing.
        status: 'open',
        resolvedAt: null,
        resolvedBy: null,
        resolutionNote: null,
      })
      .where(
        and(eq(payoutTasks.dedupeKey, key), isNull(payoutTasks.escalatedAt))
      )
      .returning({ id: payoutTasks.id });
    return !!row;
  }

  /** GPR only: these tasks close when the item arrives, not by hand. */
  static async closesItself(taskId: string): Promise<boolean> {
    const [row] = await db
      .select({
        kind: payoutTasks.kind,
        id: claimsTable.id,
        caseType: claimsTable.caseType,
        pensionType: claimsTable.pensionType,
        applicationId: claimsTable.applicationId,
        handlingRoute: claimsTable.handlingRoute,
      })
      .from(payoutTasks)
      .innerJoin(claimsTable, eq(claimsTable.id, payoutTasks.claimId))
      .where(and(eq(payoutTasks.id, taskId), ne(payoutTasks.status, 'done')))
      .limit(1);
    return (
      !!row &&
      (REFUND_TASK_KINDS as readonly string[]).includes(row.kind) &&
      readinessGated(row)
    );
  }
}
