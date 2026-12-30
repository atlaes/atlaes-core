/**
 * The rows of the employer question (components/claims/EmployersField.tsx).
 * One text per employer, the last employer first. An empty row is no
 * answer: it is left out when saving and never holds up the claim.
 */

/** As many as the API accepts (MAX_CLAIM_EMPLOYERS). */
export const MAX_EMPLOYERS = 20;

/**
 * Whose employers are asked for: the client's own, or on a surviving-spouse
 * claim those of the late spouse, who paid the contributions.
 */
export const EMPLOYERS_COPY = {
  own: {
    label: 'Employers in Germany',
    help: 'Start with your last employer. Choose a suggestion or type the name yourself. If you worked through a staffing agency, enter the company named on your payslip. You can also leave this empty.',
  },
  lateSpouse: {
    label: 'Your late spouse’s employers in Germany',
    help: 'Start with your late spouse’s last employer. Choose a suggestion or type the name yourself. If they worked through a staffing agency, enter the company named on their payslip. You can also leave this empty.',
  },
} as const;

/** Rows for a stored claim; always one to type in. */
export function employerRows(claim?: {
  employerNames?: string[];
  employerName?: string | null;
}): string[] {
  if (claim?.employerNames?.length) return claim.employerNames;
  return [claim?.employerName ?? ''];
}

export function setRow(rows: string[], at: number, name: string): string[] {
  return rows.map((row, i) => (i === at ? name : row));
}

export function removeRow(rows: string[], at: number): string[] {
  const left = rows.filter((_, i) => i !== at);
  return left.length ? left : [''];
}

/** Another row only once the ones above are filled. */
export function canAddRow(rows: string[]): boolean {
  return rows.length < MAX_EMPLOYERS && rows.every((r) => r.trim() !== '');
}

/** What is saved. */
export function filledRows(rows: string[]): string[] {
  return rows.map((r) => r.trim()).filter(Boolean);
}
