/**
 * The missing rest of a partial payment (handover v1.2 ch. 07: "any balance
 * still due"). When staff match a credit that is lower than what the
 * decision pays out, a staff task follows the rest: one per credit, due on
 * the working day on which a missing payment is investigated (Settings →
 * refund documents, working day 8 unless changed). The newest credit of the
 * decision carries it. It closes by itself once the rest has been matched;
 * staff complete it when nothing more will come. What a person completed is
 * never opened again. GPR only.
 *
 * Nothing is booked, invoiced or sent from here.
 */
import { and, eq, inArray } from 'drizzle-orm';
import { payoutDecisions, payoutReleases } from '../drizzle/schema/payout';
import { claimsTable, resolveCaseType } from '../drizzle/schema/claims';
import { staffTasks, type StaffTaskRow } from '../drizzle/schema/staff-tasks';
import { OpsSettingsService } from './ops-settings';
import { awardFigures } from './payout-flow/additional-award';
import { todayBerlin } from './payout-flow/deadlines';
import { guarded } from './staff-tasks/guarded';
import {
  closeForSource,
  eligibleOwner,
  insertTask,
  lockTask,
  setReopened,
  updateFacts,
  type Executor,
} from './staff-tasks/store';
import { taskDueDate } from '../utils/staff-tasks';

export const restKey = (releaseId: string) => `partial_rest:${releaseId}`;

type DecisionRow = Pick<
  typeof payoutDecisions.$inferSelect,
  'id' | 'refundAmountEur' | 'awardBasis' | 'priorAwardEur'
>;
type ReleaseRow = Pick<
  typeof payoutReleases.$inferSelect,
  | 'id'
  | 'status'
  | 'decisionId'
  | 'matchedAt'
  | 'amountReceivedEur'
  | 'valueDate'
>;

const cents = (eur: string | number) => Math.round(Number(eur) * 100);
const euro = (c: number) =>
  `EUR ${Math.trunc(c / 100)}.${String(Math.abs(c % 100)).padStart(2, '0')}`;

/** Credits matched to this decision, oldest first. */
const matchedTo = (decisionId: string, releases: ReleaseRow[]) =>
  releases
    .filter(
      (r) =>
        r.decisionId === decisionId && r.matchedAt && r.status !== 'cancelled'
    )
    .sort((a, b) => a.matchedAt!.getTime() - b.matchedAt!.getTime());

/** What the decision pays out itself, without earlier awards; in cents. */
export function payableCents(d: DecisionRow): number | null {
  const figures = awardFigures(d);
  if (figures) return cents(figures.additionalEur);
  return d.refundAmountEur === null || d.awardBasis
    ? null
    : cents(d.refundAmountEur);
}

/**
 * The rest as the task names it, in cents. It follows the record while the
 * task is open, so on a closed one it is the rest at that time.
 */
export const restOf = (detail: string | null): number =>
  cents(detail?.match(/Still due: EUR (\d+\.\d\d)\./)?.[1] ?? 0);

/** For the log entry of a match: the other payouts and what is missing. */
export function paymentPosition(
  d: DecisionRow,
  releases: ReleaseRow[],
  matchedNow: ReleaseRow
) {
  const payable = payableCents(d);
  const received = [
    ...matchedTo(d.id, releases).filter((r) => r.id !== matchedNow.id),
    matchedNow,
  ].reduce((sum, r) => sum + cents(r.amountReceivedEur), 0);
  return {
    priorReleases: releases
      .filter((r) => r.id !== matchedNow.id && r.status !== 'cancelled')
      .map((r) => ({
        releaseId: r.id,
        amountEur: r.amountReceivedEur,
        valueDate: r.valueDate,
        status: r.status,
        decisionId: r.decisionId,
      })),
    balanceDueEur:
      payable === null
        ? null
        : (Math.max(0, payable - received) / 100).toFixed(2),
  };
}

/**
 * The tasks as the record says. `matchedNow`: staff just matched this
 * credit; only then a task opens, so nothing starts for older cases.
 */
export async function syncMissingRest(
  exec: Executor,
  claimId: string,
  actorId: string | null,
  matchedNow: string | null = null
): Promise<void> {
  return guarded(exec, 'rest of a payment', { claimId }, async (tx) => {
    const [claim] = await tx
      .select({
        caseType: claimsTable.caseType,
        pensionType: claimsTable.pensionType,
        applicationId: claimsTable.applicationId,
      })
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .for('update');
    if (!claim || resolveCaseType(claim) !== 'drv_refund') return;
    const releases: ReleaseRow[] = await tx
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.claimId, claimId));
    if (!releases.length) return;
    const tasks: StaffTaskRow[] = await tx
      .select()
      .from(staffTasks)
      .where(
        and(
          eq(staffTasks.claimId, claimId),
          inArray(
            staffTasks.dedupeKey,
            releases.map((r) => restKey(r.id))
          )
        )
      );
    if (!matchedNow && !tasks.length) return;
    const decisions: DecisionRow[] = await tx
      .select()
      .from(payoutDecisions)
      .where(eq(payoutDecisions.claimId, claimId));

    const missing = new Map<string, { release: ReleaseRow; detail: string }>();
    for (const d of decisions) {
      const credits = matchedTo(d.id, releases);
      const last = credits[credits.length - 1];
      const payable = payableCents(d);
      if (!last || payable === null) continue;
      const received = credits.reduce(
        (sum, r) => sum + cents(r.amountReceivedEur),
        0
      );
      if (received >= payable) continue;
      missing.set(restKey(last.id), {
        release: last,
        detail: `${euro(payable)} are payable under the decision, ${euro(received)} arrived so far. Still due: ${euro(payable - received)}. Look for the rest under Funds received and ask the pension office if it does not come. Match a further credit to the same decision only after checking this balance. Complete this task with a note if nothing more will come.`,
      });
    }

    await closeForSource(
      tx,
      {
        dedupeKeys: tasks
          .map((t) => t.dedupeKey!)
          .filter((key) => !missing.has(key)),
      },
      // Nobody: that is how a task a person completed is told apart.
      { actorId: null, reason: 'No longer missing for this credit' }
    );
    for (const [key, m] of missing) {
      const known = tasks.find((t) => t.dedupeKey === key);
      if (known) {
        const task = await lockTask(tx, known.id);
        if (!task || (task.status !== 'open' && task.closedBy)) continue;
        if (task.status !== 'open')
          await setReopened(tx, task, null, 'Part of the payment is missing');
        await updateFacts(tx, task, null, { detail: m.detail });
        continue;
      }
      if (m.release.id !== matchedNow) continue;
      const [days, settings] = await Promise.all([
        OpsSettingsService.refundDocuments(),
        OpsSettingsService.forStaffTasks(tx),
      ]);
      const today = todayBerlin();
      const due = taskDueDate(
        'general',
        m.release.valueDate,
        settings.closures,
        days.missingPayment.alertDay
      );
      await insertTask(tx, {
        claimId,
        type: 'general',
        title: 'Part of the refund has not arrived: follow up the rest',
        detail: m.detail,
        ownerId: await eligibleOwner(
          tx,
          'general',
          (settings.owners as Record<string, string | null>).general
        ),
        dueDate:
          due > today
            ? due
            : taskDueDate('general', today, settings.closures, 1),
        dedupeKey: key,
        createdBy: actorId,
        rule: 'partial_payment',
      });
    }
  });
}
