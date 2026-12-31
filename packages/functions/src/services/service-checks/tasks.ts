/**
 * The staff task of a check: one per check, the same record from the page
 * "Additional services" and from My Work. It follows what is on file and
 * closes when nothing is left for staff to do.
 */
import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { whenTableExists } from '../../utils/missing-table';
import {
  serviceCheckFindings,
  serviceChecks,
  type ServiceCheckFindingRow,
  type ServiceCheckRow,
} from '../../drizzle/schema/service-checks';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import {
  checkWork,
  type CheckWork,
  type RefundFacts,
} from '../../utils/service-checks';
import { todayBerlin } from '../payout-flow/deadlines';
import {
  closeForSource,
  openForSource,
  type Executor,
} from '../staff-tasks/store';
import { refundFacts, type Exec } from './facts';

export const taskKey = (checkId: string) => `service_check:${checkId}`;

/** Without employer or client: titles carry no personal data. */
export const WORK_TITLES: Record<CheckWork, string> = {
  review: 'Check another German pension',
  decision: 'Refund approved: take the next step on the company pension',
  client_wants: 'Client wants the next step on another pension',
  action: 'Next action on another pension',
};
const NOT_TOLD =
  'The client has not been told that the refund was approved. Do not mention it until they have been.';

export const latestFinding = async (
  checkId: string,
  exec: Exec = db,
  /** Only what the client was shown. */
  shownOnly = false
): Promise<ServiceCheckFindingRow | null> =>
  (
    await exec
      .select()
      .from(serviceCheckFindings)
      .where(
        and(
          eq(serviceCheckFindings.checkId, checkId),
          shownOnly ? isNotNull(serviceCheckFindings.shownAt) : undefined
        )
      )
      .orderBy(desc(serviceCheckFindings.publishedAt))
      .limit(1)
  )[0] ?? null;

const NO_FACTS: RefundFacts = { approved: false, told: false, rejected: false };

/** The refund matters only to a finding that waits for it. */
export const factsFor = (
  check: Pick<ServiceCheckRow, 'claimId'>,
  finding: Pick<ServiceCheckFindingRow, 'needsDecision'> | null,
  exec: Exec = db
): Promise<RefundFacts> =>
  finding?.needsDecision
    ? refundFacts(check.claimId, exec)
    : Promise.resolve(NO_FACTS);

export const workOf = (
  check: ServiceCheckRow,
  finding: ServiceCheckFindingRow | null,
  facts: RefundFacts
): CheckWork | null =>
  checkWork(
    {
      closed: !!check.closedAt,
      reviewing: !!check.reviewSince,
      decisionFollowedUp: !!check.decisionFollowedUpAt,
      nextStepWanted: !!check.nextStepWantedAt,
      nextActionOn: check.nextActionOn,
    },
    finding,
    facts
  );

export async function syncCheckTask(
  tx: Executor,
  checkId: string,
  by: {
    actorId: string | null;
    /** Somebody set the date just now: the task follows it. */
    dateSet?: boolean;
  } = { actorId: null }
): Promise<void> {
  const [check] = await tx
    .select()
    .from(serviceChecks)
    .where(eq(serviceChecks.id, checkId))
    .limit(1);
  const key = taskKey(checkId);
  const finding = check ? await latestFinding(checkId, tx) : null;
  const facts = check ? await factsFor(check, finding, tx) : NO_FACTS;
  const work = check ? workOf(check, finding, facts) : null;
  if (!work) {
    await closeForSource(
      tx,
      { dedupeKeys: [key] },
      {
        actorId: by.actorId,
        reason: check?.closedAt ? 'Check closed' : 'Nothing left to do now',
      }
    );
    return;
  }
  const title = WORK_TITLES[work];
  const [now] = await tx
    .select({ title: staffTasks.title, status: staffTasks.status })
    .from(staffTasks)
    .where(eq(staffTasks.dedupeKey, key))
    .limit(1);
  await openForSource(tx, {
    type: 'additional_service_check',
    dedupeKey: key,
    source: { type: 'service_check', id: checkId },
    claimId: check.claimId,
    title,
    detail:
      work === 'decision'
        ? facts.told
          ? check.nextAction
          : [NOT_TOLD, check.nextAction].filter(Boolean).join(' ')
        : work === 'action'
          ? check.nextAction
          : null,
    receivedAt:
      (work === 'review' && check.reviewSince) ||
      (work === 'client_wants' && check.nextStepWantedAt) ||
      new Date(),
    rule: 'service_check',
    actorId: by.actorId,
    reopenReason: title,
    ...(work === 'action'
      ? { dueDate: check.nextActionOn!, exactDueDate: true }
      : {}),
    // Other work than before has its own day; else staff keep theirs.
    moveDueDate: now?.title !== title || (work === 'action' && !!by.dateSet),
  });
}

/** The refund decision was published: checks that waited for it. */
export async function decisionForChecks(
  claimId: string,
  actorId: string | null
): Promise<void> {
  try {
    const rows = await whenTableExists<{ id: string }[]>(
      () =>
        db
          .select({ id: serviceChecks.id })
          .from(serviceChecks)
          .where(
            and(
              eq(serviceChecks.claimId, claimId),
              isNull(serviceChecks.closedAt)
            )
          ),
      []
    );
    for (const { id } of rows)
      await db.transaction((tx: any) => syncCheckTask(tx, id, { actorId }));
  } catch (error) {
    // The daily check opens it instead.
    logger.error('Additional services not told of the decision', {
      claimId,
      ...toErrorMeta(error),
    });
  }
}

/** Daily: whatever a missed event left behind. */
export async function syncOpenChecks(): Promise<number> {
  const rows = await whenTableExists<{ id: string }[]>(
    () =>
      db
        .select({ id: serviceChecks.id })
        .from(serviceChecks)
        .where(isNull(serviceChecks.closedAt)),
    []
  );
  for (const { id } of rows)
    await db.transaction((tx: any) => syncCheckTask(tx, id));
  return 0;
}
