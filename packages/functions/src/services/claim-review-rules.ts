/**
 * Pure rules of the ATLAES check before the law firm (services/
 * claim-review.ts). No database access, so they are unit tested without
 * Postgres.
 *
 * A claim on the law-firm route reaches the firm only when
 *   - it is past draft,
 *   - no submission hold is set,
 *   - no paper that may follow the order is missing (services/orders.ts) and
 *     no upload waits for a manual check (services/unchecked-uploads.ts),
 *   - ops approved it (review_status 'approved'),
 *   - the platform can build its pack (not yet for surviving-spouse claims),
 *     and
 *   - its earliest filing date (file_from), if any, has been reached.
 */

import { gprChecks } from './claim-check-rules';
import { PREPARED_BY_HAND } from './manual-application/rules';
import { todayBerlin } from './payout-flow/deadlines';
import type {
  ClaimCaseType,
  ClaimDocumentRole,
  ClaimReviewStatus,
} from '../drizzle/schema/claims';

export type IsoDate = string; // YYYY-MM-DD

export type ReleaseBlock =
  | 'draft'
  | 'ended'
  | 'not_law_firm'
  | 'hold'
  | 'signatures_missing'
  | 'correction_hold'
  | 'papers_missing'
  | 'unchecked_upload'
  | 'identity_change_unchecked'
  | 'review_pending'
  | 'review_changes_requested'
  | 'survivor_pack'
  /** Another form than the V0901 is needed (services/manual-application). */
  | 'manual_application'
  | 'file_from'
  // GPR only, checked when a person releases it (services/firm-release.ts).
  | 'posting_recorded'
  | 'files_changed'
  | 'pack_data_missing'
  | 'enclosures_missing'
  | 'office_unknown'
  | 'originals_missing'
  | 'a1002_date_unknown'
  | 'a1002_too_old';

export interface ReleaseGateInput {
  status: string;
  route: 'law_firm' | 'direct';
  submissionHold: string | null;
  reviewStatus: ClaimReviewStatus | null;
  /** Surviving-spouse claim: its pack is prepared by hand. */
  survivor: boolean;
  fileFrom: IsoDate | null;
  today: IsoDate;
}

/** Staff read this at the approval, the release and the direct dispatch. */
export const IDENTITY_CHANGE_UNCHECKED =
  'The client reported a change. Check it before the case goes on.';

/** Staff read this at the approval of a GPR claim. */
export const CORRECTION_WITH_CLIENT =
  'a correction is still with the client. Wait for the answer, or close the request first';

/** Why the claim cannot go to the firm now, or null when it can. */
export function releaseBlock(input: ReleaseGateInput): OrdinaryBlock | null {
  if (input.status === 'draft') return 'draft';
  if (['rejected', 'completed'].includes(input.status)) return 'ended';
  if (input.route !== 'law_firm') return 'not_law_firm';
  if (input.submissionHold) return 'hold';
  if (input.reviewStatus === 'changes_requested')
    return 'review_changes_requested';
  if (input.reviewStatus !== 'approved') return 'review_pending';
  if (input.survivor) return 'survivor_pack';
  if (input.fileFrom && input.fileFrom > input.today) return 'file_from';
  return null;
}

/**
 * The block with the documents taken into account. What ends or stops the
 * case is named first, then what is missing, then the approval.
 */
export function releaseBlockWithPapers(
  input: ReleaseGateInput,
  papers: {
    missing: number;
    unchecked: number;
    /** A change the client reported waits for staff (hasUncheckedChange). */
    identityChange?: boolean;
  }
): OrdinaryBlock | null {
  const block = releaseBlock(input);
  if (
    block === 'draft' ||
    block === 'ended' ||
    block === 'not_law_firm' ||
    block === 'hold' ||
    block === 'review_changes_requested'
  )
    return block;
  if (papers.missing > 0) return 'papers_missing';
  if (papers.unchecked > 0) return 'unchecked_upload';
  if (papers.identityChange) return 'identity_change_unchecked';
  return block;
}

