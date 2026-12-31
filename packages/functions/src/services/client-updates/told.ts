/**
 * Whether the client already read that the refund arrived or was approved,
 * in whatever message: each piece of good news is announced once (handover
 * v1.2 ch. 07, "do not repeat the opening announcement").
 *
 * An unchanged template says so by itself. For a text staff changed or wrote
 * themselves the sender says it when sending, and the answer is kept with
 * the message. The words only fill that box in; they never decide.
 */

import { and, eq, gte, sql } from 'drizzle-orm';
import { claimWorkflowStates } from '../../drizzle/schema/claims';
import { clientUpdateTasks } from '../../drizzle/schema/client-updates';
import type { ClaimFilingRow } from '../../drizzle/schema/claim-filings';
import { db } from '../../utils/db';
import { laterFiling, sinceRecorded } from '../filings';
import type { ClaimCaseRow } from './case-columns';
import { interimOf } from './interim';
import { todayIso, toIsoDate } from './schedule';

export type News = 'funds' | 'decision';

/** In a sent draft's variables and a message's metadata: `storedAnswer`. */
export const TELLS_NEWS = '__tellsNews';

/** The tick box at sending: does this e-mail tell the client that news? */
export interface NewsAnswer {
  news: News;
  told: boolean;
}
export interface NewsQuestion {
  news: News;
  /** What the words of the text suggest; a person decides. */
  suggested: boolean;
}

export const storedAnswer = (a: NewsAnswer): string => (a.told ? a.news : 'no');

const TELLS: Record<News, string> = {
  funds: 'that the refund has arrived',
  decision: 'that the refund was approved',
};

/**
 * What the sender still has to say about a text of their own; null: nothing.
 * `open` is the news that is on file and that the client has not read.
 */
export function newsQuestion(
  open: News | null,
  answer: NewsAnswer | null | undefined,
  text: string,
  templateKey: string | null = null
): { problem: string; question: NewsQuestion } | null {
  // An answer about the other news is none: something changed since.
  if (!open || answer?.news === open) return null;
  return {
    problem: `Please confirm first whether this e-mail tells the client ${TELLS[open]}, then send it`,
    question: {
      news: open,
      suggested:
        SAID_BY[templateKey ?? ''] === open || newsIn(text).includes(open),
    },
  };
}

const CLAUSE = /(?<=[.!?;])\s+|\n+|;|,(?!\d)|:|\bbut\b|\band\b/i;
/** Not (yet) so, or only a condition. */
const OPEN =
  /n't\b|\b(?:not|no|once|until|if|when|as soon as|whether|waiting|wait|before|will|should|expect\w*|missing|outstanding|yet)\b|'ll\b/i;
const MONEY = /\b(?:refund|money|funds|payment)\b/i;
/** "Your refund application" is no money. */
const REQUEST = /\brefund (?=(?:application|claim|request|form)s?\b)/gi;
const PAPER = /\b(?:decision|letter|notice|bescheid)\b/i;
const CAME =
  /\b(?:arrived|transferred|received|credited|landed|come in|reached|paid)\b/i;
const APPROVED = /\b(?:approved|granted|successful)\b/i;

/** The good news a text seems to tell: a hint, no more. Pure. */
export function newsIn(text: string): News[] {
  const out = new Set<News>();
  for (const clause of text
    .replace(/[’‘]/g, "'")
    .replace(REQUEST, '')
    .split(CLAUSE)) {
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
    variables: Record<string, string | null> | null;
    sentAt: Date | null;
  }[],
  /** Filed again: messages before it were about another application. */
  later: Pick<ClaimFilingRow, 'recordedAt'> | null,
  /** The transaction of the caller, when there is one. */
  exec: Pick<typeof db, 'select'> = db
): Promise<News[]> {
  const free: { answer: string | null; at: Date | null }[] = await exec
    .select({
      answer: sql<
        string | null
      >`${claimWorkflowStates.metadata}->>${TELLS_NEWS}::text`,
      at: claimWorkflowStates.createdAt,
    })
    .from(claimWorkflowStates)
    .where(
      and(
        eq(claimWorkflowStates.claimId, row.id),
        sql`${claimWorkflowStates.metadata}->>'type' = 'client_message'`,
        later ? gte(claimWorkflowStates.createdAt, later.recordedAt) : undefined
      )
    );
  // An answer from before the event was about something else.
  const event = {
    funds: row.fundsReceivedAt,
    decision: row.decisionReceivedAt,
  };
  const out = new Set<News>();
  for (const t of sent) {
    const by = SAID_BY[t.templateKey ?? ''];
    if (by && !t.variables?.[TELLS_NEWS]) out.add(by);
  }
  for (const m of [
    ...sent.map((t) => ({ answer: t.variables?.[TELLS_NEWS], at: t.sentAt })),
    ...free,
  ])
    for (const news of ['funds', 'decision'] as const)
      if (
        m.answer === news &&
        event[news] &&
        m.at &&
        // Events carry a day; the day is what they are compared by.
        todayIso(m.at) >= toIsoDate(event[news]!)
      )
        out.add(news);
  return [...out];
}

/** The news on file that the client has not read; null: none. */
export async function untoldNews(
  row: Pick<ClaimCaseRow, 'id' | 'decisionReceivedAt' | 'fundsReceivedAt'>
): Promise<News | null> {
  if (!row.decisionReceivedAt && !row.fundsReceivedAt) return null;
  const news = await interimOf(row);
  if (news !== 'funds' && news !== 'decision') return null;
  const later = await laterFiling(row.id);
  const sent = await db
    .select({
      createdAt: clientUpdateTasks.createdAt,
      templateKey: clientUpdateTasks.templateKey,
      variables: clientUpdateTasks.variables,
      sentAt: clientUpdateTasks.sentAt,
    })
    .from(clientUpdateTasks)
    .where(
      and(
        eq(clientUpdateTasks.claimId, row.id),
        eq(clientUpdateTasks.status, 'sent')
      )
    );
  return (await newsTold(row, sinceRecorded(sent, later), later)).includes(news)
    ? null
    : news;
}
