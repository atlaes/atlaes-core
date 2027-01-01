/**
 * Privacy requests of single persons (handover v1.2 ch. 03): deletion,
 * access, correction, withdrawal of consent. Staff who work on cases create
 * one from a claim, an enquiry or for someone without a record, and add
 * what was said; managers do the rest.
 *
 * This only records. Nothing is sent, deleted, ended or changed on the
 * claim, the enquiry or the account; an authorised deletion is a decision
 * in writing. Each request has one staff task, which closes with it.
 * Separate from the retention trial runs, which leave out a person with an
 * open request.
 */

import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { db } from '../../utils/db';
import {
  claimCorrespondence,
  claimDocuments,
  claimsTable,
  resolveCaseType,
} from '../../drizzle/schema/claims';
import { clientContactLog } from '../../drizzle/schema/client-updates';
import {
  friendCodes,
  friendReferrals,
  friendRewards,
} from '../../drizzle/schema/friend-referrals';
import { leads } from '../../drizzle/schema/leads';
import { payoutReleases } from '../../drizzle/schema/payout';
import { invoices } from '../../drizzle/schema/payout-queue';
import {
  privacyRequestEvents,
  privacyRequests,
  type PrivacyRequestEventRow,
  type PrivacyRequestRow,
} from '../../drizzle/schema/privacy';
import { auditLogs, documents, users } from '../../drizzle/schema/shared';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import {
  REQUEST_KINDS,
  REQUEST_OUTCOMES,
  identitySettled,
  missingForCompletion,
  requestTaskDue,
  type IdentityStatus,
  type RequestChannel,
  type RequestKind,
  type RequestOutcome,
  type RequestStatus,
} from '../../utils/privacy-requests';
import { whenTableExists } from '../../utils/missing-table';
import { addPeriod } from '../../utils/retention-rules';
import { can, forbiddenMessage } from '../../utils/staff-roles';
import type { TaskViewer } from '../../utils/staff-tasks';
import { OpsSettingsService } from '../ops-settings';
import { isIsoDate, todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { StaffTaskError, people, type TaskPerson } from '../staff-tasks';
import {
  addEvents,
  closeForSource,
  eligibleOwner,
  insertTask,
  lockTask,
  setReopened,
  updateFacts,
  type Executor,
} from '../staff-tasks/store';
import { PrivacyPeriodsService } from './periods';

const PAGE = 50;
const taskKey = (id: string) => `privacy_request:${id}`;
const text = (v: string | null | undefined) => v?.trim() || null;
const invalid = (message: string) => new StaffTaskError(message, 400);
const conflict = (message: string, code: string) =>
  new StaffTaskError(message, 409, code);
const notFound = () => new StaffTaskError('Privacy request not found', 404);

export interface NewPrivacyRequest {
  kind: RequestKind;
  claimId?: string | null;
  leadId?: string | null;
  /** For people without a record. */
  personName?: string | null;
  personEmail?: string | null;
  receivedOn: IsoDate;
  receivedVia: RequestChannel;
  detail?: string | null;
  /** One id per opened form: saving twice makes one request. */
  requestId?: string | null;
}

export interface PrivacyRequestPatch {
  status?: Exclude<RequestStatus, 'completed'>;
  actionTaken?: string | null;
  exceptions?: string | null;
  outstandingWork?: string | null;
  completionEvidence?: string | null;
  responseText?: string | null;
  responseSentOn?: IsoDate | null;
  responseChannel?: RequestChannel | null;
}

export interface PrivacyRequestView {
  id: string;
  kind: RequestKind;
  status: RequestStatus;
  /** Also what the closed-case guard masks account data by. */
  claimId: string | null;
  leadId: string | null;
  person: { name: string | null; email: string | null };
  receivedOn: IsoDate;
  receivedVia: RequestChannel;
  detail: string | null;
  responseDueOn: IsoDate;
  overdue: boolean;
  /** The owner of its staff task. */
  owner: TaskPerson | null;
  createdAt: string;
  createdBy: TaskPerson | null;
  outcome: RequestOutcome | null;
  completedAt: string | null;
}

export interface PrivacyRequestDetail extends PrivacyRequestView {
  identity: {
    status: IdentityStatus;
    note: string | null;
    at: string | null;
    by: TaskPerson | null;
  };
  actionTaken: string | null;
  exceptions: string | null;
  outstandingWork: string | null;
  completionEvidence: string | null;
  responseText: string | null;
  responseSentOn: IsoDate | null;
  responseChannel: RequestChannel | null;
  deletionAuthorised: {
    at: string;
    by: TaskPerson | null;
    note: string | null;
  } | null;
  events: {
    id: string;
    action: string;
    detail: string | null;
    by: TaskPerson | null;
    at: string;
  }[];
  allowed: { manage: boolean };
}

export interface LinkedRecords {
  claims: {
    id: string;
    name: string;
    status: string | null;
    product: string;
  }[];
  enquiries: { id: string; type: string; createdAt: string }[];
  /** Number of records about this person, by kind. */
  counts: {
    documents: number;
    correspondence: number;
    invoices: number;
    friendReferrals: number;
  };
  /** Without the other person: that is their data. */
  friendReferrals: {
    id: string;
    /** `referrer`: this person introduced somebody; `friend`: was introduced. */
    role: 'referrer' | 'friend';
    introducedAt: string;
    /** Reward of the introduction, for the referrer only. */
    reward: {
      status: string;
      amountCents: number;
      paidOn: string | null;
    } | null;
  }[];
  /** Their personal code for friends. */
  friendCode: string | null;
  /** Companies that hold data of this person, as far as the records show. */
  processors: { name: string; why: string }[];
}

const mayManage = (v: TaskViewer) => can(v.role, 'privacy.manage');

function must(actor: TaskViewer, cap: 'cases.work' | 'privacy.manage'): void {
  if (!can(actor.role, cap))
    throw new StaffTaskError(forbiddenMessage(cap), 403, 'role_forbidden');
}

function pastDate(on: IsoDate, what: string): void {
  if (!isIsoDate(on)) throw invalid(`${what}: use YYYY-MM-DD`);
  if (on > todayBerlin()) throw invalid(`${what} cannot be in the future`);
}

async function lock(tx: Executor, id: string): Promise<PrivacyRequestRow> {
  const [row] = await tx
    .select()
    .from(privacyRequests)
    .where(eq(privacyRequests.id, id))
    .for('update');
  if (!row) throw notFound();
  return row;
}

async function lockOpen(tx: Executor, id: string): Promise<PrivacyRequestRow> {
  const row = await lock(tx, id);
  if (row.status === 'completed')
    throw conflict('This request is completed. Reopen it first.', 'completed');
  return row;
}

async function addEvent(
  tx: Executor,
  requestId: string,
  actor: TaskViewer,
  action: string,
  detail: string | null = null
): Promise<void> {
  await tx
    .insert(privacyRequestEvents)
    .values({ requestId, actorId: actor.id, action, detail });
  // Who did what; the texts stay with the request.
  await tx.insert(auditLogs).values({
    userId: actor.id,
    action: `privacy_request_${action}`,
    resource: 'privacy_request',
    resourceId: requestId,
  });
}

interface Subject {
  userId: string | null;
  name: string | null;
  email: string | null;
}

const fullName = (first: string | null, last: string | null) =>
  [first, last].filter(Boolean).join(' ') || null;

async function subjectOfClaim(tx: Executor, claimId: string): Promise<Subject> {
  const [c] = await tx
    .select({
      userId: claimsTable.userId,
      firstName: claimsTable.firstName,
      lastName: claimsTable.lastName,
      caseType: claimsTable.caseType,
      pensionType: claimsTable.pensionType,
      applicationId: claimsTable.applicationId,
      email: users.email,
    })
    .from(claimsTable)
    .innerJoin(users, eq(users.id, claimsTable.userId))
    .where(eq(claimsTable.id, claimId));
  if (!c) throw new StaffTaskError('Claim not found', 404);
  if (resolveCaseType(c) !== 'drv_refund')
    throw new StaffTaskError(
      'Privacy requests are for GPR claims only',
      400,
      'not_gpr'
    );
  return {
    userId: c.userId,
    name: fullName(c.firstName, c.lastName),
    email: c.email.toLowerCase(),
  };
}

/** The person: from the record, or as typed in when there is none. */
async function subjectOf(
  tx: Executor,
  input: NewPrivacyRequest
): Promise<Subject> {
  if (input.claimId && input.leadId)
    throw invalid('Choose a claim or an enquiry, not both');
  if (input.claimId) return subjectOfClaim(tx, input.claimId);
  let userId: string | null = null;
  let name = text(input.personName);
  let email = text(input.personEmail)?.toLowerCase() ?? null;
  if (input.leadId) {
    const [lead] = await tx
      .select()
      .from(leads)
      .where(eq(leads.id, input.leadId));
    if (!lead) throw new StaffTaskError('Enquiry not found', 404);
    userId = lead.userId;
    name = fullName(lead.firstName, lead.lastName) ?? name;
    email = lead.email.toLowerCase();
  }
  if (!name && !email)
    throw invalid('Enter the name or the e-mail address of the person');
  if (!userId && email) {
    // Clients only: a request never links the account of a colleague.
    const [user] = await tx
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(sql`lower(${users.email})`, email),
          or(isNull(users.role), eq(users.role, 'user'))
        )
      )
      .limit(1);
    userId = user?.id ?? null;
  }
  return { userId, name, email };
}

