import { describe, expect, it } from 'vitest';
import { formatPeriod } from '../format';
import { rowsFromDraft, submitProblem, type UploadRow } from './report-uploads';

const row = (status: UploadRow['status']): UploadRow => ({
  key: status,
  name: 'a.pdf',
  size: 1,
  status,
  progress: 0,
});

describe('submitProblem', () => {
  const description = 'October 2021 is missing';

  it('always needs a description', () => {
    expect(
      submitProblem({ description: ' ', rows: [], noEvidence: true })
    ).toMatch(/describe/);
  });

  it('needs an uploaded file or the no-evidence statement', () => {
    expect(submitProblem({ description, rows: [], noEvidence: false })).toMatch(
      /upload your payslips/
    );
    expect(
      submitProblem({ description, rows: [], noEvidence: true })
    ).toBeNull();
    expect(
      submitProblem({ description, rows: [row('uploaded')], noEvidence: false })
    ).toBeNull();
  });

  it('never submits past a running or failed upload', () => {
    const rows = [row('uploaded'), row('failed')];
    expect(submitProblem({ description, rows, noEvidence: false })).toMatch(
      /not uploaded/
    );
    expect(submitProblem({ description, rows, noEvidence: true })).toBeNull();
    expect(
      submitProblem({
        description,
        rows: [row('uploading')],
        noEvidence: true,
      })
    ).toMatch(/wait/);
  });
});

describe('rowsFromDraft', () => {
  it('restores uploaded files', () => {
    expect(rowsFromDraft(null)).toEqual([]);
    expect(
      rowsFromDraft({
        description: '',
        noEvidence: false,
        files: [{ id: 'f1', name: 'a.pdf', size: 10 }],
      })
    ).toMatchObject([{ id: 'f1', status: 'uploaded' }]);
  });
});

describe('formatPeriod', () => {
  it('shows the year once when both dates share it', () => {
    expect(formatPeriod('2019-03-01', '2019-12-31')).toBe(
      '1 Mar – 31 Dec 2019'
    );
    expect(formatPeriod('2019-11-01', '2020-02-29')).toBe(
      '1 Nov 2019 – 29 Feb 2020'
    );
  });
});
