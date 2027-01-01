/**
 * Return channel (owner answer 6, 20 Oct 2026). The firm bulk-uploads
 * scanned DRV letters in the portal; each file is stored, OCR'd (Mistral),
 * classified and matched within the firm's own cases (rules in
 * ./extract.ts).
 *
 *  - One GPR case confirmed by two details → filed to the case: correspondence entry
 *    (provider_in, source 'return_channel'), case event "DRV letter
 *    received", audit row. The next step stays pending for ATLAES.
 *  - Anything else → needs_review in the ATLAES "needs attention" queue.
 *  - ATLAES files or moves a letter by hand, dismisses it, and releases
 *    the next step: record the refund decision (PayoutFlowService), notify
 *    the client (client-update contact → E2A/E2B draft), or mark handled.
 *    Nothing downstream starts automatically.
 *
 * The queue holds the letters of the other routes too (migration 0079):
 * services/drv-letters takes those in; working on a letter is here for all.
 */

import { publishedOn } from '../drv-letters/decision-copies';
import { dismissBlock, originalBlock } from '../drv-letters/original-check';
import {
  confirmedLetterDate,
  letterBadges,
  type LetterBadge,
} from '../drv-letters/facts';
import {
  expectText,
  startTranslation,
  storeText,
} from '../drv-letters/translation';
import { joinOcrPages } from '../drv-refund-decision-extraction';
import { createHash, randomUUID } from 'crypto';
import { and, desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { clientRequests } from '../../drizzle/schema/client-requests';
import { db } from '../../utils/db';
import { logger } from '../../utils/logger';
import { deleteFile, getPresignedUrl, uploadFile } from '../../utils/s3';
import { auditLogs, documents, users } from '../../drizzle/schema/shared';
import { payoutDecisions } from '../../drizzle/schema/payout';
import {
  claimDocuments,
  claimsTable,
  resolveCaseType,
  type ClaimCaseType,
} from '../../drizzle/schema/claims';
import {
  lawFirmLetters,
  type LetterChannel,
  type LetterExtraction,
  type LetterMatchMethod,
  type LetterMatchReason,
  type LetterNextStep,
  type LetterStatus,
  type LetterType,
} from '../../drizzle/schema/law-firm-letters';
import {
  CASE_COLUMNS,
  dayOf,
  deps,
  fileToCase,
  fromFirm,
  gprClaims,
  letterCandidates,
  OCR_TEXT_MAX,
  receivedOn,
  takeOffCase,
  type LetterRow,
} from '../drv-letters/filing';
import {
  CORRESPONDENCE_ALLOWED_TYPES,
  CORRESPONDENCE_MAX_BYTES,
  firmClaimScope,
} from '../law-firm';
import { PayoutFlowService } from '../payout-flow';
import { ClientUpdatesService } from '../client-updates';
import { addDaysIso, todayBerlin } from '../payout-flow/deadlines';
import {
  closeLeftOver,
  draftCounts,
  earlierContact,
  LETTER_OF_CONTACT,
} from './notify-once';
import { clientLetters } from '../../drizzle/schema/client-updates';
import { InternalReviewsService } from '../staff-tasks/internal-reviews';
import { StaffTaskSources } from '../staff-tasks/sources';
import { openPossible } from '../drv-rejections/lookup';
import { handoffsOf, type OutsideView } from '../outside-handoffs/view';
import {
  actionOfRequest,
  actionsMoved,
  addAction,
  closingStep,
  countsOf,
  countsOfLetter,
  lockLetter,
  markReviewed,
  openActionsText,
  settleOptional,
  type ActionCounts,
} from '../letter-actions/state';
import {
  classifyLetter,
  extractLetterFields,
  hasRejectionWording,
  LETTER_TYPE_LABELS,
  matchLetter,
} from './extract';

export { deps };
export { LETTER_TYPE_LABELS, MATCH_REASON_LABELS } from './extract';

const FILE_URL_TTL_SECONDS = 300;
/** "We answer from the file": our answer, in days from today. */
const ANSWER_FROM_FILE_DAYS = 7;

export interface Actor {
  id: string;
  email: string;
}

export interface CaseRef {
  claimId: string;
  name: string | null;
  vsnr: string | null;
  lawFirmRef: string | null;
}

/**
 * All the firm learns about an upload (launch handover ch. 11): the file is
 * here. Never what it was read as or whose case it is.
 */
export interface LetterReceipt {
  /** The same file was here before; nothing was stored or started again. */
  duplicate: boolean;
  /** When this file first arrived. */
  receivedAt: string;
}

interface LetterView {
  id: string;
  fileName: string;
  createdAt: string;
  uploadedBy: string | null;
  status: LetterStatus;
  letterType: LetterType;
  matchReason: LetterMatchReason;
  case: CaseRef | null;
}

export interface AdminLetterView extends LetterView {
  /** The service of the claim it is filed to; null when it is not filed. */
  caseType: ClaimCaseType | null;
  /** Null: not from a law firm. */
  firm: { id: string; name: string } | null;
  channel: LetterChannel;
  /** The date given with it: by the client, the firm or staff. */
  receivedDate: string | null;
  /** Handed in for this case; still to confirm while `case` is null. */
  knownCase: CaseRef | null;
  emailFrom: string | null;
  intakeNote: string | null;
  /** The same file came in more than once; other letters of the queue. */
  sameFile: { id: string; channel: LetterChannel; createdAt: string }[];
  /** Someone outside the platform handles it. */
  outside: OutsideView | null;
  /**
   * An open client's copy of a decision, and one was published on the
   * claim: when. Staff check whether it is the same letter.
   */
  decisionPublishedAt: string | null;
  /** Read deadline, and whether a German reader is needed; null: no text. */
  reading: LetterBadge | null;
  /** Null: no actions, only the single next step. */
  actions: ActionCounts | null;
  fileType: string;
  fileSize: number;
  ocrStatus: string;
  ocrError: string | null;
  ocrText: string | null;
  /** The text (also) says that something is refused. */
  rejectionWording: boolean;
  extracted: LetterExtraction | null;
  matchMethod: LetterMatchMethod | null;
  candidates: CaseRef[];
  nextStepStatus: 'pending' | 'done' | null;
  nextStepAction: LetterNextStep | null;
  handledBy: string | null;
  handledAt: string | null;
  handledNote: string | null;
}

export class LetterError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 400,
    readonly code?: string
  ) {
    super(message);
  }
}

