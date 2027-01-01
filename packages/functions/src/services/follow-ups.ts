/**
 * Admin follow-up lists: the dated actions that sit inside each case,
 * pulled into two queues so nobody has to open hundreds of claims to find
 * today's work. Different people work them, so they stay apart:
 *
 * - office: calls / letters to the pension office. The case's next office
 *   action (claims.next_office_action, set from the client-updates card)
 *   and the missing-Bescheid chase: funds received but the law firm has not
 *   uploaded the Bescheid DECISION_AFTER_FUNDS_GRACE_DAYS after the value
 *   date. GPR escrow cases are on the outstanding-documents list instead
 *   (payout-flow/refund-documents.ts).
 * - client: the scheduled client update (next_client_update_due, with the
 *   draft task once it is ready) and the date an open customer task is due.
 *
 * Every item carries its date; `range` narrows to what is due (overdue and
 * today), due within a week, or everything scheduled.
 */

import { and, eq, inArray, isNotNull, ne } from 'drizzle-orm';
import { db } from '../utils/db';
import { claimsTable, resolveCaseType } from '../drizzle/schema/claims';
import type { ClaimCaseType } from '../drizzle/schema/claims';
import { clientUpdateTasks } from '../drizzle/schema/client-updates';
import type { NextOfficeAction } from '../drizzle/schema/client-updates';
import type { ClientRequestRow } from '../drizzle/schema/client-requests';
import { staffTasks, type StaffTaskRow } from '../drizzle/schema/staff-tasks';
import { effectiveOwnerOf } from '../utils/staff-cover';
import { chaseFrom } from './client-requests/rules';
import { activeRequestsOf } from './client-requests/store';
import {
  DEFAULT_COMMUNICATION_OWNER,
  claimCase,
  heldAtFirm,
  heldByWithdrawal,
  openWithdrawalOf,
  openPromiseOf,
  shownOfficeAction,
  updatesOff,
} from './client-updates/case-columns';
import { closedCases } from './closed-cases';
import {
  mergeByClaim,
  ownerResolver,
  ownersOf,
  type FollowUpOwner,
} from './follow-up-owners';
import { StaffRolesService } from './staff-roles';
import { reportedOffices } from './client-updates/office-reports';
import { loadCover } from './staff-tasks/cover';
import { readinessGated } from './payout-flow/readiness';
import {
  addDays,
  decisionChaseDate,
  diffDays,
  isFundsBeforeDecision,
  isRoutineOfficeAction,
  officeChangeLabel,
  todayIso,
  type IsoDate,
} from './client-updates/schedule';

export const FOLLOW_UP_LISTS = ['office', 'client'] as const;
export type FollowUpList = (typeof FOLLOW_UP_LISTS)[number];
export const FOLLOW_UP_RANGES = ['due', 'week', 'all'] as const;
export type FollowUpRange = (typeof FOLLOW_UP_RANGES)[number];

export type FollowUpKind =
  | 'office_action'
  | 'decision_missing'
  | 'office_change'
  | 'client_update'
  | 'client_promise'
  | 'customer_task';

export interface FollowUpItem {
  claimId: string;
  claimant: string;
  caseType: ClaimCaseType;
  lawFirmRef: string | null;
  pensionOffice: string | null;
  kind: FollowUpKind;
  /** What to do, in plain English. */
  label: string;
  dueDate: IsoDate;
  /** Days past the due date (0 = today, negative = still ahead). */
  overdueDays: number;
  owner: string | null;
  /** Client list: everything due on the claim, this first (one row each). */
  reasons?: FollowUpReason[];
  /** The open office action behind it (kind office_action). */
  action?: Pick<NextOfficeAction, 'id' | 'type' | 'time' | 'agreed'>;
}

export type FollowUpReason = Pick<
  FollowUpItem,
  'kind' | 'label' | 'dueDate' | 'overdueDays'
>;

