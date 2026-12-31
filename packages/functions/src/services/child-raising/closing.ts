/**
 * A questionnaire that staff close ends with everything that hangs on it:
 * the requests for the signature of the other parent. Sends nothing.
 */

import { and, eq, inArray } from 'drizzle-orm';
import {
  childRaisingForms,
  childRaisingQuestionnaires,
} from '../../drizzle/schema/child-raising';
import {
  clientRequests,
  type ClientRequestRow,
} from '../../drizzle/schema/client-requests';
import { closeRequest } from '../client-requests/store';
import type { Executor } from '../staff-tasks/store';

export async function closeParentRequests(
  tx: Executor,
  /** The request of the questionnaire itself. */
  requestId: string,
  actorId: string,
  reason: string
): Promise<ClientRequestRow[]> {
  const open: { id: string }[] = await tx
    .select({ id: clientRequests.id })
    .from(childRaisingForms)
    .innerJoin(
      childRaisingQuestionnaires,
      eq(childRaisingQuestionnaires.id, childRaisingForms.questionnaireId)
    )
    .innerJoin(
      clientRequests,
      eq(clientRequests.id, childRaisingForms.parentRequestId)
    )
    .where(
      and(
        eq(childRaisingQuestionnaires.requestId, requestId),
        inArray(clientRequests.state, ['open', 'received'])
      )
    );
  const closed: ClientRequestRow[] = [];
  for (const { id } of open)
    closed.push(await closeRequest(tx, id, { actorId }, reason));
  return closed;
}
