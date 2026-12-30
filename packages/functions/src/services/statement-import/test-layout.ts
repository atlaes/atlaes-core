/** Test helper: what staff do once per layout before files are booked. */
import { db } from '../../utils/db';
import { statementImports } from '../../drizzle/schema/payout-queue';
import {
  layoutKey,
  suggestColumnMap,
  type StatementColumnMap,
} from './columns';

/** As if a file with this heading row was confirmed long ago. */
export async function confirmLayout(
  lawFirmId: string,
  header: string,
  extra: Partial<StatementColumnMap> = { amountSigned: true }
): Promise<void> {
  const headers = header.split(';');
  await db.insert(statementImports).values({
    lawFirmId,
    fileName: 'confirmed.csv',
    fileKind: 'csv',
    columnMap: {
      payer: null,
      ...suggestColumnMap(headers),
      ...extra,
      layout: layoutKey(headers),
    },
    createdAt: new Date('2020-01-01'),
    processedAt: new Date('2020-01-01'),
  });
}
