/** Form of "Correct client details" (apps/admin has no test runner). */
import { expect, it } from 'vitest';
import {
  changeLine,
  correctionInput,
  isDateField,
  newPapers,
} from '../../../../apps/admin/lib/identity-correction-form';

const fields = [
  { field: 'firstName', label: 'First name', value: 'Asha' },
  { field: 'birthName', label: 'Name at birth', value: null },
  { field: 'dateOfBirth', label: 'Date of birth', value: '1990-03-12' },
];

it('correctionInput sends what changed with the value that was shown', () => {
  expect(correctionInput('applicant', fields, {})).toBeNull();
  expect(
    correctionInput('applicant', fields, { firstName: ' Asha ', birthName: '' })
  ).toBeNull();
  expect(
    correctionInput('applicant', fields, {
      firstName: 'Asha',
      birthName: 'Example',
      dateOfBirth: '',
    })
  ).toEqual({
    person: 'applicant',
    values: { birthName: 'Example', dateOfBirth: null },
    shown: { birthName: null, dateOfBirth: '1990-03-12' },
  });
});

it('changeLine names empty values', () => {
  expect(
    changeLine({ field: 'x', label: 'Name', before: null, after: 'A' })
  ).toBe('Name: empty → A');
});

it('isDateField', () => {
  expect(['dateOfBirth', 'passportExpiryDate'].every(isDateField)).toBe(true);
  expect(isDateField('firstName')).toBe(false);
});

it('newPapers offers newer files, for the A1002 only certified ones', () => {
  const file = (documentId: string, addedAt: string, role: string) => ({
    documentId,
    fileName: documentId,
    addedAt,
    role,
  });
  const files = [
    file('old', '2026-12-01T00:00:00Z', 'certified_id_form'),
    file('new', '2026-12-31T00:00:00Z', 'other'),
    file('form', '2026-12-31T00:00:00Z', 'certified_id_form'),
  ];
  const at = { at: '2026-12-30T00:00:00Z' };
  const ids = (key: string) =>
    newPapers(files, at, key).map((f) => f.documentId);
  expect(ids('poa')).toEqual(['new', 'form']);
  expect(ids('a1002')).toEqual(['form']);
});