/** How the staff task of the letter says it was closed. */
const HANDLED_AS: Record<LetterNextStep, string> = {
  record_decision: 'Decision recorded',
  notify_client: 'Client request prepared',
  mark_handled: 'Marked as handled',
};

/** The client's own record of the letter follows the queue. */
export async function clientLetterReviewed(
  tx: any,
  letter: LetterRow,
  actorId: string
): Promise<void> {
  if (letter.sourceType === 'client_letter' && letter.sourceId)
    await tx
      .update(clientLetters)
      .set({ reviewedAt: new Date(), reviewedBy: actorId })
      .where(eq(clientLetters.id, letter.sourceId));
}

function caseRef(c: {
  claimId: string;
  firstName: string | null;
  lastName: string | null;
  vsnr: string | null;
  svNummer?: string | null;
  lawFirmRef: string | null;
}): CaseRef {
  const name = [c.firstName, c.lastName].filter(Boolean).join(' ') || null;
  return {
    claimId: c.claimId,
    name,
    vsnr: c.vsnr ?? c.svNummer ?? null,
    lawFirmRef: c.lawFirmRef,
  };
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/** A firm's letter goes to that firm's cases, any other to a GPR case. */
async function caseFor(firmId: string | null, claimId: string) {
  const [row] = await db
    .select(CASE_COLUMNS)
    .from(claimsTable)
    .where(
      and(
        firmId ? firmClaimScope(firmId) : undefined,
        ne(claimsTable.status, 'draft'),
        eq(claimsTable.id, claimId)
      )
    )
    .limit(1);
  if (row && !firmId && !(await gprClaims([claimId])).size) return null;
  return row ?? null;
}

async function casesById(ids: string[]): Promise<Map<string, CaseRef>> {
  if (!ids.length) return new Map();
  const rows = await db
    .select(CASE_COLUMNS)
    .from(claimsTable)
    .where(inArray(claimsTable.id, ids));
  return new Map(
    rows.map((r: (typeof rows)[number]) => [r.claimId, caseRef(r)])
  );
}

async function caseTypesById(
  ids: string[]
): Promise<Map<string, ClaimCaseType>> {
  if (!ids.length) return new Map();
  const rows = await db
    .select({
      id: claimsTable.id,
      caseType: claimsTable.caseType,
      pensionType: claimsTable.pensionType,
      applicationId: claimsTable.applicationId,
    })
    .from(claimsTable)
    .where(inArray(claimsTable.id, ids));
  return new Map(
    rows.map((r: (typeof rows)[number]) => [r.id, resolveCaseType(r)])
  );
}

const isOpenDecision = (l: LetterRow) =>
  l.channel === 'client_decision' && l.nextStepStatus === 'pending';

async function sameFiles(
  shas: string[]
): Promise<
  { id: string; sha: string; channel: LetterChannel; createdAt: Date }[]
> {
  if (!shas.length) return [];
  return db
    .select({
      id: lawFirmLetters.id,
      sha: lawFirmLetters.fileSha256,
      channel: lawFirmLetters.channel,
      createdAt: lawFirmLetters.createdAt,
    })
    .from(lawFirmLetters)
    .where(inArray(lawFirmLetters.fileSha256, shas))
    .orderBy(lawFirmLetters.createdAt);
}

/** Refuses what the state of the letter does not allow. */
export function assertWorkable(letter: LetterRow): void {
  if (letter.status === 'outside')
    throw new LetterError(
      'Invalid: this letter is handled outside the platform. Take that back first.',
      409,
      'handled_outside'
    );
  if (letter.channel === 'client_decision')
    throw new LetterError(
      'Invalid: this is the client’s copy of the refund decision. Verify and publish it, or reject the upload, under Payout on the claim.',
      409,
      'verify_on_claim'
    );
}

/** A letter that may be a rejection does not leave the queue unanswered. */
export async function refusePossible(letterId: string): Promise<void> {
  if (await openPossible(letterId))
    throw new LetterError(
      'Invalid: this letter may be a rejection. A manager records the rejection, or says that it is none, first.',
      409,
      'possible_rejection'
    );
}

const actionsOpen = (n: number) =>
  new LetterError(
    `Invalid: ${openActionsText(n)}. Settle each of them, or use “Review finished”: the letter then closes with the last one.`,
    409,
    'actions_open'
  );

/** Locks the letter and refuses when someone else worked on it meanwhile. */
export async function lockUnchanged(tx: any, letter: LetterRow): Promise<void> {
  const [now] = await tx
    .select()
    .from(lawFirmLetters)
    .where(eq(lawFirmLetters.id, letter.id))
    .for('update');
  if (
    !now ||
    now.status !== letter.status ||
    now.claimId !== letter.claimId ||
    now.nextStepStatus !== letter.nextStepStatus
  )
    throw new LetterError(
      'Invalid: the letter was changed meanwhile. Please reload.',
      409
    );
}

/**
 * "Notify client" pressed twice prepares one draft: `busy` while the first
 * press works, `taken` after it. Not a row lock: the draft is written on
 * another connection.
 */
async function notifyState(
  tx: any,
  letter: LetterRow
): Promise<'free' | 'busy' | 'taken'> {
  const [lock] = await tx.execute(
    sql`select pg_try_advisory_xact_lock(hashtextextended(${`letter-notify:${letter.id}`}, 0)) as free`
  );
  if (!lock?.free) return 'busy';
  const [now] = await tx
    .select({
      step: lawFirmLetters.nextStepStatus,
      claimId: lawFirmLetters.claimId,
    })
    .from(lawFirmLetters)
    .where(eq(lawFirmLetters.id, letter.id));
  return now?.step !== 'pending' ||
    now.claimId !== letter.claimId ||
    (await countsOfLetter(tx, letter.id)).steps.includes('notify_client')
    ? 'taken'
    : 'free';
}
/** How long a second press waits for the first one, without a connection. */
const NOTIFY_WAITS = 40;
const NOTIFY_WAIT_MS = 250;

export async function loadLetter(letterId: string): Promise<LetterRow> {
  const [row] = await db
    .select()
    .from(lawFirmLetters)
    .where(eq(lawFirmLetters.id, letterId))
    .limit(1);
  if (!row) throw new LetterError('Letter not found', 404);
  return row;
}

export class LawFirmLettersService {
  /**
   * One file per call: store, OCR, classify, match. OCR failure keeps the
   * file and sends it to review. The same file twice (sha256, per firm) is
   * not stored again.
   */
  static async upload(input: {
    firmId: string;
    userId: string;
    file: File;
    ip?: string | null;
  }): Promise<LetterReceipt> {
    const { firmId, userId, file } = input;
    if (file.size === 0)
      throw new LetterError('Invalid file: the file is empty');
    if (file.size > CORRESPONDENCE_MAX_BYTES) {
      throw new LetterError('Invalid file: size exceeds 10MB limit');
    }
    if (!CORRESPONDENCE_ALLOWED_TYPES.has(file.type)) {
      throw new LetterError('Invalid file: allowed types are PDF, JPG, PNG');
    }
    const buf = Buffer.from(await file.arrayBuffer());
    const sha = createHash('sha256').update(buf).digest('hex');
    const fileName = (file.name || 'letter').slice(0, 255);

    const audit = { userId, fileName, ip: input.ip ?? null };
    const known = await this.sameFile(db, firmId, sha);
    if (known) return this.repeated(db, firmId, known, audit);

    const ext = fileName.split('.').pop()?.toLowerCase() || 'bin';
    const s3Key = `law-firm-letters/${firmId}/${randomUUID()}.${ext}`;
    await uploadFile(s3Key, buf, file.type);

    let text: string | null = null;
    let pages: string[] = [];
    let ocrError: string | null = null;
    try {
      pages = [await deps.ocr({ buf, name: fileName, type: file.type })].flat();
      text = joinOcrPages(pages);
    } catch (error) {
      ocrError = error instanceof Error ? error.message : String(error);
      logger.warn('Return channel: OCR failed', { firmId, ocrError });
    }

    // The file is stored: whatever fails from here on is ATLAES's to sort
    // out, never a reason for the firm to send it again.
    let extracted: LetterExtraction | null = null;
    let letterType: LetterType = 'other';
    let match: ReturnType<typeof matchLetter> | null = null;
    let claim: Awaited<ReturnType<typeof caseFor>> | null = null;
    if (text) {
      try {
        extracted = extractLetterFields(text);
        letterType = classifyLetter(text);
        match = matchLetter(text, extracted, await letterCandidates(firmId));
        claim = match.claimId ? await caseFor(firmId, match.claimId) : null;
      } catch (error) {
        match = null;
        claim = null;
        logger.error('Return channel: matching failed', {
          firmId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    let stored: string | null = null;
    const receipt = await db.transaction(async (tx: any) => {
      // The same file sent twice at the same moment (a retry while the first
      // is still being read) is one letter.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`law-firm-letter:${firmId}:${sha}`}, 0))`
      );
      const twin = await this.sameFile(tx, firmId, sha);
      if (twin) return this.repeated(tx, firmId, twin, audit);
      const [doc] = await tx
        .insert(documents)
        .values({
          userId,
          fileName,
          fileType: file.type,
          fileSize: file.size,
          s3Key,
          documentType: 'drv_letter',
          status: 'completed',
        })
        .returning({ id: documents.id });
      const [row] = await tx
        .insert(lawFirmLetters)
        .values({
          lawFirmId: firmId,
          uploadedBy: userId,
          documentId: doc.id,
          fileName,
          fileType: file.type,
          fileSize: file.size,
          fileSha256: sha,
          s3Key,
          status: claim ? 'matched' : 'needs_review',
          ocrStatus: text ? 'done' : 'failed',
          ocrError,
          ocrText: text ? text.slice(0, OCR_TEXT_MAX) : null,
          extracted,
          letterType,
          matchMethod: claim ? match!.method : null,
          matchReason: claim ? match!.reason : (match?.reason ?? 'ocr_failed'),
          claimId: claim?.claimId ?? null,
          candidateClaimIds: match?.candidates.length ? match.candidates : null,
          nextStepStatus: claim ? 'pending' : null,
        })
        .returning();
      if (claim) {
        const correspondenceId = await fileToCase(
          tx,
          row,
          claim,
          { userId, role: 'law_firm' },
          match!.method!
        );
        await tx
          .update(lawFirmLetters)
          .set({ correspondenceId })
          .where(eq(lawFirmLetters.id, row.id));
      }
      await tx.insert(auditLogs).values({
        userId,
        action: 'law_firm_letter_uploaded',
        resource: 'law_firm_letter',
        resourceId: row.id,
        details: {
          firmId,
          fileName,
          fileSize: file.size,
          letterType,
          status: row.status,
          matchReason: row.matchReason,
          claimId: row.claimId,
        },
        ipAddress: input.ip ?? null,
      });
      await expectText(tx, row.id);
      await storeText(tx, row.id, text ? pages : null);
      await StaffTaskSources.letterReceived(tx, row.id);
      stored = row.id;
      return {
        duplicate: false,
        receivedAt: row.createdAt.toISOString(),
      };
    });
    if (stored) startTranslation(stored);
    if (receipt.duplicate)
      await deleteFile(s3Key).catch((error) =>
        logger.warn('Return channel: second copy not removed', {
          s3Key,
          error: error instanceof Error ? error.message : String(error),
        })
      );
    return receipt;
  }

  /** The letter with exactly this file; dismissed ones may come again. */
  private static async sameFile(
    exec: any,
    firmId: string,
    sha: string
  ): Promise<{ id: string; createdAt: Date } | null> {
    const [row] = await exec
      .select({ id: lawFirmLetters.id, createdAt: lawFirmLetters.createdAt })
      .from(lawFirmLetters)
      .where(
        and(
          eq(lawFirmLetters.lawFirmId, firmId),
          eq(lawFirmLetters.channel, 'firm_bulk'),
          eq(lawFirmLetters.fileSha256, sha),
          ne(lawFirmLetters.status, 'dismissed')
        )
      )
      .limit(1);
    return row ?? null;
  }

  private static async repeated(
    exec: any,
    firmId: string,
    known: { id: string; createdAt: Date },
    by: { userId: string; fileName: string; ip: string | null }
  ): Promise<LetterReceipt> {
    await exec.insert(auditLogs).values({
      userId: by.userId,
      action: 'law_firm_letter_duplicate',
      resource: 'law_firm_letter',
      resourceId: known.id,
      details: { firmId, fileName: by.fileName },
      ipAddress: by.ip,
    });
    return { duplicate: true, receivedAt: known.createdAt.toISOString() };
  }

  // -------------------------------------------------------------------------
  // ATLAES admin
  // -------------------------------------------------------------------------

  private static attentionWhere() {
    return or(
      eq(lawFirmLetters.status, 'needs_review'),
      eq(lawFirmLetters.nextStepStatus, 'pending')
    );
  }

  static async attentionCount(): Promise<number> {
    const [row] = await db
      .select({ n: sql<number>`count(*)` })
      .from(lawFirmLetters)
      .where(this.attentionWhere());
    return Number(row?.n ?? 0);
  }

  /** 'attention' = waiting for a human; 'handled' = the last 50 closed. */
  static async listAdmin(
    view: 'attention' | 'handled' = 'attention',
    ids?: string[]
  ): Promise<AdminLetterView[]> {
    const rows = await db
      .select({
        letter: lawFirmLetters,
        uploadedBy: users.email,
        firmName: sql<string>`(select name from shared.law_firms f where f.id = ${lawFirmLetters.lawFirmId})`,
        handledBy: sql<
          string | null
        >`(select h.email from shared.users h where h.id = ${lawFirmLetters.handledBy})`,
      })
      .from(lawFirmLetters)
      .leftJoin(users, eq(users.id, lawFirmLetters.uploadedBy))
      .where(
        ids
          ? inArray(lawFirmLetters.id, ids)
          : view === 'attention'
            ? this.attentionWhere()
            : and(
                ne(lawFirmLetters.status, 'needs_review'),
                or(
                  sql`${lawFirmLetters.nextStepStatus} is null`,
                  eq(lawFirmLetters.nextStepStatus, 'done')
                )
              )
      )
      .orderBy(
        view === 'attention'
          ? lawFirmLetters.createdAt
          : desc(lawFirmLetters.updatedAt)
      )
      .limit(view === 'attention' ? 200 : 50);

    type Row = (typeof rows)[number];
    const caseIds = new Set<string>();
    for (const r of rows as Row[]) {
      if (r.letter.claimId) caseIds.add(r.letter.claimId);
      if (r.letter.knownClaimId) caseIds.add(r.letter.knownClaimId);
      for (const id of r.letter.candidateClaimIds ?? []) caseIds.add(id);
    }
    const letterIds = (rows as Row[]).map((r) => r.letter.id);
    const [cases, caseTypes, outside, copies, published, badges, actions] =
      await Promise.all([
        casesById([...caseIds]),
        caseTypesById((rows as Row[]).flatMap((r) => r.letter.claimId ?? [])),
        handoffsOf('letter', letterIds),
        sameFiles((rows as Row[]).map((r) => r.letter.fileSha256)),
        publishedOn(
          (rows as Row[]).flatMap((r) =>
            isOpenDecision(r.letter) ? (r.letter.claimId ?? []) : []
          )
        ),
        letterBadges((rows as Row[]).map((r) => r.letter)),
        countsOf(db, letterIds),
      ]);
    return (rows as Row[]).map((r) => ({
      id: r.letter.id,
      fileName: r.letter.fileName,
      createdAt: r.letter.createdAt.toISOString(),
      uploadedBy: r.uploadedBy,
      status: r.letter.status,
      letterType: r.letter.letterType,
      matchReason: r.letter.matchReason,
      case: r.letter.claimId ? (cases.get(r.letter.claimId) ?? null) : null,
      caseType: r.letter.claimId
        ? (caseTypes.get(r.letter.claimId) ?? null)
        : null,
      firm: r.letter.lawFirmId
        ? { id: r.letter.lawFirmId, name: r.firmName }
        : null,
      channel: r.letter.channel,
      receivedDate: r.letter.receivedDate,
      knownCase: r.letter.knownClaimId
        ? (cases.get(r.letter.knownClaimId) ?? null)
        : null,
      emailFrom: r.letter.emailFrom,
      intakeNote: r.letter.intakeNote,
      sameFile: copies
        .filter((x) => x.sha === r.letter.fileSha256 && x.id !== r.letter.id)
        .map(({ id, channel, createdAt }) => ({
          id,
          channel,
          createdAt: createdAt.toISOString(),
        })),
      outside: outside.get(r.letter.id) ?? null,
      decisionPublishedAt: isOpenDecision(r.letter)
        ? (published.get(r.letter.claimId!) ?? null)
        : null,
      reading: badges.get(r.letter.id) ?? null,
      actions: actions.get(r.letter.id) ?? null,
      fileType: r.letter.fileType,
      fileSize: r.letter.fileSize,
      ocrStatus: r.letter.ocrStatus,
      ocrError: r.letter.ocrError,
      ocrText: r.letter.ocrText,
      rejectionWording: hasRejectionWording(r.letter.ocrText ?? ''),
      extracted: r.letter.extracted ?? null,
      matchMethod: r.letter.matchMethod ?? null,
      candidates: (r.letter.candidateClaimIds ?? [])
        .map((id) => cases.get(id))
        .filter((c): c is CaseRef => !!c),
      nextStepStatus:
        (r.letter.nextStepStatus as 'pending' | 'done' | null) ?? null,
      nextStepAction: r.letter.nextStepAction ?? null,
      handledBy: r.handledBy,
      handledAt: iso(r.letter.handledAt),
      handledNote: r.letter.handledNote,
    }));
  }

  /** A letter can be handed in for a GPR claim that is not a draft. */
  static async mayReceive(claimId: string): Promise<boolean> {
    return !!(await caseFor(null, claimId));
  }

  static async getAdmin(letterId: string): Promise<AdminLetterView> {
    const [view] = await this.listAdmin('attention', [letterId]);
    if (!view) throw new LetterError('Letter not found', 404);
    return view;
  }

  static async fileUrl(
    letterId: string,
    actor: Actor
  ): Promise<{ url: string | null; fileName: string; fileType: string }> {
    const letter = await loadLetter(letterId);
    const url = await getPresignedUrl(letter.s3Key, FILE_URL_TTL_SECONDS);
    await db.insert(auditLogs).values({
      userId: actor.id,
      action: 'drv_letter_viewed',
      resource: 'law_firm_letter',
      resourceId: letterId,
      details: { fileName: letter.fileName },
    });
    return { url, fileName: letter.fileName, fileType: letter.fileType };
  }

  /** Cases matching a name, VSNR or AZ: the firm's, or all GPR cases. */
  static async searchCases(letterId: string, q: string): Promise<CaseRef[]> {
    const letter = await loadLetter(letterId);
    const term = q.trim();
    if (term.length < 2) return [];
    const like = `%${term.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
    const compactTerm = `%${term.replace(/\s+/g, '').toUpperCase()}%`;
    const rows = await db
      .select(CASE_COLUMNS)
      .from(claimsTable)
      .where(
        and(
          letter.lawFirmId ? firmClaimScope(letter.lawFirmId) : undefined,
          ne(claimsTable.status, 'draft'),
          or(
            sql`(coalesce(${claimsTable.firstName}, '') || ' ' || coalesce(${claimsTable.lastName}, '')) ilike ${like}`,
            sql`${claimsTable.birthName} ilike ${like}`,
            sql`${claimsTable.lawFirmRef} ilike ${like}`,
            sql`upper(replace(coalesce(${claimsTable.vsnr}, ''), ' ', '')) like ${compactTerm}`,
            sql`upper(replace(coalesce(${claimsTable.svNummer}, ''), ' ', '')) like ${compactTerm}`
          )
        )
      )
      .orderBy(desc(claimsTable.updatedAt))
      .limit(letter.lawFirmId ? 20 : 60);
    const gpr = letter.lawFirmId
      ? null
      : await gprClaims(rows.map((r: { claimId: string }) => r.claimId));
    return rows
      .filter((r: { claimId: string }) => !gpr || gpr.has(r.claimId))
      .slice(0, 20)
      .map(caseRef);
  }

  /**
   * File a letter to a case of its firm, or move it to another one. The
   * next step becomes pending again (ATLAES has not acted on this case).
   */
  static async assign(
    letterId: string,
    claimId: string,
    actor: Actor,
    note: string | null
  ): Promise<AdminLetterView> {
    const letter = await loadLetter(letterId);
    assertWorkable(letter);
    if (letter.status === 'dismissed') {
      throw new LetterError('Invalid: the letter was dismissed', 409);
    }
    if (letter.nextStepStatus === 'done') {
      throw new LetterError(
        'Invalid: the next step was already released for this letter',
        409
      );
    }
    if (letter.claimId === claimId) {
      throw new LetterError('Invalid: the letter is already on this case');
    }
    const claim = await caseFor(letter.lawFirmId, claimId);
    if (!claim) throw new LetterError('Claim not found', 404);

    await db.transaction(async (tx: any) => {
      await lockUnchanged(tx, letter);
      // Filed there, or uploaded there by the firm and not confirmed yet.
      const before =
        letter.claimId ??
        (letter.correspondenceId ? letter.knownClaimId : null);
      const moved = !!before && before !== claimId;
      const actions = await actionsMoved(tx, letterId, claimId, {
        actorId: actor.id,
        reason: note ?? 'The letter was filed to another claim',
      });
      if (actions.blocked)
        throw new LetterError(
          'Invalid: the client of this claim was asked for something because of the letter. Accept or close that request, or end its Kontenklärung, on the claim first.',
          409,
          'request_open'
        );
      if (moved) await takeOffCase(tx, letter, before, actor.id);
      const correspondenceId = await fileToCase(
        tx,
        moved ? { ...letter, correspondenceId: null } : letter,
        claim,
        { userId: actor.id, role: 'admin' },
        'admin'
      );
      await tx
        .update(lawFirmLetters)
        .set({
          status: 'resolved',
          matchMethod: 'admin',
          claimId,
          correspondenceId,
          nextStepStatus: 'pending',
          handledNote: note,
          updatedAt: new Date(),
        })
        .where(eq(lawFirmLetters.id, letterId));
      await tx.insert(auditLogs).values({
        userId: actor.id,
        action: letter.claimId ? 'drv_letter_moved' : 'drv_letter_assigned',
        resource: 'law_firm_letter',
        resourceId: letterId,
        details: { from: letter.claimId, to: claimId, note },
      });
      await StaffTaskSources.letterChanged(tx, letterId, {
        actorId: actor.id,
        reason: note ?? 'Filed to a claim',
      });
      if (letter.claimId)
        await InternalReviewsService.letterMoved(
          tx,
          letterId,
          claimId,
          actor.id
        );
    });
    return this.getAdmin(letterId);
  }

  /** Not a case letter (e.g. a general notice): leaves the queue. */
  static async dismiss(
    letterId: string,
    actor: Actor,
    note: string
  ): Promise<AdminLetterView> {
    const letter = await loadLetter(letterId);
    assertWorkable(letter);
    if (letter.claimId) {
      throw new LetterError(
        'Invalid: the letter is filed to a case; mark it handled instead',
        409
      );
    }
    if (letter.status === 'dismissed') {
      throw new LetterError('Invalid: the letter was already dismissed', 409);
    }
    await refusePossible(letterId);
    const unchecked = await dismissBlock(letter);
    if (unchecked)
      throw new LetterError(unchecked.message, 409, unchecked.code);
    await db.transaction(async (tx: any) => {
      await lockUnchanged(tx, letter);
      await tx
        .update(lawFirmLetters)
        .set({
          status: 'dismissed',
          nextStepStatus: null,
          handledBy: actor.id,
          handledAt: new Date(),
          handledNote: note,
          updatedAt: new Date(),
        })
        .where(eq(lawFirmLetters.id, letterId));
      await tx.insert(auditLogs).values({
        userId: actor.id,
        action: 'drv_letter_dismissed',
        resource: 'law_firm_letter',
        resourceId: letterId,
        details: { note },
      });
      await StaffTaskSources.letterChanged(tx, letterId, {
        actorId: actor.id,
        reason: `Dismissed: ${note}`,
      });
      await clientLetterReviewed(tx, letter, actor.id);
    });
    return this.getAdmin(letterId);
  }

  /**
   * ATLAES releases the next step for a filed letter. Each action runs
   * the existing flow; the letter is only closed when that flow succeeds.
   */
  static async complete(
    letterId: string,
    input: (
      | {
          action: 'record_decision';
          receivedAt?: string | null;
          notificationDate?: string | null;
          objectionDeadline?: string | null;
          /** Staff read the letter: it grants the refund. */
          confirmRefundDecision?: boolean;
          /** "This is a refund decision after all": the written reason. */
          decisionTypeOverride?: string | null;
          note?: string | null;
        }
      | {
          action: 'notify_client';
          customerAction: string;
          customerActionDue?: string | null;
          infoRequestSource: 'customer' | 'file';
          note?: string | null;
        }
      | { action: 'mark_handled'; note: string }
    ) & {
      /** Pages without text, seen on the scan and confirmed as blank. */
      blankPages?: number[];
    },
    actor: Actor
  ): Promise<{ letter: AdminLetterView; result: Record<string, unknown> }> {
    const letter = await loadLetter(letterId);
    assertWorkable(letter);
    if (!letter.claimId) {
      throw new LetterError('Invalid: file the letter to a case first', 409);
    }
    // "Notify client" pressed again after it worked: its draft, no change.
    const pressedBefore = async () => {
      if (input.action !== 'notify_client') return null;
      const done = await earlierContact(letterId, letter.claimId!, true);
      return done?.sameAs(input)
        ? { letter: await this.getAdmin(letterId), result: { ...done.result } }
        : null;
    };
    if (letter.nextStepStatus !== 'pending') {
      const before =
        letter.nextStepAction === 'notify_client'
          ? await pressedBefore()
          : null;
      if (before) return before;
      throw new LetterError('Invalid: the next step was already released', 409);
    }
    const block = await originalBlock(letter, input.action, input.blankPages);
    if (block) throw new LetterError(block.message, 409, block.code);
    const claimId = letter.claimId;
    const counts = await countsOfLetter(db, letterId);
    if (input.action === 'mark_handled' && counts.required)
      throw actionsOpen(counts.required);
    if (
      input.action !== 'mark_handled' &&
      counts.steps.includes(input.action)
    ) {
      const before = await pressedBefore();
      if (before) return before;
      throw new LetterError(
        'Invalid: this next step was already taken for this letter',
        409
      );
    }
    let result: Record<string, unknown> = {};
    if (input.action !== 'record_decision') await refusePossible(letterId);

    if (input.action === 'record_decision') {
      const override = input.decisionTypeOverride?.trim();
      if (letter.letterType === 'rejection' && !override) {
        throw new LetterError(
          'This letter reads as a rejection, so it was not recorded as a refund decision. Use "Record DRV rejection" for the reason, the next step and the objection deadline. If it does grant the refund, use "This is a refund decision after all" and give the reason.',
          409,
          'not_a_refund_decision'
        );
      }
      if (
        letter.letterType !== 'refund_decision' &&
        !override &&
        !input.confirmRefundDecision
      ) {
        throw new LetterError(
          `This letter was read as "${LETTER_TYPE_LABELS[letter.letterType]}", not as a refund decision. Open it and confirm that it grants the refund, or choose another next step.`,
          409,
          'decision_type_unconfirmed'
        );
      }
      const bytes = await deps.download(letter.s3Key);
      const file = new File([new Uint8Array(bytes)], letter.fileName, {
        type: letter.fileType,
      });
      const decision = await PayoutFlowService.recordDecision(
        claimId,
        {
          file,
          // The upload day is the closest we know unless ATLAES enters it.
          // The objection deadline never follows from it.
          receivedAt: input.receivedAt || receivedOn(letter),
          atlaesReceivedAt: receivedOn(letter),
          notificationDate: input.notificationDate,
          objectionDeadline: input.objectionDeadline,
          confirmRefundDecision: input.confirmRefundDecision,
          decisionTypeOverride: override,
          letterType: letter.letterType,
          // The letter itself becomes the decision file, once checked.
          documentId: letter.documentId,
          verifyFirst: true,
        },
        actor
      );
      result = { decisionId: decision.id };
    }
    const notify = async () => {
      if (input.action !== 'notify_client') return;
      // The last try wrote the draft, and the letter was not closed.
      const before = await earlierContact(letterId, claimId, false);
      if (before) {
        if (!before.sameAs(input))
          throw new LetterError(
            `Invalid: this request was prepared already, only the letter was not closed. Press again with the same entries (${before.entries}). Change the text in the draft on the claim.`,
            409,
            'already_prepared'
          );
        result = before.result;
        return;
      }
      const contact = await ClientUpdatesService.logContact(
        claimId,
        {
          // Never the date as read: nobody confirmed it.
          contactDate:
            (await confirmedLetterDate(letterId)) ?? receivedOn(letter),
          channel: 'written',
          type: 'info_request',
          outcome: `DRV letter received ${
            fromFirm(letter)
              ? 'via the law firm'
              : letter.channel === 'staff_email'
                ? 'by e-mail'
                : 'from the client'
          } (${letter.fileName}).`,
          summaryEn: input.note ?? null,
          updateWarranted: true,
          infoRequestSource: input.infoRequestSource,
          customerAction: input.customerAction,
          customerActionDue: input.customerActionDue ?? null,
          // The date to answer by, as confirmed by staff, else as read. The
          // form says which of the two it is.
          details: {
            [LETTER_OF_CONTACT]: letterId,
            // Our own answer: a letter may be worked on long after its date.
            ...(input.infoRequestSource === 'file'
              ? { actionDate: addDaysIso(todayBerlin(), ANSWER_FROM_FILE_DAYS) }
              : {}),
            officeDeadline:
              (await letterBadges([letter])).get(letter.id)?.deadline ?? null,
          },
        },
        actor
      );
      result = { ...contact };
      await closeLeftOver(letterId, claimId, contact.contactId, actor.id);
    };

    const note =
      input.action === 'mark_handled' ? input.note : (input.note ?? null);
    const release = async (tx: any) => {
      if (
        input.action === 'notify_client' &&
        !(result.taskId && (await draftCounts(tx, result.taskId as string)))
      )
        throw new LetterError(
          'Invalid: the draft was replaced or discarded meanwhile, so the letter stays open. Press again to prepare a new one.',
          409,
          'draft_replaced'
        );
      await lockLetter(tx, letterId);
      const now = await countsOfLetter(tx, letterId);
      // Added while this was open on the screen.
      if (input.action === 'mark_handled' && now.required)
        throw actionsOpen(now.required);
      // Among other actions the client's answer is one more to wait for.
      const [asked] =
        now.total && input.action === 'notify_client'
          ? await tx
              .select()
              .from(clientRequests)
              .where(
                eq(clientRequests.contactLogId, result.contactId as string)
              )
              .limit(1)
          : [];
      if (asked)
        await addAction(
          tx,
          letter,
          actionOfRequest(asked, 'notify_client'),
          actor.id
        );
      else if (now.total && input.action !== 'mark_handled')
        await addAction(
          tx,
          letter,
          {
            kind: input.action,
            title:
              input.action === 'notify_client'
                ? input.customerAction
                : letter.fileName,
            status: 'done',
            outcome: note ?? HANDLED_AS[input.action],
          },
          actor.id
        );
      // The step is taken; the letter stays open for its other actions.
      const reviewed = !now.required;
      const finished = reviewed && !asked;
      if (reviewed && now.total)
        await markReviewed(
          tx,
          letterId,
          note ?? HANDLED_AS[input.action],
          actor.id
        );
      if (finished) {
        if (now.total) await settleOptional(tx, letterId, actor.id);
        await tx
          .update(lawFirmLetters)
          .set({
            nextStepStatus: 'done',
            nextStepAction:
              input.action === 'mark_handled'
                ? closingStep(now.steps)
                : input.action,
            handledBy: actor.id,
            handledAt: new Date(),
            handledNote: note,
            updatedAt: new Date(),
          })
          .where(eq(lawFirmLetters.id, letterId));
      }
      await tx.insert(auditLogs).values({
        userId: actor.id,
        action: 'drv_letter_next_step',
        resource: 'claim',
        resourceId: claimId,
        details: {
          letterId,
          action: input.action,
          note,
          ...(finished ? {} : { openActions: now.required + (asked ? 1 : 0) }),
          ...(input.blankPages?.length ? { blankPages: input.blankPages } : {}),
          ...result,
        },
      });
      await StaffTaskSources.letterChanged(tx, letterId, {
        actorId: actor.id,
        reason: [HANDLED_AS[input.action], note].filter(Boolean).join(': '),
      });
      if (reviewed) await clientLetterReviewed(tx, letter, actor.id);
    };
    const work = (): Promise<'free' | 'busy' | 'taken'> =>
      db.transaction(async (tx: any) => {
        if (input.action === 'notify_client') {
          const state = await notifyState(tx, letter);
          if (state !== 'free') return state;
          await notify();
        }
        await release(tx);
        return 'free';
      });
    let state = await work();
    for (let n = 0; state === 'busy' && n < NOTIFY_WAITS; n++) {
      await new Promise((done) => setTimeout(done, NOTIFY_WAIT_MS));
      state = await work();
    }
    if (state !== 'free') {
      const before = state === 'taken' ? await pressedBefore() : null;
      if (before) return before;
      throw new LetterError(
        'Invalid: this next step was already taken for this letter. Please reload.',
        409
      );
    }
    return { letter: await this.getAdmin(letterId), result };
  }
}
