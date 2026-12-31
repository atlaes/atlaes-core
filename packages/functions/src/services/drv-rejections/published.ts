/**
 * What the client may see of a rejection: the last message that was sent,
 * and nothing before. From other services only the dates; "nothing" until
 * migration 0108 has run.
 */

import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { drvRejectionMessages as messages } from '../../drizzle/schema/drv-rejections';
import { documents } from '../../drizzle/schema/shared';
import { whenTableExists } from '../../utils/missing-table';
import { answeredRejections } from '../filings';
import { todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { formatLongDate } from '../client-updates/schedule';
import {
  endedObjections,
  isObjectionKind,
  refiledObjections,
  type EndedOutcome,
} from '../objections/state';
import {
  CLIENT_STATUSES,
  MESSAGE_TEXTS,
  OBJECTION_ENDED,
  type ClientStatus,
  type MessageKind,
} from './texts';

export interface ClientRejectionStatus {
  status: ClientStatus;
  label: string;
}

export interface PublishedRejection extends ClientRejectionStatus {
  heading: string;
  paragraphs: string[];
  promisedDate: string | null;
  sentAt: Date;
  document: typeof documents.$inferSelect | null;
  /** The application was filed again after it: history now. */
  filedAgain: boolean;
}

const statusOf = (kind: string): ClientRejectionStatus => {
  const { status } = MESSAGE_TEXTS[kind as MessageKind];
  return { status, label: CLIENT_STATUSES[status] };
};

const endedStatus = (outcome: EndedOutcome): ClientRejectionStatus => {
  const { status } = OBJECTION_ENDED[outcome];
  return { status, label: CLIENT_STATUSES[status] };
};

/** Per claim; the text in the list and the claim page follow the account. */
export async function publishedStatuses(
  claimIds: string[]
): Promise<Map<string, ClientRejectionStatus>> {
  if (!claimIds.length) return new Map();
  const rows = await whenTableExists<
    { id: string; claimId: string; kind: string }[]
  >(
    () =>
      db
        .select({
          id: messages.rejectionId,
          claimId: messages.claimId,
          kind: messages.kind,
        })
        .from(messages)
        .where(
          and(inArray(messages.claimId, claimIds), eq(messages.status, 'sent'))
        )
        .orderBy(messages.sentAt),
    []
  );
  const over = await answeredRejections([
    ...new Set(rows.map((r) => r.claimId)),
  ]);
  const ended = await endedObjections(rows.map((r) => r.id));
  return new Map(
    rows
      .filter((r) => !over.has(r.id))
      .map((r) => {
        const end = isObjectionKind(r.kind) && ended.get(r.id);
        return [r.claimId, end ? endedStatus(end.outcome) : statusOf(r.kind)];
      })
  );
}

/**
 * Sent updates that told of a rejection that was none, by their id in the
 * list of client updates, with the day the entry was taken back.
 */
export async function sentInError(
  claimId: string
): Promise<Map<string, IsoDate>> {
  const rows = await whenTableExists<{ id: string | null; at: Date }[]>(
    () =>
      db
        .select({ id: messages.clientUpdateTaskId, at: messages.updatedAt })
        .from(messages)
        .where(
          and(eq(messages.claimId, claimId), eq(messages.status, 'withdrawn'))
        ),
    []
  );
  const out = new Map<string, IsoDate>();
  for (const r of rows) if (r.id) out.set(r.id, todayBerlin(r.at));
  return out;
}

/** Every decision released with a message, the newest first. */
export async function publishedRejections(
  claimId: string
): Promise<PublishedRejection[]> {
  const rows: {
    m: typeof messages.$inferSelect;
    document: typeof documents.$inferSelect | null;
  }[] = await whenTableExists<any[]>(
    () =>
      db
        .select({ m: messages, document: documents })
        .from(messages)
        .leftJoin(documents, eq(documents.id, messages.documentId))
        .where(and(eq(messages.claimId, claimId), eq(messages.status, 'sent')))
        .orderBy(desc(messages.sentAt)),
    []
  );
  const over = rows.length ? await answeredRejections([claimId]) : null;
  const ids = rows.map((r) => r.m.rejectionId);
  const ended = await endedObjections(ids);
  const refiled = await refiledObjections(ids);
  const shown = (m: (typeof rows)[number]['m']) => {
    const end = isObjectionKind(m.kind) && ended.get(m.rejectionId);
    if (end)
      return {
        ...endedStatus(end.outcome),
        heading: OBJECTION_ENDED[end.outcome].heading,
        paragraphs: OBJECTION_ENDED[end.outcome].account(
          formatLongDate(end.on)
        ),
      };
    // Sent about an earlier filing: the account names the day of this one.
    const again = isObjectionKind(m.kind) && refiled.get(m.rejectionId);
    if (again && m.sentAt! <= again.since) {
      const { heading, account } = MESSAGE_TEXTS.objection_submitted;
      return {
        ...statusOf('objection_submitted'),
        heading,
        paragraphs: account.map((p) =>
          p.replace('{objectionFiledOn}', formatLongDate(again.filedOn))
        ),
      };
    }
    return {
      ...statusOf(m.kind),
      heading: m.accountHeading,
      paragraphs: m.accountBody.split(/\n{2,}/).filter((p) => p.trim()),
    };
  };
  return rows.map(({ m, document }) => ({
    ...shown(m),
    promisedDate: m.promisedDate,
    sentAt: m.sentAt!,
    document,
    filedAgain: !!over?.has(m.rejectionId),
  }));
}
