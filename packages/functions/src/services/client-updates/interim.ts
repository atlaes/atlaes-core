/**
 * One side of a refund is there without the other (handover v1.2 ch. 04,
 * launch task 73): the client reads which one, until the payout invitation.
 *
 * The same items as the list "Outstanding refund documents" (wave 7), so the
 * update names exactly what staff see as missing. Only a verified item
 * counts: a published decision, or a credit booked to the case.
 */

import { and, eq, inArray, isNotNull, ne, or } from 'drizzle-orm';
import { clientUpdateTasks } from '../../drizzle/schema/client-updates';
import { payoutReleases } from '../../drizzle/schema/payout';
import { db } from '../../utils/db';
import { laterFiling, sinceRecorded } from '../filings';
import { hitsOf, waits } from '../old-process/blocks';
import { RefundDocumentsService } from '../payout-flow/refund-documents';
import type { ClaimCaseRow } from './case-columns';
import { claimsTable } from '../../drizzle/schema/claims';
import { intervalLimit } from './scheduled-choice';

/**
 * 'funds': the money is there, the decision is missing. 'decision': the
 * other way round. 'unclear': something arrived, but no approved text may
 * say what (amounts differ, no matching booking, a payout outside the
 * platform). null: neither has arrived.
 */
export type Interim = 'funds' | 'decision' | 'unclear' | null;

type Case = Pick<ClaimCaseRow, 'id' | 'decisionReceivedAt' | 'fundsReceivedAt'>;

/** What the items, bookings and lists of one case add up to. Pure. */
export function interimKind(i: {
  items: { kind: string; releaseId: string | null }[];
  /** A payout is matched, or was stopped as a wrong or double payment. */
  settledOrStopped: boolean;
  /** On the list of the old process, and nobody has decided. */
  paidElsewhere: boolean;
  /** The case says a decision or money came, whatever the items say. */
  noted: boolean;
}): Interim {
  if (i.paidElsewhere) return 'unclear';
  if (!i.items.length) return i.noted ? 'unclear' : null;
  if (i.settledOrStopped) return 'unclear';
  // Money only noted on the case was never booked: not verified.
  if (i.items.every((x) => x.kind === 'decision' && x.releaseId))
    return 'funds';
  if (i.items.every((x) => x.kind === 'payment')) return 'decision';
  return 'unclear';
}

export async function interimStates(
  rows: Case[],
  now: Date = new Date()
): Promise<Map<string, Interim>> {
  const out = new Map<string, Interim>();
  if (!rows.length) return out;
  const ids = rows.map((r) => r.id);
  const { items } = await RefundDocumentsService.list(
    now,
    ids.length === 1 ? ids[0] : undefined
  );
  const releases: { id: string }[] = await db
    .selectDistinct({ id: payoutReleases.claimId })
    .from(payoutReleases)
    .where(
      and(
        inArray(payoutReleases.claimId, ids),
        ne(payoutReleases.status, 'cancelled'),
        or(
          isNotNull(payoutReleases.matchedAt),
          isNotNull(payoutReleases.assignmentStoppedAt)
        )
      )
    );
  const settled = new Set(releases.map((r) => r.id));
  const people = await db
    .select({
      id: claimsTable.id,
      firstName: claimsTable.firstName,
      lastName: claimsTable.lastName,
      vsnr: claimsTable.vsnr,
      lawFirmRef: claimsTable.lawFirmRef,
    })
    .from(claimsTable)
    .where(inArray(claimsTable.id, ids));
  const elsewhere = new Set(
    (await hitsOf(people)).filter(waits).map((h) => h.claim.id)
  );
  for (const row of rows)
    out.set(
      row.id,
      interimKind({
        items: items.filter((i) => i.claimId === row.id),
        settledOrStopped: settled.has(row.id),
        paidElsewhere: elsewhere.has(row.id),
        noted: !!(row.decisionReceivedAt || row.fundsReceivedAt),
      })
    );
  return out;
}

export const interimOf = async (row: Case, now?: Date): Promise<Interim> =>
  (await interimStates([row], now)).get(row.id) ?? null;

/**
 * Days until the next update when a message goes out now, if fewer than
 * usual (`intervalLimit`): also for free messages (client-messages.ts).
 */
export async function updateLimit(row: Case): Promise<number | null> {
  const interim = await interimOf(row);
  const sent: { key: string | null; createdAt: Date | null }[] = await db
    .select({
      key: clientUpdateTasks.templateKey,
      createdAt: clientUpdateTasks.createdAt,
    })
    .from(clientUpdateTasks)
    .where(
      and(
        eq(clientUpdateTasks.claimId, row.id),
        eq(clientUpdateTasks.status, 'sent')
      )
    );
  const current = sinceRecorded(sent, await laterFiling(row.id));
  return intervalLimit({ interim, sent: current.flatMap((t) => t.key ?? []) });
}