/** The ordinary gate; services/firm-release.ts words its own blocks. */
export type OrdinaryBlock = Exclude<
  ReleaseBlock,
  | 'posting_recorded'
  | 'files_changed'
  | 'pack_data_missing'
  | 'enclosures_missing'
  | 'office_unknown'
  | 'originals_missing'
  | 'a1002_date_unknown'
  | 'a1002_too_old'
>;

export function releaseBlockMessage(
  block: OrdinaryBlock,
  input: Pick<ReleaseGateInput, 'submissionHold' | 'fileFrom'>
): string {
  switch (block) {
    case 'draft':
      return 'Invalid release: the claim has not been submitted';
    case 'ended':
      return 'Invalid release: the claim is rejected, completed or withdrawn, so there is nothing to file';
    case 'not_law_firm':
      return 'Invalid release: the case is not routed to a law firm';
    case 'hold':
      return `Invalid release: the claim is on hold (${input.submissionHold}); resolve the hold first`;
    case 'signatures_missing':
      return 'Invalid release: the client’s details were corrected and a newly signed or certified paper is still missing';
    case 'correction_hold':
      return 'Invalid release: the case is held for a correction; use “Resume submission” when it is ready';
    case 'papers_missing':
      return 'Invalid release: the certified A1002 has not been uploaded yet';
    case 'unchecked_upload':
      return 'Invalid release: an upload the automatic check could not confirm has not been verified yet';
    case 'identity_change_unchecked':
      return `Invalid release: ${IDENTITY_CHANGE_UNCHECKED}`;
    case 'review_pending':
      return 'Invalid release: the claim has not passed the ATLAES check yet';
    case 'review_changes_requested':
      return 'Invalid release: a correction from the client is still open';
    case 'survivor_pack':
      return 'Invalid release: the paperwork for a surviving-spouse claim is prepared by hand; the firm portal cannot build it yet';
    case 'manual_application':
      return `Invalid release: ${PREPARED_BY_HAND}`;
    case 'file_from':
      return `Invalid release: the claim can only be filed from ${input.fileFrom}`;
  }
}

/** Today in Berlin as YYYY-MM-DD: the day a filing date is compared with. */
export function isoToday(now = new Date()): IsoDate {
  return todayBerlin(now);
}

/** Same day `months` calendar months earlier, clamped to the month's end. */
export function minusMonths(date: IsoDate, months: number): IsoDate {
  const [y, m, d] = date.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 - months, 1));
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)
  ).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}

export const FILE_FROM_CONFIRM_MONTHS = 2;
/** A client who submitted this recently has just confirmed their data. */
export const FILE_FROM_CONFIRM_MIN_AGE_DAYS = 30;

/**
 * The "nothing changed?" mail to a client whose claim waits for its filing
 * date: once, from two months before file_from, unless they submitted in
 * the last 30 days (they just entered everything).
 */
export function fileFromConfirmDue(input: {
  fileFrom: IsoDate | null;
  sentAt: Date | null;
  submittedAt: Date | null;
  today: IsoDate;
}): boolean {
  if (!input.fileFrom || input.sentAt) return false;
  if (input.today >= input.fileFrom) return false;
  if (input.today < minusMonths(input.fileFrom, FILE_FROM_CONFIRM_MONTHS))
    return false;
  if (input.submittedAt) {
    const ageDays =
      (Date.parse(`${input.today}T00:00:00Z`) - input.submittedAt.getTime()) /
      86_400_000;
    if (ageDays < FILE_FROM_CONFIRM_MIN_AGE_DAYS) return false;
  }
  return true;
}

