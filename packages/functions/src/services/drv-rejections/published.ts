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
import { todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { formatLongDate } from '../client-updates/schedule';
import { isObjectionKind, withdrawnObjections } from '../objections/state';
import {
  CLIENT_STATUSES,
  MESSAGE_TEXTS,
  OBJECTION_WITHDRAWN,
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
}

const statusOf = (kind: string): ClientRejectionStatus => {
  const { status } = MESSAGE_TEXTS[kind as MessageKind];
  return { status, label: CLIENT_STATUSES[status] };
};

const WITHDRAWN: ClientRejectionStatus = {
  status: OBJECTION_WITHDRAWN.status,
  label: CLIENT_STATUSES[OBJECTION_WITHDRAWN.status],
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
  const withdrawn = await withdrawnObjections(rows.map((r) => r.id));
  return new Map(
    rows.map((r) => [
      r.claimId,
      withdrawn.has(r.id) && isObjectionKind(r.kind)
        ? WITHDRAWN
        : statusOf(r.kind),
    ])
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
  const withdrawn = await withdrawnObjections(rows.map((r) => r.m.rejectionId));
  const shown = (m: (typeof rows)[number]['m']) => {
    const on = isObjectionKind(m.kind) && withdrawn.get(m.rejectionId);
    return on
      ? {
          ...WITHDRAWN,
          heading: OBJECTION_WITHDRAWN.heading,
          paragraphs: OBJECTION_WITHDRAWN.account(formatLongDate(on)),
        }
      : {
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
  }));
}
