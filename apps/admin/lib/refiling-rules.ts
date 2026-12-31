/** Texts and rules of the refiling card (backend services/refilings). */

export type RefilingChange = 'none' | 'insured_abroad' | 'other';

export const CHANGE_LABELS: Record<RefilingChange, string> = {
  none: 'Nothing changed',
  insured_abroad: 'Insured again (Germany, EU/EEA, Switzerland, treaty state)',
  other: 'Something else changed',
};

export const CHANNEL_LABELS: Record<string, string> = {
  phone: 'Phone',
  email: 'E-mail',
  whatsapp: 'WhatsApp',
  other: 'Other',
};

export interface FilingLine {
  number: number;
  filedOn: string;
}

/**
 * With one filing and no plan the claim page stays as it was. Switched off,
 * a plan alone is not shown either; what was entered or sent already is.
 */
export const showRefilingCard = (view: {
  releaseEnabled: boolean;
  filings: unknown[];
  refiling: { version: number } | null;
}): boolean =>
  view.filings.length > 1 ||
  (!!view.refiling && (view.releaseEnabled || view.refiling.version > 0));

export function filingTitle(f: FilingLine, all: FilingLine[]): string {
  const name = f.number === 1 ? 'First application' : `Application ${f.number}`;
  const last = Math.max(...all.map((x) => x.number));
  return all.length > 1 && f.number === last
    ? `${name} (processing time counts from here)`
    : name;
}

export type RefilingStep = 'prepare' | 'with_firm' | 'filed';

export function refilingStep(r: {
  state: 'preparing' | 'released' | 'filed';
}): RefilingStep {
  if (r.state === 'released') return 'with_firm';
  return r.state === 'filed' ? 'filed' : 'prepare';
}

/** Taking back a downloaded file: somebody must have asked the firm. */
export const takeBackReady = (
  form: { reason: string; firmDidNotPost: boolean },
  downloadedAt: string | null
): boolean => !!form.reason.trim() && (!downloadedAt || form.firmDidNotPost);

/** A reported change needs a reason why the application can still go out. */
export const reviewReady = (
  changes: RefilingChange | undefined,
  note: string
): boolean => !!changes && (changes === 'none' || !!note.trim());

/** The setting cannot be enabled without a text. */
export const releaseSettingReady = (v: {
  releaseEnabled: boolean;
  letterText: string;
}): boolean => !v.releaseEnabled || !!v.letterText.trim();
