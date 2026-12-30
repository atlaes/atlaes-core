/** Whose employers the staff claim page shows, and under which name. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { employersShown } from '../../../../apps/admin/lib/claim-employer-rules';

const claim = {
  caseType: 'drv_refund',
  claimType: 'own_refund',
  employerName: 'Muster GmbH',
  employerNames: ['Muster GmbH', 'Beispiel AG'],
};

describe('employers on the staff claim page', () => {
  it('are the late spouse’s on a surviving-spouse claim', () => {
    expect(employersShown({ ...claim, claimType: 'surviving_spouse' })).toEqual(
      {
        of: 'late_spouse',
        label: 'Late spouse’s employers in Germany',
        value: 'Muster GmbH, Beispiel AG',
      }
    );
  });

  it('are the applicant’s on every other claim', () => {
    expect(employersShown(claim)).toMatchObject({
      of: 'applicant',
      label: 'German employers',
    });
    expect(
      employersShown({ ...claim, caseType: 'vbl_refund', employerNames: [] })
    ).toEqual({
      of: 'applicant',
      label: 'Last German employer',
      value: 'Muster GmbH',
    });
  });

  it('the page shows them once, with the person they belong to', () => {
    const page = readFileSync(
      join(
        __dirname,
        '../../../../apps/admin/app/(admin)/claims/[id]/page.tsx'
      ),
      'utf8'
    );
    expect(page).toContain("!isBav && employers.of === 'applicant'");
    expect(page).toContain('employers={employers}');
    expect(page).not.toContain('claim.employerNames');
  });
});
