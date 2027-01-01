/**
 * Partner law-firm portal: firm entity, membership, firm-scoped claim
 * access, case events and document exchange.
 *
 * Every claim query for a firm goes through `firmClaimScope()`, which
 * requires handling_route = 'law_firm' AND law_firm_id = <firm>. A route
 * that forgets the scope sees nothing, which is the safe failure.
 */

import {
  and,
  asc,
  count,
  desc,
  eq,
  ilike,
  inArray,
  isNotNull,
  isNull,
  like,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import { randomUUID } from 'crypto';
import { db } from '../utils/db';
import { logger } from '../utils/logger';
import { env } from '../utils/env';
import { AuthService } from '../utils/auth';
import {
  deleteFile,
  downloadFile,
  getPresignedUrl,
  uploadFile,
} from '../utils/s3';
import {
  auditLogs,
  documents,
  lawFirmMembers,
  lawFirms,
  profiles,
  signatures,
  users,
  LAW_FIRM_RIGHTS,
  type LawFirmMemberRole,
  type LawFirmRights,
} from '../drizzle/schema/shared';
import {
  caseIdentifier,
  caseTypeLabel,
  claimCorrespondence,
  claimDocuments,
  claimsTable,
  claimWorkflowStates,
  defaultHandlingRoute,
  isBavCashout,
  resolveCaseType,
  type ClaimCaseType,
  type LawFirmCaseEvent,
  type LawFirmCaseState,
  type LawFirmSubmissionChannel,
} from '../drizzle/schema/claims';
import { sendLawFirmInviteEmail, sendOpsLawFirmActivityEmail } from './email';
import {
  clientTaskDocumentColumns,
  clientTaskDocuments,
} from '../drizzle/schema/client-updates';
import { mailBrandForClaim } from './mail-brand';
import { hasEffectiveWithdrawal } from './contract-withdrawal';
import { missingPapersOf } from './orders';
import { openUncheckedUploads } from './unchecked-uploads';
import { hasUncheckedChange } from './identity-window/state';
import { endedState, type EndedState } from './claim-ended';
import { claimCase } from './client-updates/case-columns';
import { UserService } from './user';
import { ClaimsApplicationService, type Claim } from './claims-application';
import {
  caseCopyBlock,
  caseVisibility,
  downloadGate,
  isSubmissionOverdue,
  AKTENZEICHEN_PROBLEM_TEXT,
  checkAktenzeichen,
  isValidAktenzeichen,
  redownloadUntil,
  REDOWNLOAD_HOURS,
  rereleaseUntil,
  submissionDeadline,
  submissionPackFileName,
  PostedBeforeReleaseError,
  refusePostingBefore,
  type CaseVisibility,
} from './law-firm-rules';
import {
  attachmentAsPdf,
  attachmentUsable,
  caseCopyFields,
  drvPackClientFromClaim,
  joinPdfs,
  submissionPackKey,
} from './law-firm-pack';
import {
  AKTENZEICHEN_CUT_WARNING,
  buildSubmissionPack,
  packDocumentsFor,
  replyTypeFor,
  type PackDocument,
  type PackManifest,
} from './drv-pack/pack';
import {
  firmStop,
  formNameFor,
  heldById,
  ownFormFor,
  refuseOtherForm,
} from './manual-application/state';
import {
  isoToday,
  releaseBlockMessage,
  releaseBlockWithPapers,
  type OrdinaryBlock,
  type ReleaseBlock,
  type ReleaseGateInput,
} from './claim-review-rules';
import { a1002LanguageForResidence } from './drv-pack/a1002-form';
import { resolveCarrierForPack } from './drv-pack/resolve-carrier';
import { isNamedAdmin } from '../utils/admin-allowlist';
import { refusePayoutRightForStaff } from './firm-payout-staff';
import { survivorCopyFields } from './drv-pack/survivor';
import { SURVIVOR_FIELD_LABELS } from './drv-pack/survivor-texts';
import {
  loadSurvivorEnclosures,
  missingEnclosures,
  survivorEnclosureLabels,
} from './survivor-enclosures';
import {
  packByHand,
  withSurvivorPack,
  withSurvivorPacks,
  isSwitchedOff,
  PACKS_SWITCHED_OFF,
  type SurvivorPackFlag,
} from './survivor-pack';
import { isIsoDate, todayBerlin } from './payout-flow/deadlines';
import { payoutDecisions } from '../drizzle/schema/payout';
import { lawFirmLetters } from '../drizzle/schema/law-firm-letters';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import type { PackVersionRow } from '../drizzle/schema/submission-packs';
import { PACK_DOWNLOADED, PackVersionsService } from './pack-versions';
import { endStop, isStopped, postedWhileStopped } from './firm-stop';
import { askForNextUpdate } from './next-update-task';
import { A1002_RAN_OUT, a1002RanOut, recheckA1002 } from './a1002-watch';
import { correctFirstFiling, keepFirstFiling, laterFiling } from './filings';
import {
  gprGateOf,
  releaseByPerson,
  releasedByPersonOnly,
} from './firm-release';
import {
  mustDownloadAgain,
  openCorrectionHold,
  packReleasedAt,
  postingRefused,
  refusePostingDuringHold,
  waitsForFirm,
} from './correction-hold-state';
import {
  papersToRenew,
  signaturesMissing,
  signedAgainOn,
} from './identity-correction-state';
import {
  PACK_OUT_OF_DATE,
  packContent,
  packOutOfDate,
  packsOutOfDate,
  sameAsBuilt,
} from './document-signing/pack-current';
import { syncSignatureTask } from './identity-signature-task';
import {
  PACK_RESET_FIELDS,
  discardPack,
  keptBecause,
  packTaken,
  tellOpsOfDiscard,
} from './pack-discard';
import { closeForSource } from './staff-tasks/store';
import { addFirmTask } from './firm-task';
import {
  PACK_CHANGED,
  keepOriginalsWithPack,
  withOriginals,
} from './paper-originals';
import {
  checkPosting,
  packLinkStands,
  refusePosting,
  refuseUnsignedPack,
  tellStaff,
  unsignedStop,
} from './paper-originals/exits';
import {
  firmOriginals,
  packStillFits,
  type FirmOriginals,
} from './paper-originals/state';

/** Seeded by migration 0010; the single firm the UI assumes for now. */
export const DEFAULT_LAW_FIRM_ID = '4d7c1a2e-5b3f-4c8a-9e1d-2f6b7a8c9d01';

/** Presigned download URLs handed to the firm expire after 15 minutes. */
export const LAW_FIRM_DOWNLOAD_URL_TTL_SECONDS = 15 * 60;

/** Audit rows of the pack links: handed out, and the file really fetched. */
const LINK_ISSUED = 'law_firm_package_link_issued';
const PACK_DOWNLOADS_SHOWN = 10;

/** Case events about one letter or uploaded file. */
const LETTER_EVENTS = new Set([
  'correspondence_uploaded',
  'drv_letter_received',
]);

export const CORRESPONDENCE_MAX_BYTES = 10 * 1024 * 1024;
export const CORRESPONDENCE_ALLOWED_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/jpg',
  'image/png',
]);

// ---------------------------------------------------------------------------
// Case state machine (pure)
// ---------------------------------------------------------------------------

const CASE_STATE_ORDER: LawFirmCaseState[] = [
  'new',
  'downloaded',
  'submitted',
  'response_received',
  'closed',
];

const EVENT_TARGET_STATE: Record<LawFirmCaseEvent, LawFirmCaseState> = {
  downloaded: 'downloaded',
  submitted: 'submitted',
  response_received: 'response_received',
  closed: 'closed',
};

/**
 * Case state after an event. Events only move forward; recording an
 * earlier event again (a second download, a second reply) keeps the
 * current state. `null` current state counts as 'new'.
 */
export function nextCaseState(
  current: LawFirmCaseState | null | undefined,
  event: LawFirmCaseEvent
): LawFirmCaseState {
  const from = current ?? 'new';
  const target = EVENT_TARGET_STATE[event];
  return CASE_STATE_ORDER.indexOf(target) > CASE_STATE_ORDER.indexOf(from)
    ? target
    : from;
}

/**
 * Whether an event makes sense from the current state. Submitting before
 * downloading is allowed (the firm may have printed from an earlier
 * download session); closing a case that never reached the provider is
 * allowed too (e.g. withdrawn). Only 'response_received' needs a prior
 * submission, and nothing can be recorded on a closed case.
 */
export function canRecordEvent(
  current: LawFirmCaseState | null | undefined,
  event: LawFirmCaseEvent
): { ok: true } | { ok: false; reason: string } {
  const from = current ?? 'new';
  if (from === 'closed') {
    return { ok: false, reason: 'The case is closed' };
  }
  if (
    event === 'response_received' &&
    CASE_STATE_ORDER.indexOf(from) < CASE_STATE_ORDER.indexOf('submitted')
  ) {
    return {
      ok: false,
      reason: 'Record the submission to the provider before a response',
    };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface LawFirmSummary {
  id: string;
  name: string;
  contactEmail: string | null;
  notificationEmail: string | null;
  street: string | null;
  postalCode: string | null;
  city: string | null;
  country: string | null;
  active: boolean;
}

export interface LawFirmMembership {
  id: string;
  lawFirmId: string;
  userId: string;
  role: LawFirmMemberRole;
  rights: LawFirmRights;
  active: boolean;
  firstSignInAt: Date | null;
  createdAt: Date | null;
}

export interface FirmQueueSummary {
  total: number;
  new: number;
  missingRef: number;
  awaitingProvider: number;
  responseReceived: number;
  closed: number;
}

export interface FirmContext {
  firm: LawFirmSummary;
  membership: LawFirmMembership;
}

export interface FirmClaimListItem {
  id: string;
  /** Two papers on paper (ch. 03); null: not needed. */
  originals: FirmOriginals | null;
  claimantName: string | null;
  status: string | null;
  pensionType: string | null;
  /** Case type and its portal label ("DRV refund" / "Company pension"). */
  caseType: ClaimCaseType;
  caseTypeLabel: string;
  /** VSNR (DRV refund) or contract number (bAV); null for VBL refunds. */
  caseIdentifier: { label: string; value: string | null } | null;
  bavRoute: 'A' | 'B' | null;
  lawFirmRef: string | null;
  caseState: LawFirmCaseState;
  assignedAt: Date | null;
  submittedAt: Date | null;
  packageReady: boolean;
  /** The claim ended after the download: "Versand gesperrt". */
  blocked: FirmBlock | null;
  /** ATLAES holds the case: the firm cannot record a posting now. */
  onHold: boolean;
  /** What the card says about the next step (portal, "Postausgang"). */
  releasedAt: Date | null;
  downloadedAt: Date | null;
  packFrozen: boolean;
  firmSubmittedAt: Date | null;
  /** End of the access after the posting: 24 hours, or a re-release. */
  availableUntil: Date | null;
  updatedAt: Date | null;
}

/** The firm must not send a pack it already has. */
export interface FirmBlock {
  text: string;
  reason: string;
}

export interface CorrespondenceItem {
  id: string;
  claimId: string;
  direction: string;
  source: string;
  note: string | null;
  receivedDate: string | null;
  createdAt: Date | null;
  uploadedBy: { id: string; email: string | null } | null;
  document: {
    id: string;
    fileName: string;
    fileType: string;
    fileSize: number;
  } | null;
}

/** One download of the submission pack, for the firm's case page. */
export interface PackDownloadEntry {
  id: string;
  createdAt: Date | null;
  /** The firm member's e-mail; "ATLAES" for anyone else. */
  by: string | null;
  lawFirmRef: string | null;
}

export interface CaseEventEntry {
  id: string;
  event: string;
  actor: string | null;
  note: string | null;
  date: string | null;
  channel: string | null;
  createdAt: Date | null;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function mapFirm(row: typeof lawFirms.$inferSelect): LawFirmSummary {
  return {
    id: row.id,
    name: row.name,
    contactEmail: row.contactEmail,
    notificationEmail: row.notificationEmail,
    street: row.street,
    postalCode: row.postalCode,
    city: row.city,
    country: row.country,
    active: row.active,
  };
}

function rightsOf(row: typeof lawFirmMembers.$inferSelect): LawFirmRights {
  return {
    filing: row.rightFiling,
    letters: row.rightLetters,
    statements: row.rightStatements,
    payouts: row.rightPayouts,
  };
}

const rightColumns = (rights: LawFirmRights) => ({
  rightFiling: rights.filing,
  rightLetters: rights.letters,
  rightStatements: rights.statements,
  rightPayouts: rights.payouts,
});

function mapMembership(
  row: typeof lawFirmMembers.$inferSelect
): LawFirmMembership {
  return {
    id: row.id,
    lawFirmId: row.lawFirmId,
    userId: row.userId,
    role: row.role as LawFirmMemberRole,
    rights: rightsOf(row),
    active: row.active,
    firstSignInAt: row.firstSignInAt ?? null,
    createdAt: row.createdAt,
  };
}

/** The firm filter every portal query must carry. */
export function firmClaimScope(firmId: string) {
  return and(
    eq(claimsTable.handlingRoute, 'law_firm'),
    eq(claimsTable.lawFirmId, firmId)
  );
}

/** Fixed German wording of the firm portal (handover v1.2). */
export const FIRM_BLOCK_TEXT =
  'Versand gesperrt · Bitte versenden Sie diesen Antrag nicht.';
const FIRM_BLOCK_REASONS: Record<EndedState, string> = {
  withdrawn: 'Widerruf des Auftrags',
  rejected: 'Antrag abgelehnt',
  completed: 'Mandat abgeschlossen',
};

/** Only until the firm records that it sent the claim all the same. */
function firmBlock(
  ended: EndedState | null,
  submittedAt: Date | null
): FirmBlock | null {
  return ended && !submittedAt
    ? { text: FIRM_BLOCK_TEXT, reason: FIRM_BLOCK_REASONS[ended] }
    : null;
}

/** Until when the firm can open a posted case (later of both windows). */
function firmAccessUntil(row: {
  lawFirmSubmittedAt: Date | null;
  lawFirmSubmissionSavedAt: Date | null;
  lawFirmRereleasedUntil: Date | null;
}): Date | null {
  if (!row.lawFirmSubmittedAt) return null;
  const ends = [
    redownloadUntil(row.lawFirmSubmissionSavedAt),
    row.lawFirmRereleasedUntil,
  ].filter((d): d is Date => !!d);
  return ends.length
    ? new Date(Math.max(...ends.map((d) => d.getTime())))
    : null;
}

/**
 * What the firm can see: released, and either not yet submitted, inside
 * the 24-hour re-download window after the submission date was saved, or
 * inside an ops re-release window (see `caseVisibility` in law-firm-rules).
 * A claim that ended before the firm filed it is not offered for filing.
 * Once the firm has the pack the case stays, marked as blocked: hiding it
 * would not call the pack back.
 */
export function firmVisibleScope(firmId: string) {
  return and(
    firmClaimScope(firmId),
    sql`(${endedState} is null or ${claimsTable.lawFirmSubmittedAt} is not null or ${claimsTable.lawFirmDownloadedAt} is not null)`,
    sql`${claimsTable.lawFirmReleasedAt} is not null`,
    sql`(${claimsTable.lawFirmSubmittedAt} is null or ${claimsTable.lawFirmRereleasedUntil} > now() or ${claimsTable.lawFirmSubmissionSavedAt} > now() - make_interval(hours => ${REDOWNLOAD_HOURS}))`
  );
}

type ClaimRow = typeof claimsTable.$inferSelect;

/** What the GPR case screen reads from the history: when, and no more. */
const GPR_SCREEN_EVENTS = ['reference_set', 'downloaded', 'submitted'];
const firmEventTimes = (events: CaseEventEntry[]): CaseEventEntry[] =>
  events
    .filter((e) => GPR_SCREEN_EVENTS.includes(e.event))
    .map((e) => ({ ...e, actor: null, note: null, date: null, channel: null }));

const SIGNATURE_WAITED_FOR =
  'Invalid download: a document changed and the client has not signed it again yet; please contact ATLAES';

/** A file of the claim, or its pack, was replaced at the same moment. */
class PackFilesChanged extends Error {
  constructor() {
    super(
      'Invalid download: the pack changed at the same moment; reload the case and try again'
    );
  }
}

/**
 * The firm reads only that the date is not valid. Perhaps it did post that
 * early: a person asks. The key is used once, so never two tasks for the
 * same case and date. Without it the refusal stands all the same.
 */
async function askAboutEarlyPosting(
  claim: ClaimRow,
  refused: PostedBeforeReleaseError,
  userId: string
): Promise<void> {
  await db
    .transaction((tx: any) =>
      addFirmTask(tx, {
        claimId: claim.id,
        title: `Posting date ${refused.date} is before the release: check with the firm`,
        detail: `The law firm tried to record ${refused.date} as the posting date. The pack it has was released on ${refused.releasedOn}, so the date was refused. Nobody has written to the firm. Ask it when it posted the application, and which pack. If the earlier date is right, let the firm save the day of the release, then correct it with “Correct posting date” and a reason.`,
        key: `posting_before_release:${claim.id}:${refused.date}`,
        actorId: null,
        rule: 'posting_before_release',
      })
    )
    .catch((error: unknown) =>
      logger.error('No task for a posting date before the release', {
        claimId: claim.id,
        userId,
        error: error instanceof Error ? error.message : String(error),
      })
    );
}

/** The refused date was a typing error: the firm now gave a possible one. */
async function closeEarlyPosting(
  tx: any,
  claimId: string,
  date: string
): Promise<void> {
  const open: { key: string }[] = await tx
    .select({ key: staffTasks.dedupeKey })
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.claimId, claimId),
        eq(staffTasks.status, 'open'),
        like(staffTasks.dedupeKey, `posting_before_release:${claimId}:%`)
      )
    );
  await closeForSource(
    tx,
    { dedupeKeys: open.map((t) => t.key) },
    { actorId: null, reason: `The firm recorded ${date} as the posting date` }
  );
}

