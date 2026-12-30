import type {
  CorrectionInput,
  EvidenceFile,
  IdentityChange,
  IdentityCorrection,
  IdentityField,
  IdentityPerson,
} from './identity-corrections-api';

/** Form of "Correct client details" on the claim page. Pure, tested. */

export const PERSON_LABELS: Record<IdentityPerson, string> = {
  applicant: 'Applicant (the client)',
  deceased: 'Late spouse (insured person)',
};

export const isDateField = (field: string): boolean =>
  field === 'dateOfBirth' || field.endsWith('Date');

/** Only what was changed, with the values the page showed; null: nothing. */
export function correctionInput(
  person: IdentityPerson,
  fields: IdentityField[],
  proposed: Record<string, string>
): CorrectionInput | null {
  const input: CorrectionInput = { person, values: {}, shown: {} };
  for (const { field, value } of fields) {
    if (!(field in proposed)) continue;
    const next = proposed[field].trim() || null;
    if (next === (value || null)) continue;
    input.values[field] = next;
    input.shown[field] = value;
  }
  return Object.keys(input.values).length ? input : null;
}

/** "Date of birth: 1990-03-12 → 1990-03-21" */
export const changeLine = (c: IdentityChange): string =>
  `${c.label}: ${c.before ?? 'empty'} → ${c.after ?? 'empty'}`;

/** Files that can prove a new paper: newer, and certified for the A1002. */
export function newPapers(
  files: EvidenceFile[],
  correction: Pick<IdentityCorrection, 'at'>,
  key: string
): EvidenceFile[] {
  // Signed online only.
  if (key === 'direct_forms') return [];
  return files.filter(
    (f) =>
      !!f.addedAt &&
      Date.parse(f.addedAt) > Date.parse(correction.at) &&
      (key !== 'a1002' || f.role === 'certified_id_form')
  );
}
