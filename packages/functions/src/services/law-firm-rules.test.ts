import { describe, expect, it } from 'vitest';
import {
  caseCopyBlock,
  caseVisibility,
  downloadGate,
  isSubmissionOverdue,
  checkAktenzeichen,
  isValidAktenzeichen,
  normalizeAktenzeichen,
  redownloadUntil,
  rereleaseUntil,
  submissionDeadline,
  submissionPackFileName,
} from './law-firm-rules';

const d = (iso: string) => new Date(iso);

describe('Aktenzeichen', () => {
  it('keeps any format as typed, punctuation and leading zeros included', () => {
    expect(normalizeAktenzeichen(' 06152-26 ')).toBe('06152-26');
    for (const v of [
      '00001-26',
      '2026/0815-KC',
      'AZ 06152.26',
      '007',
      'Ä-12 (b)',
      'x'.repeat(100),
    ])
      expect(normalizeAktenzeichen(v)).toBe(v);
  });

  it('collapses spaces and refuses what cannot be seen or printed', () => {
    expect(normalizeAktenzeichen('KC  12 /  26')).toBe('KC 12 / 26');
    expect(normalizeAktenzeichen('KC\u00a012')).toBe('KC 12');
    // A decomposed umlaut is the same letter.
    expect(normalizeAktenzeichen('A\u0308-12')).toBe('Ä-12');
    for (const v of [
      '\u200b\u200b',
      '06152\u200d-26',
      '06152\u00ad-26',
      '\u202e06152-26',
      '06152\t26',
      'Ω-12',
      '案12',
      '12\u{1f600}',
    ])
      expect(checkAktenzeichen(v), JSON.stringify(v)).toEqual({
        ok: false,
        problem: 'characters',
      });
  });

  it('refuses a blank, too long or multi-line value', () => {
    for (const v of [
      '',
      '   ',
      '\t\n',
      null,
      undefined,
      'x'.repeat(101),
      '06152-26\n06153-26',
    ])
      expect(isValidAktenzeichen(v)).toBe(false);
  });
});

describe('caseVisibility', () => {
  const now = d('2026-09-24T10:00:00Z');

  it('is hidden until released, visible after, hidden once submitted', () => {
    expect(
      caseVisibility({
        releasedAt: null,
        firmSubmittedAt: null,
        rereleasedUntil: null,
        now,
      })
    ).toBe('not_released');
    expect(
      caseVisibility({
        releasedAt: d('2026-09-21T00:00:00Z'),
        firmSubmittedAt: null,
        rereleasedUntil: null,
        now,
      })
    ).toBe('visible');
    expect(
      caseVisibility({
        releasedAt: d('2026-09-21T00:00:00Z'),
        firmSubmittedAt: d('2026-09-23T00:00:00Z'),
        rereleasedUntil: null,
        now,
      })
    ).toBe('submitted');
  });

  it('re-opens for the re-release window only', () => {
    const base = {
      releasedAt: d('2026-09-21T00:00:00Z'),
      firmSubmittedAt: d('2026-09-23T00:00:00Z'),
    };
    expect(
      caseVisibility({
        ...base,
        rereleasedUntil: d('2026-09-25T10:00:00Z'),
        now,
      })
    ).toBe('rereleased');
    expect(
      caseVisibility({
        ...base,
        rereleasedUntil: d('2026-09-24T09:59:00Z'),
        now,
      })
    ).toBe('submitted');
  });
});

describe('downloadGate', () => {
  const released = {
    releasedAt: d('2026-09-21T00:00:00Z'),
    firmSubmittedAt: null,
    rereleasedUntil: null,
  };

  it('needs release first, then a valid AZ', () => {
    expect(
      downloadGate({ ...released, releasedAt: null, lawFirmRef: '06152-26' })
    ).toEqual({
      ok: false,
      reason: 'The case is not released to the firm',
    });
    expect(downloadGate({ ...released, lawFirmRef: null }).ok).toBe(false);
    expect(downloadGate({ ...released, lawFirmRef: '  ' }).ok).toBe(false);
    expect(downloadGate({ ...released, lawFirmRef: '2026/7' }).ok).toBe(true);
    expect(downloadGate({ ...released, lawFirmRef: '06152-26' })).toEqual({
      ok: true,
    });
  });
});

