/**
 * "Files in the client's account" on the claim page: what the form still
 * needs and how entries read. The server checks all of it again
 * (packages/functions/src/services/account-files).
 */
import type { AccountFile } from './account-files-api';

export const ACCOUNT_FILE_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
];
export const ACCOUNT_FILE_MAX_BYTES = 10 * 1024 * 1024;

export interface PublishForm {
  /** Null until the preview is ready. */
  sha256: string | null;
  title: string;
  /** "This goes to the right client and claim." */
  destinationConfirmed: boolean;
  /** "I looked at the preview." */
  previewConfirmed: boolean;
  /** "Not a decision, payment file or pack." */
  ordinary: boolean;
  replaces: string;
  replaceReason: string;
}

export const EMPTY_PUBLISH_FORM: PublishForm = {
  sha256: null,
  title: '',
  destinationConfirmed: false,
  previewConfirmed: false,
  ordinary: false,
  replaces: '',
  replaceReason: '',
};

/** Another file: everything confirmed for the last one is open again. */
export const withNewFile = (
  form: PublishForm,
  sha256: string | null
): PublishForm => ({
  ...form,
  sha256,
  destinationConfirmed: false,
  previewConfirmed: false,
  ordinary: false,
});

export function fileProblem(file: { type: string; size: number }) {
  if (!ACCOUNT_FILE_TYPES.includes(file.type))
    return 'Use a PDF, JPG or PNG file.';
  if (!file.size) return 'The file is empty.';
  if (file.size > ACCOUNT_FILE_MAX_BYTES)
    return 'The file is larger than 10 MB.';
  return null;
}

/** Below the title: the file name is shown to the client as well. */
export const fileNameHint = (fileName: string | undefined): string =>
  `The client also sees the name of the file itself${fileName ? `: “${fileName}”` : ''}. If it contains another person’s name or an internal note, rename the file first and choose it again.`;

/** The first thing still missing, or null when it can be uploaded. */
export function publishProblem(form: PublishForm): string | null {
  if (!form.sha256) return 'Choose a file.';
  if (!form.title.trim()) return 'Give the name the client sees.';
  if (form.replaces && !form.replaceReason.trim())
    return 'Say why the earlier file is replaced.';
  if (!form.previewConfirmed) return 'Look at the preview and confirm it.';
  if (!form.destinationConfirmed) return 'Confirm the client and the claim.';
  if (!form.ordinary)
    return 'Confirm that this is no decision, payment file or pack.';
  return null;
}

type Format = (iso: string) => string;

/** The lines below an entry. */
export function accountFileLines(
  file: AccountFile,
  all: readonly AccountFile[],
  date: Format
): string[] {
  const by = (who: string | null) => (who ? ` by ${who}` : '');
  const lines = [
    `Uploaded ${date(file.publishedAt)}${by(file.publishedBy)} for ${file.publishedTo}`,
    file.opened
      ? `Opened by the client ${file.opened === 1 ? 'once' : `${file.opened} times`}, last ${date(file.lastOpenedAt!)}`
      : 'Not opened by the client',
  ];
  const w = file.withdrawn;
  if (!w) return lines;
  const next = w.replacedBy
    ? all.find((f) => f.documentId === w.replacedBy)
    : undefined;
  lines.push(
    w.replacedBy
      ? `Replaced ${date(w.at)}${by(w.by)}${next ? ` with “${next.title}”` : ''}`
      : `Removed ${date(w.at)}${by(w.by)}`
  );
  if (w.reason) lines.push(`Reason: ${w.reason}`);
  return lines;
}

/** Title in the claim's history; null for other entries. */
export function accountFileHistoryTitle(meta: {
  action?: unknown;
  title?: unknown;
}): string | null {
  const name = typeof meta.title === 'string' ? `: ${meta.title}` : '';
  if (meta.action === 'account_file_published')
    return `File uploaded to the client’s account${name}`;
  if (meta.action === 'account_file_withdrawn')
    return `File removed from the client’s account${name}`;
  return null;
}