async function taskOf(tx: Executor, id: string) {
  const [found] = await tx
    .select({ id: staffTasks.id })
    .from(staffTasks)
    .where(eq(staffTasks.dedupeKey, taskKey(id)));
  return found ? lockTask(tx, found.id) : null;
}

/** The task follows the response date of its request. */
async function moveTask(
  tx: Executor,
  id: string,
  responseDueOn: IsoDate,
  actor: TaskViewer,
  reason: string
): Promise<void> {
  const task = await taskOf(tx, id);
  if (!task || task.status !== 'open') return;
  const { closures } = await OpsSettingsService.forStaffTasks(tx);
  const dueDate = requestTaskDue(responseDueOn, todayBerlin(), closures);
  if (dueDate !== task.dueDate) {
    await tx
      .update(staffTasks)
      .set({ dueDate, overdueAlertedAt: null, updatedAt: new Date() })
      .where(eq(staffTasks.id, task.id));
    await addEvents(tx, task.id, actor.id, [
      { action: 'due_date_changed', from: task.dueDate, to: dueDate, reason },
    ]);
  }
  await updateFacts(
    tx,
    task,
    actor.id,
    { hardDeadline: responseDueOn },
    reason
  );
}

export class PrivacyRequestsService {
  static async create(
    input: NewPrivacyRequest,
    actor: TaskViewer
  ): Promise<PrivacyRequestDetail> {
    must(actor, 'cases.work');
    pastDate(input.receivedOn, 'The date of receipt');
    const requestKey = input.requestId
      ? `${actor.id}:${input.requestId}`
      : null;
    const id: string = await db.transaction(async (tx: any) => {
      const who = await subjectOf(tx, input);
      const responseDueOn = addPeriod(
        input.receivedOn,
        await PrivacyPeriodsService.one('request_response', tx)
      );
      const [row]: PrivacyRequestRow[] = await tx
        .insert(privacyRequests)
        .values({
          kind: input.kind,
          claimId: input.claimId ?? null,
          leadId: input.leadId ?? null,
          userId: who.userId,
          personName: who.name,
          personEmail: who.email,
          receivedOn: input.receivedOn,
          receivedVia: input.receivedVia,
          detail: text(input.detail),
          responseDueOn,
          createdBy: actor.id,
          requestKey,
        })
        .onConflictDoNothing({ target: privacyRequests.requestKey })
        .returning();
      if (!row) {
        const [saved] = await tx
          .select({ id: privacyRequests.id })
          .from(privacyRequests)
          .where(eq(privacyRequests.requestKey, requestKey!));
        return saved.id;
      }
      const { owners, closures } = await OpsSettingsService.forStaffTasks(tx);
      await insertTask(tx, {
        claimId: row.claimId,
        type: 'privacy_request',
        // Without personal data; the request names the person.
        title: `Privacy request: ${REQUEST_KINDS[input.kind].toLowerCase()}`,
        ownerId: await eligibleOwner(
          tx,
          'privacy_request',
          owners.privacy_request
        ),
        dueDate: requestTaskDue(responseDueOn, todayBerlin(), closures),
        hardDeadline: responseDueOn,
        source: { type: 'privacy_request', id: row.id },
        dedupeKey: taskKey(row.id),
        createdBy: actor.id,
        rule: 'privacy_request_created',
      });
      await addEvent(tx, row.id, actor, 'created');
      return row.id;
    });
    return this.get(id, actor);
  }