describe('overdue submission', () => {
  it('warns 7 days after download when nothing was submitted and no warning was sent', () => {
    const downloadedAt = d('2026-09-22T09:00:00Z');
    expect(
      isSubmissionOverdue({
        downloadedAt,
        firmSubmittedAt: null,
        overdueWarnedAt: null,
        now: d('2026-09-29T08:59:00Z'),
      })
    ).toBe(false);
    expect(
      isSubmissionOverdue({
        downloadedAt,
        firmSubmittedAt: null,
        overdueWarnedAt: null,
        now: d('2026-09-29T09:00:00Z'),
      })
    ).toBe(true);
    expect(
      isSubmissionOverdue({
        downloadedAt,
        firmSubmittedAt: d('2026-09-25T00:00:00Z'),
        overdueWarnedAt: null,
        now: d('2026-10-05T00:00:00Z'),
      })
    ).toBe(false);
    expect(
      isSubmissionOverdue({
        downloadedAt,
        firmSubmittedAt: null,
        overdueWarnedAt: d('2026-09-29T09:01:00Z'),
        now: d('2026-10-05T00:00:00Z'),
      })
    ).toBe(false);
    expect(
      isSubmissionOverdue({
        downloadedAt: null,
        firmSubmittedAt: null,
        overdueWarnedAt: null,
      })
    ).toBe(false);
  });

  it('computes the deadline and the re-release window', () => {
    expect(submissionDeadline(d('2026-09-22T09:00:00Z')).toISOString()).toBe(
      '2026-09-29T09:00:00.000Z'
    );
    expect(rereleaseUntil(d('2026-09-24T10:00:00Z')).toISOString()).toBe(
      '2026-09-25T10:00:00.000Z'
    );
  });
});

describe('copy helpers', () => {
  it('builds the file name and the copy block', () => {
    expect(submissionPackFileName('06152-26', 'Sharma', 'Priya')).toBe(
      'Einreichung_06152-26_Sharma_Priya.pdf'
    );
    expect(submissionPackFileName('2026/0815 KC', 'Sharma', null)).toBe(
      'Einreichung_2026_0815_KC_Sharma.pdf'
    );
    expect(
      submissionPackFileName('06152-26', 'Müller-Lüdenscheidt', null)
    ).toBe('Einreichung_06152-26_Muller-Ludenscheidt.pdf');
    expect(
      caseCopyBlock([
        { label: 'Name', value: 'Priya Sharma' },
        { label: 'VSNR', value: '  65 120390 S 512 ' },
        { label: 'Phone', value: '' },
        { label: 'Tax ID', value: null },
      ])
    ).toBe('Priya Sharma\n65 120390 S 512');
    // Empty values keep their line so later fields stay in place.
    expect(
      caseCopyBlock([
        { label: 'First name', value: 'Priya' },
        { label: 'House number', value: '' },
        { label: 'City', value: 'Pune' },
      ])
    ).toBe('Priya\n\nPune');
  });
});

describe('re-download window after the submission date is saved', () => {
  const base = {
    releasedAt: d('2026-10-01T00:00:00Z'),
    // Entered date in the past; the window counts from saving.
    firmSubmittedAt: d('2026-09-10T12:00:00Z'),
    submissionSavedAt: d('2026-10-20T08:00:00Z'),
    rereleasedUntil: null,
  };

  it('stays visible and downloadable for 24 hours from saving', () => {
    const now = d('2026-10-21T07:59:00Z');
    expect(caseVisibility({ ...base, now })).toBe('redownload');
    expect(downloadGate({ ...base, now, lawFirmRef: '06152-26' })).toEqual({
      ok: true,
    });
    expect(redownloadUntil(base.submissionSavedAt)?.toISOString()).toBe(
      '2026-10-21T08:00:00.000Z'
    );
  });

  it('closes after 24 hours; a re-release opens it again', () => {
    const now = d('2026-10-21T08:00:01Z');
    expect(caseVisibility({ ...base, now })).toBe('submitted');
    expect(downloadGate({ ...base, now, lawFirmRef: '06152-26' }).ok).toBe(
      false
    );
    expect(
      caseVisibility({
        ...base,
        rereleasedUntil: d('2026-10-22T09:00:00Z'),
        now,
      })
    ).toBe('rereleased');
  });

  it('has no window for cases saved before the column existed', () => {
    expect(
      caseVisibility({
        ...base,
        submissionSavedAt: null,
        now: d('2026-10-20T09:00:00Z'),
      })
    ).toBe('submitted');
  });
});
