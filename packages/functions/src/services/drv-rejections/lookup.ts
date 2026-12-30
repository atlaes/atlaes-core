/**
 * What the rest of the platform asks about a rejection. No imports from
 * other services; each answer is "no" until migrations 0107/0108 have run.
 */

import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import {
  drvRejectionMessages,
  drvRejections,
  type DrvRejectionRow,
} from '../../drizzle/schema/drv-rejections';
import { whenTableExists } from '../../utils/missing-table';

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

export async function hasRecordedRejection(claimId: string): Promise<boolean> {
  const rows = await whenTableExists<{ id: string }[]>(
    () =>
      db
        .select({ id: drvRejections.id })
        .from(drvRejections)
        .where(recordedOn(claimId))
        .limit(1),
    []
  );
  return rows.length > 0;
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

/** A recorded rejection the client has not been told about. */
export async function unexplainedRejection(claimId: string): Promise<boolean> {
  const rows = await whenTableExists<{ id: string }[]>(
    () =>
      db
        .select({ id: drvRejections.id })
        .from(drvRejections)
        .where(
          and(
            recordedOn(claimId),
            sql`not exists (select 1 from ${drvRejectionMessages} where ${drvRejectionMessages.rejectionId} = ${drvRejections.id} and ${drvRejectionMessages.status} = 'sent')`
          )
        )
        .limit(1),
    []
  );
  return rows.length > 0;
}

/**
 * Every recorded rejection of the claim is still internal: the client was
 * told of none, and no manager has settled an objection deadline. Until
 * then the account goes on showing the date the client was promised.
 */
export async function rejectionIsInternal(claimId: string): Promise<boolean> {
  if (!(await hasRecordedRejection(claimId))) return false;
  const known = await whenTableExists<{ id: string }[]>(
    () =>
      db
        .select({ id: drvRejections.id })
        .from(drvRejections)
        .where(
          and(
            recordedOn(claimId),
            sql`(${inArray(drvRejections.disposition, ['no_objection', 'objection_submitted'])} or exists (select 1 from ${drvRejectionMessages} where ${drvRejectionMessages.rejectionId} = ${drvRejections.id} and ${drvRejectionMessages.status} = 'sent'))`
          )
        )
        .limit(1),
    []
  );
  return known.length === 0;
}
