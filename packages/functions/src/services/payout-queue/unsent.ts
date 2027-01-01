/**
 * What of a signed payout is still to be sent. An open contract withdrawal
 * stops every transfer of it (transfer-lock.ts), also our own share after
 * the client was paid: staff have to hear of it as long as one is open.
 */

import type { PayoutLineRow } from '../../drizzle/schema/payout-queue';
import { clientTransfer } from './lines';

interface Facts {
  route: string | null;
  onwardTransferDate: string | null;
}

/** All of the client's money is out; with a conversion, SummitFX paid it. */
export const clientIsPaid = (
  r: Facts,
  lines: readonly PayoutLineRow[]
): boolean =>
  r.route === 'B'
    ? !!r.onwardTransferDate
    : !!clientTransfer(lines)?.completedOn;

/** `lines`: all transfers of this release, the client's and ours. */
export const isUnsent = (r: Facts, lines: readonly PayoutLineRow[]): boolean =>
  !clientIsPaid(r, lines) || lines.some((l) => l.status === 'open');
