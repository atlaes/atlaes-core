/** The form and the texts of "Files in the client's account" (admin). */
import { describe, expect, it } from 'vitest';
import {
  EMPTY_PUBLISH_FORM,
  accountFileHistoryTitle,
  accountFileLines,
  fileNameHint,
  fileProblem,
  publishProblem,
  withNewFile,
} from '../../../../apps/admin/lib/account-file-rules';
import type { AccountFile } from '../../../../apps/admin/lib/account-files-api';
import { accountFileType } from '../services/account-files/rules';

const ready = {
  ...EMPTY_PUBLISH_FORM,
  sha256: 'a'.repeat(64),
  title: 'Copy of your letter',
  destinationConfirmed: true,
  previewConfirmed: true,
  ordinary: true,
};
const file: AccountFile = {
  documentId: 'd1',
  title: 'Copy',
  fileName: 'copy.pdf',
  fileType: 'application/pdf',
  fileSize: 10,
  publishedAt: '2026-12-31T08:00:00.000Z',
  publishedBy: 'staff@example.com',
  publishedTo: 'client@example.com',
  opened: 0,
  lastOpenedAt: null,
  withdrawn: null,
};
const date = (iso: string) => iso.slice(0, 10);

describe('upload form', () => {
  it('is ready only with preview, destination and kind confirmed', () => {
    expect(publishProblem(ready)).toBeNull();
    for (const patch of [
      { sha256: null },
      { title: ' ' },
      { destinationConfirmed: false },
      { previewConfirmed: false },
      { ordinary: false },
      { replaces: 'd1', replaceReason: ' ' },
    ])
      expect(publishProblem({ ...ready, ...patch })).toBeTruthy();
  });

  it('asks again for everything after another file is chosen', () => {
    const next = withNewFile(ready, 'b'.repeat(64));
    expect(next.title).toBe(ready.title);
    expect(publishProblem(next)).toMatch(/preview/);
  });

  it('says that the client sees the file name too', () => {
    expect(fileNameHint(undefined)).toMatch(/also sees the name of the file/);
    expect(fileNameHint('scan-1.pdf')).toContain('“scan-1.pdf”');
  });

  it('takes PDF, JPG and PNG up to 10 MB', () => {
    expect(fileProblem({ type: 'image/png', size: 1 })).toBeNull();
    expect(fileProblem({ type: 'text/html', size: 1 })).toBeTruthy();
    expect(fileProblem({ type: 'image/png', size: 0 })).toBeTruthy();
    expect(fileProblem({ type: 'image/png', size: 11e6 })).toBeTruthy();
  });
});

it('goes by the content of a file, not its name', () => {
  expect(accountFileType(Buffer.from('%PDF-1.7'))?.ext).toBe('pdf');
  expect(accountFileType(Buffer.from([0xff, 0xd8, 0xff, 0]))?.ext).toBe('jpg');
  expect(accountFileType(Buffer.from('<html>'))).toBeNull();
  expect(accountFileType(Buffer.from(''))).toBeNull();
});

describe('entries', () => {
  it('say who uploaded it and whether the client opened it', () => {
    expect(accountFileLines(file, [file], date)).toEqual([
      'Uploaded 2026-12-31 by staff@example.com for client@example.com',
      'Not opened by the client',
    ]);
    expect(
      accountFileLines(
        { ...file, opened: 2, lastOpenedAt: '2027-01-02T08:00:00Z' },
        [],
        date
      )[1]
    ).toBe('Opened by the client 2 times, last 2027-01-02');
  });

  it('say who took it out, when and why', () => {
    const at = '2027-01-03T08:00:00.000Z';
    const gone = { at, by: null, reason: 'Wrong person', replacedBy: null };
    expect(
      accountFileLines({ ...file, withdrawn: gone }, [], date).slice(2)
    ).toEqual(['Removed 2027-01-03', 'Reason: Wrong person']);
    expect(
      accountFileLines(
        { ...file, withdrawn: { ...gone, replacedBy: 'd2' } },
        [{ ...file, documentId: 'd2', title: 'New copy' }],
        date
      )[2]
    ).toBe('Replaced 2027-01-03 with “New copy”');
  });

  it('name the entry in the history', () => {
    expect(
      accountFileHistoryTitle({ action: 'account_file_published', title: 'X' })
    ).toBe('File uploaded to the client’s account: X');
    expect(accountFileHistoryTitle({ action: 'review_approved' })).toBeNull();
  });
});
