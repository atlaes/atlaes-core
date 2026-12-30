/** Test helper: what staff do once per layout before files are booked. */
import { db } from '../../utils/db';
import { statementLayouts } from '../../drizzle/schema/payout-queue';
import {
  layoutKey,
  suggestColumnMap,
  type StatementColumnMap,
} from './columns';
import { layoutHash } from './layouts';

/** As if a file with this heading row was confirmed long ago. */
export async function confirmLayout(
  lawFirmId: string,
  header: string,
  extra: Partial<StatementColumnMap> = { amountSigned: true }
): Promise<void> {
  const headers = header.split(';');
  await db
    .insert(statementLayouts)
    .values({
      lawFirmId,
      layout: layoutKey(headers),
      layoutHash: layoutHash(headers),
      columnMap: {
        payer: null,
        ...suggestColumnMap(headers),
        ...extra,
        layout: layoutKey(headers),
      },
      confirmedAt: new Date('2020-01-01'),
    })
    .onConflictDoNothing();
}
