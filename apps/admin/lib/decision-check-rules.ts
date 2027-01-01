/** Rules of the decision check; tested from packages/functions. */

export interface Finding {
  code?: string;
  text: string;
  blocking: boolean;
  identity: boolean;
}

export const CONFLICT_REASON_MIN = 5;

/** No written reason replaces it: the decision date has to be entered. */
export const NO_DATE = 'no_date';

/** What is left once the missing decision date is typed in. */
export const openFindings = <T extends Finding>(
  findings: T[],
  decisionDate: string
): T[] =>
  decisionDate ? findings.filter((f) => f.code !== NO_DATE) : findings;

/** What still keeps "Verify and publish" closed; null: nothing. */
export function findingsMissing(
  findings: Finding[],
  reason: string,
  isManager: boolean
): string | null {
  const blocking = findings.filter((f) => f.blocking);
  if (!blocking.length) return null;
  if (blocking.some((f) => f.code === NO_DATE))
    return 'Enter the decision date as printed on the letter.';
  if (blocking.some((f) => f.identity) && !isManager)
    return 'The letter may be about another person. Only a manager can publish it.';
  return reason.trim().length < CONFLICT_REASON_MIN
    ? 'Something does not fit the case. Write down why the file is right, or reject it.'
    : null;
}
