/**
 * Rules for documents forwarded to the pension office (handover v1.2 ch. 05,
 * "Forwarding to DRV"). Pure.
 */

/**
 * How it went out. Both need a proof. The e-mail from the firm's mailbox
 * records itself once that mailbox is connected; it is not a choice here.
 */
export const DISPATCH_CHANNELS = ['portal', 'post'] as const;
export type DispatchChannel = (typeof DISPATCH_CHANNELS)[number];

export const CHANNEL_LABELS: Record<DispatchChannel, string> = {
  portal: 'DRV portal',
  post: 'Post',
};

/** The channel in the contact log. */
export const contactChannelOf = (c: DispatchChannel): 'portal' | 'written' =>
  c === 'portal' ? 'portal' : 'written';

/**
 *   client_file     a file the client sent for a request
 *                   (client_task_documents.id)
 *   answer          a written answer to a request (client_request_events.id)
 *   claim_document  a current document of the claim (documents.id)
 *   upload          added by staff here (documents.id)
 *   clarification   the approved German reply of a Kontenklärung
 *                   (clarification_responses.id); …_form its signed A0111,
 *                   …_file evidence that staff received for it
 */
export const ITEM_SOURCES = [
  'client_file',
  'answer',
  'claim_document',
  'upload',
  'clarification',
  'clarification_form',
  'clarification_file',
] as const;
export type ItemSource = (typeof ITEM_SOURCES)[number];

/** proof: the receipt, such as S8003. sent: a document that was sent. */
export const FILE_PURPOSES = ['proof', 'sent'] as const;
export type FilePurpose = (typeof FILE_PURPOSES)[number];

export const LIMITS = {
  items: 50,
  proofs: 5,
  label: 120,
  office: 255,
  reference: 200,
  notes: 2000,
  reason: 1000,
} as const;

/** How the documents of a claim are called in the e-mail to the client. */
export const ROLE_WORDS: Record<string, string> = {
  passport: 'passport copy',
  certified_id_form: 'certified A1002 form',
  abmeldung: 'proof of deregistration',
  payslip: 'payslip',
  bank_statement: 'bank statement',
  health_insurance: 'proof of health insurance',
  foreign_health_insurance: 'proof of health insurance',
  pension_statement: 'pension statement',
  employer_consent: 'employer consent',
  employment_end_proof: 'proof of the end of employment',
  bank_proof: 'bank confirmation',
  death_certificate: 'death certificate',
  deceased_passport: "late spouse's passport copy",
  marriage_certificate: 'marriage certificate',
};

/**
 * Why this name cannot be in the e-mail; null when it can. Brackets are
 * what an unfilled placeholder looks like, and would block the sending.
 */
export function labelProblem(label: string): string | null {
  if (!label.trim()) return 'Say in plain English what each document is';
  if (label.trim().length > LIMITS.label)
    return `Use at most ${LIMITS.label} characters for each document`;
  // Uploads are often called "IMG_2041.jpg" or after somebody.
  if (/\.(pdf|jpe?g|png|heic|docx?)$/i.test(label.trim()))
    return 'Say what the document is, not the name of the file';
  if (/[[\]{}\n]/.test(label))
    return 'Leave brackets and line breaks out of the names of the documents';
  return null;
}

/** "V0800 form, V0805 form (2 files) and birth certificate (3 files)". */
export function documentsPhrase(labels: string[]): string {
  const groups = new Map<string, { label: string; n: number }>();
  for (const raw of labels) {
    const label = raw.trim();
    const group = groups.get(label.toLowerCase());
    if (group) group.n++;
    else groups.set(label.toLowerCase(), { label, n: 1 });
  }
  const parts = [...groups.values()].map(({ label, n }) =>
    n > 1 ? `${label} (${n} files)` : label
  );
  return parts.length > 1
    ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
    : (parts[0] ?? '');
}

/** Years an access code can expire in: the first, and how many ahead. */
export const ACCESS_CODE_YEARS = { from: 2020, ahead: 10 } as const;

/** `day` is a calendar day; `today` is Berlin's. Null when it can be. */
export function accessCodeDayProblem(
  day: string,
  today: string
): string | null {
  const { from, ahead } = ACCESS_CODE_YEARS;
  const last = Number(today.slice(0, 4)) + ahead;
  const year = Number(day.slice(0, 4));
  return year < from || year > last
    ? `Check the year the access code expires: it must be from ${from} to ${last}`
    : null;
}

/** The client is thanked only when everything came from them. */
export const allFromClient = (items: { source: ItemSource }[]): boolean =>
  items.every((i) => i.source === 'client_file' || i.source === 'answer');
