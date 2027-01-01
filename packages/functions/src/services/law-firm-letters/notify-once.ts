/**
 * "Notify client" writes the contact, the request and the draft on
 * connections of their own, before the letter is closed. When closing fails
 * and staff press again, this finds what the first try wrote, so that there
 * is never a second draft or a second request to the client.
 */

import { and, desc, eq, ne, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import {
  clientContactLog,
  clientUpdateTasks,
} from '../../drizzle/schema/client-updates';

/** In the details of the contact: the letter it was written for. */
export const LETTER_OF_CONTACT = 'requestLetterId';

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

/**
 * Only with its draft: without one the first try broke off before, and only
 * while nobody discarded that draft.
 */
export async function earlierContact(
  letterId: string,
  claimId: string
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
        eq(clientContactLog.claimId, claimId),
        sql`${clientContactLog.details}->>'requestLetterId' = ${letterId}`,
        ne(clientUpdateTasks.status, 'cancelled')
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