  /** What was said, by phone or in writing. Also once completed. */
  static async addNote(
    id: string,
    note: string,
    actor: TaskViewer
  ): Promise<PrivacyRequestDetail> {
    const detail = text(note);
    if (!detail) throw invalid('Write the note');
    // Refuses a request this person cannot see.
    await this.get(id, actor);
    await db.transaction((tx: any) => addEvent(tx, id, actor, 'note', detail));
    return this.get(id, actor);
  }

  static async update(
    id: string,
    patch: PrivacyRequestPatch,
    actor: TaskViewer
  ): Promise<PrivacyRequestDetail> {
    must(actor, 'privacy.manage');
    if (patch.responseSentOn)
      pastDate(patch.responseSentOn, 'The date of the answer');
    await db.transaction(async (tx: any) => {
      const row = await lockOpen(tx, id);
      const next: Record<string, string | null> = {};
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) continue;
        const v = text(value);
        if (v !== (row[key as keyof PrivacyRequestRow] ?? null)) next[key] = v;
      }
      if (!Object.keys(next).length) return;
      await tx
        .update(privacyRequests)
        .set({ ...next, updatedAt: new Date() })
        .where(eq(privacyRequests.id, id));
      const { status, ...rest } = next;
      if (status) await addEvent(tx, id, actor, 'status_changed', status);
      if (Object.keys(rest).length)
        await addEvent(tx, id, actor, 'updated', Object.keys(rest).join(', '));
    });
    return this.get(id, actor);
  }

  static async setIdentity(
    id: string,
    input: { status: IdentityStatus; note?: string | null },
    actor: TaskViewer
  ): Promise<PrivacyRequestDetail> {
    must(actor, 'privacy.manage');
    const note = text(input.note);
    const checked = input.status !== 'pending';
    if (checked && !note)
      throw invalid('Say how the identity was checked, or why not');
    await db.transaction(async (tx: any) => {
      const row = await lockOpen(tx, id);
      // An authorisation rests on the identity check before it.
      const withdraw =
        !!row.deletionAuthorisedAt && !identitySettled(input.status);
      await tx
        .update(privacyRequests)
        .set({
          identityStatus: input.status,
          identityNote: note,
          identityCheckedBy: checked ? actor.id : null,
          identityCheckedAt: checked ? new Date() : null,
          ...(withdraw
            ? {
                deletionAuthorisedAt: null,
                deletionAuthorisedBy: null,
                deletionAuthorisedNote: null,
              }
            : {}),
          updatedAt: new Date(),
        })
        .where(eq(privacyRequests.id, id));
      await addEvent(
        tx,
        id,
        actor,
        'identity_checked',
        [input.status, note].filter(Boolean).join(': ')
      );
      if (withdraw)
        await addEvent(tx, id, actor, 'deletion_authorisation_withdrawn');
    });
    return this.get(id, actor);
  }

  static async setResponseDue(
    id: string,
    input: { responseDueOn: IsoDate; reason: string },
    actor: TaskViewer
  ): Promise<PrivacyRequestDetail> {
    must(actor, 'privacy.manage');
    if (!isIsoDate(input.responseDueOn)) throw invalid('Date: use YYYY-MM-DD');
    const reason = text(input.reason);
    if (!reason) throw invalid('Say why the date changes');
    await db.transaction(async (tx: any) => {
      const row = await lockOpen(tx, id);
      if (input.responseDueOn < row.receivedOn)
        throw invalid('The answer cannot be due before the request came in');
      if (input.responseDueOn === row.responseDueOn) return;
      await tx
        .update(privacyRequests)
        .set({ responseDueOn: input.responseDueOn, updatedAt: new Date() })
        .where(eq(privacyRequests.id, id));
      await moveTask(tx, id, input.responseDueOn, actor, reason);
      await addEvent(
        tx,
        id,
        actor,
        'response_due_changed',
        `${row.responseDueOn} → ${input.responseDueOn}: ${reason}`
      );
    });
    return this.get(id, actor);
  }

  /** The decision in writing. Nothing is deleted by it. */
  static async authoriseDeletion(
    id: string,
    note: string,
    actor: TaskViewer
  ): Promise<PrivacyRequestDetail> {
    must(actor, 'privacy.manage');
    const detail = text(note);
    if (!detail) throw invalid('Say what may be deleted and what is kept');
    await db.transaction(async (tx: any) => {
      const row = await lockOpen(tx, id);
      if (row.kind !== 'deletion')
        throw invalid('Only for requests for deletion');
      if (!identitySettled(row.identityStatus))
        throw conflict('Check the identity first.', 'identity_open');
      await tx
        .update(privacyRequests)
        .set({
          deletionAuthorisedAt: new Date(),
          deletionAuthorisedBy: actor.id,
          deletionAuthorisedNote: detail,
          updatedAt: new Date(),
        })
        .where(eq(privacyRequests.id, id));
      await addEvent(tx, id, actor, 'deletion_authorised', detail);
    });
    return this.get(id, actor);
  }

  static async complete(
    id: string,
    outcome: RequestOutcome,
    actor: TaskViewer
  ): Promise<PrivacyRequestDetail> {
    must(actor, 'privacy.manage');
    await db.transaction(async (tx: any) => {
      const row = await lockOpen(tx, id);
      const missing = missingForCompletion(row, outcome);
      if (missing.length)
        throw conflict(`Still missing: ${missing.join(', ')}.`, 'incomplete');
      const now = new Date();
      await tx
        .update(privacyRequests)
        .set({
          status: 'completed',
          outcome,
          completedAt: now,
          completedBy: actor.id,
          updatedAt: now,
        })
        .where(eq(privacyRequests.id, id));
      await closeForSource(
        tx,
        { dedupeKeys: [taskKey(id)] },
        { actorId: actor.id, reason: REQUEST_OUTCOMES[outcome] }
      );
      await addEvent(tx, id, actor, 'completed', outcome);
    });
    return this.get(id, actor);
  }

  static async reopen(
    id: string,
    reason: string,
    actor: TaskViewer
  ): Promise<PrivacyRequestDetail> {
    must(actor, 'privacy.manage');
    const detail = text(reason);
    if (!detail) throw invalid('Say why the request is opened again');
    await db.transaction(async (tx: any) => {
      const row = await lock(tx, id);
      if (row.status !== 'completed')
        throw conflict('This request is open.', 'open');
      await tx
        .update(privacyRequests)
        .set({
          status: 'in_progress',
          outcome: null,
          completedAt: null,
          completedBy: null,
          updatedAt: new Date(),
        })
        .where(eq(privacyRequests.id, id));
      const task = await taskOf(tx, id);
      if (task && task.status !== 'open') {
        const { closures } = await OpsSettingsService.forStaffTasks(tx);
        await setReopened(tx, task, actor.id, detail, {
          dueDate: requestTaskDue(row.responseDueOn, todayBerlin(), closures),
          receivedAt: task.receivedAt,
        });
      }
      await addEvent(tx, id, actor, 'reopened', detail);
    });
    return this.get(id, actor);
  }

  // ----------------------------------------------------------------- reads

  /** The page "Privacy requests". */
  static async list(
    filter: { completed: boolean; page?: number },
    viewer: TaskViewer
  ): Promise<{
    requests: PrivacyRequestView[];
    open: number;
    completed: number;
    page: number;
    limit: number;
  }> {
    must(viewer, 'privacy.manage');
    const page = Math.max(1, filter.page ?? 1);
    const [n] = await db
      .select({
        completed: sql<number>`(count(*) filter (where ${privacyRequests.status} = 'completed'))::int`,
        open: sql<number>`(count(*) filter (where ${privacyRequests.status} <> 'completed'))::int`,
      })
      .from(privacyRequests);
    const rows = await pageOf(
      filter.completed
        ? eq(privacyRequests.status, 'completed')
        : ne(privacyRequests.status, 'completed'),
      filter.completed
        ? [desc(privacyRequests.completedAt), asc(privacyRequests.id)]
        : [asc(privacyRequests.responseDueOn), asc(privacyRequests.id)],
      page
    );
    return {
      requests: await views(rows),
      open: n.open,
      completed: n.completed,
      page,
      limit: PAGE,
    };
  }

  /** The requests created from this claim or enquiry. */
  static async ofRecord(
    record: { claimId: string } | { leadId: string },
    viewer: TaskViewer
  ): Promise<PrivacyRequestView[]> {
    must(viewer, 'cases.work');
    return views(
      await pageOf(
        'claimId' in record
          ? eq(privacyRequests.claimId, record.claimId)
          : eq(privacyRequests.leadId, record.leadId),
        [desc(privacyRequests.createdAt), asc(privacyRequests.id)],
        1
      )
    );
  }

  /** Case managers: from a claim or enquiry, or one they created. */
  static async get(
    id: string,
    viewer: TaskViewer
  ): Promise<PrivacyRequestDetail> {
    must(viewer, 'cases.work');
    const [row]: PrivacyRequestRow[] = await db
      .select()
      .from(privacyRequests)
      .where(eq(privacyRequests.id, id));
    if (
      !row ||
      (!mayManage(viewer) &&
        !row.claimId &&
        !row.leadId &&
        row.createdBy !== viewer.id)
    )
      throw notFound();
    const events: PrivacyRequestEventRow[] = await db
      .select()
      .from(privacyRequestEvents)
      .where(eq(privacyRequestEvents.requestId, id))
      .orderBy(
        asc(privacyRequestEvents.createdAt),
        asc(privacyRequestEvents.id)
      );
    const who = await people([
      row.identityCheckedBy,
      row.deletionAuthorisedBy,
      ...events.map((e) => e.actorId),
    ]);
    const person = (p: string | null) => (p && who.get(p)) || null;
    return {
      ...(await views([row]))[0],
      identity: {
        status: row.identityStatus as IdentityStatus,
        note: row.identityNote,
        at: row.identityCheckedAt?.toISOString() ?? null,
        by: person(row.identityCheckedBy),
      },
      actionTaken: row.actionTaken,
      exceptions: row.exceptions,
      outstandingWork: row.outstandingWork,
      completionEvidence: row.completionEvidence,
      responseText: row.responseText,
      responseSentOn: row.responseSentOn,
      responseChannel: row.responseChannel as RequestChannel | null,
      deletionAuthorised: row.deletionAuthorisedAt
        ? {
            at: row.deletionAuthorisedAt.toISOString(),
            by: person(row.deletionAuthorisedBy),
            note: row.deletionAuthorisedNote,
          }
        : null,
      events: events.map((e) => ({
        id: e.id,
        action: e.action,
        detail: e.detail,
        by: person(e.actorId),
        at: e.createdAt.toISOString(),
      })),
      allowed: { manage: mayManage(viewer) },
    };
  }

  /** What there is about the person, for the manager's review. */
  static async linkedRecords(
    id: string,
    viewer: TaskViewer
  ): Promise<LinkedRecords> {
    must(viewer, 'privacy.manage');
    const [row]: PrivacyRequestRow[] = await db
      .select()
      .from(privacyRequests)
      .where(eq(privacyRequests.id, id));
    if (!row) throw notFound();
    const any = (...conditions: (SQL | undefined)[]) =>
      or(...conditions) ?? sql`false`;
    const claims: (typeof claimsTable.$inferSelect)[] = await db
      .select()
      .from(claimsTable)
      .where(
        any(
          row.userId ? eq(claimsTable.userId, row.userId) : undefined,
          row.claimId ? eq(claimsTable.id, row.claimId) : undefined
        )
      )
      .orderBy(asc(claimsTable.createdAt), asc(claimsTable.id));
    const enquiries: { id: string; type: string; createdAt: Date }[] = await db
      .select({ id: leads.id, type: leads.type, createdAt: leads.createdAt })
      .from(leads)
      .where(
        any(
          row.userId ? eq(leads.userId, row.userId) : undefined,
          row.leadId ? eq(leads.id, row.leadId) : undefined,
          row.personEmail
            ? eq(sql`lower(${leads.email})`, row.personEmail)
            : undefined
        )
      )
      .orderBy(asc(leads.createdAt), asc(leads.id));
    const claimIds = claims.map((c) => c.id);
    const ofClaims = (column: any) =>
      claimIds.length ? inArray(column, claimIds) : undefined;
    const count = async (table: any, where: SQL): Promise<number> => {
      const [r] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(table)
        .where(where);
      return r.n;
    };
    const uploads: { id: string }[] = await db
      .select({ id: claimDocuments.documentId })
      .from(claimDocuments)
      .where(any(ofClaims(claimDocuments.claimId)));
    const billed: { provider: string }[] = await db
      .select({ provider: invoices.provider })
      .from(invoices)
      .where(any(ofClaims(invoices.claimId)));
    const exchanged = claimIds.length
      ? await count(
          payoutReleases,
          and(
            inArray(payoutReleases.claimId, claimIds),
            eq(payoutReleases.route, 'B')
          )!
        )
      : 0;
    const friends = await friendRecords(row.userId, row.personEmail);
    const some = (f: (c: (typeof claims)[number]) => unknown) =>
      claims.some((c) => !!f(c));
    return {
      claims: claims.map((c) => ({
        id: c.id,
        name: fullName(c.firstName, c.lastName) ?? c.id.slice(0, 8),
        status: c.status,
        product: resolveCaseType(c) === 'drv_refund' ? 'GPR' : 'CompanyPension',
      })),
      enquiries: enquiries.map((l) => ({
        id: l.id,
        type: l.type,
        createdAt: l.createdAt.toISOString(),
      })),
      counts: {
        documents: await count(
          documents,
          any(
            row.userId ? eq(documents.userId, row.userId) : undefined,
            uploads.length
              ? inArray(
                  documents.id,
                  uploads.map((u) => u.id)
                )
              : undefined
          )
        ),
        correspondence:
          (await count(
            claimCorrespondence,
            any(ofClaims(claimCorrespondence.claimId))
          )) +
          (await count(
            clientContactLog,
            any(ofClaims(clientContactLog.claimId))
          )),
        invoices: billed.length,
        friendReferrals: friends.friendReferrals.length,
      },
      ...friends,
      processors: [
        some((c) => c.lawFirmId) && {
          name: 'Law firm',
          why: 'A claim was assigned to the firm',
        },
        billed.some((b) => b.provider === 'lexoffice') && {
          name: 'Lexware',
          why: 'Invoices were created there',
        },
        exchanged > 0 && {
          name: 'SummitFX',
          why: 'A payout was planned in another currency',
        },
        some((c) => c.lettershopSubmissionId) && {
          name: 'Letter service',
          why: 'A letter was printed and posted',
        },
        some((c) => c.stripePaymentId) && {
          name: 'Stripe',
          why: 'A card payment was made',
        },
      ].filter((p): p is { name: string; why: string } => !!p),
    };
  }
}

