/**
 * "Notify client" writes the contact, the request and the draft on
 * connections of their own, before the letter is closed. This finds what an
 * earlier press wrote, so that a second one, or one after closing failed,
 * never leads to a second draft or request. The letter is only closed
 * together with a draft that is open or sent.
 */

import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { auditLogs } from '../../drizzle/schema/shared';
import {
  clientContactLog,
  clientUpdateTasks,
  type ClientUpdateTaskStatus,
} from '../../drizzle/schema/client-updates';
import { clientRequests } from '../../drizzle/schema/client-requests';
import { closeRequest } from '../client-requests/store';

/** In the details of the contact: the letter it was written for. */
export const LETTER_OF_CONTACT = 'requestLetterId';

/** On its way to the client, or there. Not replaced and not discarded. */
const COUNTS: ClientUpdateTaskStatus[] = ['open', 'sending', 'sent'];

interface Entries {
  customerAction: string;
  customerActionDue?: string | null;
  infoRequestSource: 'customer' | 'file';
}

export interface EarlierContact {
  result: { contactId: string; template: string | null; taskId: string };
  /** The same request as now: nothing staff typed gets lost. */
  sameAs(now: Entries): boolean;
  /** What was entered then, for the message to staff. */
  entries: string;
}

const ofLetter = (letterId: string, claimId: string) =>
  and(
    eq(clientContactLog.claimId, claimId),
    sql`${clientContactLog.details}->>'requestLetterId' = ${letterId}`
  );

/** The letter's next step was recorded together with this contact. */
const stepTaken = sql`exists (
  select 1 from ${auditLogs}
  where ${auditLogs.action} = 'drv_letter_next_step'
    and ${auditLogs.resourceId} = ${clientContactLog.claimId}
    and ${auditLogs.details}->>'contactId' = ${clientContactLog.id}::text
)`;

/**
 * The last press for this letter whose draft still counts. `closed`: the
 * letter's step was taken with it; else closing failed. A letter that was
 * opened again later may ask the client anew.
 */
export async function earlierContact(
  letterId: string,
  claimId: string,
  closed: boolean
): Promise<EarlierContact | null> {
  const [row] = await db
    .select({ contact: clientContactLog, taskId: clientUpdateTasks.id })
    .from(clientContactLog)
    .innerJoin(
      clientUpdateTasks,
      eq(clientUpdateTasks.id, clientContactLog.draftTaskId)
    )
    .where(
      and(
        ofLetter(letterId, claimId),
        inArray(clientUpdateTasks.status, COUNTS),
        closed ? stepTaken : sql`not ${stepTaken}`
      )
    )
    .orderBy(desc(clientContactLog.createdAt))
    .limit(1);
  if (!row) return null;
  const c = row.contact;
  return {
    result: { contactId: c.id, template: c.templateKey, taskId: row.taskId },
    sameAs: (now) =>
      c.customerAction?.trim() === now.customerAction.trim() &&
      (c.customerActionDue ?? null) === (now.customerActionDue || null) &&
      c.infoRequestSource === now.infoRequestSource,
    entries: [
      `“${c.customerAction}”`,
      c.customerActionDue
        ? `client answers by ${c.customerActionDue}`
        : 'no date for the client',
      c.infoRequestSource === 'file'
        ? 'we answer from the file'
        : 'the client answers',
    ].join(', '),
  };
}

/**
 * In the transaction that closes the letter. The draft stays locked, so it
 * cannot be replaced or discarded until the letter is closed.
 */
export async function draftCounts(
  tx: Pick<typeof db, 'select'>,
  taskId: string
): Promise<boolean> {
  const [task] = await tx
    .select({ status: clientUpdateTasks.status })
    .from(clientUpdateTasks)
    .where(eq(clientUpdateTasks.id, taskId))
    .for('update');
  return COUNTS.includes(task?.status as ClientUpdateTaskStatus);
}

/**
 * A new request was written because the draft of a failed press no longer
 * counts: what that press asked the client is not asked twice.
 */
export async function closeLeftOver(
  letterId: string,
  claimId: string,
  contactId: string,
  actorId: string
): Promise<void> {
  const rows: { id: string }[] = await db
    .select({ id: clientRequests.id })
    .from(clientRequests)
    .innerJoin(
      clientContactLog,
      eq(clientContactLog.id, clientRequests.contactLogId)
    )
    .where(
      and(
        ofLetter(letterId, claimId),
        sql`${clientContactLog.id} <> ${contactId}`,
        eq(clientRequests.state, 'open'),
        sql`not ${stepTaken}`
      )
    );
  for (const { id } of rows)
    await db.transaction((tx: any) =>
      closeRequest(tx, id, { actorId }, 'Replaced by a new request')
    );
}
