/**
 * What the Posteingang says after an upload (apps/admin has no test run of
 * its own). The German texts are those of the launch handover, ch. 11.
 */
import { describe, expect, it } from 'vitest';
import {
  batchLine,
  failedState,
  fileLine,
  receivedState,
  refusedFile,
  type UploadState,
} from '../../../../apps/admin/lib/portal/letter-receipt';

const received: UploadState = { kind: 'received' };
const failed: UploadState = failedState('Brief.pdf', new Error('Network'));
const at = '2026-12-29T10:00:00.000Z';

describe('Posteingang receipt', () => {
  it('counts what arrived', () => {
    expect(batchLine([])).toBeNull();
    expect(batchLine([received, { kind: 'uploading' }])?.text).toBe(
      'Dateien werden hochgeladen …'
    );
    expect(batchLine([received])?.text).toBe(
      '1 Datei erhalten. ATLAES übernimmt die weitere Bearbeitung.'
    );
    expect(batchLine(Array(12).fill(received))?.text).toBe(
      '12 Dateien erhalten. ATLAES übernimmt die weitere Bearbeitung.'
    );
  });

  it('asks only for the missing files again', () => {
    const eleven = Array(11).fill(received);
    expect(batchLine([...eleven, failed])?.text).toBe(
      '11 von 12 Dateien erhalten. Bitte laden Sie nur die fehlende Datei erneut hoch.'
    );
    expect(batchLine([...eleven, failed, failed])?.text).toBe(
      '11 von 13 Dateien erhalten. Bitte laden Sie nur die fehlenden Dateien erneut hoch.'
    );
    expect(batchLine([failed])).toBeNull();
  });

  it('names a failed file and offers it again', () => {
    expect(failed).toEqual({
      kind: 'failed',
      error:
        'Brief.pdf konnte nicht hochgeladen werden. Bitte versuchen Sie es erneut.',
      retry: true,
    });
    expect(fileLine(received)).toBeNull();
  });

  it('a file the server refuses is not offered again', () => {
    const refused = failedState('Brief.pdf', {
      response: {
        status: 400,
        data: { error: 'Invalid file: size exceeds 10MB limit' },
      },
    });
    expect(refused).toEqual({
      kind: 'failed',
      error: 'Brief.pdf – Die Datei ist zu groß. Maximal 10 MB pro Datei.',
      retry: false,
    });
  });

  it('refuses wrong files before sending them', () => {
    const file = { name: 'Brief.docx', type: 'application/msword', size: 10 };
    expect(fileLine(refusedFile(file)!)).toBe(
      'Brief.docx – Bitte wählen Sie eine PDF-, JPG- oder PNG-Datei aus.'
    );
    const pdf = { name: 'Brief.pdf', type: 'application/pdf' };
    expect(refusedFile({ ...pdf, size: 10 * 1024 * 1024 })).toBeNull();
    expect(fileLine(refusedFile({ ...pdf, size: 10 * 1024 * 1024 + 1 })!)).toBe(
      'Brief.pdf – Die Datei ist zu groß. Maximal 10 MB pro Datei.'
    );
  });

  it('a repeat says since when; after a retry it is simply here', () => {
    const repeat = receivedState({ duplicate: true, receivedAt: at }, false);
    expect(fileLine(repeat)).toBe(
      'Diese Datei wurde bereits am 29.12.2026 hochgeladen.'
    );
    expect(batchLine([repeat])).toBeNull();
    expect(batchLine([received, repeat])?.text).toContain('1 Datei erhalten.');
    expect(receivedState({ duplicate: true, receivedAt: at }, true)).toEqual(
      received
    );
  });
});
