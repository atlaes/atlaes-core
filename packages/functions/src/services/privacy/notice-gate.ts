/**
 * An inactive account goes only after its client was told (handover v1.2
 * ch. 03). The notice does not exist yet: no account passes.
 */

import type { RetentionBatchItemRow } from '../../drizzle/schema/privacy';
import type { IsoDate } from '../payout-flow/deadlines';
import type { Tx } from './erase';

export async function noticeProblem(
  _tx: Tx,
  _item: Pick<RetentionBatchItemRow, 'id' | 'subjectId'>,
  _asOf: IsoDate
): Promise<string | null> {
  return 'notice_missing';
}
