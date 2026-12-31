/**
 * Whether the client already read that the refund arrived or was approved,
 * in whatever message: each piece of good news is announced once (handover
 * v1.2 ch. 04, "do not repeat the opening announcement").
 *
 * The template sent says so for the interim texts. For a text staff wrote
 * themselves the words decide: that can be wrong, so it only changes which
 * draft is proposed, and staff may still choose the announcement.
 */

import { and, eq, sql } from 'drizzle-orm';
import { claimWorkflowStates } from '../../drizzle/schema/claims';
import { db } from '../../utils/db';
import type { ClaimCaseRow } from './case-columns';
import { todayIso, toIsoDate } from './schedule';

export type News = 'funds' | 'decision';

const CLAUSE = /(?<=[.!?;])\s+|\n+|;|,|:|\bbut\b|\band\b/i;
/** Not (yet) so, or only a condition. */
const OPEN =
  /n't\b|\b(?:not|no|once|until|if|when|as soon as|whether|waiting|wait|before|will|should|expect\w*|missing|outstanding|yet)\b|'ll\b/i;
const MONEY = /\b(?:refund|money|funds)\b/i;
const PAPER = /\b(?:decision|letter|notice|bescheid)\b/i;
const CAME =
  /\b(?:arrived|transferred|received|credited|landed|come in|reached)\b/i;
const APPROVED = /\b(?:approved|granted)\b/i;

/** The good news a text tells. Pure. */
export function newsIn(text: string): News[] {
  const out = new Set<News>();
  for (const clause of text.replace(/[’‘]/g, "'").split(CLAUSE)) {
    if (!clause || OPEN.test(clause)) continue;
    if (MONEY.test(clause) && !PAPER.test(clause) && CAME.test(clause))
      out.add('funds');
    if (
      (APPROVED.test(clause) &&
        /\b(?:refund|application|claim)\b/i.test(clause)) ||
      (/\b(?:decision|bescheid)\b/i.test(clause) && CAME.test(clause))
    )
      out.add('decision');
  }
  return [...out];
}

const SAID_BY: Record<string, News> = {
  F1_FUNDS: 'funds',
  F1_FUNDS_NEXT: 'funds',
  F2_DECISION: 'decision',
  F2_DECISION_NEXT: 'decision',
};

/** What the client read about this decision and this money. */
export async function newsTold(
  row: Pick<ClaimCaseRow, 'id' | 'decisionReceivedAt' | 'fundsReceivedAt'>,
  /** The updates that went out for the application that runs now. */
  sent: {
    templateKey: string | null;
    sentBody: string | null;
    sentAt: Date | null;
  }[]
): Promise<News[]> {
  const free: { text: string | null; at: Date | null }[] = await db
    .select({
      text: sql<string | null>`${claimWorkflowStates.metadata}->>'body'`,
      at: claimWorkflowStates.createdAt,
    })
    .from(claimWorkflowStates)
    .where(
      and(
        eq(claimWorkflowStates.claimId, row.id),
        sql`${claimWorkflowStates.metadata}->>'type' = 'client_message'`
      )
    );
  // A message from before the event was about something else.
  const event = {
    funds: row.fundsReceivedAt,
    decision: row.decisionReceivedAt,
  };
  const out = new Set<News>();
  for (const m of [
    ...sent.map((t) => ({
      text: t.sentBody,
      at: t.sentAt,
      by: SAID_BY[t.templateKey ?? ''],
    })),
    ...free.map((f) => ({ ...f, by: undefined })),
  ]) {
    if (m.by) out.add(m.by);
    for (const news of newsIn(m.text ?? ''))
      if (
        event[news] &&
        m.at &&
        // Events carry a day; the day is what they are compared by.
        todayIso(m.at) >= toIsoDate(event[news]!)
      )
        out.add(news);
  }
  return [...out];
}