/** Release gate input (claim-review-rules) from a claim row or Claim. */
export function gateInputOf(
  claim: {
    status: string | null;
    handlingRoute: string | null;
    caseType?: string | null;
    pensionType?: string | null;
    applicationId?: string | null;
    submissionHold: string | null;
    claimType?: string | null;
    survivorPack?: boolean;
    reviewStatus?: string | null;
    fileFrom?: string | null;
  },
  now = new Date()
): ReleaseGateInput {
  return {
    status: claim.status ?? 'draft',
    route: (claim.handlingRoute ??
      defaultHandlingRoute(resolveCaseType(claim))) as 'law_firm' | 'direct',
    submissionHold: claim.submissionHold ?? null,
    reviewStatus: (claim.reviewStatus ??
      null) as ReleaseGateInput['reviewStatus'],
    survivor: packByHand(claim),
    fileFrom: claim.fileFrom ?? null,
    today: isoToday(now),
  };
}

/** The release gate, with the client's withdrawal from the contract. */
export async function releaseBlockOf(
  claim: Parameters<typeof gateInputOf>[0] & {
    id: string;
    orderFlow?: string | null;
  },
  now = new Date(),
  opts: {
    /** The caller's transaction; every query here has to use it. */
    tx?: any;
    /** Asked by "Resume submission" for a case held for a correction. */
    duringCorrection?: boolean;
  } = {}
): Promise<OrdinaryBlock | null> {
  const exec = opts.tx ?? db;
  const gate = gateInputOf(await withSurvivorPack(claim, exec), now);
  const block = releaseBlockWithPapers(gate, {
    missing: (await missingPapersOf(claim, exec)).length,
    unchecked: (await openUncheckedUploads(claim, exec)).length,
    // Whatever `duringCorrection` says.
    identityChange: await hasUncheckedChange(claim.id, exec),
  });
  if (block) return block;
  if (await hasEffectiveWithdrawal(claim.id, exec)) return 'ended';
  if (await signaturesMissing(claim.id, exec)) return 'signatures_missing';
  if (await heldById(claim.id, exec)) return 'manual_application';
  return !opts.duringCorrection && (await waitsForFirm(claim.id, exec))
    ? 'correction_hold'
    : null;
}

function visibilityOf(claim: ClaimRow, now = new Date()): CaseVisibility {
  return caseVisibility({
    releasedAt: claim.lawFirmReleasedAt,
    firmSubmittedAt: claim.lawFirmSubmittedAt,
    submissionSavedAt: claim.lawFirmSubmissionSavedAt,
    rereleasedUntil: claim.lawFirmRereleasedUntil,
    now,
  });
}

/**
 * Copy fields of the case screen (order set by the owner on 20 Oct 2026)
 * and the "Copy all" text built from them (values only, one per line).
 * The responsible office / mailing address rows come from the pack
 * manifest in the portal and sit between `details` and `german` there.
 */
export function caseCopyFieldsFor(claim: ClaimRow & SurvivorPackFlag) {
  const ident = caseIdentifier(claim);
  const fields = caseCopyFields({
    ...claim,
    identifier: ident
      ? {
          label:
            ident.label === 'VSNR' ? 'Versicherungsnummer' : 'Vertragsnummer',
          value: ident.value,
        }
      : null,
    carrier:
      resolveCaseType(claim) === 'drv_refund' ? officeOf(claim) : undefined,
  });
  if (claim.survivorPack)
    for (const f of [...fields.details, ...fields.german])
      f.label = SURVIVOR_FIELD_LABELS[f.key] ?? f.label;
  fields.details.push(...survivorCopyFields(claim));
  return fields;
}

/**
 * The DRV office a refund is posted to, as on the cover letter: from the
 * pack once it is built, before that from the case data. Empty while the
 * data does not name one office, and for a surviving spouse whose pack
 * ATLAES prepares by hand.
 */
export function officeOf(claim: ClaimRow & SurvivorPackFlag): {
  name: string | null;
  address: string | null;
} {
  const line = (
    name: string | null | undefined,
    address: readonly string[] | undefined
  ) => ({ name: name || null, address: address?.join(', ') || null });
  const built = (claim.submissionPackManifest as Partial<PackManifest> | null)
    ?.recipient;
  if (built) return line(built.carrierName, built.mailingAddress);
  const { citizenshipIso, residenceIso } = drvPackClientFromClaim(claim);
  const vsnr = claim.vsnr?.trim() ?? '';
  if (
    packByHand(claim) ||
    !citizenshipIso ||
    !residenceIso ||
    (!vsnr && !claim.vsnrWaivedAt)
  )
    return line(null, undefined);
  const r = resolveCarrierForPack({
    lastOffice: 'UNKNOWN',
    vsnr,
    citizenship: citizenshipIso,
    residence: residenceIso,
  });
  return line(r.carrierName, r.entry?.mailingAddress);
}

export function caseCopyBlockFor(claim: ClaimRow & SurvivorPackFlag): string {
  const f = caseCopyFieldsFor(claim);
  return caseCopyBlock([...f.address, ...f.details, ...f.german]);
}

function claimantName(row: {
  firstName: string | null;
  lastName: string | null;
}): string | null {
  return row.firstName && row.lastName
    ? `${row.firstName} ${row.lastName}`
    : null;
}

function bavRoute(drvRefundReceived: boolean | null): 'A' | 'B' | null {
  if (drvRefundReceived === true) return 'A';
  if (drvRefundReceived === false) return 'B';
  return null;
}

export function maskIban(iban: string | null): string | null {
  if (!iban) return null;
  const compact = iban.replace(/\s+/g, '');
  if (compact.length <= 8) return compact;
  return `${compact.slice(0, 4)} **** **** ${compact.slice(-4)}`;
}

function parseMetadata(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  return value && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {};
}

