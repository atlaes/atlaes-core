/**
 * What a call means for the client (handover v1.2 ch. 04, rows 04-12 and
 * 04-13). The caller proposes: tell them now, with the next update, or not
 * at all, and one sentence for them. The case manager decides and sends.
 *
 *  - The note of the call (`outcome`) stays with the team. Only the
 *    caller's sentence reaches a draft, and only a draft.
 *  - An answer that is not certain, or that a later entry corrects, never
 *    goes into a text by itself.
 *  - Only the newest answer counts: a later call that reached the office
 *    replaces what an earlier one proposed, also when it proposes nothing.
 *  - A sentence is used once: the next client update that goes out settles
 *    everything proposed before it.
 */

import { and, desc, eq, gte, inArray, isNull, like, sql } from 'drizzle-orm';
import { clientContactLog } from '../../drizzle/schema/client-updates';
import { officeCallLog } from '../../drizzle/schema/office-calls';
import { users } from '../../drizzle/schema/shared';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { db } from '../../utils/db';
import { taskDueDate, type TaskViewer } from '../../utils/staff-tasks';
import type { ClaimCaseRow } from '../client-updates/case-columns';
import { laterFiling } from '../filings';
import { OpsSettingsService } from '../ops-settings';
import { todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { people } from '../staff-tasks';
import {
  closeForSource,
  eligibleOwner,
  insertTask,
  type Executor,
} from '../staff-tasks/store';

export const CLIENT_UPDATE_CHOICES = ['now', 'next', 'none'] as const;
export type ClientUpdateChoice = (typeof CLIENT_UPDATE_CHOICES)[number];

const PREFIX = 'office_call_update:';

/** The case manager of the case, if their account can do such a task. */
export async function clientServiceOwner(
  tx: Executor,
  row: ClaimCaseRow,
  requestedBy: string | null
): Promise<string | null> {
  const email = row.communicationOwnerEmail?.trim().toLowerCase();
  const [person] = email
    ? await tx
        .select({ id: users.id })
        .from(users)
        .where(sql`lower(${users.email}) = ${email}`)
        .limit(1)
    : [];
  return (
    (await eligibleOwner(tx, 'customer_update', person?.id)) ??
    (await eligibleOwner(tx, 'customer_update', requestedBy))
  );
}

/** "Update the client now": one task per case, however many calls say so. */
export async function tellCaseManager(
  tx: Executor,
  input: {
    row: ClaimCaseRow;
    requestId: string;
    sentence: string | null;
    uncertain: boolean;
    requestedBy: string | null;
    viewer: TaskViewer;
  }
): Promise<string | null> {
  const { row } = input;
  const start = `${PREFIX}${row.id}:`;
  const [open] = await tx
    .select({ id: staffTasks.id })
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.claimId, row.id),
        eq(staffTasks.status, 'open'),
        like(staffTasks.dedupeKey, `${start}%`)
      )
    )
    .limit(1);
  const detail = [
    input.uncertain
      ? 'The answer was not certain, so no draft was prepared from it. Read the note of the call on the claim page under "Client e-mails", then write to the client or check with the caller first. Nothing was sent.'
      : 'Go to "Client e-mails" on the claim page. The note of the call is there. If there is no draft with this news yet, write one. Nothing was sent.',
    input.sentence ? `Proposed sentence: ${input.sentence}` : null,
  ]
    .filter(Boolean)
    .join('\n');
  if (open) {
    // The newest answer is the one to tell.
    await tx
      .update(staffTasks)
      .set({ detail, updatedAt: new Date() })
      .where(eq(staffTasks.id, open.id));
    return open.id;
  }
  const { closures } = await OpsSettingsService.forStaffTasks(tx);
  const task = await insertTask(tx, {
    claimId: row.id,
    type: 'customer_update',
    title: 'Update the client now: news from the pension office',
    detail,
    ownerId: await clientServiceOwner(tx, row, input.requestedBy),
    dueDate: taskDueDate('customer_update', todayBerlin(), closures, 0),
    dedupeKey: `${start}${input.requestId}`,
    createdBy: input.viewer.id,
  });
  return task?.id ?? null;
}

const notCorrected = sql`not exists (select 1 from ${officeCallLog} as later where later.corrects_contact_id = ${clientContactLog.id})`;

export interface CallSentence {
  contactId: string;
  sentence: string;
  date: IsoDate;
}

/**
 * What the newest answer of the office proposes for the client, if they have
 * not been told; null: nothing. An older sentence never comes back.
 */