/** A filing date worth keeping: a valid date after today. */
export function futureFileFrom(
  value: string | null | undefined,
  today: IsoDate
): IsoDate | null {
  const v = (value ?? '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  if (Number.isNaN(Date.parse(`${v}T00:00:00Z`))) return null;
  return v > today ? v : null;
}

// ---------------------------------------------------------------------------
// What ops check
// ---------------------------------------------------------------------------

export interface ReviewChecklistItem {
  key: string;
  label: string;
}

const COMMON_CHECKS: ReviewChecklistItem[] = [
  {
    key: 'passport',
    label:
      'Passport copy is readable, valid, and matches the name and date of birth entered',
  },
  {
    key: 'signatures',
    label: 'Signatures match across the documents and the passport',
  },
  {
    key: 'bank',
    label: 'Account holder is the client; bank details look complete',
  },
];

const BAV_CHECKS: ReviewChecklistItem[] = [
  {
    key: 'provider',
    label:
      'Provider, contract number and statement match the uploaded documents',
  },
  {
    key: 'employment_end',
    label: 'Proof that the employment ended is enclosed',
  },
];

export function reviewChecklistFor(
  caseType: ClaimCaseType,
  survivor = false
): ReviewChecklistItem[] {
  // GPR: answered one by one (services/claim-checks.ts).
  if (survivor || caseType === 'drv_refund')
    return gprChecks(survivor).map(({ key, label }) => ({ key, label }));
  if (caseType === 'bav_cashout') return [...COMMON_CHECKS, ...BAV_CHECKS];
  return COMMON_CHECKS;
}

/** Keeps only known keys that were ticked. */
export function cleanChecklist(
  caseType: ClaimCaseType,
  input: unknown,
  survivor = false
): Record<string, true> {
  const out: Record<string, true> = {};
  if (!input || typeof input !== 'object') return out;
  for (const item of reviewChecklistFor(caseType, survivor)) {
    if ((input as Record<string, unknown>)[item.key] === true)
      out[item.key] = true;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Documents ops can ask for again / replace
// ---------------------------------------------------------------------------

/** Roles a correction can replace; the client's upload takes that role. */
export const REPLACEABLE_DOCUMENT_ROLES = [
  'passport',
  'certified_id_form',
  'abmeldung',
  'payslip',
  'bank_statement',
  'pension_statement',
  'employer_consent',
  'employment_end_proof',
  'bank_proof',
] as const satisfies readonly ClaimDocumentRole[];
/** Also replaceable on surviving-spouse claims. */
const SURVIVOR_REPLACEABLE_ROLES = [
  'death_certificate',
  'deceased_passport',
  'marriage_certificate',
] as const satisfies readonly ClaimDocumentRole[];
export type ReplaceableDocumentRole =
  | (typeof REPLACEABLE_DOCUMENT_ROLES)[number]
  | (typeof SURVIVOR_REPLACEABLE_ROLES)[number];

export function replaceableRolesFor(
  survivor: boolean
): readonly ReplaceableDocumentRole[] {
  return survivor
    ? [
        ...REPLACEABLE_DOCUMENT_ROLES.filter((r) => r !== 'abmeldung'),
        ...SURVIVOR_REPLACEABLE_ROLES,
      ]
    : REPLACEABLE_DOCUMENT_ROLES;
}

export function isReplaceableRole(
  role: unknown,
  survivor = false
): role is ReplaceableDocumentRole {
  return (
    typeof role === 'string' &&
    (replaceableRolesFor(survivor) as readonly string[]).includes(role)
  );
}

export const DOCUMENT_ROLE_LABELS: Record<ReplaceableDocumentRole, string> = {
  passport: 'Passport copy',
  certified_id_form: 'Certified A1002 (Lebensbescheinigung)',
  abmeldung: 'Abmeldebestätigung',
  payslip: 'Payslip',
  bank_statement: 'Bank statement',
  pension_statement: 'Pension statement',
  employer_consent: 'Employer consent',
  employment_end_proof: 'Proof of employment end',
  bank_proof: 'Bank confirmation',
  death_certificate: 'Death certificate',
  deceased_passport: 'Late spouse’s passport',
  marriage_certificate: 'Marriage certificate',
};
