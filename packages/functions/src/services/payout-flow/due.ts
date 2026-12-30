/**
 * What the client gets in euros: the one figure for the instruction the
 * client signs, the manager's authority after a return and the transfer.
 * A returned payment can come back smaller; the difference is only made up
 * when ATLAES caused the return (returned-payments.ts, which writes
 * `returnShortfallEur` as soon as the return is checked). The figures of
 * the fee split stay as they were.
 */
type Due = { clientAmountEur: string; returnShortfallEur?: string | null };

const cents = (v: unknown) => Math.round(Number(v ?? 0) * 100);

export const clientDueCents = (r: Due): number =>
  cents(r.clientAmountEur) - cents(r.returnShortfallEur);

export const clientDueEur = (r: Due): number => clientDueCents(r) / 100;

/**
 * What the instruction in force says, in cents. Instructions from before
 * returned payments existed carry the amount of the fee split.
 */
export function signedCents(
  r: Due & { status: string; auditRecord?: unknown }
): number | null {
  if (r.status !== 'signed') return null;
  const signed = (r.auditRecord as { payoutEur?: number } | null)?.payoutEur;
  return cents(signed ?? r.clientAmountEur);
}
