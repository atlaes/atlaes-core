/**
 * What the Posteingang says about the current attempt (launch handover
 * ch. 11): how many files arrived and which one has to be sent again.
 * Nothing about reading, matching or earlier uploads.
 */

import { portalError } from './errors';
import { fmtDate } from './format';

export type UploadState =
  | { kind: 'waiting' }
  | { kind: 'uploading' }
  | { kind: 'received' }
  /** Was here before this attempt. */
  | { kind: 'repeat'; receivedAt: string }
  /** `retry`: the same file can be sent again. */
  | { kind: 'failed'; error: string; retry: boolean };

/** A file that will not be sent at all. */
export function refusedFile(file: {
  name: string;
  type: string;
  size: number;
}): UploadState | null {
  const refused = (error: string): UploadState => ({
    kind: 'failed',
    error: `${file.name} – ${error}`,
    retry: false,
  });
  if (!['application/pdf', 'image/jpeg', 'image/png'].includes(file.type))
    return refused('Bitte wählen Sie eine PDF-, JPG- oder PNG-Datei aus.');
  if (file.size > 10 * 1024 * 1024)
    return refused('Die Datei ist zu groß. Maximal 10 MB pro Datei.');
  if (file.size === 0) return refused('Die Datei ist leer.');
  return null;
}

/**
 * After "Erneut hochladen" a file that turns out to be here already did
 * arrive with the first try: that is a receipt, not a repeat.
 */
export function receivedState(
  receipt: { duplicate: boolean; receivedAt: string },
  retried: boolean
): UploadState {
  return receipt.duplicate && !retried
    ? { kind: 'repeat', receivedAt: receipt.receivedAt }
    : { kind: 'received' };
}

export function failedState(fileName: string, error: unknown): UploadState {
  const status = (error as { response?: { status?: number } } | null)?.response
    ?.status;
  const transfer = `${fileName} konnte nicht hochgeladen werden. Bitte versuchen Sie es erneut.`;
  // The server refuses this very file: sending it again changes nothing.
  if (status === 400) {
    const said = portalError(error, '');
    return said
      ? { kind: 'failed', error: `${fileName} – ${said}`, retry: false }
      : { kind: 'failed', error: transfer, retry: true };
  }
  return { kind: 'failed', error: portalError(error, transfer), retry: true };
}

/** Line under a file name; null = nothing to say about this file. */
export function fileLine(state: UploadState): string | null {
  if (state.kind === 'failed') return state.error;
  if (state.kind === 'repeat')
    return `Diese Datei wurde bereits am ${fmtDate(state.receivedAt)} hochgeladen.`;
  return null;
}

/** The sentence for the whole attempt; null = nothing arrived or failed. */
export function batchLine(
  states: UploadState[]
): { tone: 'busy' | 'ok' | 'partial'; text: string } | null {
  if (states.some((s) => s.kind === 'waiting' || s.kind === 'uploading'))
    return { tone: 'busy', text: 'Dateien werden hochgeladen …' };
  const received = states.filter((s) => s.kind === 'received').length;
  const failed = states.filter((s) => s.kind === 'failed').length;
  if (failed)
    return received
      ? {
          tone: 'partial',
          text: `${received} von ${received + failed} Dateien erhalten. ${
            failed === 1
              ? 'Bitte laden Sie nur die fehlende Datei erneut hoch.'
              : 'Bitte laden Sie nur die fehlenden Dateien erneut hoch.'
          }`,
        }
      : null;
  if (!received) return null;
  return {
    tone: 'ok',
    text: `${received} ${received === 1 ? 'Datei' : 'Dateien'} erhalten. ATLAES übernimmt die weitere Bearbeitung.`,
  };
}
