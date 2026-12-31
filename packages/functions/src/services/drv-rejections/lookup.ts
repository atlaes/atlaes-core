/**
 * What the rest of the platform asks about a rejection. No imports from
 * other services but the filings; each answer is "no" until migrations 0107/0108 have run.
 */

import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import {
  drvRejectionMessages,
  drvRejections,
  type DrvRejectionRow,
} from '../../drizzle/schema/drv-rejections';
import { whenTableExists } from '../../utils/missing-table';
import { answeredRejections } from '../filings';

const recordedOn = (claimId: string) =>
  and(eq(drvRejections.claimId, claimId), eq(drvRejections.state, 'recorded'));

/** The letter waits for "record the rejection, or say that it is none". */
export async function openPossible(
  letterId: string
): Promise<DrvRejectionRow | null> {
  const [row] = await whenTableExists<DrvRejectionRow[]>(
    () =>
      db
        .select()
        .from(drvRejections)
        .where(
          and(
            eq(drvRejections.letterId, letterId),
            eq(drvRejections.state, 'possible')
          )
        )
        .limit(1),
    []
  );
  return row ?? null;
}

/** Recorded, and the application was not filed again after it. */
async function openRecorded(claimId: string): Promise<string[]> {
  const rows = await whenTableExists<{ id: string }[]>(
    () =>
      db
        .select({ id: drvRejections.id })
        .from(drvRejections)
        .where(recordedOn(claimId)),
    []
  );
  if (!rows.length) return [];
  const over = await answeredRejections([claimId]);
  return rows.flatMap((r) => (over.has(r.id) ? [] : [r.id]));
}

export async function hasRecordedRejection(claimId: string): Promise<boolean> {
  return (await openRecorded(claimId)).length > 0;
}

/** This file was recorded as a rejection. */
export async function isRejectionDocument(
  documentId: string | null
): Promise<boolean> {
  if (!documentId) return false;
  const rows = await whenTableExists<{ id: string }[]>(
    () =>
      db
        .select({ id: drvRejections.id })
        .from(drvRejections)
        .where(
          and(
            eq(drvRejections.documentId, documentId),
            eq(drvRejections.state, 'recorded')
          )
        )
        .limit(1),
    []
  );
  return rows.length > 0;
}

/** Of these, the client was told. */
async function toldOf(ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await whenTableExists<{ id: string }[]>(
    () =>
      db
        .select({ id: drvRejectionMessages.rejectionId })
        .from(drvRejectionMessages)
        .where(
          and(
            inArray(drvRejectionMessages.rejectionId, ids),
            eq(drvRejectionMessages.status, 'sent')
          )
        ),
    []
  );
  return new Set(rows.map((r) => r.id));
}

/** A recorded rejection the client has not been told about. */
export async function unexplainedRejection(claimId: string): Promise<boolean> {
  const ids = await openRecorded(claimId);
  const told = await toldOf(ids);
  return ids.some((id) => !told.has(id));
}

/**
 * Every recorded rejection of the claim is still internal: the client was
 * told of none. Until then the account goes on showing the date the client
 * was promised, whatever staff decided about an objection.
 */
export async function rejectionIsInternal(claimId: string): Promise<boolean> {
  const ids = await openRecorded(claimId);
  return ids.length > 0 && !(await toldOf(ids)).size;
}