function adminClaimUrl(claimId: string): string {
  return `${env.ADMIN_URL.replace(/\/$/, '')}/claims/${claimId}`;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

/** One internal notice, in audit_logs.details (see notifyOpsOnce). */
interface OpsNoticeState {
  key: string;
  state: 'sending' | 'sent' | 'failed' | 'no_address';
  triedAt: string;
}
const OPS_NOTICE_RETRY_MS = 60 * 60 * 1000;
/** A page of the firm waits this long at most for the notice to go out. */
const OPS_NOTICE_WAIT_MS = 2000;

/** How the "released to the firm" notice names the case. */
const NEW_CASE_KIND: Record<ClaimCaseType, string> = {
  bav_cashout: 'bAV cash-out',
  drv_refund: 'DRV refund',
  vbl_refund: 'VBL refund',
};
export class LawFirmService {
  // ---------------- firms & membership ----------------

  static async listFirms(): Promise<LawFirmSummary[]> {
    const rows = await db.select().from(lawFirms).orderBy(lawFirms.name);
    return rows.map(mapFirm);
  }

  static async getFirm(firmId: string): Promise<LawFirmSummary | null> {
    const [row] = await db
      .select()
      .from(lawFirms)
      .where(eq(lawFirms.id, firmId))
      .limit(1);
    return row ? mapFirm(row) : null;
  }

  /** The firm new law-firm claims are assigned to: the only active one. */
  static async getDefaultFirm(): Promise<LawFirmSummary | null> {
    const [seeded] = await db
      .select()
      .from(lawFirms)
      .where(
        and(eq(lawFirms.id, DEFAULT_LAW_FIRM_ID), eq(lawFirms.active, true))
      )
      .limit(1);
    if (seeded) return mapFirm(seeded);
    const [anyActive] = await db
      .select()
      .from(lawFirms)
      .where(eq(lawFirms.active, true))
      .orderBy(lawFirms.createdAt)
      .limit(1);
    return anyActive ? mapFirm(anyActive) : null;
  }

  /** Firm + membership for a signed-in user, or null when they have none. */
  static async getFirmContext(userId: string): Promise<FirmContext | null> {
    const [row] = await db
      .select({ member: lawFirmMembers, firm: lawFirms })
      .from(lawFirmMembers)
      .innerJoin(lawFirms, eq(lawFirmMembers.lawFirmId, lawFirms.id))
      .where(
        and(
          eq(lawFirmMembers.userId, userId),
          eq(lawFirmMembers.active, true),
          eq(lawFirms.active, true)
        )
      )
      .limit(1);
    if (!row) return null;
    return { firm: mapFirm(row.firm), membership: mapMembership(row.member) };
  }

  static async listMembers(firmId: string): Promise<
    Array<
      LawFirmMembership & {
        email: string;
        firstName: string | null;
        lastName: string | null;
        invitedBy: string | null;
      }
    >
  > {
    const rows = await db
      .select({
        member: lawFirmMembers,
        email: users.email,
        firstName: profiles.firstName,
        lastName: profiles.lastName,
      })
      .from(lawFirmMembers)
      .innerJoin(users, eq(lawFirmMembers.userId, users.id))
      .leftJoin(profiles, eq(profiles.userId, users.id))
      .where(eq(lawFirmMembers.lawFirmId, firmId))
      .orderBy(desc(lawFirmMembers.createdAt));
    return rows.map((r) => ({
      ...mapMembership(r.member),
      email: r.email,
      firstName: r.firstName ?? null,
      lastName: r.lastName ?? null,
      invitedBy: r.member.invitedBy,
    }));
  }

  /**
   * Ops invites a named person at the firm. Finds or creates the user,
   * sets role = 'law_firm', records the membership and mails a sign-in
   * link that opens the admin app and continues to the portal. An existing
   * admin, or a named admin (utils/admin-allowlist) who has not signed in
   * yet, keeps or gets admin at sign-in and gains the membership, so
   * ops/developers can check the portal with one account.
   *
   * `rights` apply to a new or a returning member; an active member keeps
   * the stored rights (resent invitation). Payouts are never granted here,
   * only by setMemberRights.
   */
  static async inviteMember(
    firmId: string,
    adminUserId: string,
    input: {
      email: string;
      firstName: string;
      lastName: string;
      role?: LawFirmMemberRole;
      rights?: Partial<Omit<LawFirmRights, 'payouts'>>;
    }
  ): Promise<LawFirmMembership & { email: string; magicLinkUrl?: string }> {
    const firm = await this.getFirm(firmId);
    if (!firm) throw new Error('Law firm not found');
    if (!firm.active) throw new Error('Law firm is inactive');

    const email = input.email.trim().toLowerCase();
    let user = await UserService.findByEmail(email);
    const keepsAdminRole = user?.role === 'admin' || isNamedAdmin(email);
    if (!user) {
      user = await UserService.createUser({
        email,
        password: '',
        firstName: input.firstName.trim(),
        lastName: input.lastName.trim(),
        skipPasswordHash: true,
      });
    }

    const [existing] = await db
      .select()
      .from(lawFirmMembers)
      .where(eq(lawFirmMembers.userId, user.id))
      .limit(1);
    if (existing && existing.lawFirmId !== firmId) {
      throw new Error('Invalid invite: this user belongs to another firm');
    }

    const role: LawFirmMemberRole = input.role ?? 'member';
    const newRights: LawFirmRights = {
      filing: input.rights?.filing ?? true,
      letters: input.rights?.letters ?? true,
      statements: input.rights?.statements ?? true,
      payouts: false,
    };
    const membership = await db.transaction(async (tx: any) => {
      if (!keepsAdminRole) {
        await tx
          .update(users)
          .set({ role: 'law_firm', updatedAt: new Date() })
          .where(eq(users.id, user!.id));
      }

      let row: typeof lawFirmMembers.$inferSelect;
      if (existing) {
        [row] = await tx
          .update(lawFirmMembers)
          .set({
            role,
            active: true,
            ...(existing.active ? {} : rightColumns(newRights)),
            updatedAt: new Date(),
          })
          .where(eq(lawFirmMembers.id, existing.id))
          .returning();
      } else {
        [row] = await tx
          .insert(lawFirmMembers)
          .values({
            lawFirmId: firmId,
            userId: user!.id,
            role,
            ...rightColumns(newRights),
            invitedBy: adminUserId,
          })
          .returning();
      }

      await tx.insert(auditLogs).values({
        userId: adminUserId,
        action: 'law_firm_member_invited',
        resource: 'law_firm',
        resourceId: firmId,
        details: {
          memberUserId: user!.id,
          email,
          role,
          rights: rightsOf(row),
          reinvite: !!existing,
          keepsAdminRole,
        },
      });
      return row;
    });

    const token = AuthService.generateMagicLinkToken(email);
    // The link continues to the portal's sign-in step (admin app
    // /auth/magic-link → /auth/portal-sign-in), also for an admin who keeps
    // the admin role — without it an admin lands on the admin home.
    const magicLinkUrl = `${AuthService.generateMagicLinkUrl(
      token,
      env.ADMIN_URL
    )}&redirect=${encodeURIComponent('/portal')}`;
    await sendLawFirmInviteEmail(email, { firmName: firm.name, magicLinkUrl });
    logger.info(`Law-firm member invited: ${email} -> ${firm.name}`);

    return {
      ...mapMembership(membership),
      email,
      ...(env.NODE_ENV === 'development' || env.NODE_ENV === 'test'
        ? { magicLinkUrl }
        : {}),
    };
  }

  /**
   * Deactivates a membership, drops the user's law_firm role and ends the
   * sessions. Links sent or copied before stop too: sign-in links in
   * utils/link-tokens, file links in routes/files. An admin who was a
   * member keeps the admin session and only loses the portal.
   */
  static async removeMember(
    firmId: string,
    memberId: string,
    adminUserId: string
  ): Promise<boolean> {
    const [row] = await db
      .select()
      .from(lawFirmMembers)
      .where(
        and(
          eq(lawFirmMembers.id, memberId),
          eq(lawFirmMembers.lawFirmId, firmId)
        )
      )
      .limit(1);
    if (!row) return false;
    await db.transaction(async (tx: any) => {
      await tx
        .update(lawFirmMembers)
        .set({ active: false, updatedAt: new Date() })
        .where(eq(lawFirmMembers.id, memberId));
      await tx
        .update(users)
        .set({
          role: 'user',
          sessionsRevokedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(and(eq(users.id, row.userId), eq(users.role, 'law_firm')));
      await tx.insert(auditLogs).values({
        userId: adminUserId,
        action: 'law_firm_member_removed',
        resource: 'law_firm',
        resourceId: firmId,
        details: { memberUserId: row.userId, membershipId: memberId },
      });
    });
    return true;
  }

  /**
   * Sets the given rights of an active member; the others stay. Takes
   * effect on the member's next request (getFirmContext reads them each
   * time). Payouts belong to one person per firm: a second one is refused
   * until the right is taken from the first. ATLAES staff never get it
   * (firm-payout-staff.ts). Null = no such active member.
   */
  static async setMemberRights(
    firmId: string,
    memberId: string,
    adminUserId: string,
    changes: Partial<LawFirmRights>
  ): Promise<LawFirmMembership | null> {
    return db.transaction(async (tx: any) => {
      // The firm row serialises two grants made at the same time.
      await tx
        .select({ id: lawFirms.id })
        .from(lawFirms)
        .where(eq(lawFirms.id, firmId))
        .for('update');
      const members: (typeof lawFirmMembers.$inferSelect)[] = await tx
        .select()
        .from(lawFirmMembers)
        .where(
          and(
            eq(lawFirmMembers.lawFirmId, firmId),
            eq(lawFirmMembers.active, true)
          )
        )
        .for('update');
      const member = members.find((m) => m.id === memberId);
      if (!member) return null;

      const before = rightsOf(member);
      const after = { ...before };
      for (const right of LAW_FIRM_RIGHTS) {
        if (changes[right] !== undefined) after[right] = changes[right]!;
      }
      if (LAW_FIRM_RIGHTS.every((r) => before[r] === after[r])) {
        return mapMembership(member);
      }
      if (
        after.payouts &&
        !before.payouts &&
        members.some((m) => m.id !== memberId && m.rightPayouts)
      ) {
        throw new Error(
          'Invalid rights: another person at the firm has the payout right. Take it away there first.'
        );
      }

      if (after.payouts && !before.payouts)
        await refusePayoutRightForStaff(tx, member.userId);

      const [row] = await tx
        .update(lawFirmMembers)
        .set({ ...rightColumns(after), updatedAt: new Date() })
        .where(eq(lawFirmMembers.id, memberId))
        .returning();
      await tx.insert(auditLogs).values({
        userId: adminUserId,
        action: 'law_firm_member_rights_changed',
        resource: 'law_firm',
        resourceId: firmId,
        details: {
          memberUserId: member.userId,
          membershipId: memberId,
          before,
          after,
        },
      });
      return mapMembership(row);
    });
  }

  // ---------------- assignment (called from the routing switch) ----------------

  /**
   * Assign a claim to the default firm: when ops switch handling to the law
   * firm, and at submission for claims whose (default or chosen) route is
   * the law firm. Persists handling_route = 'law_firm' when the row still
   * has NULL (the default), so the firm's scope queries match. Regenerates
   * the bAV package as the LAW variant (past draft, no hold) unless told
   * the caller just built it.
   *
   * Assignment does not release the case: it reaches the firm only after
   * the ATLAES check (services/claim-review.ts) and on its earliest filing
   * date. A claim past draft that has no check yet (e.g. switched to the
   * law firm after submission) is put up for the check here. When the gate
   * is already open, the case is released (releaseToFirm: audit row + the
   * client-update handoff, once) and the firm is notified. Non-fatal side
   * effects; returns the firm id. `actorId` null = the system.
   */
  static async assignClaimToDefaultFirm(
    claimId: string,
    actorId: string | null,
    options: { regeneratePackage?: boolean } = {}
  ): Promise<string | null> {
    const firm = await this.getDefaultFirm();
    if (!firm) {
      logger.warn('No active law firm to assign the claim to', { claimId });
      return null;
    }
    const [current] = await db
      .select({
        submissionHold: claimsTable.submissionHold,
        handlingRoute: claimsTable.handlingRoute,
        lawFirmReleasedAt: claimsTable.lawFirmReleasedAt,
      })
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .limit(1);
    if (!current) return null;
    const held = !!current.submissionHold;
    const now = new Date();
    await db
      .update(claimsTable)
      .set({
        lawFirmId: firm.id,
        lawFirmAssignedAt: now,
        lawFirmCaseState: 'new',
        ...(current.handlingRoute ? {} : { handlingRoute: 'law_firm' }),
        updatedAt: now,
      })
      .where(eq(claimsTable.id, claimId));

    const claim = await ClaimsApplicationService.getClaimAsAdmin(claimId);
    if (!claim) return firm.id;
    if (claim.status === 'draft') return firm.id;
    if (!claim.reviewStatus) {
      const { ClaimReviewService } = await import('./claim-review');
      await ClaimReviewService.startReview(claimId, {
        triggeredBy: actorId ? 'admin' : 'system',
        userId: actorId,
      });
    }
    if (held) {
      logger.info('Claim assigned to the law firm but held: not released', {
        claimId,
        hold: current.submissionHold,
      });
      return firm.id;
    }

    if (isBavCashout(claim) && options.regeneratePackage !== false) {
      try {
        const { BavLetterPackageService } = await import('./bav-letters');
        await BavLetterPackageService.generateAndStoreForClaim(
          claimId,
          actorId ?? claim.userId,
          { asAdmin: true }
        );
      } catch (error) {
        logger.warn('LAW package regeneration on assignment failed', {
          claimId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    await this.releaseIfReady(claimId, actorId);
    return firm.id;
  }

  /**
   * Releases an assigned claim to the firm when nothing blocks it (hold,
   * ATLAES check, earliest filing date) and it is not released yet, then
   * mails the firm. Assigns it first when no firm is set. Used after
   * approval, when a hold is cleared, on the filing date (daily cron).
   * Returns what blocked it, or null when it is (now) with the firm. A GPR
   * case is never released here: that is a person's step.
   */
  static async releaseIfReady(
    claimId: string,
    actorId: string | null,
    asOf = new Date()
  ): Promise<{ released: boolean; block: ReleaseBlock | null }> {
    const row = await this.getClaimRow(claimId);
    if (!row) throw new Error('Claim not found');
    // GPR: only a person releases a case or ends its stop
    // (services/firm-release.ts). Nothing but the assignment happens here.
    if (releasedByPersonOnly(row)) {
      const { block } = await gprGateOf(row, asOf);
      if (!block && !row.lawFirmId)
        await this.assignClaimToDefaultFirm(claimId, actorId);
      return { released: false, block };
    }
    const block = await releaseBlockOf(row, asOf);
    if (block) return { released: false, block };
    if (!row.lawFirmId) {
      // Assignment releases (or reports why not) itself.
      await this.assignClaimToDefaultFirm(claimId, actorId);
      const after = await this.getClaimRow(claimId);
      return { released: !!after?.lawFirmReleasedAt, block: null };
    }
    if (row.lawFirmReleasedAt)
      return {
        released:
          isStopped(row) &&
          (await db.transaction((tx: any) => endStop(tx, claimId, actorId))),
        block: null,
      };
    try {
      const r = await this.releaseToFirm(claimId, actorId, asOf, {
        onlyIfUnreleased: true,
      });
      if (r.skipped) return { released: false, block: null };
    } catch (error) {
      logger.error('Release to the firm failed', {
        claimId,
        error: error instanceof Error ? error.message : String(error),
      });
      return { released: false, block: null };
    }
    const claim = await ClaimsApplicationService.getClaimAsAdmin(claimId);
    const firm = await this.getFirm(row.lawFirmId);
    if (firm && claim) await this.notifyOpsOfNewCase(firm, claim);
    return { released: true, block: null };
  }

  /**
   * A hold was cleared: a law-firm claim that was assigned while held (or
   * never assigned, for rows that predate assignment at submission) is
   * released to the firm now if it passed the ATLAES check. Non-fatal; ops
   * can still release by hand.
   */
  static async releaseAfterHoldCleared(
    claimId: string,
    actorId: string | null
  ): Promise<void> {
    const claim = await ClaimsApplicationService.getClaimAsAdmin(claimId);
    if (!claim || claim.status === 'draft' || claim.submissionHold) return;
    if (claim.handlingRoute !== 'law_firm') return;
    if (!claim.lawFirmId) {
      await this.assignClaimToDefaultFirm(claimId, actorId);
      return;
    }
    await this.releaseIfReady(claimId, actorId);
  }

  /**
   * "Released to the firm" notice for the internal team; never throws. The
   * firm itself is not e-mailed: only an admin contacts it.
   */
  private static async notifyOpsOfNewCase(
    firm: LawFirmSummary,
    claim: Claim
  ): Promise<void> {
    const name = claimantName(claim) ?? claim.id.slice(0, 8);
    await sendOpsLawFirmActivityEmail({
      brand: mailBrandForClaim(claim),
      subject: `Released to ${firm.name}: ${name}`,
      summary: `The ${NEW_CASE_KIND[resolveCaseType(claim)]} case of ${name} is now in the portal of ${firm.name}.`,
      detailLines: [
        claim.lawFirmRef
          ? `Aktenzeichen: ${claim.lawFirmRef}`
          : 'No AZ recorded yet; the firm enters it in the portal.',
        `${firm.name} has not been e-mailed about this case. If the firm should hear of it now, an admin contacts it.`,
      ],
      claimUrl: adminClaimUrl(claim.id),
    }).catch(() => false);
  }

  /**
   * Clears the assignment when handling goes back to direct and, for bAV
   * claims past draft, regenerates the package as the DIRECT variant so
   * the stored letter no longer carries the firm's letterhead and
   * Vollmacht (non-fatal, ops can regenerate from the admin).
   */
  static async unassignClaim(
    claimId: string,
    adminUserId: string
  ): Promise<void> {
    await db
      .update(claimsTable)
      .set({
        lawFirmId: null,
        lawFirmAssignedAt: null,
        lawFirmCaseState: null,
        updatedAt: new Date(),
      })
      .where(eq(claimsTable.id, claimId));

    const claim = await ClaimsApplicationService.getClaimAsAdmin(claimId);
    if (claim && isBavCashout(claim) && claim.status !== 'draft') {
      try {
        const { BavLetterPackageService } = await import('./bav-letters');
        await BavLetterPackageService.generateAndStoreForClaim(
          claimId,
          adminUserId,
          { asAdmin: true }
        );
      } catch (error) {
        logger.warn('DIRECT package regeneration on unassignment failed', {
          claimId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  /** Stamps the member's first sign-in (called from magic-link verify). */
  static async markSignedIn(userId: string): Promise<void> {
    await db
      .update(lawFirmMembers)
      .set({ firstSignInAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(lawFirmMembers.userId, userId),
          sql`${lawFirmMembers.firstSignInAt} IS NULL`
        )
      );
  }

  // ---------------- firm-scoped claims ----------------

  /** Counts for the portal's header strip. */
  static async getQueueSummary(firmId: string): Promise<FirmQueueSummary> {
    const scope = and(
      firmVisibleScope(firmId),
      sql`${claimsTable.status} <> 'draft'`
    );
    const [row] = await db
      .select({
        total: count(),
        new: sql<number>`count(*) filter (where coalesce(${claimsTable.lawFirmCaseState}, 'new') = 'new')`,
        missingRef: sql<number>`count(*) filter (where coalesce(${claimsTable.lawFirmRef}, '') = '' and coalesce(${claimsTable.lawFirmCaseState}, 'new') <> 'closed')`,
        awaitingProvider: sql<number>`count(*) filter (where ${claimsTable.lawFirmCaseState} = 'submitted')`,
        responseReceived: sql<number>`count(*) filter (where ${claimsTable.lawFirmCaseState} = 'response_received')`,
        closed: sql<number>`count(*) filter (where ${claimsTable.lawFirmCaseState} = 'closed')`,
      })
      .from(claimsTable)
      .where(scope);
    return {
      total: Number(row?.total ?? 0),
      new: Number(row?.new ?? 0),
      missingRef: Number(row?.missingRef ?? 0),
      awaitingProvider: Number(row?.awaitingProvider ?? 0),
      responseReceived: Number(row?.responseReceived ?? 0),
      closed: Number(row?.closed ?? 0),
    };
  }

  static async listClaimsForFirm(
    firmId: string,
    filters: {
      caseState?: string;
      missingRef?: boolean;
      search?: string;
      page?: number;
      limit?: number;
    }
  ): Promise<{
    claims: FirmClaimListItem[];
    total: number;
    page: number;
    limit: number;
  }> {
    const page = Math.max(1, filters.page || 1);
    const limit = Math.min(100, Math.max(1, filters.limit || 20));
    const offset = (page - 1) * limit;

    const conditions = [
      firmVisibleScope(firmId),
      // Drafts are the claimant's; the firm sees a case once it is in.
      // Released-only, hidden once the submission date is saved.
      sql`${claimsTable.status} <> 'draft'`,
    ];
    if (filters.caseState) {
      conditions.push(
        filters.caseState === 'new'
          ? sql`coalesce(${claimsTable.lawFirmCaseState}, 'new') = 'new'`
          : eq(claimsTable.lawFirmCaseState, filters.caseState)
      );
    }
    if (filters.missingRef) {
      conditions.push(
        sql`coalesce(${claimsTable.lawFirmRef}, '') = '' and coalesce(${claimsTable.lawFirmCaseState}, 'new') <> 'closed'`
      );
    }
    const search = filters.search?.trim();
    if (search) {
      const pattern = `%${search}%`;
      conditions.push(
        or(
          ilike(claimsTable.firstName, pattern),
          ilike(claimsTable.lastName, pattern),
          sql`concat(${claimsTable.firstName}, ' ', ${claimsTable.lastName}) ILIKE ${pattern}`,
          ilike(claimsTable.lawFirmRef, pattern)
        )!
      );
    }
    const whereClause = and(...conditions);

    const [countRow] = await db
      .select({ value: count() })
      .from(claimsTable)
      .where(whereClause);

    const rows = await db
      .select({
        id: claimsTable.id,
        firstName: claimsTable.firstName,
        lastName: claimsTable.lastName,
        status: claimsTable.status,
        pensionType: claimsTable.pensionType,
        caseType: claimsTable.caseType,
        applicationId: claimsTable.applicationId,
        vsnr: claimsTable.vsnr,
        claimType: claimsTable.claimType,
        handlingRoute: claimsTable.handlingRoute,
        lateSpouse: claimsTable.lateSpouse,
        bavContractReference: claimsTable.bavContractReference,
        drvRefundReceived: claimsTable.drvRefundReceived,
        lawFirmRef: claimsTable.lawFirmRef,
        lawFirmCaseState: claimsTable.lawFirmCaseState,
        lawFirmAssignedAt: claimsTable.lawFirmAssignedAt,
        submittedAt: claimsTable.submittedAt,
        pdfS3Key: claimsTable.pdfS3Key,
        updatedAt: claimsTable.updatedAt,
        lawFirmSubmittedAt: claimsTable.lawFirmSubmittedAt,
        lawFirmReleasedAt: claimsTable.lawFirmReleasedAt,
        lawFirmDownloadedAt: claimsTable.lawFirmDownloadedAt,
        lawFirmSubmissionSavedAt: claimsTable.lawFirmSubmissionSavedAt,
        lawFirmRereleasedUntil: claimsTable.lawFirmRereleasedUntil,
        submissionPackS3Key: claimsTable.submissionPackS3Key,
        submissionHold: claimsTable.submissionHold,
        lawFirmStoppedAt: claimsTable.lawFirmStoppedAt,
        // Nested, or the select drops the table names inside.
        ended: sql<EndedState | null>`${endedState}`,
      })
      .from(claimsTable)
      .where(whereClause)
      .orderBy(desc(claimsTable.lawFirmAssignedAt), desc(claimsTable.createdAt))
      .limit(limit)
      .offset(offset);
    const originals = await firmOriginals(rows.map((r) => r.id));
    const insured = new Map(
      (await withSurvivorPacks(rows)).map((r) => [r.id, r])
    );

    // As `outdatedStop`, in one go for the page.
    const outdated = await packsOutOfDate(
      rows
        .filter(
          (r) => !r.ended && r.submissionPackS3Key && !r.lawFirmSubmittedAt
        )
        .map((r) => r.id)
    );
    return {
      claims: rows.map((r) => ({
        id: r.id,
        originals: originals.get(r.id) ?? null,
        claimantName: claimantName(r),
        status: r.status,
        pensionType: r.pensionType,
        caseType: resolveCaseType(r),
        caseTypeLabel: caseTypeLabel(resolveCaseType(r)),
        caseIdentifier: caseIdentifier(insured.get(r.id) ?? r),
        bavRoute: bavRoute(r.drvRefundReceived),
        lawFirmRef: r.lawFirmRef,
        caseState: (r.lawFirmCaseState ?? 'new') as LawFirmCaseState,
        assignedAt: r.lawFirmAssignedAt,
        submittedAt: r.submittedAt,
        packageReady: !!r.pdfS3Key,
        blocked: firmBlock(r.ended, r.lawFirmSubmittedAt),
        onHold:
          (!!r.submissionHold && !r.lawFirmSubmittedAt) ||
          isStopped(r) ||
          outdated.has(r.id),
        releasedAt: r.lawFirmReleasedAt,
        downloadedAt: r.lawFirmDownloadedAt,
        packFrozen: !!r.submissionPackS3Key,
        firmSubmittedAt: r.lawFirmSubmittedAt,
        availableUntil: firmAccessUntil(r),
        updatedAt: r.updatedAt,
      })),
      total: countRow?.value ?? 0,
      page,
      limit,
    };
  }

  /**
   * Full claim row, only if it is in the firm's scope. `visibleOnly`
   * additionally applies the release/submission visibility rule (case
   * screen and all downloads); recording an event and uploading
   * correspondence keep the wider scope.
   */
  static async getClaimRowForFirm(
    firmId: string,
    claimId: string,
    opts: { visibleOnly?: boolean } = {}
  ) {
    const scope = opts.visibleOnly
      ? firmVisibleScope(firmId)
      : firmClaimScope(firmId);
    const [row] = await db
      .select()
      .from(claimsTable)
      .where(and(scope, eq(claimsTable.id, claimId)))
      .limit(1);
    return row ?? null;
  }

  private static async endedStateOf(
    claimId: string,
    client: any = db
  ): Promise<EndedState | null> {
    const [row] = await client
      .select({ ended: sql<EndedState | null>`${endedState}` })
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .limit(1);
    return row?.ended ?? null;
  }

  /** The same rule for many claims at once (services/closed-cases.ts). */
  static async endedStates(
    claimIds: string[]
  ): Promise<Map<string, EndedState>> {
    const rows = await db
      .select({
        id: claimsTable.id,
        ended: sql<EndedState | null>`${endedState}`,
      })
      .from(claimsTable)
      .where(inArray(claimsTable.id, claimIds));
    return new Map(
      rows.flatMap((r) => (r.ended ? [[r.id, r.ended] as const] : []))
    );
  }

  /**
   * On hold before the posting: no pack and no copy, also not the ones
   * already built (launch handover, ch. 03). What was posted stays
   * available for its 24 hours. Asked again on every use of a link.
   */
  private static holdStop(claim: ClaimRow): string | null {
    return (claim.submissionHold && !claim.lawFirmSubmittedAt) ||
      isStopped(claim)
      ? `${FIRM_BLOCK_TEXT} ATLAES has put this case on hold.`
      : null;
  }

  /**
   * An ended claim gives the firm no pack any more, before or after it
   * recorded the posting; only a re-release by ATLAES does.
   */
  private static downloadStop(
    claim: ClaimRow,
    ended: EndedState | null,
    now = new Date()
  ): string | null {
    if (!ended) return null;
    const until = claim.lawFirmRereleasedUntil;
    if (claim.lawFirmSubmittedAt && until && until > now) return null;
    return `${FIRM_BLOCK_TEXT} ${FIRM_BLOCK_REASONS[ended]}.`;
  }

  /**
   * A file link opened again: is the case still open to the firm? A pack
   * link opens the current pack or copy only, not a replaced version.
   */
  static async fileStillOpen(
    firmId: string,
    claimId: string,
    /** Storage key when it is a link of the pack or its copy. */
    packKey: string | null
  ): Promise<boolean> {
    const claim = await this.getClaimRowForFirm(firmId, claimId, {
      visibleOnly: true,
    });
    if (!claim || claim.status === 'draft') return false;
    if (packKey === null) return true;
    return (
      [claim.submissionPackS3Key, claim.copyPdfS3Key].includes(packKey) &&
      !this.holdStop(claim) &&
      !(await this.outdatedStop(claim)) &&
      !this.downloadStop(claim, await this.endedStateOf(claimId)) &&
      (packKey !== claim.submissionPackS3Key ||
        (!(await a1002RanOut(claim)) && (await packLinkStands(claim))))
    );
  }

  /**
   * "Recheck at actual dispatch, including after a delay" (launch handover
   * v1.2): the pack of a case that is not posted is not handed out once the
   * recorded certification date is too old. Staff get one task; nobody
   * writes to the firm.
   */
  private static async oldA1002Stop(claim: ClaimRow): Promise<string | null> {
    if (!(await a1002RanOut(claim))) return null;
    await recheckA1002(claim.id);
    return A1002_RAN_OUT;
  }

  /** A pack the firm has, made from details that changed since. */
  private static async outdatedStop(
    claim: Pick<ClaimRow, 'id' | 'submissionPackS3Key' | 'lawFirmSubmittedAt'>,
    exec: any = db
  ): Promise<string | null> {
    return claim.submissionPackS3Key &&
      !claim.lawFirmSubmittedAt &&
      (await packOutOfDate(claim.id, exec))
      ? (await isSwitchedOff(claim.id, exec))
        ? PACKS_SWITCHED_OFF
        : PACK_OUT_OF_DATE
      : null;
  }

  /** The same when the firm is told so: staff get their tasks. */
  private static async refusedAsOutdated(
    claim: ClaimRow
  ): Promise<string | null> {
    const outdated = await this.outdatedStop(claim);
    if (outdated) await tellStaff(claim.id);
    return outdated;
  }

  /**
   * What the firm sees on the case screen. No bank account beyond a mask,
   * and nothing of the payout for a person without the payout right.
   */
  static async getCaseDetailForFirm(
    firmId: string,
    claimId: string,
    rights: LawFirmRights
  ) {
    const found = await this.getClaimRowForFirm(firmId, claimId, {
      visibleOnly: true,
    });
    if (!found || found.status === 'draft') return null;
    const claim = await withSurvivorPack(found);
    const gate = downloadGate({
      releasedAt: claim.lawFirmReleasedAt,
      firmSubmittedAt: claim.lawFirmSubmittedAt,
      submissionSavedAt: claim.lawFirmSubmissionSavedAt,
      rereleasedUntil: claim.lawFirmRereleasedUntil,
      lawFirmRef: claim.lawFirmRef,
    });
    const ended = await this.endedStateOf(claimId);
    const stop = this.downloadStop(claim, ended);
    const outdated = ended ? null : await this.refusedAsOutdated(claim);
    const refused =
      stop ??
      this.holdStop(claim) ??
      outdated ??
      (await this.oldA1002Stop(claim)) ??
      (await unsignedStop(claim)) ??
      (await firmStop(claim));
    const hold = isStopped(claim) ? await openCorrectionHold(claimId) : null;
    // Only DRV refunds have a DRV pack; VBL and bAV cases bring their own
    // package (L203 / Abfindung letters).
    const drv =
      resolveCaseType(claim) === 'drv_refund'
        ? drvPackClientFromClaim(claim)
        : null;

    // The page says that ATLAES knows about missing data: make it so.
    const missingData = drv?.missing ?? [];
    const missingDataReported =
      missingData.length > 0 &&
      !stop &&
      !claim.submissionPackS3Key &&
      !claim.lawFirmSubmittedAt &&
      (await this.reportMissingData(claim, missingData));

    // DRV letters go through the Posteingang; the case shows none of them.
    const gpr = resolveCaseType(claim) === 'drv_refund';
    const caseLetters = !gpr;
    const correspondence =
      rights.letters && caseLetters
        ? await this.listCorrespondence(claimId, {
            hidePayoutDocuments: !rights.payouts,
          })
        : [];
    const [events, userInfo, downloads, packDocuments, packVersion] =
      await Promise.all([
        this.listCaseEvents(
          claimId,
          rights.letters && rights.payouts && caseLetters
            ? {}
            : { lettersShown: correspondence.map((c) => c.id) }
        ),
        ClaimsApplicationService.getClaimUserInfo(claimId),
        this.listPackDownloads(firmId, claimId),
        this.packDocuments(claim),
        PackVersionsService.currentNumber(claimId, claim.submissionPackS3Key),
      ]);

    return {
      claim: {
        id: claim.id,
        status: claim.status,
        pensionType: claim.pensionType,
        caseType: resolveCaseType(claim),
        caseTypeLabel: caseTypeLabel(resolveCaseType(claim)),
        caseIdentifier: caseIdentifier(claim),
        caseState: (claim.lawFirmCaseState ?? 'new') as LawFirmCaseState,
        lawFirmRef: claim.lawFirmRef,
        payoutTarget: rights.payouts ? claim.payoutTarget : null,
        assignedAt: claim.lawFirmAssignedAt,
        downloadedAt: claim.lawFirmDownloadedAt,
        firmSubmittedAt: claim.lawFirmSubmittedAt,
        submissionChannel: claim.lawFirmSubmissionChannel,
        responseAt: claim.lawFirmResponseAt,
        closedAt: claim.lawFirmClosedAt,
        submittedAt: claim.submittedAt,
        packageReady: !!claim.pdfS3Key,
        copyReady: !!claim.copyPdfS3Key,
        visibility: visibilityOf(claim),
        releasedAt: claim.lawFirmReleasedAt,
        rereleasedUntil: claim.lawFirmRereleasedUntil,
        submissionSavedAt: claim.lawFirmSubmissionSavedAt,
        redownloadUntil: redownloadUntil(claim.lawFirmSubmissionSavedAt),
        availableUntil: firmAccessUntil(claim),
        submissionDeadline: claim.lawFirmDownloadedAt
          ? submissionDeadline(claim.lawFirmDownloadedAt)
          : null,
        aktenzeichenValid: isValidAktenzeichen(claim.lawFirmRef),
        /** Another open case of the firm carries the same one. */
        aktenzeichenDuplicate: await this.referenceInUse(
          firmId,
          claimId,
          claim.lawFirmRef
        ),
        blocked: firmBlock(ended, claim.lawFirmSubmittedAt),
        packStopped: !!stop,
        onHold:
          (!!claim.submissionHold && !claim.lawFirmSubmittedAt) ||
          isStopped(claim) ||
          !!outdated,
        /** On hold after a download; a posting can still be recorded. */
        dataCheck: isStopped(claim) || !!outdated,
        /** Not of an out-of-date pack: the firm tells ATLAES the date. */
        postingOpen:
          !postingRefused(hold, !!ended) && (isStopped(claim) || !outdated),
        /** Resumed after an earlier download: that copy is not valid. */
        dataCorrected:
          !isStopped(claim) &&
          !claim.lawFirmSubmittedAt &&
          !ended &&
          gpr &&
          (await mustDownloadAgain(claimId)),
        download: refused
          ? { allowed: false as const, reason: refused }
          : gate.ok
            ? { allowed: true as const }
            : { allowed: false as const, reason: gate.reason },
        pack: {
          frozen: !!claim.submissionPackS3Key,
          /** Sent back with the posting date: this version was posted. */
          version: packVersion,
          generatedAt: claim.submissionPackGeneratedAt,
          manifest: (claim.submissionPackManifest ??
            null) as PackManifest | null,
          documents: packDocuments,
          missingData,
          missingDataReported,
        },
        /** Two papers on paper (ch. 03); null: not needed. */
        originals: (await firmOriginals([claimId])).get(claimId) ?? null,
        copyFields: caseCopyFieldsFor(claim),
        copyBlock: caseCopyBlockFor(claim),
        claimant: {
          name: claimantName(claim),
          salutation: claim.salutation,
          firstName: claim.firstName,
          lastName: claim.lastName,
          dateOfBirth: claim.dateOfBirth,
          nationality: claim.nationality,
          // The GPR screen shows neither, so they are not sent.
          email: gpr ? null : (userInfo?.email ?? null),
          address: {
            line1: claim.currentAddressLine1,
            line2: claim.currentAddressLine2,
            city: claim.currentCity,
            postalCode: claim.currentPostalCode,
            country: claim.currentCountry,
          },
          germanAddress: {
            street: claim.germanStreet,
            postalCode: claim.germanPostalCode,
            city: claim.germanCity,
            moveOutDate: claim.moveOutDate,
          },
          taxId: gpr ? null : claim.taxId,
          ibanMasked: rights.payouts ? maskIban(claim.iban) : null,
          accountHolderName: rights.payouts ? claim.accountHolderName : null,
        },
        bav: {
          route: bavRoute(claim.drvRefundReceived),
          employerName: claim.employerName,
          employmentEndDate: claim.employmentEndDate,
          providerName: claim.bavProviderName,
          durchfuehrungsweg: claim.bavDurchfuehrungsweg,
          contractReferenceLabel: claim.bavContractReferenceLabel,
          contractReference: claim.bavContractReference,
          drvOffice: claim.drvOffice,
          drvDecisionDate: claim.drvDecisionDate,
          statementType: claim.bavStatementType,
          statementDate: claim.bavStatementDate,
          benefitForm: claim.bavBenefitForm,
          benefitAmount: claim.bavBenefitAmount,
          addresseeType: claim.bavAddresseeType,
          recipient: {
            name: claim.bavRecipientName,
            department: claim.bavRecipientDepartment,
            street: claim.bavRecipientStreet,
            postalCode: claim.bavRecipientPostalCode,
            city: claim.bavRecipientCity,
            ref: claim.bavRecipientRef,
          },
        },
      },
      correspondence,
      events: gpr ? firmEventTimes(events) : events,
      downloads: downloads.entries,
      downloadsTotal: downloads.total,
    };
  }

  /**
   * Presigned URL for the package or the copy print. The first package
   * download moves the case to 'downloaded'.
   */
  static async getDownloadForFirm(
    firmId: string,
    claimId: string,
    userId: string,
    kind: 'package' | 'copy',
    ip: string | null = null
  ): Promise<{ downloadUrl: string | null; fileName: string } | null> {
    const claim = await this.getClaimRowForFirm(firmId, claimId, {
      visibleOnly: true,
    });
    if (!claim || claim.status === 'draft') return null;
    const refuseStopped = async (row: ClaimRow) => {
      const stop =
        this.downloadStop(row, await this.endedStateOf(claimId)) ??
        this.holdStop(row) ??
        (await this.refusedAsOutdated(row));
      if (stop) throw new Error(`Invalid download: ${stop}`);
    };
    await refuseStopped(claim);
    if (kind === 'package') {
      const refused =
        (await this.oldA1002Stop(claim)) ?? (await unsignedStop(claim));
      if (refused) throw new Error(`Invalid download: ${refused}`);
    }

    let key: string | null;
    let fileName: string;
    if (kind === 'package') {
      const gate = downloadGate({
        releasedAt: claim.lawFirmReleasedAt,
        firmSubmittedAt: claim.lawFirmSubmittedAt,
        submissionSavedAt: claim.lawFirmSubmissionSavedAt,
        rereleasedUntil: claim.lawFirmRereleasedUntil,
        lawFirmRef: claim.lawFirmRef,
      });
      if (!gate.ok) throw new Error(`Invalid download: ${gate.reason}`);
      key = await this.ensureSubmissionPack(claim, userId);
      fileName = submissionPackFileName(
        claim.lawFirmRef!,
        claim.lastName,
        claim.firstName
      );
    } else {
      key = claim.copyPdfS3Key;
      const name =
        claimantName(claim)?.replace(/\s+/g, '_') ?? claim.id.slice(0, 8);
      fileName = `Kopie_${name}.pdf`;
    }
    if (!key) return null;

    const downloadUrl = await getPresignedUrl(
      key,
      LAW_FIRM_DOWNLOAD_URL_TTL_SECONDS
    );

    // Not a download yet: that is logged when the link is opened
    // (recordPackDownload), with the Aktenzeichen noted here.
    await db.insert(auditLogs).values({
      userId,
      action: LINK_ISSUED,
      resource: 'claim',
      resourceId: claimId,
      details: { firmId, kind, s3Key: key, ip, lawFirmRef: claim.lawFirmRef },
      ipAddress: ip?.slice(0, 45) ?? null,
    });

    if (kind === 'package') {
      // Ended, on hold, replaced or taken back while the pack was built: do
      // not hand it out.
      const still = await this.getClaimRowForFirm(firmId, claimId, {
        visibleOnly: true,
      });
      if (!still) return null;
      await refuseStopped(still);
      // Under the lock: a pack replaced now is not handed out, and whoever
      // replaces it later sees that the firm has it.
      await db.transaction(async (tx: any) => {
        const [now] = await tx
          .select({ key: claimsTable.submissionPackS3Key })
          .from(claimsTable)
          .where(eq(claimsTable.id, claimId))
          .for('update');
        if (now?.key !== key) throw new PackFilesChanged();
        await PackVersionsService.markDownloaded(tx, claimId, key);
        await tx
          .update(claimsTable)
          .set({ lawFirmDownloadedAt: new Date() })
          .where(
            and(
              eq(claimsTable.id, claimId),
              isNull(claimsTable.lawFirmDownloadedAt)
            )
          );
      });
    }
    if (
      kind === 'package' &&
      ((claim.lawFirmCaseState ?? 'new') === 'new' ||
        !claim.lawFirmDownloadedAt)
    ) {
      await this.recordCaseEvent(firmId, claimId, userId, {
        event: 'downloaded',
      }).catch((error) =>
        logger.warn('Auto download event failed', {
          claimId,
          error: error instanceof Error ? error.message : String(error),
        })
      );
    }

    return { downloadUrl, fileName };
  }

  /**
   * The file behind a pack link was served: logged with user, time and IP
   * (portal brief), each time. Links of anything else are left alone.
   */
  static async recordPackDownload(
    by: { userId: string; firmId: string; claimId: string },
    s3Key: string,
    ip: string | null
  ): Promise<void> {
    const [issued] = await db
      .select({ details: auditLogs.details })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, LINK_ISSUED),
          eq(auditLogs.resourceId, by.claimId),
          eq(auditLogs.userId, by.userId),
          sql`${auditLogs.details}->>'s3Key' = ${s3Key}`
        )
      )
      .orderBy(desc(auditLogs.createdAt))
      .limit(1);
    if (!issued) return;
    const [user] = await db
      .select({ role: users.role })
      .from(users)
      .where(eq(users.id, by.userId))
      .limit(1);
    await db.insert(auditLogs).values({
      userId: by.userId,
      action: PACK_DOWNLOADED,
      resource: 'claim',
      resourceId: by.claimId,
      details: { ...(issued.details as object), ip, role: user?.role },
      ipAddress: ip?.slice(0, 45) ?? null,
    });
  }

  /**
   * The firm's latest downloads of the pack, newest first. Before
   * LINK_ISSUED existed, the row was written when the link was handed out;
   * those rows are the only record of that time and are listed as well.
   *
   * The firm sees no address of ATLAES staff. The role counts as it was at
   * the download: removing a member takes the role away (removeMember), and
   * their downloads must not turn into ones by ATLAES. Rows without it go by
   * the role of today.
   */
  private static async listPackDownloads(
    firmId: string,
    claimId: string
  ): Promise<{ entries: PackDownloadEntry[]; total: number }> {
    const rows = await db
      .select({
        id: auditLogs.id,
        createdAt: auditLogs.createdAt,
        by: sql<string>`case when coalesce(${auditLogs.details}->>'role', ${users.role}) = 'law_firm' then ${users.email} else 'ATLAES' end`,
        lawFirmRef: sql<string | null>`${auditLogs.details}->>'lawFirmRef'`,
        total: sql<number>`(count(*) over ())::int`,
      })
      .from(auditLogs)
      .leftJoin(users, eq(users.id, auditLogs.userId))
      .where(
        and(
          eq(auditLogs.action, PACK_DOWNLOADED),
          eq(auditLogs.resourceId, claimId),
          sql`${auditLogs.details}->>'firmId' = ${firmId}`,
          sql`${auditLogs.details}->>'kind' = 'package'`
        )
      )
      .orderBy(desc(auditLogs.createdAt))
      .limit(PACK_DOWNLOADS_SHOWN);
    return {
      entries: rows.map(({ total: _total, ...entry }) => entry),
      total: rows[0]?.total ?? 0,
    };
  }

  /**
   * What the pack contains: the built one's own list, else what the next
   * download builds from the data and uploads of now. Null when that is not
   * known: data missing, or a package without a list (bAV, VBL).
   */
  private static async packDocuments(
    claim: ClaimRow
  ): Promise<Pick<PackDocument, 'key' | 'label'>[] | null> {
    if (claim.submissionPackS3Key) {
      const manifest =
        claim.submissionPackManifest as Partial<PackManifest> | null;
      return manifest?.documents ?? null;
    }
    if (resolveCaseType(claim) !== 'drv_refund') return null;
    const { client } = drvPackClientFromClaim(await withSurvivorPack(claim));
    if (!client) return null;
    const files = await this.latestAttachments(claim.id);
    const has = (role: string) => {
      const file = files.get(role);
      return !!file && attachmentUsable(file.fileType);
    };
    return packDocumentsFor({
      a1002Language: a1002LanguageForResidence(client.residenceIso),
      replyType: client.survivor
        ? 'none'
        : replyTypeFor(client.citizenshipIso, client.germanContributionMonths),
      certifiedA1002: has('certified_id_form'),
      abmeldung: has('abmeldung'),
      payslip: has('payslip'),
      idCopy: has('passport'),
      extras: client.survivor ? survivorEnclosureLabels(has) : undefined,
      ...(await formNameFor(claim)),
    });
  }

  /**
   * Returns the frozen submission pack key, generating and storing the
   * pack on first download. bAV cases reuse the existing letter package
   * (regenerated with the AZ, then frozen under its own key); DRV refund
   * cases build the DRV pack from the claim data and attached documents.
   */
  static async ensureSubmissionPack(
    claim: ClaimRow,
    userId: string,
    /** Once more when a file was replaced while the pack was built. */
    retry = true
  ): Promise<string | null> {
    // Route isolation (direct spec 29 Oct 2026): a direct client
    // submission never reaches the firm, not even through a stale pack.
    const manifestRoute = (
      claim.submissionPackManifest as { route?: string } | null
    )?.route;
    if (claim.handlingRoute !== 'law_firm' || manifestRoute === 'direct') {
      throw new Error(
        'Invalid download: the case is not routed via the law firm'
      );
    }
    if (claim.submissionPackS3Key) {
      const outdated = await this.outdatedStop(claim);
      if (outdated) throw new Error(`Invalid download: ${outdated}`);
      if (await packStillFits(claim)) return claim.submissionPackS3Key;
      const { held, kept } = await this.resetSubmissionPack(
        claim.id,
        null,
        PACK_CHANGED
      );
      if (held)
        throw new Error(
          `Invalid download: ${FIRM_BLOCK_TEXT} ATLAES has put this case on hold.`
        );
      // Posted or ended since the questions above.
      if (kept)
        throw new Error(
          'Invalid download: the case changed at the same moment; reload it and try again'
        );
    }
    this.refuseNewPackIfPosted(claim);
    if (resolveCaseType(claim) === 'drv_refund') {
      const { missing } = drvPackClientFromClaim(await withSurvivorPack(claim));
      if (missing.length) {
        const told = await this.reportMissingData(claim, missing);
        throw new Error(
          `Invalid download: case data incomplete for the DRV pack (${missing.join(', ')})${told ? '; ATLAES has been informed' : ''}`
        );
      }
    }
    const generatedAt = new Date();
    const key = submissionPackKey(claim.id, generatedAt);
    const files = await this.filesInPack(claim);
    const built = await this.buildPack(claim, userId, {
      aktenzeichen: claim.lawFirmRef!,
      date: generatedAt,
      preview: false,
    });
    if (!built) return null;
    const { bytes } = built;
    const manifest =
      resolveCaseType(claim) === 'drv_refund'
        ? { ...(built.manifest as object), content: await packContent(claim) }
        : built.manifest;

    await uploadFile(key, Buffer.from(bytes), 'application/pdf');
    let current: string;
    try {
      current = await db.transaction((tx: any) =>
        this.storePack(tx, claim, userId, {
          key,
          manifest,
          generatedAt,
          files,
        })
      );
    } catch (error) {
      await this.dropUnusedPack(key);
      if (error instanceof PackFilesChanged && retry) {
        const now = await this.getClaimRow(claim.id);
        if (now) return this.ensureSubmissionPack(now, userId, false);
      }
      throw error;
    }
    if (current !== key) {
      await this.dropUnusedPack(key);
      return current;
    }
    if (
      (manifest as Partial<PackManifest>).warnings?.includes(
        AKTENZEICHEN_CUT_WARNING
      )
    )
      await this.notifyOpsOnce(claim, 'reference_cut', claim.lawFirmRef!, {
        subject: `Aktenzeichen too long for the V0901: ${claimantName(claim) ?? claim.id.slice(0, 8)}`,
        summary: 'The Aktenzeichen of the law firm does not fit into the V0901',
        detailLines: [
          `Aktenzeichen: ${claim.lawFirmRef}`,
          AKTENZEICHEN_CUT_WARNING,
        ],
      });
    return key;
  }

  /**
   * Makes a pack just built the current one, as a new version. Not when the
   * case was stopped, taken back or given another Aktenzeichen meanwhile.
   * Returns the key of the current pack: that of a colleague when they
   * were faster.
   */
  private static async storePack(
    tx: any,
    claim: ClaimRow,
    userId: string,
    pack: {
      key: string;
      manifest: unknown;
      generatedAt: Date;
      /** The claim's files when the build began. */
      files: string | null;
    }
  ): Promise<string> {
    const [now]: ClaimRow[] = await tx
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claim.id))
      .for('update');
    if (now?.lawFirmRef !== claim.lawFirmRef)
      throw new Error(
        'Invalid download: the Aktenzeichen changed at the same moment; reload the case and try again'
      );
    if (
      now.handlingRoute !== 'law_firm' ||
      (claim.lawFirmReleasedAt && !now.lawFirmReleasedAt)
    )
      throw new Error('Invalid download: the case is not released to the firm');
    const stop =
      this.downloadStop(now, await this.endedStateOf(claim.id, tx)) ??
      this.holdStop(now);
    if (stop) throw new Error(`Invalid download: ${stop}`);
    await refuseUnsignedPack(tx, now);
    if (now.submissionPackS3Key) {
      const outdated = await this.outdatedStop(now, tx);
      if (outdated) throw new Error(`Invalid download: ${outdated}`);
      return now.submissionPackS3Key;
    }
    this.refuseNewPackIfPosted(now);
    // Changed while the pack was built.
    if (await signaturesMissing(claim.id, tx))
      throw new Error(SIGNATURE_WAITED_FOR);
    const { content } = (pack.manifest ?? {}) as {
      content?: Record<string, string>;
    };
    if (!(await sameAsBuilt(content, now)))
      throw new Error(
        'Invalid download: the pack changed at the same moment; reload the case and try again'
      );
    // Whoever replaces a file locks the claim first (pack-discard.ts).
    if ((await this.filesInPack(claim, tx)) !== pack.files)
      throw new PackFilesChanged();
    await refuseOtherForm(tx, now, pack.manifest);
    // Last: it writes the rule's answer down.
    await keepOriginalsWithPack(tx, now, pack.manifest);
    await tx
      .update(claimsTable)
      .set({
        submissionPackS3Key: pack.key,
        submissionPackGeneratedAt: pack.generatedAt,
        submissionPackManifest: pack.manifest,
        updatedAt: pack.generatedAt,
      })
      .where(eq(claimsTable.id, claim.id));
    // Nothing, unless the key was cleared without a record.
    await PackVersionsService.supersede(tx, claim.id, {
      reason: 'pack_reset',
      actorId: null,
    });
    await PackVersionsService.record(tx, {
      claimId: claim.id,
      lawFirmId: now.lawFirmId,
      s3Key: pack.key,
      lawFirmRef: now.lawFirmRef,
      manifest: pack.manifest,
      generatedAt: pack.generatedAt,
      generatedBy: userId,
    });
    return pack.key;
  }

  /**
   * Which files the claim has now, to see that none was replaced while its
   * pack was built. Null for the services whose build stores files itself.
   */
  private static async filesInPack(
    claim: ClaimRow,
    exec: any = db
  ): Promise<string | null> {
    if (resolveCaseType(claim) !== 'drv_refund') return null;
    const rows: { role: string; id: string }[] = await exec
      .select({
        role: claimDocuments.documentRole,
        id: claimDocuments.documentId,
      })
      .from(claimDocuments)
      .where(eq(claimDocuments.claimId, claim.id));
    return rows
      .map((r) => `${r.role}:${r.id}`)
      .sort()
      .join();
  }

  /** What was posted is fixed: no other pack for it (handover, ch. 03). */
  private static refuseNewPackIfPosted(claim: ClaimRow): void {
    if (claim.lawFirmSubmittedAt && resolveCaseType(claim) === 'drv_refund')
      throw new Error(
        'Invalid download: the application was already posted and its pack is not on file; please contact ATLAES'
      );
  }

  /** A pack nobody ever got: its file is not kept. */
  private static async dropUnusedPack(key: string): Promise<void> {
    await deleteFile(key).catch((error) =>
      logger.warn('Unused pack file not deleted', {
        key,
        error: error instanceof Error ? error.message : String(error),
      })
    );
  }

  /** ATLAES has to complete the case data before the firm gets a pack. */
  private static reportMissingData(
    claim: ClaimRow,
    missing: string[]
  ): Promise<boolean> {
    const name = claimantName(claim) ?? claim.id.slice(0, 8);
    return this.notifyOpsOnce(
      claim,
      'data_missing',
      [...missing].sort().join(', '),
      {
        subject: `Law firm cannot download the pack: ${name}`,
        summary: `Case data is missing for the submission pack of ${name}`,
        detailLines: [
          `Missing: ${missing.join(', ')}.`,
          'The case is released to the law firm, but the pack cannot be built until the data is complete.',
        ],
      }
    );
  }

  /**
   * Internal notice, once per case, kind and `key`, however often the firm
   * opens the case or clicks. One audit-log row per notice keeps its state;
   * a failed one is tried again after an hour at the earliest, and without
   * an address (OPS_NOTIFICATION_EMAIL) not before there is one.
   *
   * True only when the notice has verifiably gone out, now or before. The
   * request waits OPS_NOTICE_WAIT_MS for that at most; a slower mail goes
   * on by itself. Never throws, never goes to the firm.
   */
  private static async notifyOpsOnce(
    claim: ClaimRow,
    kind: 'data_missing' | 'reference_cut',
    key: string,
    mail: { subject: string; summary: string; detailLines: string[] }
  ): Promise<boolean> {
    const action = `law_firm_notice_${kind}`;
    const failed = (error: unknown) => {
      logger.error('Law firm: internal notice failed', {
        claimId: claim.id,
        kind,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    };
    try {
      const mine: { told: boolean } | { id: string; details: OpsNoticeState } =
        await db.transaction(async (tx: any) => {
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtextextended(${`${action}:${claim.id}`}, 0))`
          );
          const [log] = await tx
            .select({ id: auditLogs.id, details: auditLogs.details })
            .from(auditLogs)
            .where(
              and(
                eq(auditLogs.resourceId, claim.id),
                eq(auditLogs.action, action),
                sql`${auditLogs.details}->>'key' = ${key}`
              )
            )
            .limit(1);
          const last = log?.details as OpsNoticeState | undefined;
          if (last?.state === 'sent') return { told: true };
          const hasAddress = !!env.OPS_NOTIFICATION_EMAIL;
          if (last && !hasAddress) return { told: false };
          if (
            last &&
            last.state !== 'no_address' &&
            Date.now() - Date.parse(last.triedAt) < OPS_NOTICE_RETRY_MS
          )
            return { told: false };
          const details: OpsNoticeState = {
            key,
            state: hasAddress ? 'sending' : 'no_address',
            triedAt: new Date().toISOString(),
          };
          const [row] = log
            ? await tx
                .update(auditLogs)
                .set({ details })
                .where(eq(auditLogs.id, log.id))
                .returning({ id: auditLogs.id })
            : await tx
                .insert(auditLogs)
                .values({
                  action,
                  resource: 'claim',
                  resourceId: claim.id,
                  details,
                })
                .returning({ id: auditLogs.id });
          return hasAddress ? { id: row.id, details } : { told: false };
        });
      if ('told' in mine) return mine.told;
      const sending = sendOpsLawFirmActivityEmail({
        brand: mailBrandForClaim(claim),
        ...mail,
        claimUrl: adminClaimUrl(claim.id),
      })
        .catch(() => false)
        .then(async (sent) => {
          const details: OpsNoticeState = {
            ...mine.details,
            state: sent ? 'sent' : 'failed',
          };
          await db
            .update(auditLogs)
            .set({ details })
            .where(eq(auditLogs.id, mine.id));
          return sent;
        })
        .catch(failed);
      let timer: NodeJS.Timeout | undefined;
      const tooSlow = new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), OPS_NOTICE_WAIT_MS);
      });
      return await Promise.race([sending, tooSlow]).finally(() =>
        clearTimeout(timer)
      );
    } catch (error) {
      return failed(error);
    }
  }

  /**
   * Another open case of the firm carries this Aktenzeichen. Allowed, but
   * the firm is told: money and letters are then not matched by it.
   * Compared like the matcher does: letters and digits only.
   */
  private static async referenceInUse(
    firmId: string,
    claimId: string,
    ref: string | null
  ): Promise<boolean> {
    if (!ref?.trim()) return false;
    const plain = (v: unknown) =>
      sql`trim(upper(regexp_replace(${v}, '[^[:alnum:]]+', ' ', 'g')))`;
    const [other] = await db
      .select({ id: claimsTable.id })
      .from(claimsTable)
      .where(
        and(
          firmClaimScope(firmId),
          ne(claimsTable.id, claimId),
          sql`${endedState} is null`,
          sql`${plain(claimsTable.lawFirmRef)} = ${plain(sql`${ref}::text`)}`
        )
      )
      .limit(1);
    return !!other;
  }

  /**
   * The bytes the firm downloads: the bAV letter package (regenerated as
   * the LAW variant), the VBL L203 package, or the DRV pack built from the
   * claim data and the client's uploads. `preview` (ATLAES check) never
   * regenerates or stores anything.
   */
  static async buildPack(
    claim: ClaimRow,
    userId: string,
    opts: {
      aktenzeichen: string;
      date: Date;
      preview: boolean;
      /** Goes out although it is built like a preview: nothing may lack. */
      complete?: boolean;
      /** A full second application (services/refilings). */
      again?: boolean;
    }
  ): Promise<{
    bytes: Uint8Array;
    manifest: PackManifest | Record<string, unknown>;
  } | null> {
    let bytes: Uint8Array;
    let manifest: PackManifest | Record<string, unknown>;

    if (isBavCashout(claim)) {
      // A preview shows the stored package; only the firm's download
      // regenerates it (LAW variant).
      if (!opts.preview) {
        const { BavLetterPackageService } = await import('./bav-letters');
        try {
          await BavLetterPackageService.generateAndStoreForClaim(
            claim.id,
            userId,
            { asAdmin: true }
          );
        } catch (error) {
          const message =
            error instanceof Error
              ? error.message
              : 'package generation failed';
          throw new Error(`Invalid download: ${message}`);
        }
      }
      const [fresh] = await db
        .select({ pdfS3Key: claimsTable.pdfS3Key })
        .from(claimsTable)
        .where(eq(claimsTable.id, claim.id))
        .limit(1);
      if (!fresh?.pdfS3Key) {
        if (!opts.preview) return null;
        throw new Error(
          'Invalid download: the bAV package has not been generated'
        );
      }
      bytes = new Uint8Array(await downloadFile(fresh.pdfS3Key));
      manifest = { kind: 'bav_letter_package', sourceKey: fresh.pdfS3Key };
    } else if (resolveCaseType(claim) !== 'drv_refund') {
      // VBL refund: the firm gets the L203 package stored at submission
      // (ClaimsApplicationService.dispatchSubmittedClaim), regenerated if
      // it is missing. Not the DRV pack: it needs DRV data a VBL claim
      // never collects.
      let sourceKey = claim.pdfS3Key;
      if (!sourceKey && opts.preview) {
        throw new Error(
          'Invalid download: the claim package has not been generated'
        );
      }
      if (!sourceKey) {
        const { ClaimPdfService } = await import('./claim-pdf');
        try {
          sourceKey = (
            await ClaimPdfService.generateAndStoreForClaim(
              claim.id,
              claim.userId
            )
          ).pdfS3Key;
        } catch (error) {
          const message =
            error instanceof Error
              ? error.message
              : 'package generation failed';
          throw new Error(`Invalid download: ${message}`);
        }
      }
      bytes = new Uint8Array(await downloadFile(sourceKey));
      manifest = { kind: 'vbl_claim_package', sourceKey };
    } else {
      const mapping = drvPackClientFromClaim(await withSurvivorPack(claim));
      if (!mapping.client) {
        throw new Error(
          `Invalid download: case data incomplete for the DRV pack (${mapping.missing.join(', ')})`
        );
      }
      const resolution = resolveCarrierForPack({
        lastOffice: 'UNKNOWN',
        vsnr: mapping.client.vsnr,
        citizenship: mapping.citizenshipIso!,
        residence: mapping.residenceIso!,
      });
      const ownForm = await ownFormFor(claim, {
        preview: opts.preview,
        again: opts.again,
      });
      const docs = await this.loadClaimAttachments(claim.id);
      const enclosures = mapping.client.survivor
        ? await loadSurvivorEnclosures(await this.latestAttachments(claim.id))
        : null;
      if (enclosures?.missing.length && (!opts.preview || opts.complete)) {
        const told =
          !opts.preview &&
          (await this.reportMissingData(
            claim,
            enclosures.missing.map((m) => `${m} (not on file or not readable)`)
          ));
        throw new Error(
          `${missingEnclosures(enclosures.missing)}${told ? '; ATLAES has been informed' : ''}`
        );
      }
      // The client signs the PoA, A1310 and reply slip online (owner,
      // 13 Oct 2026); their signature and its date go into the pack.
      // What the firm gets is built from authorised versions only; the
      // preview shows the missing signature as an empty line.
      if (!opts.preview && (await signaturesMissing(claim.id)))
        throw new Error(SIGNATURE_WAITED_FOR);
      const { signature, signedOn, renewed } =
        await this.loadPackSignatures(claim);
      const originals = await withOriginals(claim, mapping.client);
      const pack = await buildSubmissionPack({
        aktenzeichen: opts.aktenzeichen,
        date: opts.date,
        client: {
          ...mapping.client,
          signaturePng: signature?.png ?? null,
          signedAt: signature?.signedAt ?? null,
        },
        resolution,
        payslipPdf: docs.payslip,
        idCopyPdf: docs.passport,
        abmeldebestaetigungPdf: docs.abmeldung,
        certifiedA1002Pdf: renewed.a1002Missing ? null : docs.certifiedA1002,
        // The crossed-out pages last: they replace whatever is signed.
        renewed: { ...renewed.papers, ...originals?.papers },
        signedOn,
        extraDocuments: enclosures?.documents,
        applicationForm: ownForm,
      });
      if (enclosures?.missing.length)
        pack.manifest.warnings.push(missingEnclosures(enclosures.missing));
      bytes = pack.pdf;
      manifest = {
        ...pack.manifest,
        ...originals?.mark,
        ...(ownForm ? { ownFormId: ownForm.recordId } : {}),
      };
    }

    return { bytes, manifest };
  }

  /**
   * What may stand on the signature lines of a pack, on any route: the
   * online signature, and the papers that must not carry it because the
   * client's details were corrected since. Every pack builder takes both
   * from here. Throws when a new paper cannot be read: the pack must not
   * fall back to the old signature.
   */
  static async loadPackSignatures(claim: Pick<ClaimRow, 'id' | 'signatureId'>) {
    const files = await papersToRenew(claim.id);
    const papers: Partial<
      Record<'a1310' | 'poa' | 'reply', Uint8Array | null>
    > = {};
    for (const key of ['a1310', 'poa', 'reply'] as const) {
      const documentId = files.get(key)?.evidenceDocumentId;
      if (documentId === undefined) continue;
      if (documentId === null) {
        papers[key] = null;
        continue;
      }
      const [row] = await db
        .select({ s3Key: documents.s3Key, fileType: documents.fileType })
        .from(documents)
        .where(eq(documents.id, documentId))
        .limit(1);
      const pdf =
        row &&
        (await attachmentAsPdf(
          new Uint8Array(await downloadFile(row.s3Key)),
          row.fileType
        ));
      if (!pdf)
        throw new Error(
          'Invalid download: a newly signed paper of the client is not readable'
        );
      papers[key] = pdf;
    }
    const signedOn = await signedAgainOn(claim.id);
    // On the direct route every form is signed online.
    const signature = files.has('direct_forms')
      ? null
      : await this.loadClientSignature(claim.signatureId);
    return {
      signature,
      /** Papers signed again, with the day of the new authorisation. */
      signedOn,
      renewed: {
        papers,
        a1002Missing: files.get('a1002')?.evidenceDocumentId === null,
      },
    };
  }

  /**
   * The client's online signature as PNG bytes plus the day it was made.
   * Null when the claim has none or it is not a PNG data URL (the pack then
   * leaves the client signature lines empty).
   */
  static async loadClientSignature(
    signatureId: string | null
  ): Promise<{ png: Uint8Array; signedAt: Date | null } | null> {
    if (!signatureId) return null;
    const [row] = await db
      .select({
        data: signatures.signatureData,
        createdAt: signatures.createdAt,
      })
      .from(signatures)
      .where(eq(signatures.id, signatureId))
      .limit(1);
    const match = row?.data.match(/^data:image\/png;base64,(.+)$/is);
    if (!match) {
      if (row) {
        logger.warn('Client signature is not a PNG data URL; left empty', {
          signatureId,
        });
      }
      return null;
    }
    return {
      png: new Uint8Array(Buffer.from(match[1], 'base64')),
      signedAt: row.createdAt ?? null,
    };
  }

  /** Certificates of a survivor pack that are not there or not readable. */
  static async survivorEnclosuresMissing(claimId: string): Promise<string[]> {
    return (await loadSurvivorEnclosures(await this.latestAttachments(claimId)))
      .missing;
  }

  /** The latest upload of the claim per document role. */
  private static async latestAttachments(claimId: string) {
    const rows = await db
      .select({
        role: claimDocuments.documentRole,
        s3Key: documents.s3Key,
        fileType: documents.fileType,
        createdAt: claimDocuments.createdAt,
        // Set when the client sent it for a request.
        requestId: clientTaskDocuments.customerTaskId,
        round: clientTaskDocumentColumns.round,
        sentAt: clientTaskDocuments.createdAt,
      })
      .from(claimDocuments)
      .innerJoin(documents, eq(documents.id, claimDocuments.documentId))
      .leftJoin(
        clientTaskDocuments,
        and(
          eq(clientTaskDocuments.documentId, documents.id),
          eq(clientTaskDocuments.claimId, claimId)
        )
      )
      .where(eq(claimDocuments.claimId, claimId))
      .orderBy(desc(claimDocuments.createdAt));
    type Row = (typeof rows)[number];
    const get = (role: string): Row | undefined =>
      rows.find((r: Row) => r.role === role);
    return {
      get,
      /** The latest, with what the client sent together with it; in order. */
      all: (role: string): Row[] => {
        const latest = get(role);
        if (!latest?.requestId) return latest ? [latest] : [];
        return rows
          .filter(
            (r: Row) =>
              r.role === role &&
              r.requestId === latest.requestId &&
              r.round === latest.round
          )
          .sort(
            // As the client sent them, whenever they were put in place.
            (a: Row, b: Row) =>
              (a.sentAt?.getTime() ?? 0) - (b.sentAt?.getTime() ?? 0)
          );
      },
    };
  }

  /**
   * Passport, payslip, Abmeldung and the client's certified A1002
   * ('certified_id_form') uploads as PDF bytes (images wrapped); the latest
   * upload per role.
   */
  static async loadClaimAttachments(claimId: string): Promise<{
    passport: Uint8Array | null;
    payslip: Uint8Array | null;
    abmeldung: Uint8Array | null;
    certifiedA1002: Uint8Array | null;
  }> {
    const files = await this.latestAttachments(claimId);
    const out = {
      passport: null as Uint8Array | null,
      payslip: null as Uint8Array | null,
      abmeldung: null as Uint8Array | null,
      certifiedA1002: null as Uint8Array | null,
    };
    const roles = [
      ['passport', 'passport'],
      ['payslip', 'payslip'],
      ['abmeldung', 'abmeldung'],
      ['certified_id_form', 'certifiedA1002'],
    ] as const;
    for (const [role, field] of roles) {
      const row = files.get(role);
      if (!row) continue;
      try {
        // Several files: the client sent the pages one by one.
        const parts = files.all(role);
        const pdfs: Uint8Array[] = [];
        for (const part of parts) {
          const raw = new Uint8Array(await downloadFile(part.s3Key));
          const pdf = await attachmentAsPdf(raw, part.fileType);
          if (pdf) pdfs.push(pdf);
        }
        out[field] = await joinPdfs(pdfs);
      } catch (error) {
        logger.warn('Pack attachment unavailable', {
          claimId,
          role,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return out;
  }

  /**
   * Provider refund pack inputs: the uploaded application form (latest
   * 'provider_form', KVBW) and the extra documents ops attached
   * ('bav_extra', upload order), each as PDF. The file name without its
   * extension is the extra's label in the attachment list.
   */
  static async loadProviderAttachments(claimId: string): Promise<{
    providerForm: Uint8Array | null;
    extras: { label: string; pdf: Uint8Array }[];
  }> {
    const rows = await db
      .select({
        role: claimDocuments.documentRole,
        s3Key: documents.s3Key,
        fileType: documents.fileType,
        fileName: documents.fileName,
        createdAt: claimDocuments.createdAt,
      })
      .from(claimDocuments)
      .innerJoin(documents, eq(documents.id, claimDocuments.documentId))
      .where(eq(claimDocuments.claimId, claimId))
      .orderBy(asc(claimDocuments.createdAt));
    const load = async (row: (typeof rows)[number]) =>
      attachmentAsPdf(
        new Uint8Array(await downloadFile(row.s3Key)),
        row.fileType
      );
    const forms = rows.filter((r) => r.role === 'provider_form');
    const form = forms[forms.length - 1];
    const extras: { label: string; pdf: Uint8Array }[] = [];
    for (const r of rows.filter((x) => x.role === 'bav_extra')) {
      const pdf = await load(r);
      if (pdf)
        extras.push({
          label:
            r.fileName.replace(/\.[A-Za-z0-9]+$/, '').trim() ||
            'Weitere Unterlage',
          pdf,
        });
    }
    return { providerForm: form ? await load(form) : null, extras };
  }

  /** Raw claim row for ops actions (the admin view omits the release columns). */
  private static async getClaimRow(claimId: string): Promise<ClaimRow | null> {
    const [row] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .limit(1);
    return row ?? null;
  }

  /**
   * (Re)release a case to the firm; clears any earlier re-release window.
   * Called by ops and by the assignment at submission (`adminUserId` null).
   */
  static async releaseToFirm(
    claimId: string,
    adminUserId: string | null,
    /** The day the gate checks file_from against (the cron's run). */
    asOf = new Date(),
    /** Automatic release: skip when another run released it meanwhile. */
    opts: { onlyIfUnreleased?: boolean } = {}
  ): Promise<{ releasedAt: Date; skipped?: true }> {
    const claim = await this.getClaimRow(claimId);
    if (!claim) throw new Error('Claim not found');
    if (releasedByPersonOnly(claim)) {
      if (!adminUserId)
        throw new Error('Invalid release: a person has to release this case');
      const r = await releaseByPerson(claimId, adminUserId, asOf);
      if (!r.releasedAt)
        throw new Error(r.message ?? 'Invalid release: not released');
      return {
        releasedAt: r.releasedAt,
        ...(r.alreadyReleased ? { skipped: true as const } : {}),
      };
    }
    const route =
      claim.handlingRoute ?? defaultHandlingRoute(resolveCaseType(claim));
    if (route !== 'law_firm' || !claim.lawFirmId) {
      throw new Error('Invalid release: the case is not routed to a law firm');
    }
    // Hold, ATLAES check and earliest filing date (claim-review-rules).
    const gate = gateInputOf(claim, asOf);
    const block = await releaseBlockOf(claim, asOf);
    if (block) throw new Error(releaseBlockMessage(block, gate));
    const now = new Date();
    const released = await db.transaction(async (tx: any) => {
      // Held or stopped since the gate was checked.
      const [locked] = await tx
        .select({
          lawFirmStoppedAt: claimsTable.lawFirmStoppedAt,
          lawFirmSubmittedAt: claimsTable.lawFirmSubmittedAt,
        })
        .from(claimsTable)
        .where(eq(claimsTable.id, claimId))
        .for('update');
      if (await waitsForFirm(claimId, tx))
        throw new Error(releaseBlockMessage('correction_hold', gate));
      if (await signaturesMissing(claimId, tx))
        throw new Error(releaseBlockMessage('signatures_missing', gate));
      const updated = await tx
        .update(claimsTable)
        .set({
          lawFirmReleasedAt: now,
          lawFirmReleasedBy: adminUserId,
          lawFirmRereleasedUntil: null,
          lawFirmStoppedAt: null,
          updatedAt: now,
        })
        .where(
          opts.onlyIfUnreleased
            ? and(
                eq(claimsTable.id, claimId),
                isNull(claimsTable.lawFirmReleasedAt)
              )
            : eq(claimsTable.id, claimId)
        )
        .returning({ id: claimsTable.id });
      if (updated.length === 0) return false;
      await syncSignatureTask(tx, claimId, adminUserId);
      if (isStopped(locked))
        await askForNextUpdate(
          tx,
          claimId,
          locked.lawFirmStoppedAt,
          adminUserId
        );
      await tx.insert(auditLogs).values({
        userId: adminUserId,
        action: 'law_firm_case_released',
        resource: 'claim',
        resourceId: claimId,
        details: { firmId: claim.lawFirmId },
      });
      return true;
    });
    if (!released) return { releasedAt: now, skipped: true };
    // Client-update engine: drafts the "documents ready" mail (T1) and
    // starts the 7-day posting-date watch. Non-fatal.
    try {
      const { ClientUpdatesService } = await import('./client-updates');
      await ClientUpdatesService.onHandedToLawFirm(claimId, now);
    } catch (error) {
      logger.error('Client-update handoff hook failed', { claimId, error });
    }
    return { releasedAt: now };
  }

  /** Ops: make a submitted case visible again for 24 hours. */
  static async rereleaseToFirm(
    claimId: string,
    adminUserId: string
  ): Promise<{ rereleasedUntil: Date }> {
    const claim = await this.getClaimRow(claimId);
    if (!claim) throw new Error('Claim not found');
    if (!claim.lawFirmReleasedAt) {
      throw new Error('Invalid re-release: the case was never released');
    }
    if (!claim.lawFirmSubmittedAt) {
      throw new Error(
        'Invalid re-release: the case is still visible to the firm'
      );
    }
    const now = new Date();
    const until = rereleaseUntil(now);
    await db.transaction(async (tx: any) => {
      await tx
        .update(claimsTable)
        .set({ lawFirmRereleasedUntil: until, updatedAt: now })
        .where(eq(claimsTable.id, claimId));
      await tx.insert(auditLogs).values({
        userId: adminUserId,
        action: 'law_firm_case_rereleased',
        resource: 'claim',
        resourceId: claimId,
        details: { firmId: claim.lawFirmId, until: until.toISOString() },
      });
    });
    return { rereleasedUntil: until };
  }

  /**
   * Takes a released case out of the firm's portal while ATLAES waits for
   * a correction (claim-review.ts). Refused once the firm saved its
   * submission date. A pack already built is discarded, so the firm gets a
   * fresh one on the next release; the firm is told not to send it.
   */
  static async withdrawRelease(
    claimId: string,
    actorId: string | null,
    reason: string,
    /** Not once the firm has the pack (an ended claim). */
    opts: { onlyIfNotDownloaded?: boolean } = {}
  ): Promise<{ withdrawn: boolean }> {
    const claim = await this.getClaimRow(claimId);
    if (!claim) throw new Error('Claim not found');
    const alreadySent =
      'Invalid change: the firm already sent this case to the provider';
    if (claim.lawFirmSubmittedAt) throw new Error(alreadySent);
    // The firm has the pack and sees the stop: that stays (firm-stop.ts).
    if (isStopped(claim)) return { withdrawn: false };
    if (!claim.lawFirmReleasedAt && !claim.submissionPackS3Key) {
      return { withdrawn: false };
    }
    const now = new Date();
    const { CorrectionHoldsService } = await import('./correction-holds');
    let held = false;
    const withdrawn = await db.transaction(async (tx: any) => {
      // Downloaded since the caller looked: held, not taken away.
      if (
        !opts.onlyIfNotDownloaded &&
        (await CorrectionHoldsService.holdForNewPack(
          tx,
          claimId,
          reason,
          actorId
        ))
      )
        return (held = true);
      await PackVersionsService.lockCurrent(tx, claimId);
      const updated = await tx
        .update(claimsTable)
        .set({
          lawFirmReleasedAt: null,
          lawFirmReleasedBy: null,
          lawFirmRereleasedUntil: null,
          ...PACK_RESET_FIELDS,
          updatedAt: now,
        })
        .where(
          and(
            eq(claimsTable.id, claimId),
            // Filed (or downloaded) since the claim was read above.
            isNull(claimsTable.lawFirmSubmittedAt),
            opts.onlyIfNotDownloaded
              ? isNull(claimsTable.lawFirmDownloadedAt)
              : undefined
          )
        )
        .returning({ id: claimsTable.id });
      if (!updated.length) return false;
      await PackVersionsService.supersede(tx, claimId, {
        reason: 'release_withdrawn',
        note: reason,
        actorId,
      });
      await tx.insert(auditLogs).values({
        userId: actorId,
        action: 'law_firm_case_withdrawn',
        resource: 'claim',
        resourceId: claimId,
        details: {
          firmId: claim.lawFirmId,
          reason,
          packDiscarded: !!claim.submissionPackS3Key,
        },
      });
      return true;
    });
    if (!withdrawn) {
      if (opts.onlyIfNotDownloaded) return { withdrawn: false };
      throw new Error(alreadySent);
    }
    if (claim.lawFirmReleasedAt && claim.lawFirmId) {
      await this.notifyOpsOfCaseUpdate(claim, held ? 'stopped' : 'paused');
    }
    return { withdrawn: true };
  }

  /**
   * The claim ended before the firm recorded sending it. Without a download
   * the case leaves the firm's portal. A pack the firm has cannot be called
   * back: the case stays there as "Versand gesperrt", with its pack and
   * dates, and ops are told that it may have been posted. The portal shows
   * both from the claim itself, so a failure here is only logged.
   */
  static async withdrawEnded(
    claimId: string,
    actorId: string | null,
    reason: string
  ): Promise<void> {
    try {
      const released = async () => {
        const row = await this.getClaimRow(claimId);
        return row?.lawFirmReleasedAt && !row.lawFirmSubmittedAt ? row : null;
      };
      let claim = await released();
      // The pack was reset or the case resumed since: the firm had one.
      if (
        claim &&
        !claim.lawFirmDownloadedAt &&
        resolveCaseType(claim) === 'drv_refund'
      ) {
        const last = await PackVersionsService.lastDownloaded(db, claimId);
        if (last) {
          await db
            .update(claimsTable)
            .set({ lawFirmDownloadedAt: last.firstDownloadedAt })
            .where(
              and(
                eq(claimsTable.id, claimId),
                isNull(claimsTable.lawFirmDownloadedAt),
                isNull(claimsTable.lawFirmSubmittedAt)
              )
            );
          claim = await released();
        }
      }
      if (claim && !claim.lawFirmDownloadedAt) {
        const { withdrawn } = await this.withdrawRelease(
          claimId,
          actorId,
          reason,
          { onlyIfNotDownloaded: true }
        );
        if (withdrawn) return;
        // Downloaded or filed at this moment.
        claim = await released();
      }
      if (!claim?.lawFirmDownloadedAt) return;
      const day = claim.lawFirmDownloadedAt.toISOString().slice(0, 10);
      await db.insert(auditLogs).values({
        userId: actorId,
        action: 'law_firm_case_blocked',
        resource: 'claim',
        resourceId: claimId,
        details: { firmId: claim.lawFirmId, reason, downloadedOn: day },
      });
      const firm = claim.lawFirmId ? await this.getFirm(claim.lawFirmId) : null;
      const firmName = firm?.name ?? 'The law firm';
      const name = claimantName(claim) ?? claim.id.slice(0, 8);
      await sendOpsLawFirmActivityEmail({
        brand: mailBrandForClaim(claim),
        subject: `Ended, but the firm has the pack: ${name}`,
        summary: `The case of ${name} has ended (${reason}). ${firmName} already downloaded the pack on ${day} and may have posted it.`,
        detailLines: [
          'No posting date is recorded, which does not mean that nothing was sent.',
          'The case stays in the firm portal marked “Versand gesperrt”. The pack cannot be downloaded again; a posting date can still be recorded.',
          `${firmName} has not been e-mailed. An admin asks whether the pack was posted.`,
        ],
        claimUrl: adminClaimUrl(claim.id),
      }).catch(() => false);
    } catch (error) {
      logger.error('Could not take an ended claim back from the firm', {
        claimId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Discards the firm's frozen pack, so the next download builds it again.
   * Refused once the firm saved its submission date. A downloaded GPR pack:
   * the case is held instead. `kept`: it was posted, or the case has ended
   * and the firm has it (pack-discard.ts).
   */
  static async resetSubmissionPack(
    claimId: string,
    actorId: string | null,
    reason: string
  ): Promise<{ reset: boolean; held: boolean; kept?: 'posted' | 'ended' }> {
    const pack = await db.transaction(async (tx: any) => {
      const pack = await discardPack(tx, claimId, reason, actorId);
      if (packTaken(pack) && resolveCaseType(pack.claim) === 'drv_refund')
        await syncSignatureTask(tx, claimId, actorId);
      return pack;
    });
    await tellOpsOfDiscard(pack);
    return {
      reset: packTaken(pack),
      held: pack.kind === 'held',
      ...keptBecause(pack),
    };
  }

  /**
   * "Case withdrawn" / "pack reset" notice for the internal team; never
   * throws. The firm itself is not e-mailed: only an admin contacts it,
   * which matters when the firm already holds a download.
   */
  static async notifyOpsOfCaseUpdate(
    claim: ClaimRow,
    kind: 'paused' | 'stopped' | 'pack_updated'
  ): Promise<void> {
    if (!claim.lawFirmId) return;
    const firm = await this.getFirm(claim.lawFirmId);
    if (!firm) return;
    const name = claimantName(claim) ?? claim.id.slice(0, 8);
    const paused = kind === 'paused';
    const stop = kind === 'stopped' ? await this.stopFacts(claim) : null;
    const downloadedAt = stop ? stop.downloadedAt : claim.lawFirmDownloadedAt;
    const downloaded = downloadedAt
      ? `${firm.name} downloaded the earlier pack on ${downloadedAt.toISOString().slice(0, 10)}.`
      : `${firm.name} had not downloaded a pack.`;
    await sendOpsLawFirmActivityEmail({
      brand: mailBrandForClaim(claim),
      subject: paused
        ? `Withdrawn from ${firm.name}: ${name}`
        : kind === 'stopped'
          ? `Stopped at ${firm.name}: ${name}`
          : `Submission pack reset: ${name}`,
      summary: paused
        ? `The case of ${name} was taken out of the portal of ${firm.name}.`
        : stop
          ? `The case of ${name} stays in the portal of ${firm.name}, marked “Versand gesperrt”. ${
              !stop.downloadedAt
                ? 'The firm has nothing to post, and during the hold it can neither download a pack nor record a posting.'
                : stop.postingRefused
                  ? 'The firm cannot record a posting until staff record under “Hold for a correction” that it posted the pack.'
                  : 'The firm can still record a posting.'
            }`
          : `The submission pack of ${name} was reset; the next download builds a new one.`,
      detailLines: [
        downloaded,
        `${firm.name} has not been e-mailed.${
          stop && !stop.downloadedAt
            ? ''
            : ' If it must not send the earlier pack, an admin tells it.'
        }`,
      ],
      claimUrl: adminClaimUrl(claim.id),
    }).catch(() => false);
  }

  /** What is true of a stopped case now; the caller's row is from before. */
  private static async stopFacts(claim: ClaimRow) {
    const [now] = await db
      .select({ downloadedAt: claimsTable.lawFirmDownloadedAt })
      .from(claimsTable)
      .where(eq(claimsTable.id, claim.id));
    return {
      downloadedAt: now?.downloadedAt ?? null,
      postingRefused: postingRefused(
        await openCorrectionHold(claim.id),
        !!(await this.endedStateOf(claim.id))
      ),
    };
  }

  /**
   * Warns ops once per case when the firm downloaded the pack but saved no
   * submission date within 7 days. Meant for a daily scheduler; returns the
   * number of warnings sent. Not for DRV refunds: managers see those under
   * Home → Management (services/law-firm-monitor.ts).
   */
  static async warnOverdueSubmissions(now = new Date()): Promise<number> {
    const candidates = await db
      .select()
      .from(claimsTable)
      .where(
        and(
          eq(claimsTable.handlingRoute, 'law_firm'),
          sql`${claimsTable.lawFirmDownloadedAt} is not null`,
          sql`${claimsTable.lawFirmSubmittedAt} is null`,
          sql`${claimsTable.lawFirmOverdueWarnedAt} is null`
        )
      );
    let sent = 0;
    for (const claim of candidates) {
      if (
        resolveCaseType(claim) === 'drv_refund' ||
        !isSubmissionOverdue({
          downloadedAt: claim.lawFirmDownloadedAt,
          firmSubmittedAt: claim.lawFirmSubmittedAt,
          overdueWarnedAt: claim.lawFirmOverdueWarnedAt,
          now,
        })
      ) {
        continue;
      }
      const name = claimantName(claim) ?? claim.id.slice(0, 8);
      await sendOpsLawFirmActivityEmail({
        brand: mailBrandForClaim(claim),
        subject: `Law firm: no submission date for ${name} after 7 days`,
        summary: `The firm downloaded the pack for ${name} on ${claim.lawFirmDownloadedAt!.toISOString().slice(0, 10)} and has not saved a submission date.`,
        detailLines: [
          claim.lawFirmRef
            ? `Aktenzeichen: ${claim.lawFirmRef}`
            : 'No AZ recorded.',
          (await this.endedStateOf(claim.id))
            ? 'The claim has ended and is marked “Versand gesperrt” for the firm. Ask the firm whether the pack was posted.'
            : 'The case stays visible to the firm.',
        ],
        claimUrl: adminClaimUrl(claim.id),
      }).catch(() => false);
      await db
        .update(claimsTable)
        .set({ lawFirmOverdueWarnedAt: now })
        .where(eq(claimsTable.id, claim.id));
      sent += 1;
    }
    return sent;
  }

  /**
   * Firm sets/edits its file number; the bAV letter regenerates with it.
   * A correction before the posting supersedes a pack already downloaded:
   * the next download builds it with the new number. The file of the old
   * one stays in storage and is named in the case history. The download
   * date and case state stay, so the case still counts as "the firm has a
   * pack". A posted pack is never rewritten.
   *
   * Not while the case is stopped. An ended one is not filed any more. A
   * held one resumes "with the same AZ" (launch handover, ch. 03), and its
   * old pack must stay on record until ATLAES has clarified the posting.
   */
  static async setFirmReference(
    firmId: string,
    claimId: string,
    userId: string,
    lawFirmRef: string
  ): Promise<{ lawFirmRef: string; regenerated: boolean; duplicate: boolean }> {
    const claim = await this.getClaimRowForFirm(firmId, claimId, {
      visibleOnly: true,
    });
    if (!claim || claim.status === 'draft') throw new Error('Claim not found');
    const checked = checkAktenzeichen(lawFirmRef);
    if (!checked.ok) {
      throw new Error(
        `Invalid reference: ${AKTENZEICHEN_PROBLEM_TEXT[checked.problem]}`
      );
    }
    const ref = checked.value;

    const changed = await db.transaction(async (tx: any) => {
      // A posting or a download waits for this lock, or is seen here.
      const [now] = await tx
        .select({
          ref: claimsTable.lawFirmRef,
          submittedAt: claimsTable.lawFirmSubmittedAt,
          packKey: claimsTable.submissionPackS3Key,
          packGeneratedAt: claimsTable.submissionPackGeneratedAt,
          hold: claimsTable.submissionHold,
          stoppedAt: claimsTable.lawFirmStoppedAt,
        })
        .from(claimsTable)
        .where(eq(claimsTable.id, claimId))
        .for('update');
      const previous: string | null = now?.ref ?? null;
      if (previous === ref) return false;
      if (now?.submittedAt && previous) {
        throw new Error(
          'Invalid reference: the application was already posted, so the Aktenzeichen can no longer be changed; please contact ATLAES'
        );
      }
      if (await this.endedStateOf(claimId, tx)) {
        throw new Error(
          'Invalid reference: this case has ended, so the Aktenzeichen cannot be changed; please contact ATLAES'
        );
      }
      if (now?.hold || (now?.stoppedAt && !now.submittedAt)) {
        throw new Error(
          'Invalid reference: ATLAES has put this case on hold, so the Aktenzeichen cannot be changed; please contact ATLAES'
        );
      }
      const replaces = now?.packKey && !now.submittedAt;
      if (replaces) await PackVersionsService.lockCurrent(tx, claimId);
      const supersededPack = replaces
        ? {
            s3Key: now.packKey,
            generatedAt: now.packGeneratedAt?.toISOString() ?? null,
          }
        : null;
      await tx
        .update(claimsTable)
        .set({
          lawFirmRef: ref,
          updatedAt: new Date(),
          ...(replaces
            ? {
                submissionPackS3Key: null,
                submissionPackGeneratedAt: null,
                submissionPackManifest: null,
              }
            : {}),
        })
        .where(eq(claimsTable.id, claimId));
      if (replaces)
        await PackVersionsService.supersede(tx, claimId, {
          reason: 'reference_changed',
          actorId: userId,
        });
      await tx.insert(claimWorkflowStates).values({
        claimId,
        state: claim.status,
        previousState: claim.status,
        triggeredBy: 'law_firm',
        metadata: {
          type: 'law_firm_event',
          event: 'reference_set',
          previousRef: previous,
          lawFirmRef: ref,
          ...(supersededPack ? { supersededPack } : {}),
          userId,
          firmId,
        },
      });
      await tx.insert(auditLogs).values({
        userId,
        action: 'law_firm_reference_set',
        resource: 'claim',
        resourceId: claimId,
        details: {
          firmId,
          previousRef: previous,
          lawFirmRef: ref,
          ...(supersededPack ? { supersededPack } : {}),
        },
      });
      return true;
    });
    const duplicate = await this.referenceInUse(firmId, claimId, ref);
    if (!changed) return { lawFirmRef: ref, regenerated: false, duplicate };

    let regenerated = false;
    if (isBavCashout(claim)) {
      try {
        const { BavLetterPackageService } = await import('./bav-letters');
        await BavLetterPackageService.generateAndStoreForClaim(
          claimId,
          userId,
          {
            asAdmin: true,
          }
        );
        regenerated = true;
      } catch (error) {
        logger.warn('Package regeneration after reference change failed', {
          claimId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return { lawFirmRef: ref, regenerated, duplicate };
  }

  // ---------------- case events ----------------

  /**
   * Records what the firm did on a case. The posting ("submitted") is
   * recorded once: its first save fixes the date and starts the 24 hours of
   * access. Saving the same date again changes nothing; another date is
   * refused, since the date is the start of the DRV clock.
   *
   * A claim that ended is not offered for posting. If the firm already has
   * the pack it can still record that it posted it, also while ATLAES holds
   * the claim: what was sent is a fact, and ops are told. The same for a
   * case stopped after the download (firm-stop.ts).
   */
  static async recordCaseEvent(
    firmId: string,
    claimId: string,
    userId: string,
    input: {
      event: LawFirmCaseEvent;
      date?: string | null;
      channel?: LawFirmSubmissionChannel | null;
      note?: string | null;
      /** Posting: the pack version the page showed. */
      packVersion?: number | null;
    },
    /** Once more when the case changed between the check and the save. */
    retry = true
  ): Promise<{ caseState: LawFirmCaseState }> {
    // Anything but a posting needs a case the firm can open now. A posting
    // has its own checks below, with the reason.
    const claim = await this.getClaimRowForFirm(firmId, claimId, {
      visibleOnly: input.event !== 'submitted',
    });
    if (!claim || claim.status === 'draft') throw new Error('Claim not found');
    const current = (claim.lawFirmCaseState ?? 'new') as LawFirmCaseState;
    const check = canRecordEvent(current, input.event);
    if (!check.ok) throw new Error(`Invalid event: ${check.reason}`);
    if (input.event === 'submitted' && !input.date) {
      throw new Error('Invalid event: submission date is required');
    }
    const ended = await this.endedStateOf(claimId);
    const dated =
      input.event === 'submitted'
        ? 'submission date'
        : input.event === 'response_received'
          ? 'response date'
          : null;
    if (dated && input.date && !isIsoDate(input.date)) {
      throw new Error(`Invalid event: the ${dated} is not a valid date`);
    }
    if (input.event === 'submitted' && claim.lawFirmSubmittedAt) {
      const recorded = claim.lawFirmSubmittedAt.toISOString().slice(0, 10);
      if (recorded === input.date) {
        // Nothing to save again, but the client updates may still be due.
        if (ended !== 'withdrawn')
          await this.startClientUpdates(claimId, input.date, true);
        return { caseState: current };
      }
      throw new Error(
        `Invalid event: the submission date ${recorded} is already recorded; ask ATLAES if it is wrong`
      );
    }
    if (dated && input.date && input.date > todayBerlin()) {
      throw new Error(`Invalid event: the ${dated} cannot be in the future`);
    }
    const stopped = isStopped(claim);
    const postedAnyway = (!!ended || stopped) && !!claim.lawFirmDownloadedAt;
    if (input.event === 'submitted' && stopped)
      refusePostingDuringHold(await openCorrectionHold(claimId), !!ended);
    if (input.event === 'submitted' && claim.submissionHold && !postedAnyway) {
      throw new Error(
        'Invalid event: ATLAES has put this case on hold, so the submission cannot be recorded; please contact ATLAES'
      );
    }
    if (input.event === 'submitted' && !claim.lawFirmReleasedAt) {
      throw new Error(
        'Invalid event: the case is not released to you, so the submission cannot be recorded; please contact ATLAES'
      );
    }
    if (input.event === 'submitted' && ended && !postedAnyway) {
      throw new Error(
        'Invalid event: this case has ended, so the submission cannot be recorded; please contact ATLAES'
      );
    }
    // The pack is built and frozen at the firm's first download; a
    // submission recorded before that has no pack on file matching what
    // went to the provider. An ended claim gives out no pack any more, so
    // the one the firm had before it changed the Aktenzeichen counts.
    if (
      input.event === 'submitted' &&
      !claim.submissionPackS3Key &&
      !postedAnyway
    ) {
      throw new Error(
        'Invalid event: download the submission package before recording the submission'
      );
    }

    const fresh = input.event === 'submitted' && !postedAnyway;
    const outdated = fresh ? await this.refusedAsOutdated(claim) : null;
    if (outdated) throw new Error(`Invalid event: ${outdated}`);
    if (fresh) await checkPosting(claim);

    const next = nextCaseState(current, input.event);
    const now = new Date();
    const when = input.date ? new Date(`${input.date}T12:00:00Z`) : now;
    const patch: Partial<typeof claimsTable.$inferInsert> = {
      lawFirmCaseState: next,
      updatedAt: now,
    };
    if (input.event === 'downloaded' && !claim.lawFirmDownloadedAt) {
      patch.lawFirmDownloadedAt = now;
    }
    if (input.event === 'submitted') {
      patch.lawFirmSubmittedAt = when;
      // The re-download window counts from saving, not from the entered
      // date (which may lie in the past).
      patch.lawFirmSubmissionSavedAt = now;
      patch.lawFirmSubmissionChannel = input.channel ?? null;
    }
    if (input.event === 'response_received') patch.lawFirmResponseAt = when;
    if (input.event === 'closed') patch.lawFirmClosedAt = now;

    const save = async (tx: any) => {
      // A withdrawal or a new status waits for this lock, or is seen here.
      const [now] = await tx
        .select({
          id: claimsTable.id,
          submissionPackS3Key: claimsTable.submissionPackS3Key,
          lawFirmStoppedAt: claimsTable.lawFirmStoppedAt,
          lawFirmSubmittedAt: claimsTable.lawFirmSubmittedAt,
        })
        .from(claimsTable)
        .where(eq(claimsTable.id, claimId))
        .for('update');
      if (
        input.event === 'submitted' &&
        (isStopped(now) !== stopped ||
          (await this.endedStateOf(claimId, tx)) !== ended ||
          (fresh && (await this.outdatedStop(now, tx))))
      )
        return false;
      const correction =
        input.event === 'submitted' && stopped
          ? await openCorrectionHold(claimId, tx)
          : null;
      refusePostingDuringHold(correction, !!ended);
      if (fresh) await refusePosting(claimId, tx);
      const posted =
        input.event === 'submitted'
          ? await this.versionPosted(tx, claimId, postedAnyway, {
              // What the firm told ATLAES counts before what the page shows.
              packVersion: correction?.postedVersion ?? input.packVersion,
            })
          : null;
      let releasedAt: Date | null = null;
      if (
        input.event === 'submitted' &&
        resolveCaseType(claim) === 'drv_refund'
      ) {
        releasedAt = await packReleasedAt(tx, claim, posted);
        refusePostingBefore(input.date!, releasedAt);
      }
      const updated = await tx
        .update(claimsTable)
        .set(patch)
        .where(
          input.event === 'submitted'
            ? and(
                eq(claimsTable.id, claimId),
                isNull(claimsTable.lawFirmSubmittedAt),
                postedAnyway
                  ? isNotNull(claimsTable.lawFirmDownloadedAt)
                  : isNull(claimsTable.submissionHold),
                isNotNull(claimsTable.lawFirmReleasedAt),
                postedAnyway
                  ? undefined
                  : isNotNull(claimsTable.submissionPackS3Key)
              )
            : and(
                eq(claimsTable.id, claimId),
                // Taken back meanwhile: the pack is not handed out.
                isNotNull(claimsTable.lawFirmReleasedAt)
              )
        )
        .returning({ id: claimsTable.id });
      if (updated.length === 0) return false;
      if (posted) await this.keepPosted(tx, claimId, posted);
      // On the day of the release it may stand in for an earlier date.
      if (releasedAt && input.date! > todayBerlin(releasedAt))
        await closeEarlyPosting(tx, claimId, input.date!);
      if (input.event === 'submitted' && stopped)
        await postedWhileStopped(
          tx,
          claim,
          correction,
          input.date!,
          posted?.version ?? null,
          userId
        );
      // The posting date alone; a client who withdrew gets no updates.
      if (input.event === 'submitted' && ended === 'withdrawn')
        await tx
          .update(claimCase)
          .set({ submissionDate: input.date })
          .where(
            and(eq(claimCase.id, claimId), isNull(claimCase.submissionDate))
          );
      await tx.insert(claimWorkflowStates).values({
        claimId,
        state: claim.status,
        previousState: claim.status,
        triggeredBy: 'law_firm',
        metadata: {
          type: 'law_firm_event',
          event: input.event,
          previousCaseState: current,
          caseState: next,
          date: input.date ?? null,
          channel: input.channel ?? null,
          note: input.note ?? null,
          ...(input.event === 'submitted' && ended ? { ended } : {}),
          ...(input.event === 'submitted' && stopped ? { stopped } : {}),
          ...(posted ? { packVersion: posted.version } : {}),
          userId,
          firmId,
        },
      });
      await tx.insert(auditLogs).values({
        userId,
        action: `law_firm_case_${input.event}`,
        resource: 'claim',
        resourceId: claimId,
        details: {
          firmId,
          previousCaseState: current,
          caseState: next,
          date: input.date ?? null,
          channel: input.channel ?? null,
          note: input.note ?? null,
          ...(input.event === 'submitted' && ended ? { ended } : {}),
          ...(input.event === 'submitted' && stopped ? { stopped } : {}),
          ...(posted
            ? { packVersion: posted.version, s3Key: posted.s3Key }
            : {}),
        },
      });
      return true;
    };
    let recorded: boolean;
    try {
      recorded = await db.transaction(save);
    } catch (error) {
      if (error instanceof PostedBeforeReleaseError)
        await askAboutEarlyPosting(claim, error, userId);
      throw error;
    }
    // The posting, a hold or a withdrawal was saved meanwhile: check again.
    if (!recorded) {
      if (retry)
        return this.recordCaseEvent(firmId, claimId, userId, input, false);
      throw new Error(
        'Invalid event: the case changed at the same moment; reload it and try again'
      );
    }

    if (input.event !== 'downloaded') {
      const name = claimantName(claim) ?? claim.id.slice(0, 8);
      const although =
        input.event === 'submitted' && (ended ?? (stopped ? 'stopped' : null));
      await sendOpsLawFirmActivityEmail({
        brand: mailBrandForClaim(claim),
        subject: although
          ? `Posted although ${ended ? 'ended' : 'stopped'}: ${name}`
          : `Law firm: ${input.event.replace('_', ' ')} on ${name}`,
        summary: although
          ? `The law firm recorded that it posted the application of ${name}, although the claim is ${although}.`
          : `The law firm recorded "${input.event.replace('_', ' ')}" on ${name}`,
        detailLines: [
          although
            ? 'Decide whether the application has to be withdrawn at the pension office or provider.'
            : '',
          `Case state is now ${next}.`,
          input.date ? `Date given: ${input.date}.` : '',
          input.channel ? `Channel: ${input.channel}.` : '',
          input.note ? `Note: ${input.note}` : '',
        ].filter(Boolean),
        claimUrl: adminClaimUrl(claimId),
      }).catch(() => false);
    }

    // Never refuses the posting; staff get a task (a1002-watch.ts).
    if (input.event === 'submitted' && input.date)
      await recheckA1002(claimId, input.date);
    if (input.event === 'submitted' && input.date && ended !== 'withdrawn') {
      await this.startClientUpdates(claimId, input.date);
    }
    if (input.event === 'submitted') await keepFirstFiling(claimId);
    return { caseState: next };
  }

  /**
   * The posted version is the claim's pack from now on, also when it had
   * been replaced or taken back: the firm gets no other one any more.
   */
  private static async keepPosted(
    tx: any,
    claimId: string,
    posted: PackVersionRow
  ): Promise<void> {
    await PackVersionsService.markPosted(tx, posted);
    await PackVersionsService.supersede(tx, claimId, {
      reason: 'pack_reset',
      note: `Version ${posted.version} was posted`,
      actorId: null,
    });
    await tx
      .update(claimsTable)
      .set({
        submissionPackS3Key: posted.s3Key,
        submissionPackGeneratedAt: posted.generatedAt,
        submissionPackManifest: posted.manifest,
      })
      .where(eq(claimsTable.id, claimId));
  }

  /**
   * Which pack version a posting is about: the current one, downloaded. A
   * page opened before the pack was replaced names the old version and is
   * refused. A claim that ended gives out no pack any more, so there the
   * version the firm says it sent counts, else the last one it had.
   */
  private static async versionPosted(
    tx: any,
    claimId: string,
    postedAnyway: boolean,
    input: { packVersion?: number | null }
  ) {
    const current = await PackVersionsService.lockCurrent(tx, claimId);
    if (postedAnyway) {
      const last = (version?: number | null) =>
        PackVersionsService.lastDownloaded(tx, claimId, version);
      return (
        (input.packVersion ? await last(input.packVersion) : null) ??
        current ??
        (await last())
      );
    }
    if (
      current &&
      (!current.firstDownloadedAt ||
        (input.packVersion && input.packVersion !== current.version))
    )
      throw new Error(
        'Invalid event: download the submission package before recording the submission; the pack was replaced since this page was opened'
      );
    return current;
  }

  /**
   * Client-update engine: the law firm's posting date is the one clock for
   * the update schedule (Rules for Karl). Non-fatal: the posting stands even
   * if the schedule cannot be started; saving the same date again retries
   * what is missing.
   */
  private static async startClientUpdates(
    claimId: string,
    date: string,
    keepExisting = false
  ): Promise<void> {
    try {
      const { ClientUpdatesService } = await import('./client-updates');
      await ClientUpdatesService.onSubmitted(claimId, date, { keepExisting });
    } catch (error) {
      logger.error('Client-update schedule not started on submission', {
        claimId,
        error,
      });
    }
  }

  /**
   * ATLAES corrects the posting date the firm recorded. Changes ATLAES's
   * record and the client-update schedule that runs from it; the firm's
   * access depends on when the posting was saved and stays as it is.
   */
  static async correctPostingDate(
    claimId: string,
    admin: { id: string; email: string },
    input: { date: string; reason: string }
  ): Promise<{
    previousDate: string;
    correctedDate: string;
    nextClientUpdateDue: string | null;
    promiseKept: boolean;
    draftsRebuilt: number;
    /** Edited drafts, blocked until someone checked their dates. */
    draftsToCheck: number;
  }> {
    const { date } = input;
    const reason = input.reason.trim();
    if (!reason) throw new Error('Invalid correction: a reason is required');
    if (!isIsoDate(date)) {
      throw new Error('Invalid correction: the date is not a valid date');
    }
    if (date > todayBerlin()) {
      throw new Error('Invalid correction: the date cannot be in the future');
    }
    const { ClientUpdatesService } = await import('./client-updates');
    const later = await laterFiling(claimId);
    const now = new Date();
    const saved = await db.transaction(async (tx: any) => {
      const [claim] = await tx
        .select()
        .from(claimsTable)
        .where(eq(claimsTable.id, claimId))
        .for('update');
      if (!claim) throw new Error('Claim not found');
      if (!claim.lawFirmSubmittedAt) {
        throw new Error(
          'Invalid correction: the law firm has not recorded a posting date yet'
        );
      }
      const previousDate = claim.lawFirmSubmittedAt.toISOString().slice(0, 10);
      if (previousDate === date) {
        throw new Error(`Invalid correction: ${date} is already recorded`);
      }
      await tx
        .update(claimsTable)
        .set({
          lawFirmSubmittedAt: new Date(`${date}T12:00:00Z`),
          updatedAt: now,
        })
        .where(eq(claimsTable.id, claimId));
      // Filed again since: this is the date of the first filing only.
      if (later) await correctFirstFiling(tx, claimId, date);
      const schedule = later
        ? null
        : await ClientUpdatesService.moveSubmissionDate(
            tx,
            claimId,
            date,
            admin
          );
      const details = {
        previousDate,
        correctedDate: date,
        reason,
        clientUpdates: schedule,
      };
      await tx.insert(claimWorkflowStates).values({
        claimId,
        state: claim.status,
        previousState: claim.status,
        triggeredBy: 'admin',
        metadata: {
          type: 'posting_date_corrected',
          ...details,
          userId: admin.id,
          adminEmail: admin.email,
        },
      });
      await tx.insert(auditLogs).values({
        userId: admin.id,
        action: 'law_firm_posting_date_corrected',
        resource: 'claim',
        resourceId: claimId,
        details: { firmId: claim.lawFirmId, ...details },
      });
      return { previousDate, schedule };
    });

    // The A1002 on the claim may be the one of the later filing.
    if (!later) await recheckA1002(claimId, date);
    await keepFirstFiling(claimId);
    // The schedule never started (see startClientUpdates): start it now.
    if (!saved.schedule) await this.startClientUpdates(claimId, date, true);
    return {
      previousDate: saved.previousDate,
      correctedDate: date,
      nextClientUpdateDue:
        (await ClientUpdatesService.getCase(claimId))?.nextClientUpdateDue ??
        null,
      promiseKept: saved.schedule?.promiseKept ?? false,
      draftsRebuilt: saved.schedule?.draftsRebuilt ?? 0,
      draftsToCheck: saved.schedule?.draftsToCheck ?? 0,
    };
  }

  /**
   * The firm's events on a case. `lettersShown` lists the correspondence the
   * reader may see: events of any other letter are left out with their note.
   */
  static async listCaseEvents(
    claimId: string,
    opts: { lettersShown?: string[] } = {}
  ): Promise<CaseEventEntry[]> {
    // Filtered in JS rather than with a jsonb operator so it works no
    // matter how the driver serialised the metadata column.
    const rows = await db
      .select()
      .from(claimWorkflowStates)
      .where(eq(claimWorkflowStates.claimId, claimId))
      .orderBy(desc(claimWorkflowStates.createdAt));
    const events: CaseEventEntry[] = [];
    for (const r of rows) {
      const m = parseMetadata(r.metadata);
      if (m.type !== 'law_firm_event') continue;
      if (
        opts.lettersShown &&
        LETTER_EVENTS.has(String(m.event)) &&
        !opts.lettersShown.includes(String(m.correspondenceId))
      ) {
        continue;
      }
      events.push({
        id: r.id,
        event: String(m.event ?? ''),
        actor: r.triggeredBy,
        note: (m.note as string | null) ?? null,
        date: (m.date as string | null) ?? null,
        channel: (m.channel as string | null) ?? null,
        createdAt: r.createdAt,
      });
    }
    return events;
  }

  // ---------------- correspondence ----------------

  /**
   * Firm uploads incoming provider mail. Same size/type gate as claimant
   * uploads; the file goes under the claim's S3 prefix and the document
   * row belongs to the uploader.
   */
  static async addCorrespondence(
    firmId: string,
    claimId: string,
    userId: string,
    file: File,
    input: { note?: string | null; receivedDate?: string | null }
  ): Promise<CorrespondenceItem> {
    const claim = await this.getClaimRowForFirm(firmId, claimId);
    if (!claim || claim.status === 'draft') throw new Error('Claim not found');
    if (resolveCaseType(claim) === 'drv_refund')
      throw new Error(
        'Invalid upload: DRV letters are uploaded in the Posteingang'
      );
    if (file.size > CORRESPONDENCE_MAX_BYTES) {
      throw new Error('Invalid file: size exceeds 10MB limit');
    }
    if (!CORRESPONDENCE_ALLOWED_TYPES.has(file.type)) {
      throw new Error('Invalid file: allowed types are PDF, JPG, PNG');
    }

    const ext = file.name.split('.').pop()?.toLowerCase() || 'bin';
    const s3Key = `claims/${claimId}/correspondence/${randomUUID()}.${ext}`;
    const bytes = Buffer.from(await file.arrayBuffer());
    await uploadFile(s3Key, bytes, file.type);

    const item = await db.transaction(async (tx: any) => {
      const [doc] = await tx
        .insert(documents)
        .values({
          userId,
          fileName: file.name,
          fileType: file.type,
          fileSize: file.size,
          s3Key,
          documentType: 'correspondence',
          status: 'completed',
        })
        .returning();
      const [row] = await tx
        .insert(claimCorrespondence)
        .values({
          claimId,
          documentId: doc.id,
          direction: 'provider_in',
          source: 'portal_upload',
          lawFirmId: firmId,
          uploadedBy: userId,
          receivedDate: input.receivedDate ?? null,
          note: input.note?.trim() || null,
        })
        .returning();
      await tx.insert(claimWorkflowStates).values({
        claimId,
        state: claim.status,
        previousState: claim.status,
        triggeredBy: 'law_firm',
        metadata: {
          type: 'law_firm_event',
          event: 'correspondence_uploaded',
          correspondenceId: row.id,
          fileName: file.name,
          note: input.note ?? null,
          date: input.receivedDate ?? null,
          userId,
          firmId,
        },
      });
      await tx.insert(auditLogs).values({
        userId,
        action: 'law_firm_correspondence_uploaded',
        resource: 'claim',
        resourceId: claimId,
        details: {
          firmId,
          correspondenceId: row.id,
          documentId: doc.id,
          fileName: file.name,
          fileSize: file.size,
          receivedDate: input.receivedDate ?? null,
        },
      });
      return { row, doc };
    });

    const name = claimantName(claim) ?? claim.id.slice(0, 8);
    await sendOpsLawFirmActivityEmail({
      brand: mailBrandForClaim(claim),
      subject: `Law firm uploaded correspondence on ${name}`,
      summary: `New provider correspondence on ${name}`,
      detailLines: [
        `File: ${file.name} (${Math.round(file.size / 1024)} KB).`,
        input.receivedDate ? `Received: ${input.receivedDate}.` : '',
        input.note ? `Note from the firm: ${input.note}` : '',
      ].filter(Boolean),
      claimUrl: adminClaimUrl(claimId),
    }).catch(() => false);

    const { letterArrived } = await import('./drv-letters/intake');
    await letterArrived({
      channel: 'firm_case',
      claimId,
      documentId: item.doc.id,
      uploadedBy: userId,
      file: { name: file.name, type: file.type, size: file.size, s3Key },
      bytes,
      lawFirmId: firmId,
      receivedDate: input.receivedDate,
      note: input.note,
      source: { type: 'claim_correspondence', id: item.row.id },
      correspondenceId: item.row.id,
    });

    return {
      id: item.row.id,
      claimId,
      direction: item.row.direction,
      source: item.row.source,
      note: item.row.note,
      receivedDate: item.row.receivedDate,
      createdAt: item.row.createdAt,
      uploadedBy: { id: userId, email: null },
      document: {
        id: item.doc.id,
        fileName: item.doc.fileName,
        fileType: item.doc.fileType,
        fileSize: item.doc.fileSize,
      },
    };
  }

  /**
   * Correspondence that is the case's refund decision: a payout document,
   * open to the payout right only.
   */
  private static async isPayoutDocument(
    claimId: string
  ): Promise<(row: { id: string; documentId: string | null }) => boolean> {
    const [letters, decisions, roles] = await Promise.all([
      db
        .select({ id: lawFirmLetters.correspondenceId })
        .from(lawFirmLetters)
        .where(
          and(
            eq(lawFirmLetters.claimId, claimId),
            or(
              eq(lawFirmLetters.letterType, 'refund_decision'),
              eq(lawFirmLetters.nextStepAction, 'record_decision')
            )
          )
        ),
      db
        .select({ id: payoutDecisions.documentId })
        .from(payoutDecisions)
        .where(eq(payoutDecisions.claimId, claimId)),
      db
        .select({ id: claimDocuments.documentId })
        .from(claimDocuments)
        .where(
          and(
            eq(claimDocuments.claimId, claimId),
            eq(claimDocuments.documentRole, 'drv_refund_decision')
          )
        ),
    ]);
    const correspondenceIds = new Set(letters.map((l) => l.id));
    const documentIds = new Set([...decisions, ...roles].map((d) => d.id));
    return (row) =>
      correspondenceIds.has(row.id) ||
      (!!row.documentId && documentIds.has(row.documentId));
  }

  static async listCorrespondence(
    claimId: string,
    opts: { hidePayoutDocuments?: boolean } = {}
  ): Promise<CorrespondenceItem[]> {
    const rows = await db
      .select({
        row: claimCorrespondence,
        doc: {
          id: documents.id,
          fileName: documents.fileName,
          fileType: documents.fileType,
          fileSize: documents.fileSize,
        },
        uploaderEmail: users.email,
      })
      .from(claimCorrespondence)
      .leftJoin(documents, eq(claimCorrespondence.documentId, documents.id))
      .leftJoin(users, eq(claimCorrespondence.uploadedBy, users.id))
      .where(eq(claimCorrespondence.claimId, claimId))
      .orderBy(desc(claimCorrespondence.createdAt));
    const hidden = opts.hidePayoutDocuments
      ? await this.isPayoutDocument(claimId)
      : () => false;
    const shown = rows.filter((r) => !hidden(r.row));
    return shown.map((r) => ({
      id: r.row.id,
      claimId: r.row.claimId,
      direction: r.row.direction,
      source: r.row.source,
      note: r.row.note,
      receivedDate: r.row.receivedDate,
      createdAt: r.row.createdAt,
      uploadedBy: r.row.uploadedBy
        ? { id: r.row.uploadedBy, email: r.uploaderEmail ?? null }
        : null,
      document: r.doc?.id
        ? {
            id: r.doc.id,
            fileName: r.doc.fileName,
            fileType: r.doc.fileType,
            fileSize: r.doc.fileSize,
          }
        : null,
    }));
  }

  /**
   * Presigned URL for one correspondence file. `firmId` restricts to the
   * cases the firm can open now; admins pass null.
   */
  static async getCorrespondenceDownload(
    claimId: string,
    correspondenceId: string,
    firmId: string | null,
    opts: { hidePayoutDocuments?: boolean } = {}
  ): Promise<{
    downloadUrl: string | null;
    fileName: string;
    fileType: string;
  } | null> {
    if (firmId) {
      const claim = await this.getClaimRowForFirm(firmId, claimId, {
        visibleOnly: true,
      });
      if (!claim || resolveCaseType(claim) === 'drv_refund') return null;
    }
    const [row] = await db
      .select({
        id: claimCorrespondence.id,
        documentId: claimCorrespondence.documentId,
        s3Key: documents.s3Key,
        fileName: documents.fileName,
        fileType: documents.fileType,
      })
      .from(claimCorrespondence)
      .innerJoin(documents, eq(claimCorrespondence.documentId, documents.id))
      .where(
        and(
          eq(claimCorrespondence.id, correspondenceId),
          eq(claimCorrespondence.claimId, claimId)
        )
      )
      .limit(1);
    if (!row) return null;
    if (
      opts.hidePayoutDocuments &&
      (await this.isPayoutDocument(claimId))(row)
    ) {
      return null;
    }
    const downloadUrl = await getPresignedUrl(
      row.s3Key,
      firmId ? LAW_FIRM_DOWNLOAD_URL_TTL_SECONDS : 3600
    );
    return { downloadUrl, fileName: row.fileName, fileType: row.fileType };
  }
}
