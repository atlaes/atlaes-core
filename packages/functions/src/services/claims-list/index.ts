/**
 * The Claims list of the admin (handover v1.2 ch. 02): every claim in one
 * view (rule.ts), with who does what next and when.
 *
 * All claims that match the filters are read lightly and placed in memory,
 * with a fixed number of queries whatever their number; the counts of the
 * tabs and the list come from the same placed rows and cannot differ. The
 * full columns are read for one page only.
 */

import { and, desc, eq, gt, inArray, isNull, ne, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import {
  claimDocuments,
  claimWorkflowStates,
  claimsTable,
  defaultHandlingRoute,
  resolveCaseType,
  type ClaimSubmissionHold,
} from '../../drizzle/schema/claims';
import { correctionHolds } from '../../drizzle/schema/correction-holds';
import { claimFilings } from '../../drizzle/schema/claim-filings';
import { claimRefilings } from '../../drizzle/schema/claim-refilings';
import { clientRequests } from '../../drizzle/schema/client-requests';
import { drvObjections } from '../../drizzle/schema/drv-objections';
import { drvRejections } from '../../drizzle/schema/drv-rejections';
import { eligibilityDecisions } from '../../drizzle/schema/eligibility-decisions';
import { identityWindows } from '../../drizzle/schema/identity-windows';
import { payoutReleases } from '../../drizzle/schema/payout';
import { payoutTasks } from '../../drizzle/schema/payout-emails';
import {
  payoutReleaseHolds,
  payoutReturns,
} from '../../drizzle/schema/payout-holds';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { users } from '../../drizzle/schema/shared';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { whenTableExists } from '../../utils/missing-table';
import { effectiveOwnerOf } from '../../utils/staff-cover';
import { compareQueue, nearestDeadline } from '../../utils/staff-queue';
import { identityPhase, opensOn } from '../../utils/identity-window-rules';
import {
  ClaimsApplicationService,
  LETTERSHOP_SEND_PENDING,
} from '../claims-application';
import { endedState, type EndedState } from '../claim-ended';
import {
  DEFAULT_COMMUNICATION_OWNER,
  claimCase,
  noNextUpdate,
  openPromiseOf,
  shownOfficeAction,
} from '../client-updates/case-columns';
import { objectionBlocks } from '../filings/rejections';
import {
  NO_OWNER,
  ownerResolver,
  type FollowUpOwner,
} from '../follow-up-owners';
import { officeKey, PensionOfficesService } from '../office-calls/offices';
import { OpsSettingsService } from '../ops-settings';
import { PAPERS_AFTER_ORDER, missingPapers } from '../orders';
import { todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { RefundDocumentsService } from '../payout-flow/refund-documents';
import { clientTransfer } from '../payout-queue/lines';
import { StaffRolesService } from '../staff-roles';
import { loadCover } from '../staff-tasks/cover';
import {
  claimListConditions,
  type ClaimListFilters,
  type LIST_ONLY_FILTERS,
} from './filters';
import {
  CLAIM_VIEWS,
  isIntake,
  placeClaim,
  type ClaimFacts,
  type ClaimView,
  type ClosedKind,
  type Placement,
  type RejectionFacts,
  type ReleaseFacts,
  type TransferStage,
} from './rule';

export const CLAIM_HOLDS = ['correction', 'payout'] as const;
export type ClaimHold = (typeof CLAIM_HOLDS)[number];
/** Filter value: no pension office, or nobody who has to act. */
export const NONE = 'none';

export interface ClaimsListFilters extends ClaimListFilters {
  /** Without it: all claims. */
  view?: ClaimView;
  /** All claims: with or without the applications nobody finished. */
  intake?: 'only' | 'without';
  /**
   * One of the filters above that narrows the list and not the counts, for
   * a start list whose filter the views do not take over.
   */
  listOnly?: (typeof LIST_ONLY_FILTERS)[number];
  closedAs?: ClosedKind | 'open_points';
  /** `officeKey` of the pension office, or 'none'. */
  office?: string;
  /** Staff id or `name:…`, or 'none'. */
  owner?: string;
  hold?: ClaimHold;
  sort?: 'submittedAt' | 'updatedAt' | 'createdAt' | 'next';
  dir?: 'asc' | 'desc';
  page?: number;
  limit?: number;
}

export interface NextStep {
  title: string;
  date: IsoDate;
  overdue: boolean;
  urgent: boolean;
  owner: FollowUpOwner;
}

/** What the list shows beside the columns it always had. */
export interface ClaimWork extends Placement {
  /** Also makes the closed-case guard treat the entry as this claim. */
  claimId: string;
  office: string | null;
  holds: ('submission' | ClaimHold)[];
  next: NextStep | null;
  /** More open steps than the one shown. */
  moreSteps: number;
  /** Who looks after the client; null for the other services. */
  caseOwner: FollowUpOwner | null;
}

interface Placed {
  id: string;
  submittedAt: Date | null;
  updatedAt: Date | null;
  createdAt: Date | null;
  work: ClaimWork;
  officeKey: string | null;
  /** Every open step, the most pressing first. */
  steps: NextStep[];
}

/** Clearing this hold is how staff say that they sent the claim. */
const SENT_BY_HAND_HOLD: ClaimSubmissionHold = 'manual_submission_required';

const berlin = (d: Date | null | undefined) => (d ? todayBerlin(d) : null);
const PAPER_LABELS: Record<string, string> = {
  certified_id_form: 'A1002 (identity confirmation)',
};

const groupBy = <T>(rows: T[], key: (r: T) => string | null) => {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    if (!k) continue;
    const have = out.get(k);
    if (have) have.push(r);
    else out.set(k, [r]);
  }
  return out;
};

const loadClaims = (filters: ClaimListFilters) =>
  db
    .select({
      id: claimsTable.id,
      userId: claimsTable.userId,
      status: claimsTable.status,
      payoutOnly: claimsTable.payoutOnly,
      caseType: claimsTable.caseType,
      pensionType: claimsTable.pensionType,
      applicationId: claimsTable.applicationId,
      handlingRoute: claimsTable.handlingRoute,
      submissionHold: claimsTable.submissionHold,
      reviewStatus: claimsTable.reviewStatus,
      orderFlow: claimsTable.orderFlow,
      fileFrom: claimsTable.fileFrom,
      caseState: claimsTable.lawFirmCaseState,
      releasedAt: claimsTable.lawFirmReleasedAt,
      downloadedAt: claimsTable.lawFirmDownloadedAt,
      lawFirmSubmittedAt: claimsTable.lawFirmSubmittedAt,
      lawFirmStoppedAt: claimsTable.lawFirmStoppedAt,
      dispatchedAt: claimsTable.submissionDispatchedAt,
      lettershopId: claimsTable.lettershopSubmissionId,
      providerPaidAt: claimsTable.bavPayoutRecordedAt,
      payoutHoldAt: claimsTable.payoutHoldAt,
      payoutHoldReason: claimsTable.payoutHoldReason,
      submittedAt: claimsTable.submittedAt,
      updatedAt: claimsTable.updatedAt,
      createdAt: claimsTable.createdAt,
      ended: sql<EndedState | null>`${endedState}`,
      // The same table through the client-updates view of it.
      submissionDate: claimCase.submissionDate,
      pensionOffice: claimCase.pensionOffice,
      drvOffice: claimCase.drvOffice,
      communicationOwner: claimCase.communicationOwner,
      nextClientUpdateDue: claimCase.nextClientUpdateDue,
      nextOfficeAction: claimCase.nextOfficeAction,
      decisionReceivedAt: claimCase.decisionReceivedAt,
      fundsReceivedAt: claimCase.fundsReceivedAt,
      clientUpdateStoppedAt: claimCase.clientUpdateStoppedAt,
      clientUpdateStopReason: claimCase.clientUpdateStopReason,
    })
    .from(claimsTable)
    .leftJoin(users, eq(claimsTable.userId, users.id))
    .where(claimListConditions(filters));

type ClaimRow = Awaited<ReturnType<typeof loadClaims>>[number];

/**
 * What the views need beside the claim itself. Only what is open or in use
 * is read, for all claims at once: these are small tables or few rows.
 */
async function loadRest(today: IsoDate) {
  const [
    tasks,
    corrections,
    windows,
    eligibility,
    rejections,
    objections,
    laterFilings,
    refilings,
    requests,
    papers,
    releases,
    lines,
    releaseHolds,
    returns,
    alerts,
    openRefunds,
    sentByHand,
  ] = await Promise.all([
    whenTableExists(
      () =>
        db
          .select({
            id: staffTasks.id,
            claimId: staffTasks.claimId,
            type: staffTasks.type,
            title: staffTasks.title,
            priority: staffTasks.priority,
            ownerId: staffTasks.ownerId,
            createdBy: staffTasks.createdBy,
            dueDate: staffTasks.dueDate,
            hardDeadline: staffTasks.hardDeadline,
            receivedAt: staffTasks.receivedAt,
            sourceId: staffTasks.sourceId,
          })
          .from(staffTasks)
          .where(eq(staffTasks.status, 'open')),
      []
    ),
    whenTableExists(
      () =>
        db
          .select()
          .from(correctionHolds)
          .where(isNull(correctionHolds.endedAt)),
      []
    ),
    whenTableExists(() => db.select().from(identityWindows), []),
    whenTableExists(
      () =>
        db
          .selectDistinctOn([eligibilityDecisions.claimId], {
            claimId: eligibilityDecisions.claimId,
            kind: eligibilityDecisions.kind,
          })
          .from(eligibilityDecisions)
          .orderBy(
            eligibilityDecisions.claimId,
            desc(eligibilityDecisions.createdAt)
          ),
      []
    ),
    whenTableExists(
      () =>
        db
          .select()
          .from(drvRejections)
          .where(inArray(drvRejections.state, ['possible', 'recorded']))
          .orderBy(desc(drvRejections.createdAt)),
      []
    ),
    whenTableExists(
      () =>
        db
          .select({
            rejectionId: drvObjections.rejectionId,
            state: drvObjections.state,
            outcome: drvObjections.outcome,
          })
          .from(drvObjections),
      []
    ),
    // The first filing is on the claim itself.
    whenTableExists(
      () =>
        db
          .select()
          .from(claimFilings)
          .where(gt(claimFilings.number, 1))
          .orderBy(desc(claimFilings.number)),
      []
    ),
    whenTableExists(
      () =>
        db
          .select({
            claimId: claimRefilings.claimId,
            releasedAt: claimRefilings.releasedAt,
            downloadedAt: claimRefilings.downloadedAt,
          })
          .from(claimRefilings)
          .where(eq(claimRefilings.state, 'released')),
      []
    ),
    whenTableExists(
      () =>
        db
          .select({
            claimId: clientRequests.claimId,
            title: clientRequests.title,
            state: clientRequests.state,
          })
          .from(clientRequests)
          .where(inArray(clientRequests.state, ['open', 'received']))
          .orderBy(clientRequests.createdAt),
      []
    ),
    db
      .selectDistinct({
        claimId: claimDocuments.claimId,
        role: claimDocuments.documentRole,
      })
      .from(claimDocuments)
      .where(inArray(claimDocuments.documentRole, [...PAPERS_AFTER_ORDER])),
    db
      .select()
      .from(payoutReleases)
      .where(ne(payoutReleases.status, 'cancelled'))
      .orderBy(desc(payoutReleases.createdAt)),
    db.select().from(payoutLines).where(eq(payoutLines.kind, 'client')),
    whenTableExists(
      () =>
        db
          .select()
          .from(payoutReleaseHolds)
          .where(isNull(payoutReleaseHolds.liftedAt)),
      []
    ),
    whenTableExists(
      () =>
        db
          .select({ releaseId: payoutReturns.releaseId })
          .from(payoutReturns)
          .where(isNull(payoutReturns.closedAt)),
      []
    ),
    db
      .select({ claimId: payoutTasks.claimId })
      .from(payoutTasks)
      .where(eq(payoutTasks.status, 'open')),
    db
      .select({ userId: claimsTable.userId, createdAt: claimsTable.createdAt })
      .from(claimsTable)
      .where(
        and(
          eq(claimsTable.caseType, 'drv_refund'),
          inArray(claimsTable.status, ['submitted', 'processing']),
          sql`${endedState} is null`
        )
      ),
    // "Mark as submitted manually" leaves only this entry behind.
    db
      .select({
        claimId: claimWorkflowStates.claimId,
        at: claimWorkflowStates.createdAt,
      })
      .from(claimWorkflowStates)
      .where(
        and(
          sql`${claimWorkflowStates.metadata}->>'action' = 'submission_hold_cleared'`,
          sql`${claimWorkflowStates.metadata}->>'hold' = ${SENT_BY_HAND_HOLD}`
        )
      )
      .orderBy(desc(claimWorkflowStates.createdAt)),
  ]);
  const [cover, staff, offices, { windowDays }, missing] = await Promise.all([
    loadCover(today),
    StaffRolesService.list(),
    whenTableExists(() => PensionOfficesService.list({ inactive: true }), []),
    OpsSettingsService.identityWindow(),
    RefundDocumentsService.list(),
  ]);
  const byClaim = <T extends { claimId: string | null }>(rows: T[]) =>
    groupBy(rows, (r) => r.claimId);
  const answered = new Set(laterFilings.flatMap((f) => f.answeredRejections));
  const objectionOf = new Map(objections.map((o) => [o.rejectionId, o]));
  const blocked = new Map<string, string>();
  for (const r of rejections) {
    const why =
      r.state === 'recorded' &&
      objectionBlocks(r, objectionOf.get(r.id) ?? null);
    if (why && r.claimId && !blocked.has(r.claimId))
      blocked.set(r.claimId, why);
  }
  return {
    tasks: byClaim(tasks),
    corrections: byClaim(corrections),
    windows: byClaim(windows),
    eligibility: byClaim(eligibility),
    rejections: byClaim(rejections),
    /** Filed again after these: history. */
    answered,
    objectionOf,
    blocked,
    laterFilings: byClaim(laterFilings),
    refilings: byClaim(refilings),
    requests: byClaim(requests),
    papers: byClaim(papers),
    releases: byClaim(releases),
    lines: groupBy(lines, (l) => l.payoutReleaseId),
    releaseHolds: groupBy(releaseHolds, (h) => h.releaseId),
    returned: new Set(returns.map((r) => r.releaseId)),
    alerts: byClaim(alerts),
    missing: byClaim(missing.items),
    openRefunds: groupBy(openRefunds, (c) => c.userId),
    sentByHand: byClaim(sentByHand),
    offices: new Map(offices.map((o) => [officeKey(o.name), o.name])),
    cover,
    staff,
    windowDays,
  };
}

type Rest = Awaited<ReturnType<typeof loadRest>>;
type ReleaseRow = typeof payoutReleases.$inferSelect;

/** As in the payments overview (payout-flow/overview.ts). */
export function releaseFacts(
  r: ReleaseRow,
  rest: Pick<Rest, 'lines' | 'releaseHolds' | 'returned'>
): ReleaseFacts {
  const t = clientTransfer(rest.lines.get(r.id) ?? []);
  const method = r.route === 'B' ? 'FX' : r.route === 'C' ? 'SWIFT' : 'SEPA';
  const sent = method === 'FX' ? r.onwardTransferDate : t?.completedOn;
  const transfer: TransferStage =
    r.receiptStatus === 'confirmed'
      ? 'done'
      : r.receiptStatus === 'not_received'
        ? 'not_received'
        : r.completedAt
          ? 'done'
          : sent
            ? 'sent'
            : method === 'FX' && t?.completedOn
              ? 'funding'
              : t?.parts.some((p) => p.paidOn)
                ? 'part_sent'
                : 'not_sent';
  const holds = rest.releaseHolds.get(r.id) ?? [];
  const stopped = !!r.heldAt || !!r.assignmentStoppedAt || holds.length > 0;
  return {
    matched: !!r.matchedAt,
    signedOn: r.status === 'signed' ? (berlin(r.signedAt) ?? null) : null,
    method,
    transfer,
    held: stopped
      ? { reason: holds.map((h) => h.reason).join(' · ') || null }
      : null,
    returned: rest.returned.has(r.id),
  };
}

/** The payout staff have to look at first: trouble, then unfinished. */
function firstRelease(releases: ReleaseFacts[]): ReleaseFacts | null {
  const rank = (r: ReleaseFacts) =>
    r.returned || r.transfer === 'not_received'
      ? 0
      : r.held && !['sent', 'done'].includes(r.transfer)
        ? 1
        : r.transfer === 'done'
          ? 3
          : 2;
  return [...releases].sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

/**
 * The last time the application went to the firm and out to the office. The
 * claim keeps the dates of the first application; a second one has its own.
 */
function lastSending(
  c: ClaimRow,
  rest: Rest
): {
  releasedAt: Date | null;
  downloadedAt: Date | null;
  postedOn: IsoDate | null;
} {
  const filing = rest.laterFilings.get(c.id)?.[0];
  const sent = filing
    ? { ...filing, postedOn: filing.filedOn }
    : {
        releasedAt: c.releasedAt,
        downloadedAt: c.downloadedAt,
        postedOn:
          berlin(c.lawFirmSubmittedAt ?? c.dispatchedAt) ?? c.submissionDate,
      };
  // Prepared again and with the firm now; not posted yet.
  const { releasedAt, downloadedAt } = rest.refilings.get(c.id)?.[0] ?? sent;
  return { releasedAt, downloadedAt, postedOn: sent.postedOn };
}

type RejectionRow = typeof drvRejections.$inferSelect;

/** Where the objection against a rejection stands. */
function objectionOf(r: RejectionRow, rest: Rest): RejectionFacts['objection'] {
  if (r.disposition !== 'objection_submitted') return null;
  return rest.objectionOf.get(r.id)?.state === 'resolved'
    ? 'resolved'
    : 'submitted';
}

/**
 * Sent on the direct route of the other services, where only GPR and the
 * provider packs record a dispatch: a lettershop job, the manual mark, or
 * the status staff set once the package has gone out.
 */
function sentDirect(c: ClaimRow, rest: Rest) {
  if (c.lettershopId && c.lettershopId !== LETTERSHOP_SEND_PENDING)
    // The lettershop gives no date back.
    return { on: berlin(c.submittedAt ?? c.createdAt), undated: false };
  const mark = rest.sentByHand.get(c.id)?.[0];
  // The hold set again: it has to be sent (again) by hand.
  if (mark && c.submissionHold !== SENT_BY_HAND_HOLD)
    return { on: berlin(mark.at), undated: false };
  return { on: null, undated: c.status === 'processing' };
}

function factsOf(c: ClaimRow, rest: Rest, today: IsoDate): ClaimFacts {
  const caseType = resolveCaseType(c);
  const gpr = caseType === 'drv_refund';
  const route = (c.handlingRoute ??
    defaultHandlingRoute(caseType)) as ClaimFacts['route'];
  const window = rest.windows.get(c.id)?.[0] ?? null;
  const correction = rest.corrections.get(c.id)?.[0] ?? null;
  const rejections = rest.rejections.get(c.id) ?? [];
  const current = rejections.filter((r) => !rest.answered.has(r.id));
  const rejection =
    // The decision counts, also when a second letter is not read yet.
    current.find((r) => r.state === 'recorded') ??
    current[0] ??
    rejections[0] ??
    null;
  const missing = rest.missing.get(c.id)?.[0] ?? null;
  // Old cases carry the state of the firm without every date.
  const inState = (...states: string[]) =>
    route === 'law_firm' && states.includes(c.caseState ?? '');
  const stateOn = () => berlin(c.submittedAt ?? c.createdAt);
  const last = lastSending(c, rest);
  const direct = route === 'direct' && !gpr ? sentDirect(c, rest) : null;
  const postedOn =
    last.postedOn ??
    (inState('submitted', 'response_received', 'closed') ? stateOn() : null) ??
    direct?.on ??
    null;
  // A new release: a download before it was of the old file.
  const releasedAgain =
    rejection?.state === 'recorded' &&
    !!rejection.recordedAt &&
    !!last.releasedAt &&
    last.releasedAt > rejection.recordedAt;
  const downloadedOn =
    releasedAgain && last.downloadedAt && last.downloadedAt < last.releasedAt!
      ? null
      : (berlin(last.downloadedAt) ??
        (inState('downloaded') ? stateOn() : null));
  return {
    today,
    status: c.status ?? 'draft',
    payoutOnly: c.payoutOnly,
    caseType,
    route,
    ended: c.ended,
    eligibility: rest.eligibility.get(c.id)?.[0]?.kind ?? null,
    stopReason: c.clientUpdateStopReason,
    submissionHold: (c.submissionHold as ClaimSubmissionHold | null) ?? null,
    reviewStatus: c.reviewStatus,
    fileFrom: c.fileFrom,
    missingPapers: missingPapers(
      c,
      (rest.papers.get(c.id) ?? []).map((p) => p.role)
    ).map((role) => PAPER_LABELS[role] ?? role),
    identity: window
      ? identityPhase({
          today,
          windowDays: rest.windowDays,
          fileFrom: c.fileFrom,
          window,
        })
      : null,
    identityOpensOn: c.fileFrom ? opensOn(c.fileFrom, rest.windowDays) : null,
    requests: (rest.requests.get(c.id) ?? []).map((r) => ({
      title: r.title ?? 'A request to the client',
      state: r.state as 'open' | 'received',
    })),
    correction: correction && {
      reason: correction.reason,
      askFirm:
        correction.filingState === 'downloaded' && !correction.firmAnswer,
    },
    stopped: !!correction || !!c.lawFirmStoppedAt,
    releasedOn: berlin(last.releasedAt) ?? downloadedOn,
    downloadedOn,
    releasedAgain,
    postedOn,
    sentUndated: !postedOn && !!direct?.undated,
    lettershopUnclear: c.lettershopId === LETTERSHOP_SEND_PENDING,
    answered: inState('response_received', 'closed'),
    providerPaid: !!c.providerPaidAt,
    office: c.pensionOffice || c.drvOffice || null,
    rejection: rejection && {
      state: rejection.state as 'possible' | 'recorded',
      reason: rejection.reason,
      nextAction: rejection.nextAction,
      resubmitFrom: rejection.resubmitFrom,
      decisionDate: rejection.decisionDate,
      disposition: rejection.disposition,
      objectionDeadline: rejection.objectionDeadline,
      objection: objectionOf(rejection, rest),
      blocksRefiling: rest.blocked.get(c.id) ?? null,
    },
    money: {
      decisionOn: berlin(c.decisionReceivedAt),
      fundsOn: berlin(c.fundsReceivedAt),
      missing: missing && {
        kind: missing.kind,
        since: missing.receivedOn,
        unverifiedUpload: missing.unverifiedUpload,
      },
      release: firstRelease(
        (rest.releases.get(c.id) ?? []).map((r) => releaseFacts(r, rest))
      ),
      caseHold: c.payoutHoldAt ? { reason: c.payoutHoldReason } : null,
      alerts: rest.alerts.get(c.id)?.length ?? 0,
    },
    reapplied: (rest.openRefunds.get(c.userId ?? '') ?? []).some(
      (o) => !!o.createdAt && !!c.createdAt && o.createdAt > c.createdAt
    ),
  };
}

/** Every open step of a claim, in the order of the staff queue. */
function stepsOf(
  c: ClaimRow,
  rest: Rest,
  today: IsoDate,
  owner: (text: string | null) => FollowUpOwner
): NextStep[] {
  const tasks = rest.tasks.get(c.id) ?? [];
  const found = tasks.map((t) => {
    const id = effectiveOwnerOf(rest.cover, t);
    const person = id && rest.staff.find((s) => s.id === id);
    return {
      id: t.id,
      title: t.title,
      priority: t.priority,
      dueDate: t.dueDate,
      hardDeadline: t.hardDeadline,
      receivedAt: t.receivedAt.toISOString(),
      owner: person
        ? { key: person.id, label: person.name ?? person.email }
        : NO_OWNER,
    };
  });
  if (resolveCaseType(c) === 'drv_refund' && !isIntake(c.status ?? 'draft')) {
    // Without a task: a written step, or a call from before the task list.
    const add = (id: string, title: string, dueDate: IsoDate, who: string) =>
      found.push({
        id,
        title,
        priority: 'normal',
        dueDate,
        hardDeadline: null,
        receivedAt: new Date(0).toISOString(),
        owner: owner(who),
      });
    const action = shownOfficeAction(c, c.nextOfficeAction);
    for (const a of [action, action?.plannedCall])
      if (a && a.status !== 'done' && !tasks.some((t) => t.sourceId === a.id))
        add(a.id, a.label, a.dueDate, a.owner);
    // A withdrawal leaves the status and the planned date as they were.
    const promised =
      c.ended === 'withdrawn'
        ? null
        : noNextUpdate(c)
          ? openPromiseOf(c)
          : c.nextClientUpdateDue;
    if (promised)
      add(
        `update:${c.id}`,
        'Update to the client',
        promised,
        c.communicationOwner || DEFAULT_COMMUNICATION_OWNER
      );
  }
  return found.sort(compareQueue(today)).map((s) => {
    const date = nearestDeadline(s);
    return {
      title: s.title,
      date,
      overdue: date < today,
      urgent: s.priority === 'urgent',
      owner: s.owner,
    };
  });
}

function place(
  c: ClaimRow,
  rest: Rest,
  today: IsoDate,
  owner: (text: string | null) => FollowUpOwner
): Placed {
  const facts = factsOf(c, rest, today);
  const gpr = facts.caseType === 'drv_refund';
  const steps = stepsOf(c, rest, today, owner);
  const key = gpr ? officeKey(facts.office) || NONE : null;
  const { release, caseHold } = facts.money;
  return {
    id: c.id,
    submittedAt: c.submittedAt,
    updatedAt: c.updatedAt,
    createdAt: c.createdAt,
    steps,
    officeKey: key,
    work: {
      claimId: c.id,
      ...placeClaim(facts),
      office: (key && rest.offices.get(key)) || (gpr ? facts.office : null),
      holds: [
        ...(facts.submissionHold ? (['submission'] as const) : []),
        ...(facts.correction || (facts.stopped && !facts.postedOn)
          ? (['correction'] as const)
          : []),
        ...(caseHold || release?.held ? (['payout'] as const) : []),
      ],
      next: steps[0] ?? null,
      moreSteps: Math.max(0, steps.length - 1),
      caseOwner:
        gpr && !isIntake(facts.status)
          ? owner(c.communicationOwner || DEFAULT_COMMUNICATION_OWNER)
          : null,
    },
  };
}

/** Whose claim it is for the filter: whoever has a step on it today. */
function ownersOfClaim(p: Placed): FollowUpOwner[] {
  if (p.steps.length) return p.steps.map((s) => s.owner);
  if (['intake', 'closed'].includes(p.work.view)) return [];
  // Nothing planned: the person who looks after the client, or nobody.
  return [p.work.caseOwner ?? NO_OWNER];
}

/** The step of the person asked for, not another one on the same claim. */
function forOwner(p: Placed, key: string): Placed {
  const mine = p.steps.find((s) => s.owner.key === key);
  return mine ? { ...p, work: { ...p.work, next: mine } } : p;
}

type Sort = NonNullable<ClaimsListFilters['sort']>;

function compare(sort: Sort, dir: 'asc' | 'desc') {
  const value = (p: Placed): number | null =>
    sort === 'next'
      ? p.work.next && Date.parse(p.work.next.date)
      : (p[sort]?.getTime() ?? null);
  return (a: Placed, b: Placed): number => {
    const [x, y] = [value(a), value(b)];
    const tie = a.id.localeCompare(b.id);
    if (x === null || y === null) {
      if (x === y) return tie;
      // As the list always did: empty dates last, or first in reverse. No
      // next step always comes last.
      const emptyLast = dir === 'asc' || sort === 'next';
      return (x === null) === emptyLast ? 1 : -1;
    }
    return (dir === 'asc' ? x - y : y - x) || tie;
  };
}

async function idsOf(filters: ClaimListFilters): Promise<Set<string>> {
  const rows = await db
    .select({ id: claimsTable.id })
    .from(claimsTable)
    .where(claimListConditions(filters));
  return new Set(rows.map((r) => r.id));
}

/**
 * Every claim with its place, as in the list; for the management figures
 * (services/management). The same number of queries as the list.
 */
export async function placedClaims(today: IsoDate) {
  const [rows, rest] = await Promise.all([loadClaims({}), loadRest(today)]);
  return rows
    .filter((c) => c.status !== 'deleted')
    .map((c) => {
      const facts = factsOf(c, rest, today);
      return {
        id: c.id,
        createdAt: c.createdAt,
        lawFirmSubmittedAt: c.lawFirmSubmittedAt,
        submissionDispatchedAt: c.dispatchedAt,
        facts,
        ...placeClaim(facts),
      };
    });
}

export type ViewCounts = Record<ClaimView | 'all', number>;

export class ClaimsListService {
  static async list(filters: ClaimsListFilters) {
    const today = todayBerlin();
    const page = filters.page ?? 1;
    const limit = filters.limit ?? 20;
    const { listOnly } = filters;
    const alone = listOnly && filters[listOnly];
    const [rows, rest, listed] = await Promise.all([
      loadClaims(alone ? { ...filters, [listOnly]: undefined } : filters),
      loadRest(today),
      alone ? idsOf({ [listOnly]: alone }) : null,
    ]);
    const owner = ownerResolver(rest.staff);
    const all = rows.map((c) => place(c, rest, today, owner));

    // The choices come before the choice, so that it can be changed.
    const offices = new Map<string, string>();
    const owners = new Map<string, string>(
      rest.staff.map((s) => [s.id, s.name ?? s.email])
    );
    for (const p of all) {
      if (p.officeKey && p.work.office) offices.set(p.officeKey, p.work.office);
      for (const o of ownersOfClaim(p))
        if (o.key !== NO_OWNER.key) owners.set(o.key, o.label);
    }

    const found = all
      .filter(
        (p) =>
          (!filters.office || p.officeKey === filters.office) &&
          (!filters.hold || p.work.holds.includes(filters.hold)) &&
          (!filters.owner ||
            ownersOfClaim(p).some((o) => o.key === filters.owner))
      )
      .map((p) => (filters.owner ? forOwner(p, filters.owner) : p));

    const counts = Object.fromEntries(
      ['all', ...CLAIM_VIEWS].map((v) => [v, 0])
    ) as ViewCounts;
    for (const p of found) {
      counts.all += 1;
      counts[p.work.view] += 1;
    }

    const shown = found.filter(({ id, work }) =>
      listed && !listed.has(id)
        ? false
        : filters.view
          ? work.view === filters.view &&
            (filters.view !== 'closed' ||
              !filters.closedAs ||
              (filters.closedAs === 'open_points'
                ? !!work.stillOpen
                : work.closedAs === filters.closedAs))
          : !filters.intake ||
            (work.view === 'intake') === (filters.intake === 'only')
    );
    shown.sort(compare(filters.sort ?? 'createdAt', filters.dir ?? 'desc'));

    const slice = shown.slice((page - 1) * limit, page * limit);
    const full = slice.length
      ? await ClaimsApplicationService.getAllClaims({
          ids: slice.map((p) => p.id),
          limit: slice.length,
        })
      : { claims: [] };
    const byId = new Map(full.claims.map((c) => [c.id, c]));
    return {
      claims: slice.flatMap((p) => {
        const claim = byId.get(p.id);
        return claim ? [{ ...claim, work: p.work }] : [];
      }),
      total: shown.length,
      page,
      limit,
      counts,
      offices: named(offices),
      owners: named(owners),
    };
  }
}

const named = (entries: Map<string, string>) =>
  [...entries]
    .map(([key, label]) => ({ key, label }))
    .sort((a, b) => a.label.localeCompare(b.label));