type FriendRecords = Pick<LinkedRecords, 'friendReferrals' | 'friendCode'>;
/** Friend referrals of a person, also under an address without an account. */
async function friendRecords(
  userId: string | null,
  email: string | null
): Promise<FriendRecords> {
  const none: FriendRecords = { friendReferrals: [], friendCode: null };
  const mine = or(
    userId ? eq(friendReferrals.referrerId, userId) : undefined,
    userId ? eq(friendReferrals.friendUserId, userId) : undefined,
    email ? eq(friendReferrals.friendEmail, email.toLowerCase()) : undefined
  );
  if (!mine) return none;
  return whenTableExists<FriendRecords>(async () => {
    const rows: {
      referral: typeof friendReferrals.$inferSelect;
      reward: typeof friendRewards.$inferSelect | null;
    }[] = await db
      .select({ referral: friendReferrals, reward: friendRewards })
      .from(friendReferrals)
      .leftJoin(friendRewards, eq(friendRewards.referralId, friendReferrals.id))
      .where(mine)
      .orderBy(asc(friendReferrals.introducedAt), asc(friendReferrals.id));
    const [code] = userId
      ? await db
          .select({ code: friendCodes.code })
          .from(friendCodes)
          .where(eq(friendCodes.userId, userId))
      : [];
    return {
      friendReferrals: rows.map(({ referral, reward }) => {
        const referrer = !!userId && referral.referrerId === userId;
        return {
          id: referral.id,
          role: referrer ? ('referrer' as const) : ('friend' as const),
          introducedAt: referral.introducedAt.toISOString(),
          reward:
            referrer && reward
              ? {
                  status: reward.status,
                  amountCents: reward.amountCents,
                  paidOn: reward.settledOn,
                }
              : null,
        };
      }),
      friendCode: code?.code ?? null,
    };
  }, none);
}

