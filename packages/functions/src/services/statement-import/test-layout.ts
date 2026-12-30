/**
 * Test helpers: what staff do once per layout before files are booked, and
 * leaving out what a manager confirms per file (gate.db.test.ts tests it).
 */
import { vi } from 'vitest';
import { db } from '../../utils/db';
import { statementLayouts } from '../../drizzle/schema/payout-queue';
import {
  layoutKey,
  suggestColumnMap,
  type StatementColumnMap,
} from './columns';
import * as gate from './gate';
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

/** For tests about other things: files without outgoing rows are booked. */
export function trustFiles(): void {
  vi.spyOn(gate, 'needsManager').mockReturnValue([]);
  vi.spyOn(gate, 'misfits').mockReturnValue([]);
}
