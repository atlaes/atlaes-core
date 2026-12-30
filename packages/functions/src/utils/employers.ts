/**
 * Employer directory: the fixed choices and the rules for names. Pure.
 */

/** Types of employer (handover v1.2 ch. 10). None recorded = null. */
export const EMPLOYER_KINDS = [
  'private_company',
  'university_research',
  'government',
  'municipal',
  'church',
  'healthcare',
  'performing_arts',
] as const;
export type EmployerKind = (typeof EMPLOYER_KINDS)[number];

/** Pension schemes evidence can be recorded for. */
export const EMPLOYER_SCHEMES = [
  'vbl',
  'zvk',
  'vddb',
  'vddko',
  'company_pension',
  'other',
] as const;
export type EmployerScheme = (typeof EMPLOYER_SCHEMES)[number];

/** Seen once (a payslip) or confirmed (by the employer or provider). */
export const EVIDENCE_STATUSES = ['observed', 'confirmed'] as const;
export type EvidenceStatus = (typeof EVIDENCE_STATUSES)[number];

/** Employers a client can enter on one claim. */
export const MAX_CLAIM_EMPLOYERS = 20;

/** Trimmed, empty ones and repeats (in any case) left out, order kept. */
export function cleanNames(names: readonly string[]): string[] {
  const seen = new Set<string>();
  return names
    .map((n) => n.trim().replace(/\s+/g, ' '))
    .filter((n) => {
      const key = n.toLowerCase();
      if (!n || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/**
 * What a save of the employer question changes on a claim. The first name
 * is the last employer and also goes to `employerName`, which the letters
 * and older app versions read. A save with only `employerName` replaces
 * that first name on a GPR claim and leaves the others.
 */
export function employerPatch(
  existing: { caseType: string; employerNames: string[] },
  data: { employerName?: string; employerNames?: string[] }
): { employerName?: string | null; employerNames?: string[] } {
  let names: string[];
  if (data.employerNames !== undefined) names = data.employerNames;
  else if (
    data.employerName !== undefined &&
    existing.caseType === 'drv_refund'
  )
    names = [data.employerName, ...existing.employerNames.slice(1)];
  else return {};
  const employerNames = cleanNames(names);
  return { employerNames, employerName: employerNames[0] ?? null };
}

/** The employers of a claim, also when only the single field is filled. */
export function employersOf(row: {
  employerName?: string | null;
  employerNames?: string[] | null;
}): string[] {
  if (row.employerNames?.length) return row.employerNames;
  return row.employerName?.trim() ? [row.employerName] : [];
}
