/**
 * What the firm reads when it uploads a bank statement: a receipt, never
 * what is in it (handover v1.2 ch. 07 and 11). Apart from React and tested
 * in packages/functions/src/utils/funds-received-rules.test.ts.
 */
import { portalError } from './errors';
import { count, fmtDate, fmtDateAtTime } from './format';

export interface StatementReceipt {
  fileName: string;
  receivedAt: string | null;
  /** The same file came before; `receivedAt` is the first time. */
  repeat: boolean;
  /** Null when not every row could be counted for certain. */
  transactionCount: number | null;
}

export interface LastStatement {
  fileName: string;
  createdAt: string | null;
  uploadedBy: string | null;
}

export const ONE_FILE = 'Bitte laden Sie jeweils nur einen Kontoauszug hoch.';
export const WRONG_FORMAT = 'Bitte wählen Sie eine XLSX- oder CSV-Datei aus.';

/** What is wrong with the chosen files before anything is sent. */
export function refusedFiles(names: string[]): string | null {
  if (names.length > 1) return ONE_FILE;
  return /\.(xlsx|csv)$/i.test(names[0] ?? '') ? null : WRONG_FORMAT;
}

export function receiptText(r: StatementReceipt): {
  title: string;
  text: string | null;
} {
  if (r.repeat)
    return {
      title: `Diese Datei wurde bereits am ${fmtDate(r.receivedAt)} hochgeladen.`,
      text: null,
    };
  return {
    title: 'Kontoauszug erfolgreich hochgeladen.',
    text: [
      r.transactionCount == null
        ? null
        : `${count(r.transactionCount, 'Buchung', 'Buchungen')} erhalten.`,
      'ATLAES übernimmt die Zuordnung und Bearbeitung. Für Sie ist nichts weiter zu tun.',
    ]
      .filter(Boolean)
      .join(' '),
  };
}

export const lastUploadText = (last: LastStatement): string =>
  [
    `Letzter Upload am ${fmtDateAtTime(last.createdAt)}`,
    last.fileName,
    last.uploadedBy,
  ]
    .filter(Boolean)
    .join(' · ');

/** `retry`: sending the same file again can help. */
export function uploadError(
  error: unknown,
  fileName: string
): { text: string; retry: boolean } {
  const code = (error as { response?: { data?: { code?: string } } } | null)
    ?.response?.data?.code;
  if (code === 'one_file') return { text: ONE_FILE, retry: false };
  if (code === 'wrong_format') return { text: WRONG_FORMAT, retry: false };
  const failed = `${fileName} konnte nicht hochgeladen werden. Bitte versuchen Sie es erneut.`;
  const text = portalError(error, failed);
  return { text, retry: text === failed };
}
