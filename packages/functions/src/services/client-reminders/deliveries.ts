/**
 * Whether the client has the current prefilled A1002 (handover v1.2 ch. 03).
 * A row is written when their account asks for the file and confirmed when
 * the browser has received it. Staff copies never come through here.
 */
import { createHash } from 'crypto';
import { and, desc, eq, gte, isNull } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import {
  formEvidence,
  type FormEvidence,
} from '../../utils/client-reminder-rules';
import { whenTableExists } from '../../utils/missing-table';
import { clientFormDeliveries } from '../../drizzle/schema/document-reminders';
import type { ClaimRow } from './types';

const A1002 = 'a1002';
/** The confirmation follows the download at once. */
const CONFIRM_WITHIN_MS = 30 * 60_000;

export const fingerprintOf = (data: object): string =>
  createHash('sha256').update(JSON.stringify(data)).digest('hex');

/** Never in the way of the download itself. */
export async function recordA1002Issued(
  claimId: string,
  userId: string,
  data: object
): Promise<void> {
  try {
    await db.insert(clientFormDeliveries).values({
      claimId,
      userId,
      form: A1002,
      fingerprint: fingerprintOf(data),
    });
  } catch (error) {
    logger.error('A1002 download not recorded', {
      claimId,
      ...toErrorMeta(error),
    });
  }
}

/** The browser has the file: the newest one asked for just before. */
export async function confirmA1002Received(
  claimId: string,
  userId: string,
  now = new Date()
): Promise<void> {
  await whenTableExists(async () => {
    const [last] = await db
      .select({ id: clientFormDeliveries.id })
      .from(clientFormDeliveries)
      .where(
        and(
          eq(clientFormDeliveries.claimId, claimId),
          eq(clientFormDeliveries.userId, userId),
          eq(clientFormDeliveries.form, A1002),
          isNull(clientFormDeliveries.confirmedAt),
          gte(
            clientFormDeliveries.issuedAt,
            new Date(now.getTime() - CONFIRM_WITHIN_MS)
          )
        )
      )
      .orderBy(desc(clientFormDeliveries.issuedAt))
      .limit(1);
    if (last)
      await db
        .update(clientFormDeliveries)
        .set({ confirmedAt: now })
        .where(eq(clientFormDeliveries.id, last.id));
  }, undefined);
}

export async function a1002Evidence(
  claim: Pick<ClaimRow, 'id' | 'identityFormDownloadedAt'>,
  currentData: object | null
): Promise<FormEvidence> {
  const rows = await db
    .select({
      fingerprint: clientFormDeliveries.fingerprint,
      confirmedAt: clientFormDeliveries.confirmedAt,
    })
    .from(clientFormDeliveries)
    .where(
      and(
        eq(clientFormDeliveries.claimId, claim.id),
        eq(clientFormDeliveries.form, A1002)
      )
    );
  return formEvidence(
    rows,
    currentData && fingerprintOf(currentData),
    claim.identityFormDownloadedAt
  );
}
