import { describe, expect, it } from 'vitest';
import {
  cleanChecklist,
  fileFromConfirmDue,
  futureFileFrom,
  isoToday,
  isReplaceableRole,
  minusMonths,
  releaseBlock,
  releaseBlockMessage,
  reviewChecklistFor,
  type ReleaseGateInput,
} from './claim-review-rules';

const open: ReleaseGateInput = {
  status: 'submitted',
  route: 'law_firm',
  submissionHold: null,
  reviewStatus: 'approved',
  survivor: false,
  fileFrom: null,
  today: '2026-12-15',
};

describe('releaseBlock', () => {
  it('keeps an approved surviving-spouse claim from the firm', () => {
    const survivor = { ...open, survivor: true };
    expect(releaseBlock(survivor)).toBe('survivor_pack');
    expect(releaseBlock({ ...survivor, fileFrom: '2027-03-01' })).toBe(
      'survivor_pack'
    );
    expect(releaseBlock({ ...survivor, reviewStatus: 'pending' })).toBe(
      'review_pending'
    );
    expect(releaseBlockMessage('survivor_pack', survivor)).toMatch(
      /^Invalid release: .*by hand/
    );
  });

  it('keeps an ended claim from the firm', () => {
    for (const status of ['rejected', 'completed'])
      expect(releaseBlock({ ...open, status })).toBe('ended');
  });

  it('releases an approved, unheld law-firm claim', () => {
    expect(releaseBlock(open)).toBeNull();
  });

  it('checks in order: draft, route, hold, correction, check, date', () => {
    expect(releaseBlock({ ...open, status: 'draft', route: 'direct' })).toBe(
      'draft'
    );
    expect(
      releaseBlock({ ...open, route: 'direct', submissionHold: 'x' })
    ).toBe('not_law_firm');
    expect(
      releaseBlock({
        ...open,
        submissionHold: 'awaiting_provider_data',
        reviewStatus: 'pending',
      })
    ).toBe('hold');
    expect(releaseBlock({ ...open, reviewStatus: 'changes_requested' })).toBe(
      'review_changes_requested'
    );
    expect(releaseBlock({ ...open, reviewStatus: 'pending' })).toBe(
      'review_pending'
    );
    expect(releaseBlock({ ...open, reviewStatus: null })).toBe(
      'review_pending'
    );
    expect(releaseBlock({ ...open, fileFrom: '2026-12-16' })).toBe('file_from');
  });

  it('releases on the filing date itself', () => {
    expect(releaseBlock({ ...open, fileFrom: '2026-12-15' })).toBeNull();
    expect(releaseBlock({ ...open, fileFrom: '2026-01-01' })).toBeNull();
  });

  it('messages start with "Invalid release:" (400 in the routes)', () => {
    for (const block of [
      'draft',
      'not_law_firm',
      'hold',
      'review_pending',
      'review_changes_requested',
      'file_from',
    ] as const) {
      expect(
        releaseBlockMessage(block, {
          submissionHold: 'h',
          fileFrom: '2027-03-01',
        })
      ).toMatch(/^Invalid release: /);
    }
    expect(
      releaseBlockMessage('file_from', {
        submissionHold: null,
        fileFrom: '2027-03-01',
      })
    ).toContain('2027-03-01');
  });
});

describe('isoToday', () => {
  it('is the day in Berlin, also in the hours after midnight', () => {
    expect(isoToday(new Date('2027-01-31T22:59:00Z'))).toBe('2027-01-31');
    expect(isoToday(new Date('2027-01-31T23:00:00Z'))).toBe('2027-02-01');
    expect(isoToday(new Date('2026-07-31T22:30:00Z'))).toBe('2026-08-01');
  });
});

describe('minusMonths', () => {
  it('goes back calendar months and clamps to the month end', () => {
    expect(minusMonths('2027-03-01', 2)).toBe('2027-01-01');
    expect(minusMonths('2027-02-15', 2)).toBe('2026-12-15');
    expect(minusMonths('2027-04-30', 2)).toBe('2027-02-28');
    expect(minusMonths('2028-04-30', 2)).toBe('2028-02-29');
  });
});

