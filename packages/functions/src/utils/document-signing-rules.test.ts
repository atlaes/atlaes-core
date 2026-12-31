/** Texts and form of the card "Signed documents" in the staff admin. */
import { describe, expect, it } from 'vitest';
import type { SigningVersion } from '../../../../apps/admin/lib/document-signing-api';
import {
  askBody,
  documentStatus,
  toSign,
  versionLine,
} from '../../../../apps/admin/lib/document-signing-rules';
import { ACCEPTS_CHOICES } from '../../../../apps/admin/lib/client-request-rules';

const day = (iso: string) => iso.slice(0, 10);
const version: SigningVersion = {
  id: 'v',
  version: 1,
  state: 'authorised',
  source: 'existing',
  createdAt: '2027-01-01T00:00:00Z',
  authorisedAt: '2026-05-04T10:00:00Z',
  supersededAt: null,
  supersededReason: null,
  requestedBy: null,
  hasFile: false,
};

describe('signed documents', () => {
  it('says what a document waits for', () => {
    const text = (status: any, waitingSince: string | null = null) =>
      documentStatus({ status, waitingSince }, day).text;
    expect(text('signed')).toBe('Signed');
    expect(text('waiting', '2027-01-02T00:00:00Z')).toBe(
      'With the client since 2027-01-02'
    );
    expect(text('needs_signature')).toMatch(/new signature/);
    expect(text('needs_original')).toMatch(/paper original/);
  });

  it('tells how and when each version was signed', () => {
    expect(versionLine(version, day)).toBe(
      'Version 1 · signed before versions were kept, 2026-05-04'
    );
    expect(
      versionLine(
        {
          ...version,
          version: 2,
          state: 'superseded',
          authorisedAt: null,
          supersededAt: '2027-01-03T00:00:00Z',
          supersededReason: 'Changed',
          requestedBy: { id: 'u', name: null, email: 'staff@example.com' },
        },
        day
      )
    ).toBe(
      'Version 2 · sent to the client, 2027-01-01 by staff@example.com · replaced 2027-01-03 (Changed)'
    );
  });

  it('asks only for what needs a signature the client can give here', () => {
    const documents = [
      { status: 'signed' },
      { status: 'needs_signature' },
      { status: 'needs_original' },
      { status: 'waiting' },
    ] as any;
    expect(toSign({ documents })).toEqual([documents[1]]);
  });

  it('a message is needed; the e-mail is written on the direct route only', () => {
    const form = {
      message: ' Please sign ',
      dueDate: '',
      subject: '',
      body: '',
    };
    expect(askBody({ ...form, message: ' ' }, 'law_firm')).toBeNull();
    expect(askBody(form, 'law_firm')).toEqual({
      message: 'Please sign',
      dueDate: null,
      mail: null,
    });
    expect(askBody({ ...form, subject: 'S' }, 'direct')).toBeNull();
    expect(
      askBody({ ...form, subject: 'S', body: 'B' }, 'direct')?.mail
    ).toEqual({ subject: 'S', body: 'B' });
    expect(
      askBody({ ...form, subject: 'S', body: 'B' }, 'law_firm')?.mail
    ).toBeNull();
  });

  it('a general request cannot be made for a signature', () => {
    expect(ACCEPTS_CHOICES.map((c) => c.value)).toEqual([
      'files',
      'text',
      'both',
    ]);
  });
});