async function pageOf(
  where: SQL,
  order: SQL[],
  page: number
): Promise<PrivacyRequestRow[]> {
  return db
    .select()
    .from(privacyRequests)
    .where(where)
    .orderBy(...order)
    .limit(PAGE)
    .offset((page - 1) * PAGE);
}

async function views(rows: PrivacyRequestRow[]): Promise<PrivacyRequestView[]> {
  if (!rows.length) return [];
  const tasks: { sourceId: string | null; ownerId: string | null }[] = await db
    .select({ sourceId: staffTasks.sourceId, ownerId: staffTasks.ownerId })
    .from(staffTasks)
    .where(
      inArray(
        staffTasks.dedupeKey,
        rows.map((r) => taskKey(r.id))
      )
    );
  const ownerOf = new Map(tasks.map((t) => [t.sourceId, t.ownerId]));
  const who = await people([
    ...rows.map((r) => r.createdBy),
    ...tasks.map((t) => t.ownerId),
  ]);
  const person = (id: string | null | undefined) => (id && who.get(id)) || null;
  const today = todayBerlin();
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind as RequestKind,
    status: r.status as RequestStatus,
    claimId: r.claimId,
    leadId: r.leadId,
    person: { name: r.personName, email: r.personEmail },
    receivedOn: r.receivedOn,
    receivedVia: r.receivedVia as RequestChannel,
    detail: r.detail,
    responseDueOn: r.responseDueOn,
    overdue: r.status !== 'completed' && r.responseDueOn < today,
    owner: person(ownerOf.get(r.id)),
    createdAt: r.createdAt.toISOString(),
    createdBy: person(r.createdBy),
    outcome: r.outcome as RequestOutcome | null,
    completedAt: r.completedAt?.toISOString() ?? null,
  }));
}
