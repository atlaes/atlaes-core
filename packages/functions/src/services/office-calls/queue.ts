/**
 * The call list of the caller workspace (handover v1.2 ch. 04): every open
 * call to a pension office this person may work, from the staff tasks and
 * from the office actions without a task (another service, or from before
 * the tasks). Each call is listed once.
 *
 * The caller: calls assigned to them or covered today, and every call
 * nobody is assigned to. Case staff: all of them.
 */

import { and, desc, eq, inArray, ne } from 'drizzle-orm';
import type { ClaimCaseType } from '../../drizzle/schema/claims';
import { clientContactLog } from '../../drizzle/schema/client-updates';
import { officeCallPlans } from '../../drizzle/schema/office-calls';
import { can } from '../../utils/staff-roles';
import type { TaskViewer } from '../../utils/staff-tasks';
import { db } from '../../utils/db';
import {
  claimCase,
  heldAtFirm,
  heldByWithdrawal,
  openWithdrawalOf,
  OFFICE_REJECTION_STOP,
} from '../client-updates/case-columns';
import { complaintCallsOf } from '../complaints/calls';
import { FollowUpsService, type FollowUpItem } from '../follow-ups';
import { todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { StaffTasksService, type StaffTaskView } from '../staff-tasks';
import { elapsedOf } from './dates';
import { CALL_ACTION_TYPES } from './link';
import { findOffice, PensionOfficesService } from './offices';

export interface CallItem {
  /** `action:<id>` | `task:<id>` | `decision:<claim id>` */
  key: string;
  claimId: string;
  clientName: string;
  caseType: ClaimCaseType;
  /** The law firm's Aktenzeichen. */
  reference: string | null;
  office: string | null;
  /** The entry in the directory, when the name is known there. */
  officeId: string | null;
  label: string;
  detail: string | null;
  dueDate: IsoDate;
  time: string | null;
  agreed: boolean;
  urgent: boolean;
  overdue: boolean;
  hardDeadline: IsoDate | null;
  taskId: string | null;
  owner: { id: string; name: string } | null;
  /** The viewer covers for this person today. */
  coverFor: string | null;
  /** The call after a complaint (services/complaints). */
  complaint: boolean;
  /** The viewer's own work (or covered), not somebody else's. */
  mine: boolean;
  postedOn: IsoDate | null;
  elapsedPercent: number | null;
  promisedUpdate: IsoDate | null;
  lastResult: {
    date: IsoDate;
    reached: boolean;
    outcome: string;
    uncertain: boolean;
  } | null;
}

async function callTasks(
  viewer: TaskViewer,
  claimId?: string
): Promise<StaffTaskView[]> {
  const all: StaffTaskView[] = [];
  for (;;) {
    const { tasks, total } = await StaffTasksService.list(
      {
        types: ['pension_office_call'],
        claimId,
        limit: 200,
        offset: all.length,
      },
      viewer
    );
    all.push(...tasks);
    if (!tasks.length || all.length >= total) return all;
  }
}

const isCallItem = (i: FollowUpItem) =>
  i.kind === 'decision_missing' ||
  (i.kind === 'office_action' &&
    !!i.action &&
    CALL_ACTION_TYPES.includes(i.action.type));

export async function callItems(
  viewer: TaskViewer,
  claimId?: string
): Promise<CallItem[]> {
  const today = todayBerlin();
  const caller = !can(viewer.role, 'cases.work');
  const [{ items }, tasks] = await Promise.all([
    FollowUpsService.list('office', 'all', new Date(), {
      caller,
      callerId: viewer.id,
      claimId,
    }),
    callTasks(viewer, claimId),
  ]);
  const calls = items.filter(isCallItem);
  const byAction = new Map(
    tasks.flatMap((t) =>
      t.source?.type === 'office_action' ? [[t.source.id, t] as const] : []
    )
  );
  const listed = new Set(calls.flatMap((i) => (i.action ? [i.action.id] : [])));
  const own = tasks.filter((t) => !(t.source && listed.has(t.source.id)));
  const ids = [
    ...new Set([
      ...calls.map((i) => i.claimId),
      ...own.flatMap((t) => (t.claim ? [t.claim.id] : [])),
    ]),
  ];
  if (!ids.length) return [];

  const [rows, contacts, plans, offices] = await Promise.all([
    db
      .select({
        id: claimCase.id,
        status: claimCase.status,
        caseType: claimCase.caseType,
        pensionType: claimCase.pensionType,
        applicationId: claimCase.applicationId,
        pensionOffice: claimCase.pensionOffice,
        drvOffice: claimCase.drvOffice,
        submissionDate: claimCase.submissionDate,
        nextClientUpdateDue: claimCase.nextClientUpdateDue,
        clientUpdateStoppedAt: claimCase.clientUpdateStoppedAt,
        clientUpdateStopReason: claimCase.clientUpdateStopReason,
        lawFirmStoppedAt: claimCase.lawFirmStoppedAt,
        lawFirmSubmittedAt: claimCase.lawFirmSubmittedAt,
        withdrawalOpen: openWithdrawalOf(claimCase.id),
      })
      .from(claimCase)
      .where(inArray(claimCase.id, ids)),
    db
      .selectDistinctOn([clientContactLog.claimId], {
        claimId: clientContactLog.claimId,
        date: clientContactLog.contactDate,
        type: clientContactLog.type,
        outcome: clientContactLog.outcome,
        uncertain: clientContactLog.uncertain,
      })
      .from(clientContactLog)
      .where(
        and(
          inArray(clientContactLog.claimId, ids),
          ne(clientContactLog.type, 'documents_forwarded')
        )
      )
      .orderBy(
        clientContactLog.claimId,
        desc(clientContactLog.contactDate),
        desc(clientContactLog.createdAt)
      ),
    own.length
      ? db
          .select()
          .from(officeCallPlans)
          .where(
            inArray(
              officeCallPlans.taskId,
              own.map((t) => t.id)
            )
          )
      : [],
    PensionOfficesService.list({ inactive: true }),
  ]);
  const caseOf = new Map<string, (typeof rows)[number]>(
    rows.map((r: (typeof rows)[number]) => [r.id, r])
  );
  const lastOf = new Map<string, (typeof contacts)[number]>(
    contacts.map((c: (typeof contacts)[number]) => [c.claimId, c])
  );
  const planOf = new Map<string, typeof officeCallPlans.$inferSelect>(
    plans.map((p: typeof officeCallPlans.$inferSelect) => [p.taskId, p])
  );

  const complaints = await complaintCallsOf(own.map((t) => t.id));

  const facts = (id: string) => {
    const c = caseOf.get(id);
    const last = lastOf.get(id);
    const office = c?.pensionOffice || c?.drvOffice || null;
    return {
      office,
      officeId: findOffice(offices, office)?.id ?? null,
      postedOn: c?.submissionDate ?? null,
      elapsedPercent:
        elapsedOf(c?.submissionDate ?? null, today)?.percent ?? null,
      promisedUpdate:
        !c ||
        // What was promised stays due while a rejection is worked on.
        (c.clientUpdateStoppedAt &&
          c.clientUpdateStopReason !== OFFICE_REJECTION_STOP) ||
        heldAtFirm(c) ||
        heldByWithdrawal(c)
          ? null
          : c.nextClientUpdateDue,
      lastResult: last
        ? {
            date: last.date,
            reached: last.type !== 'unsuccessful_attempt',
            outcome: last.outcome,
            uncertain: last.uncertain,
          }
        : null,
    };
  };
  const ownerFacts = (t: StaffTaskView | undefined) => ({
    taskId: t?.id ?? null,
    detail: t?.detail ?? null,
    urgent: t?.priority === 'urgent',
    hardDeadline: t?.hardDeadline ?? null,
    owner: t?.owner
      ? { id: t.owner.id, name: t.owner.name ?? t.owner.email }
      : null,
    coverFor: t?.cover?.forName ?? null,
    complaint: !!t && complaints.has(t.id),
    mine: t?.owner?.id === viewer.id || !!t?.cover,
  });

  const fromList = calls.map((i): CallItem => {
    const t = i.action && byAction.get(i.action.id);
    return {
      key: i.action ? `action:${i.action.id}` : `decision:${i.claimId}`,
      claimId: i.claimId,
      clientName: i.claimant,
      caseType: i.caseType,
      reference: i.lawFirmRef,
      ...facts(i.claimId),
      label: i.label,
      dueDate: i.dueDate,
      time: i.action?.time ?? null,
      agreed: !!i.action?.agreed,
      overdue: i.dueDate < today,
      ...ownerFacts(t),
    };
  });
  const fromTasks = own.flatMap((t): CallItem[] => {
    if (!t.claim) return [];
    const plan = planOf.get(t.id);
    return [
      {
        key: `task:${t.id}`,
        claimId: t.claim.id,
        clientName: t.clientName ?? 'Unnamed',
        caseType: t.claim.caseType,
        reference: t.claim.reference,
        ...facts(t.claim.id),
        label: t.title,
        dueDate: t.dueDate,
        time: plan?.time ?? null,
        agreed: plan?.agreed ?? false,
        overdue: t.overdue,
        ...ownerFacts(t),
      },
    ];
  });
  const all = [...fromList, ...fromTasks];
  // The missing decision is asked for with whatever call is planned.
  const planned = new Set(
    all.filter((i) => !i.key.startsWith('decision:')).map((i) => i.claimId)
  );
  return all
    .filter((i) => !(i.key.startsWith('decision:') && planned.has(i.claimId)))
    .sort(
      (a, b) =>
        a.dueDate.localeCompare(b.dueDate) ||
        (a.time ?? '99').localeCompare(b.time ?? '99') ||
        a.clientName.localeCompare(b.clientName) ||
        a.key.localeCompare(b.key)
    );
}