/** The case columns the lists read. */
export interface FollowUpCase {
  id: string;
  firstName: string | null;
  lastName: string | null;
  caseType: ClaimCaseType;
  lawFirmRef: string | null;
  pensionOffice: string | null;
  communicationOwner: string | null;
  nextOfficeAction: NextOfficeAction | null;
  /** Reported on a call, no transfer recorded yet. */
  reportedOffice?: { office: string; reportedOn: IsoDate } | null;
  nextClientUpdateDue: IsoDate | null;
  /** What the client is asked for (services/client-requests). */
  clientRequests?: Pick<
    ClientRequestRow,
    'text' | 'state' | 'dueDate' | 'expectedDate'
  >[];
  decisionReceivedAt: IsoDate | null;
  fundsReceivedAt: IsoDate | null;
  clientUpdateStoppedAt: IsoDate | null;
  /** GPR escrow: followed on the outstanding-documents list instead. */
  refundTracked?: boolean;
  /** Closed, or another service: nothing the update schedule created. */
  updatesOff?: boolean;
  /** Closed: the date the client was still promised news by. */
  openPromise?: IsoDate | null;
  /** Only an office action staff entered and an open promise are listed. */
  rejected?: boolean;
  /** An open draft task exists for the scheduled update. */
  draftReady: boolean;
}

const dateDe = (iso: IsoDate) => {
  const [y, m, d] = iso.split('-');
  return `${d}.${m}.${y}`;
};

function claimantName(c: FollowUpCase): string {
  return [c.firstName, c.lastName].filter(Boolean).join(' ') || 'Unnamed';
}

/** Items of one list for a set of cases, soonest first. Pure. */
export function buildFollowUps(
  cases: FollowUpCase[],
  list: FollowUpList,
  range: FollowUpRange,
  today: IsoDate
): FollowUpItem[] {
  const until =
    range === 'due' ? today : range === 'week' ? addDays(today, 7) : null;
  const out: FollowUpItem[] = [];
  for (const c of cases) {
    const push = (
      kind: FollowUpKind,
      dueDate: IsoDate,
      label: string,
      owner: string | null,
      action?: NextOfficeAction
    ) => {
      if (until && dueDate > until) return;
      out.push({
        claimId: c.id,
        claimant: claimantName(c),
        caseType: c.caseType,
        lawFirmRef: c.lawFirmRef,
        pensionOffice: c.pensionOffice,
        kind,
        label,
        dueDate,
        overdueDays: diffDays(dueDate, today),
        owner,
        ...(action && {
          action: {
            id: action.id,
            type: action.type,
            time: action.time ?? null,
            agreed: !!action.agreed,
          },
        }),
      });
    };

    if (list === 'office') {
      const a = c.nextOfficeAction;
      if (
        a?.dueDate &&
        a.status !== 'done' &&
        !(c.updatesOff && isRoutineOfficeAction(a))
      ) {
        push('office_action', a.dueDate, a.label, a.owner || null, a);
      }
      const call = a?.plannedCall;
      if (
        call?.dueDate &&
        call.status !== 'done' &&
        !(c.updatesOff && isRoutineOfficeAction(call))
      ) {
        push(
          'office_action',
          call.dueDate,
          call.label,
          call.owner || null,
          call
        );
      }
      if (c.reportedOffice && !c.rejected) {
        push(
          'office_change',
          c.reportedOffice.reportedOn,
          officeChangeLabel(c.reportedOffice.office),
          c.communicationOwner
        );
      }
      if (
        !c.rejected &&
        !c.refundTracked &&
        isFundsBeforeDecision(c.decisionReceivedAt, c.fundsReceivedAt)
      ) {
        push(
          'decision_missing',
          decisionChaseDate(c.fundsReceivedAt!),
          `Payment received (value date ${dateDe(c.fundsReceivedAt!)}) but no Bescheid from the law firm: ask the pension office whether the decision was sent`,
          null
        );
      }
    } else {
      if (c.openPromise)
        push(
          'client_promise',
          c.openPromise,
          `Updates ended, but the client was promised news by ${dateDe(c.openPromise)}`,
          c.communicationOwner
        );
      if (c.rejected) continue;
      if (c.nextClientUpdateDue && !c.clientUpdateStoppedAt && !c.updatesOff) {
        push(
          'client_update',
          c.nextClientUpdateDue,
          c.draftReady
            ? 'Scheduled client update: draft ready to send'
            : 'Scheduled client update',
          c.communicationOwner
        );
      }
      for (const r of c.clientRequests ?? []) {
        // "I need more time" moves it to the client's own date.
        const from = chaseFrom(r);
        if (from)
          push(
            'customer_task',
            from,
            `Client task due: ${r.text}`,
            c.communicationOwner
          );
      }
    }
  }
  return out.sort(
    (a, b) =>
      a.dueDate.localeCompare(b.dueDate) || a.claimant.localeCompare(b.claimant)
  );
}

