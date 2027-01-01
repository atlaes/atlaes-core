/**
 * An inactive account goes only after its client was told and the day named
 * to them has come (handover v1.2 ch. 03). Read inside the transaction that
 * deletes, with the account and its sign-ins locked.
 */

import { eq } from 'drizzle-orm';
import {
  accountSignIns,
  type RetentionBatchItemRow,
} from '../../drizzle/schema/privacy';
import {
  retentionNotices,
  type NoticeProof,
  type RetentionNoticeRow,
} from '../../drizzle/schema/retention-deletion';
import { todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import type { Tx } from './erase';

/** A DELETION_REASONS code; null: the account may go. */
export async function noticeProblem(
  tx: Tx,
  item: Pick<RetentionBatchItemRow, 'id' | 'subjectId'>,
  asOf: IsoDate
): Promise<string | null> {
  const [notice]: RetentionNoticeRow[] = await tx
    .select()
    .from(retentionNotices)
    .where(eq(retentionNotices.itemId, item.id))
    .for('share');
  if (!notice) return 'notice_missing';
  if (notice.state === 'problem') return 'notice_failed';
  if (notice.state === 'kept') return 'notice_kept';
  if (!['sent', 'informed'].includes(notice.state) || !notice.deleteOn)
    return 'notice_missing';
  const [seen] = await tx
    .select()
    .from(accountSignIns)
    .where(eq(accountSignIns.userId, item.subjectId));
  // A sign-in keeps the account, also when the period would say otherwise.
  for (const at of [seen?.lastSignInAt, seen?.lastSessionAt])
    if (at && at >= notice.createdAt) return 'signed_in';
  return asOf < notice.deleteOn ? 'notice_waiting' : null;
}

/** Kept in the log when the account and its notice go. No name, no note. */
export async function noticeProof(
  tx: Tx,
  itemId: string
): Promise<NoticeProof | null> {
  const [n]: RetentionNoticeRow[] = await tx
    .select()
    .from(retentionNotices)
    .where(eq(retentionNotices.itemId, itemId));
  if (n?.state !== 'sent' && n?.state !== 'informed') return null;
  const at = n.state === 'sent' ? n.sentAt : n.handledAt;
  return {
    how: n.state,
    toldOn: at && todayBerlin(at),
    deleteOn: n.deleteOn,
  };
}
