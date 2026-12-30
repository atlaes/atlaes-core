/**
 * German wording of a stopped or changed payout in the law firm's queue
 * (launch handover ch. 11). Tested in packages/functions
 * (utils/payout-detail-rules.test.ts).
 */

export const TRANSFER_BLOCKED = 'Überweisung gesperrt. Bitte nicht überweisen.';

/** With the reason ATLAES wrote for the firm, if there is one. */
export function transferBlockedText(reason: string | null | undefined): string {
  const r = reason?.trim();
  return r ? `${TRANSFER_BLOCKED} ${r}` : TRANSFER_BLOCKED;
}

export const INSTRUCTION_CHANGED =
  'Die Zahlungsanweisung wurde geändert. Bitte prüfen Sie die aktuellen Angaben.';
