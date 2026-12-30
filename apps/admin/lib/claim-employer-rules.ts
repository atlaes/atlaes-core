/**
 * Whose German employers a claim names. On a surviving-spouse claim the
 * client enters those of the late spouse, the insured person: they belong
 * with the late spouse's details, never with the applicant's.
 */
export function employersShown(claim: {
  caseType: string;
  claimType: string | null;
  employerName: string | null;
  employerNames?: string[];
}): { of: 'applicant' | 'late_spouse'; label: string; value: string | null } {
  const value = claim.employerNames?.join(', ') || claim.employerName;
  if (claim.caseType !== 'drv_refund')
    return { of: 'applicant', label: 'Last German employer', value };
  return claim.claimType === 'surviving_spouse'
    ? {
        of: 'late_spouse',
        label: 'Late spouse’s employers in Germany',
        value,
      }
    : { of: 'applicant', label: 'German employers', value };
}