describe('fileFromConfirmDue', () => {
  const base = {
    fileFrom: '2027-03-01',
    sentAt: null,
    submittedAt: new Date('2026-06-01T10:00:00Z'),
  };

  it('is due from two months before the filing date', () => {
    expect(fileFromConfirmDue({ ...base, today: '2026-12-31' })).toBe(false);
    expect(fileFromConfirmDue({ ...base, today: '2027-01-01' })).toBe(true);
    expect(fileFromConfirmDue({ ...base, today: '2027-02-28' })).toBe(true);
  });

  it('is not due on or after the date, once sent, or without a date', () => {
    expect(fileFromConfirmDue({ ...base, today: '2027-03-01' })).toBe(false);
    expect(
      fileFromConfirmDue({ ...base, sentAt: new Date(), today: '2027-01-10' })
    ).toBe(false);
    expect(
      fileFromConfirmDue({ ...base, fileFrom: null, today: '2027-01-10' })
    ).toBe(false);
  });

  it('skips clients who submitted in the last 30 days', () => {
    expect(
      fileFromConfirmDue({
        ...base,
        submittedAt: new Date('2026-12-20T10:00:00Z'),
        today: '2027-01-10',
      })
    ).toBe(false);
    expect(
      fileFromConfirmDue({
        ...base,
        submittedAt: new Date('2026-12-01T10:00:00Z'),
        today: '2027-01-10',
      })
    ).toBe(true);
  });
});

describe('futureFileFrom', () => {
  it('keeps valid dates after today only', () => {
    expect(futureFileFrom('2027-03-01', '2026-12-15')).toBe('2027-03-01');
    expect(futureFileFrom('2027-03-01T00:00:00Z', '2026-12-15')).toBe(
      '2027-03-01'
    );
    expect(futureFileFrom('2026-12-15', '2026-12-15')).toBeNull();
    expect(futureFileFrom('soon', '2026-12-15')).toBeNull();
    expect(futureFileFrom(null, '2026-12-15')).toBeNull();
  });
});

describe('checklist', () => {
  it('has the A1002 check for DRV and the provider check for bAV', () => {
    const drv = reviewChecklistFor('drv_refund').map((i) => i.key);
    const bav = reviewChecklistFor('bav_cashout').map((i) => i.key);
    expect(drv).toEqual(
      expect.arrayContaining(['passport', 'signatures', 'a1002_identity'])
    );
    expect(drv).not.toContain('provider');
    expect(bav).toEqual(expect.arrayContaining(['passport', 'provider']));
    expect(bav).not.toContain('a1002_identity');
  });

  it('checks the certificates instead of the Abmeldung for a survivor', () => {
    const keys = reviewChecklistFor('drv_refund', true).map((i) => i.key);
    expect(keys).toEqual([
      'passport',
      'signatures',
      'bank',
      'a1002_identity',
      'a1002_client_signature',
      'a1002_date',
      'a1002_certification',
      'a1002_official_signature',
      'a1002_official_stamp',
      'late_spouse',
      'marriage_certificate',
    ]);
    expect(
      cleanChecklist('drv_refund', { abmeldung: true, late_spouse: true }, true)
    ).toEqual({ late_spouse: true });
  });

  it('keeps only known, ticked keys', () => {
    expect(
      cleanChecklist('drv_refund', {
        passport: true,
        a1002: false,
        provider: true,
        bogus: true,
      })
    ).toEqual({ passport: true });
    expect(cleanChecklist('drv_refund', 'x')).toEqual({});
  });
});

describe('isReplaceableRole', () => {
  it('accepts the client document roles only', () => {
    expect(isReplaceableRole('certified_id_form')).toBe(true);
    expect(isReplaceableRole('passport')).toBe(true);
    expect(isReplaceableRole('bav_extra')).toBe(false);
    expect(isReplaceableRole(null)).toBe(false);
  });

  it('accepts the late spouse documents on survivor claims only', () => {
    for (const role of [
      'death_certificate',
      'deceased_passport',
      'marriage_certificate',
    ]) {
      expect(isReplaceableRole(role)).toBe(false);
      expect(isReplaceableRole(role, true)).toBe(true);
    }
    expect(isReplaceableRole('abmeldung', true)).toBe(false);
    expect(isReplaceableRole('passport', true)).toBe(true);
  });
});
