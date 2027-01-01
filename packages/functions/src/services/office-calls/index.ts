/**
 * Pension office calls (handover v1.2 ch. 04): the call list, one case on
 * the call screen, and saving a result. How calls, staff tasks and the
 * office action belong together: ./link.ts.
 */

import { and, desc, eq, gte, isNotNull, ne } from 'drizzle-orm';
import { claimCorrespondence, claimsTable } from '../../drizzle/schema/claims';
import { clientContactLog } from '../../drizzle/schema/client-updates';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import { officeCallLog } from '../../drizzle/schema/office-calls';
import {
  payoutCustomerInputs,
  payoutDecisions,
} from '../../drizzle/schema/payout';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { db } from '../../utils/db';
import { can } from '../../utils/staff-roles';
import type { TaskViewer } from '../../utils/staff-tasks';
import {
  claimCase,
  caseWithWithdrawal,
  heldAtFirm,
  heldByWithdrawal,
  isClientUpdateCase,
  isClosedCase,
  updatesOff,
  DEFAULT_COMMUNICATION_OWNER,
  openPromiseOf,
  type ClaimCaseRow,
} from '../client-updates/case-columns';
import { lastCallDay } from '../../utils/complaints';
import {
  addDays,
  isSequenceActive,
  nextScheduledOfficeAction,
} from '../client-updates/schedule';
import { chaseFrom } from '../client-requests/rules';
import { activeRequests } from '../client-requests/store';
import { answeredLetters } from '../filings';
import { OpsSettingsService } from '../ops-settings';
import { isIsoDate, todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { StaffTaskError, people } from '../staff-tasks';
import { CaseContactsService, type CaseContactsView } from './contacts';
import {
  caseDates,
  elapsedOf,
  rejectionWarning,
  type CaseDate,
  type CaseWarning,
  type Elapsed,
} from './dates';
import {
  PensionOfficesService,
  findOffice,
  type PensionOfficeView,
} from './offices';
import { failedInRow } from './failed-calls';
import type { ClientUpdateChoice } from './client-proposal';
import { callItems, type CallItem } from './queue';
import { suggestFollowUp, type Suggestion } from './suggest';

export { logCall, type LogCallInput, type LoggedCall } from './log';
export { callItems, type CallItem } from './queue';

export interface CallHistoryEntry {
  id: string;
  date: IsoDate;
  type: string;
  channel: string;
  reached: boolean;
  personReached: string | null;
  outcome: string;
  /** Proposed for the client update; the client does not see it. */
  clientNote: string | null;
  /** What the caller proposed; null: logged another way, or before. */
  clientUpdate: ClientUpdateChoice | null;
  /** A client update went out after it. */
  told: boolean;
  uncertain: boolean;
  newOffice: string | null;
  loggedBy: string | null;
  loggedAt: string | null;
  nextDue: IsoDate | null;
  correctsId: string | null;
  correctedById: string | null;
  /** The latest certain account nothing has corrected. */
  current: boolean;
}

export interface CaseDatesView {
  elapsed: Elapsed | null;
  /** Red whatever the dates say. */
  warnings: CaseWarning[];
  dates: CaseDate[];
  /** The latest answer of the office that still counts. */
  latestResult: CallHistoryEntry | null;
}

export interface CallCase extends CaseDatesView {
  claimId: string;
  clientName: string;
  reference: string | null;
  vsnr: string | null;
  dateOfBirth: string | null;
  office: string | null;
  directory: PensionOfficeView | null;
  communicationOwner: string;
  promisedUpdate: IsoDate | null;
  /** The client gets updates on this case: ask what the call means. */
  clientUpdates: boolean;
  /** Open calls on this case the viewer may log. */
  calls: CallItem[];
  history: CallHistoryEntry[];
  contacts: CaseContactsView;
  correspondence: {
    id: string;
    date: IsoDate;
    direction: 'received' | 'sent';
    title: string;
  }[];
}

const LETTER_TITLES: Record<string, string> = {
  refund_decision: 'Refund decision',
  document_request: 'Request for documents',
  rejection: 'Rejection',
  other: 'Letter',
};

const FILE_TITLES: Record<string, string> = {
  package_out: 'Application package',
  copy_out: 'Copy of the application',
  provider_in: 'Letter received',
  firm_note: 'Note from the law firm',
};

/** After logging a call the case stays open to the caller this long. */
const OWN_CALL_HOURS = 24;

async function caseRow(claimId: string): Promise<ClaimCaseRow> {
  const [row] = await db
    .select(caseWithWithdrawal)
    .from(claimCase)
    .where(eq(claimCase.id, claimId))
    .limit(1);
  if (!row) throw new StaffTaskError('Claim not found', 404);
  return row;
}

const nameOf = (row: Pick<ClaimCaseRow, 'firstName' | 'lastName'>) =>
  [row.firstName, row.lastName].filter(Boolean).join(' ') || 'Unnamed';

export class OfficeCallsService {
  static async queue(
    viewer: TaskViewer
  ): Promise<{ today: IsoDate; items: CallItem[] }> {
    return { today: todayBerlin(), items: await callItems(viewer) };
  }

  /** The caller may open it: a call on their list, or one just logged. */
  static async openToCaller(
    claimId: string,
    viewer: TaskViewer
  ): Promise<boolean> {
    if ((await callItems(viewer, claimId)).length) return true;
    const since = new Date(Date.now() - OWN_CALL_HOURS * 3_600_000);
    const [own] = await db
      .select({ id: officeCallLog.contactId })
      .from(officeCallLog)
      .where(
        and(
          eq(officeCallLog.claimId, claimId),
          eq(officeCallLog.loggedBy, viewer.id),
          gte(officeCallLog.createdAt, since)
        )
      )
      .limit(1);
    return !!own;
  }

  static async history(claimId: string): Promise<CallHistoryEntry[]> {
    const rows = await db
      .select({ contact: clientContactLog, call: officeCallLog })
      .from(clientContactLog)
      .leftJoin(officeCallLog, eq(officeCallLog.contactId, clientContactLog.id))
      .where(eq(clientContactLog.claimId, claimId))
      .orderBy(
        desc(clientContactLog.contactDate),
        desc(clientContactLog.createdAt)
      );
    type Row = (typeof rows)[number];
    const who = await people(rows.map((r: Row) => r.contact.loggedBy));
    const correctedBy = new Map<string, string>(
      rows.flatMap((r: Row) =>
        r.call?.correctsContactId
          ? [[r.call.correctsContactId, r.contact.id] as const]
          : []
      )
    );
    const entries: CallHistoryEntry[] = rows.map(
      ({ contact: c, call }: Row) => {
        const by = c.loggedBy ? who.get(c.loggedBy) : undefined;
        return {
          id: c.id,
          date: c.contactDate,
          type: c.type,
          channel: c.channel,
          reached: c.type !== 'unsuccessful_attempt',
          personReached: call?.personReached ?? null,
          outcome: c.outcome,
          clientNote: call?.clientNote ?? null,
          clientUpdate:
            (call?.clientUpdate as ClientUpdateChoice | null) ?? null,
          told: !!call?.toldInTaskId,
          uncertain: c.uncertain,
          newOffice: c.newOffice,
          loggedBy: by ? (by.name ?? by.email) : c.loggedByName,
          loggedAt: c.createdAt?.toISOString() ?? null,
          nextDue: call?.nextDue ?? null,
          correctsId: call?.correctsContactId ?? null,
          correctedById: correctedBy.get(c.id) ?? null,
          current: false,
        };
      }
    );
    const current = entries.find(
      (e) => e.reached && !e.uncertain && !e.correctedById
    );
    if (current) current.current = true;
    return entries;
  }

  /** Everything with a date on this case, for the claim page and the call. */
  static async dates(claimId: string): Promise<CaseDatesView> {
    const row = await caseRow(claimId);
    return this.datesOf(row, await this.history(claimId));
  }

  private static async datesOf(
    row: ClaimCaseRow,
    history: CallHistoryEntry[]
  ): Promise<CaseDatesView> {
    const today = todayBerlin();
    // Case staff see every call, whoever has it.
    const calls = await callItems({ id: '', role: 'manager' }, row.id);
    const [tasks, [decision], reports, rejections] = await Promise.all([
      db
        .select()
        .from(staffTasks)
        .where(
          and(
            eq(staffTasks.claimId, row.id),
            eq(staffTasks.status, 'open'),
            isNotNull(staffTasks.hardDeadline)
          )
        ),
      db
        .select({
          deadline: payoutDecisions.objectionDeadline,
          verifiedAt: payoutDecisions.deadlineVerifiedAt,
          outcome: payoutDecisions.reviewOutcome,
          id: payoutDecisions.id,
          createdAt: payoutDecisions.createdAt,
        })
        .from(payoutDecisions)
        .where(eq(payoutDecisions.claimId, row.id))
        .orderBy(desc(payoutDecisions.createdAt))
        .limit(1),
      db
        .select({
          decisionId: payoutCustomerInputs.decisionId,
          status: payoutCustomerInputs.status,
        })
        .from(payoutCustomerInputs)
        .where(
          and(
            eq(payoutCustomerInputs.claimId, row.id),
            ne(payoutCustomerInputs.status, 'draft')
          )
        ),
      db
        .select({
          id: lawFirmLetters.id,
          extracted: lawFirmLetters.extracted,
          createdAt: lawFirmLetters.createdAt,
          action: lawFirmLetters.nextStepAction,
        })
        .from(lawFirmLetters)
        .where(
          and(
            eq(lawFirmLetters.claimId, row.id),
            eq(lawFirmLetters.letterType, 'rejection'),
            ne(lawFirmLetters.status, 'dismissed')
          )
        ),
    ]);
    const closed = isClosedCase(row);
    // The application was filed again after these.
    const over = rejections.length
      ? await answeredLetters(row.id)
      : new Set<string>();
    // Confirmed by the client, or what they reported about it is settled.
    const reported = reports.filter(
      (r: (typeof reports)[number]) => r.decisionId === decision?.id
    );
    const settled =
      decision?.outcome === 'confirmed' ||
      (reported.length > 0 &&
        reported.every((r: (typeof reports)[number]) => r.status === 'done'));
    // GPR: only a date the law firm verified counts as the deadline. A
    // missed one stays until it is settled.
    const objection =
      decision?.deadline &&
      decision.verifiedAt &&
      !closed &&
      (decision.deadline >= today || !settled)
        ? decision.deadline
        : null;
    const who = await people(tasks.map((t: any) => t.ownerId));
    const owner = row.communicationOwner || DEFAULT_COMMUNICATION_OWNER;
    const promised =
      updatesOff(row) || row.clientUpdateStoppedAt
        ? openPromiseOf(row)
        : heldAtFirm(row) || heldByWithdrawal(row)
          ? null
          : row.nextClientUpdateDue;
    // The request the client has to answer first, by the client's own date.
    const asked = isClosedCase(row)
      ? null
      : (await activeRequests(row.id))
          .flatMap((r) => {
            const dueDate = chaseFrom(r);
            return dueDate ? [{ text: r.text, dueDate }] : [];
          })
          .sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0];
    return {
      elapsed: isClientUpdateCase(row)
        ? elapsedOf(row.submissionDate, today)
        : null,
      latestResult: history.find((e) => e.current) ?? null,
      warnings: rejectionWarning({
        rejections: rejections
          .filter((l: (typeof rejections)[number]) => !over.has(l.id))
          .map((l: (typeof rejections)[number]) => ({
            date: isIsoDate(l.extracted?.letterDate)
              ? l.extracted.letterDate
              : todayBerlin(l.createdAt),
            receivedAt: l.createdAt,
            granted: l.action === 'record_decision',
          })),
        decisionAt: decision?.createdAt ?? null,
        closed,
        hasDeadline: !!objection,
      }),
      dates: caseDates({
        today,
        calls: calls.map((c) => ({
          label: c.label,
          dueDate: c.dueDate,
          time: c.time,
          agreed: c.agreed,
          owner: c.owner?.name ?? null,
          reason: null,
        })),
        promise: promised
          ? { dueDate: promised, owner, lastSent: row.lastClientUpdateSent }
          : null,
        clientTask: asked ?? null,
        deadlines: [
          ...(objection
            ? [
                {
                  label: 'Objection deadline of the decision',
                  dueDate: objection,
                  owner,
                  evidence: 'Decision letter, date verified by the law firm',
                  endsWhen:
                    'The client confirms the decision, their report on it is settled, or the case is closed',
                },
              ]
            : []),
          ...tasks.map((x: typeof staffTasks.$inferSelect) => {
            const p = x.ownerId ? who.get(x.ownerId) : undefined;
            return {
              label: x.title,
              dueDate: x.hardDeadline!,
              owner: p ? (p.name ?? p.email) : null,
              evidence: 'Formal deadline on a staff task',
            };
          }),
        ],
      }),
    };
  }

  static async open(claimId: string, viewer: TaskViewer): Promise<CallCase> {
    const row = await caseRow(claimId);
    const history = await this.history(claimId);
    const [view, calls, contacts, offices, [ids], letters, files] =
      await Promise.all([
        this.datesOf(row, history),
        callItems(viewer, claimId),
        CaseContactsService.list(claimId),
        PensionOfficesService.list({ inactive: true }),
        db
          .select({
            vsnr: claimsTable.vsnr,
            dateOfBirth: claimsTable.dateOfBirth,
          })
          .from(claimsTable)
          .where(eq(claimsTable.id, claimId))
          .limit(1),
        db
          .select({
            id: lawFirmLetters.id,
            correspondenceId: lawFirmLetters.correspondenceId,
            type: lawFirmLetters.letterType,
            extracted: lawFirmLetters.extracted,
            createdAt: lawFirmLetters.createdAt,
          })
          .from(lawFirmLetters)
          .where(eq(lawFirmLetters.claimId, claimId)),
        db
          .select({
            id: claimCorrespondence.id,
            direction: claimCorrespondence.direction,
            receivedDate: claimCorrespondence.receivedDate,
            createdAt: claimCorrespondence.createdAt,
          })
          .from(claimCorrespondence)
          .where(eq(claimCorrespondence.claimId, claimId)),
      ]);
    const office = row.pensionOffice || row.drvOffice || null;
    const filed = new Set(letters.map((l: any) => l.correspondenceId));
    type Entry = CallCase['correspondence'][number];
    return {
      claimId,
      clientName: nameOf(row),
      reference: row.lawFirmRef,
      vsnr: ids?.vsnr ?? null,
      dateOfBirth: ids?.dateOfBirth ?? null,
      office,
      directory: findOffice(offices, office),
      communicationOwner: row.communicationOwner || DEFAULT_COMMUNICATION_OWNER,
      promisedUpdate: updatesOff(row)
        ? openPromiseOf(row)
        : heldAtFirm(row) || heldByWithdrawal(row)
          ? null
          : row.nextClientUpdateDue,
      clientUpdates: !updatesOff(row),
      ...view,
      calls,
      history,
      contacts,
      // What there is and when: the files stay with the case manager.
      correspondence: [
        ...letters.map(
          (l: (typeof letters)[number]): Entry => ({
            id: l.id,
            date: isIsoDate(l.extracted?.letterDate)
              ? l.extracted.letterDate
              : todayBerlin(l.createdAt),
            direction: 'received',
            title: `DRV letter: ${LETTER_TITLES[l.type] ?? 'Letter'}`,
          })
        ),
        ...files
          .filter((f: (typeof files)[number]) => !filed.has(f.id))
          .map(
            (f: (typeof files)[number]): Entry => ({
              id: f.id,
              date: f.receivedDate ?? todayBerlin(f.createdAt ?? new Date()),
              direction: f.direction.endsWith('_out') ? 'sent' : 'received',
              title: FILE_TITLES[f.direction] ?? 'Letter on file',
            })
          ),
      ].sort((a, b) => b.date.localeCompare(a.date)),
    };
  }

  /** The date the form proposes for these answers. */
  static async suggestion(
    claimId: string,
    input: { itemKey: string | null; reached: boolean; contactDate: IsoDate },
    viewer: TaskViewer
  ): Promise<Suggestion> {
    if (!isIsoDate(input.contactDate))
      throw new StaffTaskError('Use YYYY-MM-DD', 400);
    const today = todayBerlin();
    const [row, calls, rules, { closures }] = await Promise.all([
      caseRow(claimId),
      callItems({ ...viewer, role: 'manager' }, claimId),
      OpsSettingsService.officeCallRules(),
      OpsSettingsService.forStaffTasks(db),
    ]);
    const active = isSequenceActive({
      submissionDate: row.submissionDate,
      stoppedAt: row.clientUpdateStoppedAt ? today : null,
      off: updatesOff(row),
    });
    const slot = row.nextOfficeAction;
    // A review or a written step already waiting on the case.
    const waiting =
      slot && slot.status !== 'done' && `action:${slot.id}` !== input.itemKey
        ? { label: slot.label, dueDate: slot.dueDate }
        : null;
    const call = calls.find((c) => c.key === input.itemKey);
    // The limit of ./log.ts, so the date can be saved as it is.
    let latest: IsoDate | null = null;
    if (call?.complaint && !can(viewer.role, 'complaints.decide')) {
      latest = lastCallDay(
        today,
        input.reached ? null : row.nextClientUpdateDue
      );
      if (!input.reached && call.dueDate > latest) latest = call.dueDate;
    }
    const scheduled =
      active &&
      slot?.type === 'status_enquiry' &&
      call?.key === `action:${slot.id}`
        ? // As ensureOfficeAction: this milestone is done with the call.
          nextScheduledOfficeAction(
            row.submissionDate!,
            slot.dueDate >= today ? addDays(slot.dueDate, 1) : today
          )
        : active
          ? nextScheduledOfficeAction(row.submissionDate!, today)
          : null;
    return suggestFollowUp({
      reached: input.reached,
      failedBefore: input.reached ? 0 : await failedInRow(db, input.itemKey),
      contactDate: input.contactDate,
      today,
      otherCall:
        calls.find(
          (c) => c.key !== input.itemKey && !c.key.startsWith('decision:')
        )?.dueDate ?? null,
      scheduled: waiting ?? scheduled,
      submissionDate: active ? row.submissionDate : null,
      promised: active && !heldAtFirm(row) ? row.nextClientUpdateDue : null,
      latest,
      decisionMissing: !!input.itemKey?.startsWith('decision:'),
      closures,
      // The letter task is for GPR cases only (./log.ts).
      rules: isClientUpdateCase(row)
        ? rules
        : { ...rules, failedCallsBeforeLetter: Infinity },
    });
  }
}
