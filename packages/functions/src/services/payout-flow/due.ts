/**
 * What the client gets in euros. A returned payment can come back smaller;
 * the difference is only made up when ATLAES caused the return
 * (returned-payments.ts). The signed figures stay as they were.
 */
export function clientDueEur(r: {
  clientAmountEur: string;
  returnShortfallEur?: string | null;
}): number {
  return (
    (Math.round(Number(r.clientAmountEur) * 100) -
      Math.round(Number(r.returnShortfallEur ?? 0) * 100)) /
    100
  );
}
