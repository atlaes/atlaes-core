/** Rules of the Employers screens; apps/admin has no test runner. */
import { describe, expect, it } from 'vitest';
import {
  IMPORT_LABELS,
  KIND_LABELS,
  NO_FILTERS,
  SCHEME_LABELS,
  canImport,
  evidenceReady,
  evidenceSummary,
  formChanged,
  fromForm,
  historyText,
  listParams,
  toForm,
} from '../../../../apps/admin/lib/employer-rules';
import { EMPLOYER_KINDS, EMPLOYER_SCHEMES } from './employers';

const employer = {
  id: '1',
  name: 'SAP SE',
  city: 'Walldorf',
  aliases: ['SAP', 'SAP AG'],
  kind: 'private_company' as const,
  isActive: true,
  staffEdited: false,
  updatedAt: '2027-01-01T00:00:00.000Z',
};

describe('employer screens', () => {
  it('names every type and scheme the API knows', () => {
    expect(Object.keys(KIND_LABELS)).toEqual([...EMPLOYER_KINDS]);
    expect(Object.keys(SCHEME_LABELS)).toEqual([...EMPLOYER_SCHEMES]);
    expect(IMPORT_LABELS.kept).toMatch(/staff/);
  });

  it('sends only the chosen filters', () => {
    expect(listParams(NO_FILTERS, 1)).toEqual({ shown: 'active', page: 1 });
    expect(listParams({ ...NO_FILTERS, q: ' sap ', kind: 'none' }, 2)).toEqual({
      q: 'sap',
      kind: 'none',
      shown: 'active',
      page: 2,
    });
  });

  it('reads the form back as it was shown', () => {
    const { name, city, aliases, kind, isActive } = employer;
    expect(fromForm(toForm(employer))).toEqual({
      name,
      city,
      aliases,
      kind,
      isActive,
    });
    expect(formChanged(toForm(employer), employer)).toBe(false);
    expect(
      formChanged({ ...toForm(employer), aliases: 'SAP\n\n' }, employer)
    ).toBe(true);
    expect(fromForm(toForm())).toMatchObject({ city: null, kind: null });
  });

  it('evidence needs a source and a date up to today', () => {
    const f = {
      scheme: 'vbl' as const,
      schemeName: '',
      status: 'observed' as const,
      source: 'Payslip',
      verifiedOn: '2027-01-05',
      note: '',
    };
    expect(evidenceReady(f, '2027-01-05')).toBe(true);
    expect(evidenceReady(f, '2027-01-04')).toBe(false);
    expect(evidenceReady({ ...f, source: ' ' }, '2027-01-05')).toBe(false);
    expect(evidenceReady({ ...f, verifiedOn: '' }, '2027-01-05')).toBe(false);
  });

  it('names a scheme once, with its best evidence', () => {
    expect(
      evidenceSummary([
        { scheme: 'vbl', status: 'confirmed' },
        { scheme: 'vbl', status: 'observed' },
        { scheme: 'zvk', status: 'observed' },
      ])
    ).toBe('VBL (confirmed), ZVK (observed)');
    expect(evidenceSummary([])).toBe('');
  });

  it('says what changed', () => {
    const h = (action: string, details: unknown) =>
      historyText({ id: '1', action, details, at: null, by: null });
    const { name, city, aliases, kind, isActive } = employer;
    const before = { name, city, aliases, kind, isActive };
    expect(
      h('employer_changed', {
        before,
        after: { ...before, city: null, kind: 'church', isActive: false },
      })
    ).toBe(
      'City: Walldorf → none; Type: Private company → Church; Hidden from suggestions'
    );
    expect(
      h('employer_evidence_withdrawn', { scheme: 'vbl', reason: 'Wrong firm' })
    ).toBe('Evidence withdrawn: VBL. Wrong firm');
  });

  it('imports only after a dry run with something to write', () => {
    const counts = { new: 0, updated: 1, unchanged: 0, kept: 0, skipped: 0 };
    expect(canImport(null)).toBe(false);
    expect(canImport({ dryRun: true, counts, rows: [] })).toBe(true);
    expect(canImport({ dryRun: false, counts, rows: [] })).toBe(false);
    expect(
      canImport({ dryRun: true, counts: { ...counts, updated: 0 }, rows: [] })
    ).toBe(false);
  });
});