const isoOf = (d: Date | string | null | undefined): IsoDate | null => {
  if (!d) return null;
  if (typeof d === 'string') return d.slice(0, 10);
  return d.toISOString().slice(0, 10);
};

/** Claims that can still need an action. */
async function loadCases(claimId?: string): Promise<FollowUpCase[]> {
  const rows = await db
    .select({
      id: claimCase.id,
      status: claimCase.status,
      caseType: claimCase.caseType,
      pensionType: claimCase.pensionType,
      applicationId: claimCase.applicationId,
      firstName: claimCase.firstName,
      lastName: claimCase.lastName,
      pensionOffice: claimCase.pensionOffice,
      communicationOwner: claimCase.communicationOwner,
      nextOfficeAction: claimCase.nextOfficeAction,
      nextClientUpdateDue: claimCase.nextClientUpdateDue,
      decisionReceivedAt: claimCase.decisionReceivedAt,
      fundsReceivedAt: claimCase.fundsReceivedAt,
      clientUpdateStoppedAt: claimCase.clientUpdateStoppedAt,
      clientUpdateStopReason: claimCase.clientUpdateStopReason,
      lawFirmStoppedAt: claimCase.lawFirmStoppedAt,
      lawFirmSubmittedAt: claimCase.lawFirmSubmittedAt,
      withdrawalOpen: openWithdrawalOf(claimCase.id),
    })
    .from(claimCase)
    .where(
      and(
        ne(claimCase.status, 'draft'),
        claimId ? eq(claimCase.id, claimId) : undefined
      )
    );
  if (rows.length === 0) return [];
  const ids = rows.map((r: { id: string }) => r.id);
  const [reported, asked, meta, drafts] = await Promise.all([
    reportedOffices(rows),
    activeRequestsOf(ids),
    db
      .select({
        id: claimsTable.id,
        caseType: claimsTable.caseType,
        pensionType: claimsTable.pensionType,
        applicationId: claimsTable.applicationId,
        handlingRoute: claimsTable.handlingRoute,
        payoutOnly: claimsTable.payoutOnly,
        lawFirmRef: claimsTable.lawFirmRef,
      })
      .from(claimsTable)
      .where(inArray(claimsTable.id, ids)),
    db
      .select({ claimId: clientUpdateTasks.claimId })
      .from(clientUpdateTasks)
      .where(
        and(
          eq(clientUpdateTasks.status, 'open'),
          eq(clientUpdateTasks.kind, 'client_update_draft'),
          inArray(clientUpdateTasks.claimId, ids)
        )
      ),
  ]);
  const metaById = new Map(meta.map((m: { id: string }) => [m.id, m]));
  const draftIds = new Set(drafts.map((d: { claimId: string }) => d.claimId));
  return rows.map((r: (typeof rows)[number]) => {
    const m = metaById.get(r.id) as (typeof meta)[number] | undefined;
    const kind = m && {
      status: r.status,
      caseType: m.caseType,
      pensionType: m.pensionType,
      applicationId: m.applicationId,
      payoutOnly: m.payoutOnly,
    };
    return {
      id: r.id,
      firstName: r.firstName,
      lastName: r.lastName,
      caseType: resolveCaseType(m ?? {}),
      lawFirmRef: m?.lawFirmRef ?? null,
      pensionOffice: r.pensionOffice,
      // As on the claim page: a GPR case without a name is the default's.
      communicationOwner:
        r.communicationOwner ||
        (m && resolveCaseType(m) === 'drv_refund'
          ? DEFAULT_COMMUNICATION_OWNER
          : null),
      nextOfficeAction: kind
        ? shownOfficeAction({ ...r, ...kind }, r.nextOfficeAction)
        : r.nextOfficeAction,
      reportedOffice: reported.get(r.id) ?? null,
      nextClientUpdateDue:
        heldAtFirm(r) || heldByWithdrawal(r)
          ? null
          : isoOf(r.nextClientUpdateDue),
      clientRequests: asked.get(r.id) ?? [],
      decisionReceivedAt: isoOf(r.decisionReceivedAt),
      fundsReceivedAt: isoOf(r.fundsReceivedAt),
      clientUpdateStoppedAt: isoOf(r.clientUpdateStoppedAt),
      refundTracked: !!m && readinessGated(m),
      updatesOff: !kind || updatesOff(kind),
      openPromise: kind ? openPromiseOf({ ...r, ...kind }) : null,
      rejected: r.status === 'rejected',
      draftReady: draftIds.has(r.id),
    };
  });
}

