import type { ReportDraft } from '@/lib/payout-api';

/** One file row on "Report a missing period or amount" (screen 1a). */
export interface UploadRow {
  key: string;
  name: string;
  size: number | null;
  status: 'uploading' | 'uploaded' | 'failed';
  /** 0–100 while uploading. */
  progress: number;
  /** Server id once uploaded. */
  id?: string;
  /** Kept for "Try again". */
  file?: File;
  error?: string;
}

export function rowsFromDraft(draft: ReportDraft | null): UploadRow[] {
  return (draft?.files ?? []).map((f) => ({
    key: f.id,
    id: f.id,
    name: f.name,
    size: f.size,
    status: 'uploaded',
    progress: 100,
  }));
}

/**
 * Why the report cannot be submitted yet, or null. Needs a description and
 * either an uploaded file or the explicit "no evidence" statement; a
 * failed upload never counts as evidence and is never dropped silently.
 */
export function submitProblem(v: {
  description: string;
  rows: UploadRow[];
  noEvidence: boolean;
}): string | null {
  if (!v.description.trim())
    return 'Please describe which period or amount looks wrong.';
  if (v.rows.some((r) => r.status === 'uploading'))
    return 'Please wait until your files are uploaded.';
  if (v.noEvidence) return null;
  if (v.rows.some((r) => r.status === 'failed'))
    return 'A file was not uploaded. Try again or remove it.';
  if (!v.rows.some((r) => r.status === 'uploaded'))
    return 'Please upload your payslips, or tell us below that you don’t have evidence at the moment.';
  return null;
}
