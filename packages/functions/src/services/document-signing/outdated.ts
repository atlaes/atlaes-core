/**
 * A version waiting for the client's signature is out of date as soon as
 * the document changes again, is not needed any more, or its request was
 * settled. It is then withdrawn with its request, so the link the client
 * has stops working. Called with every change (identity-signature-task.ts).
 */

import { eq, inArray } from 'drizzle-orm';
import { claimsTable } from '../../drizzle/schema/claims';
import { clientRequests } from '../../drizzle/schema/client-requests';
import { closeRequest } from '../client-requests/store';
import { printed } from './rules';
import { contentOf, supersede, versionsOf } from './store';

/** Returns since when the client has been asked, per document still open. */
export async function withdrawOutdated(
  tx: any,
  claimId: string,
  /** The documents that need a new signature now. */
  missing: string[],
  actorId: string | null,
  /** Then its place in the ATLAES check stays as it is. */
  posted: boolean
): Promise<Map<string, Date>> {
  const waiting = (await versionsOf(claimId, tx)).filter(
    (v) => v.state === 'waiting'
  );
  if (!waiting.length) return new Map();
  const [row] = await tx
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  const claim = await contentOf<typeof row>(row, tx);
  const ids = waiting.flatMap((v) => (v.requestId ? [v.requestId] : []));
  const requests: { id: string; state: string }[] = ids.length
    ? await tx
        .select({ id: clientRequests.id, state: clientRequests.state })
        .from(clientRequests)
        .where(inArray(clientRequests.id, ids))
    : [];
  const isOpen = (id: string | null) =>
    requests.some((r) => r.id === id && r.state === 'open');
  const old = waiting.filter(
    (v) =>
      !missing.includes(v.paper) ||
      !isOpen(v.requestId) ||
      printed(v.paper, v.details) !== printed(v.paper, claim)
  );
  // The client signs all documents of a request at once.
  const withdrawn = waiting.filter((v) =>
    old.some((o) => o.id === v.id || o.requestId === v.requestId)
  );
  const reason = 'The document changed again or is not needed any more';
  await supersede(
    tx,
    withdrawn.map((v) => v.id),
    reason
  );
  for (const id of new Set(withdrawn.map((v) => v.requestId)))
    if (id && isOpen(id))
      await closeRequest(tx, id, { actorId }, reason, { keepReview: posted });
  return new Map(
    waiting
      .filter((v) => !withdrawn.includes(v))
      .map((v) => [v.paper, v.createdAt])
  );
}
