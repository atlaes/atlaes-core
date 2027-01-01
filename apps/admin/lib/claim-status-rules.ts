/**
 * The status buttons of a claim. The server decides (routes/admin.ts); this
 * keeps the screens from offering what it would refuse.
 */

/**
 * One-click buttons of the preview in the claims list. A GPR claim is
 * completed on its own page, where the step is confirmed.
 */
export function quickStatuses(c: {
  caseType: string;
  status: string;
}): string[] {
  if (c.status === 'submitted') return ['processing'];
  if (c.status === 'processing' && c.caseType !== 'drv_refund')
    return ['completed', 'rejected'];
  return [];
}

/** Why this person cannot set the status on the claim page, or null. */
export const statusBlock = (
  caseType: string,
  next: string,
  mayDecide: boolean
): string | null =>
  caseType === 'drv_refund' && next === 'completed' && !mayDecide
    ? 'Only a manager can complete a GPR claim.'
    : null;
