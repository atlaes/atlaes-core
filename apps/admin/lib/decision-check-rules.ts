/** Rules of the decision check; tested from packages/functions. */

export interface Finding {
  text: string;
  blocking: boolean;
  identity: boolean;
}

export const CONFLICT_REASON_MIN = 5;

/** What still keeps "Verify and publish" closed; null: nothing. */
export function findingsMissing(
  findings: Finding[],
  reason: string,
  isManager: boolean
): string | null {
  const blocking = findings.filter((f) => f.blocking);
  if (!blocking.length) return null;
  if (blocking.some((f) => f.identity) && !isManager)
    return 'The letter may be about another person. Only a manager can publish it.';
  return reason.trim().length < CONFLICT_REASON_MIN
    ? 'Something does not fit the case. Write down why the file is right, or reject it.'
    : null;
}