/**
 * Office list items the caller works; a reported move is for a case manager,
 * and a call assigned to someone else is theirs.
 */
async function forCaller(
  items: FollowUpItem[],
  callerId?: string
): Promise<FollowUpItem[]> {
  const taken = callerId ? await callsOfOthers(callerId) : new Set<string>();
  return items.filter(
    (i) => i.kind !== 'office_change' && !(i.action && taken.has(i.action.id))
  );
}

/** Office actions whose call task somebody else has today (cover counts). */
async function callsOfOthers(callerId: string): Promise<Set<string>> {
  const cover = await loadCover();
  const rows: StaffTaskRow[] = await db
    .select()
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.status, 'open'),
        eq(staffTasks.sourceType, 'office_action'),
        isNotNull(staffTasks.ownerId),
        ne(staffTasks.ownerId, callerId)
      )
    );
  return new Set(
    rows
      .filter((t) => effectiveOwnerOf(cover, t) !== callerId)
      .map((t) => t.sourceId!)
  );
}

/**
 * Nothing on a rejected or closed claim is for the caller, although an
 * action staff entered there stays on the list of the case managers.
 */
async function callerCases(cases: FollowUpCase[]): Promise<FollowUpCase[]> {
  const closed = await closedCases(cases.map((c) => c.id));
  return cases.filter((c) => !c.rejected && !closed.has(c.id));
}

/** The rows of a list as shown, each with whose it is. */
async function rowsOf(
  cases: FollowUpCase[],
  list: FollowUpList,
  range: FollowUpRange,
  today: IsoDate,
  ownerOf: (text: string | null) => FollowUpOwner,
  { caller = false, callerId }: { caller?: boolean; callerId?: string }
): Promise<(FollowUpItem & { ownerRef: FollowUpOwner })[]> {
  // Client mails and the reported moves are not for the caller.
  if (caller && list === 'client') return [];
  const items = buildFollowUps(cases, list, range, today);
  const shown =
    list === 'client'
      ? mergeByClaim(items)
      : caller
        ? await forCaller(items, callerId)
        : items;
  return shown.map((i) => ({ ...i, ownerRef: ownerOf(i.owner) }));
}

export class FollowUpsService {
  /**
   * `owners` are all owners of the list, whatever the range, so the filter
   * keeps its entries. `counts` are the rows of both lists for the selected
   * owner and range.
   */
  static async list(
    list: FollowUpList,
    range: FollowUpRange,
    now: Date = new Date(),
    opts: {
      caller?: boolean;
      callerId?: string;
      owner?: string;
      claimId?: string;
    } = {}
  ): Promise<{
    today: IsoDate;
    items: (FollowUpItem & { ownerRef: FollowUpOwner })[];
    owners: FollowUpOwner[];
    counts: Record<FollowUpList, number>;
  }> {
    const today = todayIso(now);
    const [loaded, staff] = await Promise.all([
      loadCases(opts.claimId),
      StaffRolesService.list(),
    ]);
    const cases = opts.caller ? await callerCases(loaded) : loaded;
    const ownerOf = ownerResolver(staff);
    const rows = (l: FollowUpList, r: FollowUpRange) =>
      rowsOf(cases, l, r, today, ownerOf, opts);
    const selected = async (l: FollowUpList) =>
      (await rows(l, range)).filter(
        (i) => !opts.owner || i.ownerRef.key === opts.owner
      );
    const office = await selected('office');
    const client = await selected('client');
    return {
      today,
      items: list === 'office' ? office : client,
      owners: ownersOf(await rows(list, 'all')),
      counts: { office: office.length, client: client.length },
    };
  }

  /** The claim has an entry on the caller's list, due or planned. */
  static async onOfficeList(
    claimId: string,
    callerId?: string
  ): Promise<boolean> {
    const cases = await callerCases(await loadCases(claimId));
    const items = buildFollowUps(cases, 'office', 'all', todayIso());
    return (await forCaller(items, callerId)).length > 0;
  }

  /** Rows due today or overdue, per list, everyone's (Home). */
  static async dueCounts(
    now: Date = new Date(),
    opts: { caller?: boolean; callerId?: string } = {}
  ): Promise<Record<FollowUpList, number>> {
    return (await this.list('office', 'due', now, opts)).counts;
  }
}