export async function sentenceForClient(
  claimId: string
): Promise<CallSentence | null> {
  // About the application the case is on, not one before it.
  const later = await laterFiling(claimId);
  const [row] = await db
    .select({
      contactId: officeCallLog.contactId,
      sentence: officeCallLog.clientNote,
      date: clientContactLog.contactDate,
      choice: officeCallLog.clientUpdate,
      told: officeCallLog.toldInTaskId,
      uncertain: clientContactLog.uncertain,
    })
    .from(officeCallLog)
    .innerJoin(
      clientContactLog,
      eq(clientContactLog.id, officeCallLog.contactId)
    )
    .where(
      and(
        eq(officeCallLog.claimId, claimId),
        eq(officeCallLog.reached, true),
        later ? gte(clientContactLog.contactDate, later.filedOn) : undefined,
        notCorrected
      )
    )
    .orderBy(desc(clientContactLog.contactDate), desc(officeCallLog.createdAt))
    .limit(1);
  if (!row?.sentence || row.told || row.uncertain) return null;
  if (row.choice !== 'now' && row.choice !== 'next') return null;
  return { contactId: row.contactId, sentence: row.sentence, date: row.date };
}

const waitingFor = (claimId: string) =>
  and(
    eq(officeCallLog.claimId, claimId),
    inArray(officeCallLog.clientUpdate, ['now', 'next']),
    isNull(officeCallLog.toldInTaskId)
  );

/** Read before the text is: a call logged later is not in it. */
export async function callsToTell(claimId: string): Promise<string[]> {
  const rows: { id: string }[] = await db
    .select({ id: officeCallLog.contactId })
    .from(officeCallLog)
    .where(waitingFor(claimId));
  return rows.map((r) => r.id);
}

/** A client update went out: what callers proposed before it is settled. */
export async function clientWasTold(
  tx: Executor,
  claimId: string,
  updateTaskId: string,
  actorId: string | null,
  /** `callsToTell`, before the text was read. */
  callIds: string[]
): Promise<void> {
  if (callIds.length)
    await tx
      .update(officeCallLog)
      .set({ toldInTaskId: updateTaskId })
      .where(inArray(officeCallLog.contactId, callIds));
  const [later] = await tx
    .select({ id: officeCallLog.contactId })
    .from(officeCallLog)
    .where(and(waitingFor(claimId), eq(officeCallLog.clientUpdate, 'now')))
    .limit(1);
  if (later) return;
  const open: { key: string | null }[] = await tx
    .select({ key: staffTasks.dedupeKey })
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.claimId, claimId),
        eq(staffTasks.status, 'open'),
        like(staffTasks.dedupeKey, `${PREFIX}${claimId}:%`)
      )
    );
  await closeForSource(
    tx,
    { dedupeKeys: open.flatMap((t) => t.key ?? []) },
    { actorId, reason: 'The client update was sent' }
  );
}

export interface LatestCall {
  contactId: string;
  date: IsoDate;
  caller: string | null;
  reached: boolean;
  uncertain: boolean;
  /** Internal: for the person who writes, never for the client. */
  note: string;
  sentence: string | null;
  clientUpdate: ClientUpdateChoice | null;
  told: boolean;
  nextDue: IsoDate | null;
}

/** Shown beside the draft (staff only). */
export async function latestCall(claimId: string): Promise<LatestCall | null> {
  const [row] = await db
    .select({ contact: clientContactLog, call: officeCallLog })
    .from(officeCallLog)
    .innerJoin(
      clientContactLog,
      eq(clientContactLog.id, officeCallLog.contactId)
    )
    .where(and(eq(officeCallLog.claimId, claimId), notCorrected))
    .orderBy(desc(clientContactLog.contactDate), desc(officeCallLog.createdAt))
    .limit(1);
  if (!row) return null;
  const { contact, call } = row;
  const by = contact.loggedBy
    ? (await people([contact.loggedBy])).get(contact.loggedBy)
    : undefined;
  return {
    contactId: contact.id,
    date: contact.contactDate,
    caller: by ? (by.name ?? by.email) : contact.loggedByName,
    reached: call.reached,
    uncertain: contact.uncertain,
    note: contact.outcome,
    sentence: call.clientNote,
    clientUpdate: call.clientUpdate as ClientUpdateChoice | null,
    told: !!call.toldInTaskId,
    nextDue: call.nextDue,
  };
}
