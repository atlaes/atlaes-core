/**
 * Account-statement upload (platform brief Part 2, E1). The firm uploads
 * its escrow-account export (.xlsx or CSV); each credit line is matched to
 * a case by the payment reference (./gpr-match.ts, other services ./match.ts).
 * A match records "funds received" (amount and value date authoritative) via
 * FundsService; unmatched credits go to the ATLAES reconciliation queue and
 * are looked at again when a decision is published or corrected.
 *
 * Receiving a file (./receive.ts) comes before processing it: the uploader
 * gets a receipt, and only ATLAES sees what became of the rows.
 *
 * An import can stop at any point and be repeated: a line is 'matched'
 * only together with its booked funds (one transaction). Until then it
 * waits in the queue, and a repeated upload books it, but only while it is
 * marked as started (`booking_started_at`): the booking was interrupted or
 * failed technically. Once it was refused, or staff may have recorded the
 * money by hand, only an action of staff books it. Uploads of one firm are
 * stored one after the other, so the same credit in two files at the same
 * time is still one credit.
 */

import {
  and,
  asc,
  desc,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  ne,
  notExists,
  or,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { downloadFile } from '../../utils/s3';
import { auditLogs, lawFirms, users } from '../../drizzle/schema/shared';
import {
  claimsTable,
  isBavCashout,
  resolveCaseType,
} from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import {
  fundsReceipts,
  statementImports,
  statementLines,
  type StatementImportRow,
  type StatementImportState,
  type StatementLineRow,
  type StatementLineStatus,
} from '../../drizzle/schema/payout-queue';
import { forbiddenMessage } from '../../utils/staff-roles';
import { OpsSettingsService } from '../ops-settings';
import {
  CREDIT_OF_OTHER_CUSTOMER,
  otherHolder,
  takeFromHolder,
  type CreditHolder,
} from '../payout-customers/holder';
import { StaffRolesService } from '../staff-roles';
import {
  auditReassignment,
  OUTSIDE_CREDIT,
  bookedElsewhere,
  HAND_RECORD_DAYS,
  type BookedElsewhere,
} from '../payout-queue/booked-elsewhere';
import { FundsService, LINE_RESOLVED } from '../payout-queue/funds';
import { PayoutFlowError, PayoutFlowService } from '../payout-flow';
import {
  bookingDateOf,
  extractRows,
  findHeaderRow,
  layoutKey,
  cellText,
  refuseSecondTable,
  isCompleteMap,
  suggestColumnMap,
  tableHeaders,
  type StatementColumnMap,
  type StatementRow,
} from './columns';
import { MATCH_REASON_TEXT, type MatchReason } from './match';
import { matchGprCredit, type GprMatch } from './gpr-match';
import type { TermsForBooking } from '../payout-customers/terms';
import { matchCandidates } from './gpr-candidates';
import { draftPeople, unlessDraft } from './drafts';
import type { DirectionQuestion } from './direction';
import { checkFile, type FileSummary } from './confirm';
import type { LayoutEffect } from './effect';
import { waitsFor, type Override, type OverrideDetails } from './gate';
import { activeLayout, correctionFor, saveLayout } from './layouts';
import { readStatementGrid, statementLineHash } from './parse';
import { lockStatements, receiveStatement } from './receive';
import { rowPeriod, statedPeriod } from './coverage';
import { countFile, type FileCount } from './file-check';
import { syncDuplicateTasks } from './duplicate-tasks';
import { todayBerlin } from '../payout-flow/deadlines';
import {
  describeSimilar,
  disputedText,
  duplicateMark,
  markOf,
  similarCredits,
  type DuplicateMark,
  type SimilarCredit,
} from './duplicates';

export * from './columns';
export * from './match';
export { readStatementGrid, detectFileKind, statementLineHash } from './parse';

/** The table of a file; refused when it holds more than one. */
function readTable(fileName: string, buf: Buffer) {
  const read = readStatementGrid(fileName, buf);
  const headerRowIndex = findHeaderRow(read.grid);
  refuseSecondTable(read.grid, headerRowIndex);
  return {
    ...read,
    headerRowIndex,
    headers: tableHeaders(read.grid, headerRowIndex),
  };
}

export interface StatementPreview {
  fileKind: 'xlsx' | 'csv';
  headers: string[];
  headerRowIndex: number;
  sampleRows: string[][];
  suggestedMap: Partial<StatementColumnMap>;
  /** For this choice of columns (default: the suggested one). */
  questions: DirectionQuestion[];
  /** Why this choice is not accepted, except from a manager (./gate.ts). */
  refusals: string[];
  /** Of the whole file; null while a question is open. */
  effect: LayoutEffect | null;
  /** Who confirms it, and the hash that does; null while one is open. */
  summary: FileSummary | null;
}

export interface StatementLineView {
  id: string;
  lineNo: number;
  valueDate: string | null;
  amount: number | null;
  reference: string;
  payer: string;
  status: StatementLineStatus;
  matchReason: MatchReason | null;
  matchReasonText: string | null;
  /** GPR: what the rule found or missed, in a sentence. */
  matchWhy?: string | null;
  matchedCase: { claimId: string; name: string; vsnr: string | null } | null;
  firmSuggestion: string | null;
  resolutionNote: string | null;
  /** As the bank booked it; not every export has the column. */
  bookingDate: string | null;
}

export interface StatementImportResult {
  id: string;
  state: StatementImportState;
  /** Why it is not processed. */
  error: string | null;
  /** Uploaded before: nothing was imported again. */
  repeat?: boolean;
  fileName: string;
  fileKind: string;
  createdAt: string | null;
  uploadedBy: string | null;
  /** Null until it is processed. */
  columnMap: StatementColumnMap | null;
  matchedCount: number;
  unmatchedCount: number;
  matchedTotal: number;
  lines: StatementLineView[];
}

export interface LastUpload {
  importId: string;
  fileName: string;
  createdAt: string | null;
  uploadedBy: string | null;
}

const nameOf = (c: { firstName: string | null; lastName: string | null }) =>
  [c.firstName, c.lastName].filter(Boolean).join(' ').trim();

/** Note on a line between storing it and booking its funds. */
const NOT_BOOKED =
  'Matched to a case, but the funds are not booked yet. If this does not change within a few minutes, the import was interrupted: check the case, then assign the payment.';
const POSSIBLE_DUPLICATE =
  'Possible duplicate: another credit with the same date, amount, reference and payer was already imported. Check whether two payments arrived before assigning or dismissing it.';

const CHANGED =
  'Nothing was booked: the file, its columns or the saved answer are not the ones of the summary you confirmed. Check the summary again.';

const similarNote = (credits: SimilarCredit[]) =>
  `Possible duplicate: a credit with the same amount or reference came within 14 days (${describeSimilar(credits)}). A manager has to decide whether these are two payments.`;

const directionNote = (amount: number, reason: string | null) =>
  `The file does not say for certain whether these EUR ${amount.toFixed(2)} came in or went out, so nothing was booked. ${reason ?? ''} Compare it with the bank statement: record it on the case by hand if it came in, dismiss this row if it went out.`;

/** `statement_import.confirm_every_file` */
const confirmsAll = async () =>
  (await OpsSettingsService.statementImport()).confirm_every_file;

const usableMap = (map: unknown): StatementColumnMap | null =>
  isCompleteMap(map as Partial<StatementColumnMap> | null)
    ? (map as StatementColumnMap)
    : null;

interface HandRecord {
  claimId: string;
  releaseId: string | null;
  /** Of its release; null when it has none. */
  status: string | null;
  text: string;
}

const listHand = (records: HandRecord[]) =>
  records.map((r) => r.text).join('; ');

const unbookedNote = (hand: HandRecord[]) =>
  `No booking is linked to this line; it may have been recorded by hand. Check the case before you assign it.${hand.length ? ` Recorded by hand: ${listHand(hand)}.` : ''}`;

/**
 * Handover ch. 07: a duplicate marked as disputed, or money that moves, is
 * a manager's. A possible duplicate nobody disputes is settled by a case
 * manager too, with evidence and a reason.
 */
type MoneyRight = 'cases.work' | 'money.approve_difference' | 'money.reassign';

const notAllowed = (capability: MoneyRight, found?: string) =>
  new PayoutFlowError(
    [found, forbiddenMessage(capability)].filter(Boolean).join(' '),
    403,
    'role_forbidden'
  );

/** Nothing is booked yet, so this is not about money that moves. */
export const MANAGER_CONFIRMS =
  'Only a manager can confirm this bank statement. Please ask a manager to check the summary.';

export const MANAGER_BOOKS_REFUSED =
  'Only a manager can book a file that was refused. Please ask a manager to compare it with the bank statement.';

/** The line as the matching rules read it. */
const creditOf = (
  l: Pick<StatementLineRow, 'reference' | 'payer' | 'amount'>
) => ({
  reference: l.reference ?? '',
  payer: l.payer ?? '',
  amountCents: Math.round(Number(l.amount) * 100),
});

async function assertMay(
  adminId: string,
  capability: MoneyRight
): Promise<void> {
  if (!(await StaffRolesService.staffCan(adminId, capability)))
    throw notAllowed(capability);
}

const MOVED_CREDIT =
  'A credit of this amount with the same reference or value date was booked before, on another case or on a release that was cancelled.';

const movedText = (b: BookedElsewhere) =>
  b.kind === 'outside' ? OUTSIDE_CREDIT : MOVED_CREDIT;

/** Lines that stand for a credit of their own, not for one seen before. */
const isOwnCredit = (l: Pick<StatementLineRow, 'status'>) =>
  !['duplicate', 'debit', 'invalid'].includes(l.status);

export interface ReconciliationCase {
  claimId: string;
  name: string;
  vsnr: string | null;
  lawFirmRef: string | null;
}

const reconciliationCase = (c: {
  id: string;
  firstName: string | null;
  lastName: string | null;
  vsnr: string | null;
  lawFirmRef: string | null;
}): ReconciliationCase => ({
  claimId: c.id,
  name: nameOf(c),
  vsnr: c.vsnr,
  lawFirmRef: c.lawFirmRef,
});

/** Rows of the file; null unless every one of them could be read. */
export const reliableCount = (
  imp: Pick<StatementImportResult, 'state' | 'lines'>
): number | null =>
  imp.state === 'done' &&
  imp.lines.length > 0 &&
  imp.lines.every((l) => l.valueDate != null && l.amount != null)
    ? imp.lines.length
    : null;

const onlyCompanyPension = (cases: Parameters<typeof isBavCashout>[0][]) =>
  cases.length > 0 && cases.every(isBavCashout);

export class StatementImportService {
  /** The firm's latest stored file, whatever became of it afterwards. */
  static async lastUpload(firmId: string): Promise<LastUpload | null> {
    const [row] = await db
      .select({
        importId: statementImports.id,
        fileName: statementImports.fileName,
        createdAt: statementImports.createdAt,
        via: statementImports.uploadedVia,
        email: users.email,
      })
      .from(statementImports)
      .leftJoin(users, eq(users.id, statementImports.uploadedBy))
      .where(
        and(
          eq(statementImports.lawFirmId, firmId),
          ne(statementImports.state, 'not_stored')
        )
      )
      .orderBy(desc(statementImports.createdAt))
      .limit(1);
    if (!row) return null;
    return {
      importId: row.importId,
      fileName: row.fileName,
      createdAt: row.createdAt?.toISOString() ?? null,
      uploadedBy: row.via === 'staff' ? 'ATLAES' : (row.email ?? null),
    };
  }

  /** The table of a stored file, for staff to choose its columns. */
  static async previewImport(
    importId: string,
    chosen?: Partial<StatementColumnMap>
  ): Promise<StatementPreview> {
    const row = await this.importRow(importId);
    if (!row.s3Key) throw new Error('File not found');
    return this.preview(
      row.lawFirmId,
      row.fileName,
      await downloadFile(row.s3Key),
      chosen,
      importId
    );
  }

  static async preview(
    firmId: string,
    fileName: string,
    buf: Buffer,
    chosen?: Partial<StatementColumnMap>,
    importId: string | null = null
  ): Promise<StatementPreview> {
    const { kind, grid, headerRowIndex, headers } = readTable(fileName, buf);
    const saved = await activeLayout(firmId, headers);
    const suggestedMap =
      usableMap(saved?.columnMap) ??
      (await correctionFor(firmId, headers)) ??
      suggestColumnMap(headers);
    const map = isCompleteMap(chosen) ? chosen : suggestedMap;
    const usable =
      isCompleteMap(map) &&
      [map.valueDate, map.amount, map.reference].every((h) =>
        headers.includes(h)
      )
        ? map
        : null;
    const check =
      usable &&
      checkFile(
        importId,
        { grid, headerRowIndex },
        usable,
        saved,
        await confirmsAll()
      );
    const ready = check && !check.parsed.questions.length ? check : null;
    return {
      fileKind: kind,
      headers,
      headerRowIndex,
      sampleRows: grid
        .slice(headerRowIndex + 1, headerRowIndex + 6)
        .map((r) => headers.map((_, i) => cellText(r?.[i]))),
      suggestedMap,
      // Open whatever was answered: the form shows every question.
      questions: usable
        ? extractRows(
            grid,
            {
              ...usable,
              amountSigned: undefined,
              meanings: undefined,
              incomingColumn: undefined,
            },
            headerRowIndex
          ).questions
        : [],
      refusals: check?.refusals ?? [],
      effect: ready?.effect ?? null,
      summary: ready?.summary ?? null,
    };
  }

  private static async importRow(
    importId: string
  ): Promise<StatementImportRow> {
    const [row] = await db
      .select()
      .from(statementImports)
      .where(eq(statementImports.id, importId))
      .limit(1);
    if (!row) throw new Error('Statement not found');
    return row;
  }

  /** Stores the file and processes it; fails only if it is not stored. */
  static async importStatement(input: {
    firmId: string;
    userId: string;
    fileName: string;
    buf: Buffer;
    via?: 'firm' | 'staff';
    columnMap?: Partial<StatementColumnMap> | null;
    ip?: string | null;
  }): Promise<StatementImportResult> {
    const { row, repeat } = await receiveStatement({
      ...input,
      via: input.via ?? 'firm',
    });
    await db.insert(auditLogs).values({
      userId: input.userId,
      action: 'law_firm_statement_upload',
      resource: 'law_firm',
      resourceId: input.firmId,
      details: {
        importId: row.id,
        fileName: input.fileName,
        via: input.via ?? 'firm',
        ...(repeat ? { repeatOf: row.createdAt?.toISOString() } : {}),
      },
      ipAddress: input.ip ?? null,
    });
    // The file is stored, and that is what the uploader is told. Nothing
    // that happens from here on may turn it into an error.
    await this.process(row.id, input.userId, {
      buf: input.buf,
      columnMap: input.columnMap,
    }).catch((error: unknown) =>
      logger.error('[Statement] processing failed', toErrorMeta(error))
    );
    return { ...(await this.getImport(input.firmId, row.id))!, repeat };
  }

  /**
   * Turns a stored file into statement lines and books what is matched.
   * Can be repeated at any time: the rows of a file are written once, a
   * second run only finishes bookings that stopped halfway. Nothing is stored
   * or booked without `confirm`, the hash of the summary a person saw
   * (./confirm.ts), unless the setting allows it. A refused file also needs
   * the `override` of a manager. Returns why the given columns or the
   * confirmation were not accepted, else null.
   */
  static async process(
    importId: string,
    actorId: string,
    given: {
      buf?: Buffer;
      columnMap?: Partial<StatementColumnMap> | null;
      override?: Override | null;
      confirm?: string | null;
    } = {}
  ): Promise<string | null> {
    if (
      given.override &&
      !(await StaffRolesService.staffCan(actorId, 'money.reassign'))
    )
      throw new PayoutFlowError(MANAGER_BOOKS_REFUSED, 403, 'role_forbidden');
    if (given.confirm) await assertMay(actorId, 'cases.work');
    const imp = await this.importRow(importId);
    if (imp.state === 'done') {
      await this.finishImport(importId, actorId);
      return null;
    }
    if (imp.state === 'not_stored')
      throw new Error('Invalid state: this file was not stored');
    const notDone = (state: 'failed' | 'needs_columns', error: string) =>
      db
        .update(statementImports)
        .set({ state, error })
        .where(
          and(
            eq(statementImports.id, importId),
            // A parallel run may have done it meanwhile.
            ne(statementImports.state, 'done')
          )
        );
    let denied: Error | null = null;
    try {
      const buf = given.buf ?? (await downloadFile(imp.s3Key!));
      const { kind, grid, delimiter, headerRowIndex, headers } = readTable(
        imp.fileName,
        buf
      );
      const active = await activeLayout(imp.lawFirmId, headers);
      const saved = isCompleteMap(given.columnMap) ? null : active;
      const map = isCompleteMap(given.columnMap)
        ? given.columnMap
        : usableMap(saved?.columnMap);
      const unconfirmed = () =>
        notDone(
          'needs_columns',
          'The columns of this file were not confirmed yet. Choose them to process it.'
        );
      if (!map) {
        await unconfirmed();
        return null;
      }
      const columnMap: StatementColumnMap = {
        valueDate: map.valueDate,
        amount: map.amount,
        reference: map.reference,
        payer: map.payer ?? null,
        amountSigned: map.amountSigned,
        meanings: map.meanings,
        incomingColumn: map.incomingColumn,
        layout: layoutKey(headers),
      };
      const everyFile = await confirmsAll();
      const { parsed, refusals, differs, profile, effect, summary } = checkFile(
        importId,
        { grid, headerRowIndex },
        columnMap,
        active,
        everyFile
      );
      const waits = parsed.questions.length > 0;
      if (refusals.length && (waits || !given.override)) {
        const why = `Nothing was booked. ${refusals.join(' ')} A manager can have it booked with a written reason.`;
        await notDone('needs_columns', why);
        return saved && !given.confirm ? null : why;
      }
      if (waits) {
        await notDone('needs_columns', waitsFor(parsed.questions));
        return null;
      }
      if (everyFile && !given.confirm) {
        const why = `Nothing is booked yet: ${
          summary.confirmBy === 'manager' ? 'a manager' : 'somebody'
        } has to check the summary of this file and confirm it. ${summary.why.join(' ')}`.trim();
        await notDone('needs_columns', why);
        return given.columnMap ? why : null;
      }
      if (!everyFile && saved && differs.length) {
        await notDone(
          'needs_columns',
          `Nothing was booked: this file differs from those the saved answer was confirmed on. ${differs.join(' ')} Check the columns and confirm them again.`
        );
        return null;
      }
      const manager = await StaffRolesService.staffCan(
        actorId,
        'money.reassign'
      );
      if (everyFile && summary.confirmBy === 'manager' && !manager) {
        denied = new PayoutFlowError(
          ['Nothing was booked.', ...summary.why, MANAGER_CONFIRMS].join(' '),
          403,
          'role_forbidden'
        );
        throw denied;
      }
      if (given.confirm && given.confirm !== summary.hash) return CHANGED;
      const seen = given.override?.incoming;
      const { incoming, outgoing, unclear, period } = effect;
      if (
        refusals.length &&
        (incoming.count !== seen?.count || incoming.total !== seen.total)
      )
        return 'Nothing was booked: the figures of the file are not the ones you confirmed. Check them again.';
      const figures = {
        incoming: { count: incoming.count, total: incoming.total },
        outgoing: { count: outgoing.count, total: outgoing.total },
        unclear: unclear.count,
        period,
        balance: summary.balance,
      };
      const override =
        refusals.length && given.override
          ? {
              reason: given.override.reason,
              details: { refusals, ...figures },
            }
          : null;
      const head = grid
        .slice(0, headerRowIndex)
        .map((r) => (r ?? []).map(cellText).filter(Boolean).join(' '));
      const rows = await this.storeLines(
        imp,
        { fileKind: kind, columnMap },
        {
          headers,
          // A person vouches for this file: that is kept with the answer.
          savedId: given.confirm ? null : (saved?.id ?? null),
          actorId,
          manager,
          profile,
          override,
          confirmed: given.confirm
            ? { hash: given.confirm, layoutId: active?.id ?? null, figures }
            : null,
        },
        parsed.rows,
        head,
        countFile(
          { kind, buf, delimiter },
          grid,
          headerRowIndex,
          parsed.amountColumns
        )
      );
      // A manager withdrew the saved answer meanwhile.
      if (!rows) {
        await unconfirmed();
        return given.confirm ? CHANGED : null;
      }
      const { stored, earlier } = rows;
      for (const line of stored)
        if (line.claimId) await this.bookLine(line, actorId);
      // The same credits from an earlier upload that stopped halfway.
      await this.finishEarlier(earlier, actorId);
      await this.refreshCounts(importId);
      await syncDuplicateTasks(actorId);
    } catch (error) {
      if (denied) throw denied;
      logger.error('[Statement] import failed', toErrorMeta(error));
      const message = error instanceof Error ? error.message : '';
      await notDone(
        'failed',
        /^Invalid/.test(message)
          ? message
          : 'The file could not be processed. Process it again; if that fails too, tell the developers.'
      );
    }
    return null;
  }

  /** A processed file came again: finish what stopped, repeat nothing. */
  private static async finishImport(
    importId: string,
    actorId: string
  ): Promise<void> {
    const same = alias(statementLines, 'same_line');
    const lines = await db
      .select()
      .from(statementLines)
      .where(
        exists(
          db
            .select({ id: same.id })
            .from(same)
            .where(
              and(
                eq(same.importId, importId),
                eq(same.lawFirmId, statementLines.lawFirmId),
                eq(same.dedupeHash, statementLines.dedupeHash)
              )
            )
        )
      );
    await this.finishEarlier(lines.filter(isOwnCredit), actorId);
    await syncDuplicateTasks(actorId);
  }

  private static async storeLines(
    imp: StatementImportRow,
    file: { fileKind: string; columnMap: StatementColumnMap },
    /** Without `savedId` the answers are new and are saved with the rows. */
    answer: {
      headers: string[];
      savedId: string | null;
      actorId: string;
      manager: boolean;
      profile: string[];
      override: { reason: string; details: OverrideDetails } | null;
      confirmed: {
        hash: string;
        /** The saved answer that counted for the summary. */
        layoutId: string | null;
        figures: Omit<OverrideDetails, 'refusals'>;
      } | null;
    },
    parsedRows: StatementRow[],
    head: string[],
    inFileItself: FileCount
  ): Promise<{
    stored: StatementLineRow[];
    earlier: StatementLineRow[];
  } | null> {
    const importId = imp.id;
    const firmId = imp.lawFirmId;
    const candidates = await matchCandidates(firmId);
    const drafts = await draftPeople();
    const hashes = parsedRows.map((r) => statementLineHash(firmId, r));
    const uploadDay = todayBerlin(imp.createdAt ?? new Date());
    const booked = rowPeriod(
      parsedRows.map((r) => ({
        bookingDate: bookingDateOf(r.raw),
        valueDate: r.valueDate,
      })),
      uploadDay
    );
    const stated = statedPeriod(head, booked, uploadDay);
    const period = stated ?? booked;
    // Rows of unknown direction are stored without an amount.
    const undecided = parsedRows.reduce(
      (cents, r) =>
        cents +
        (r.direction === 'unknown' ? Math.round((r.amount ?? 0) * 100) : 0),
      0
    );

    return db.transaction(async (tx: any) => {
      await lockStatements(tx, firmId);
      // Another run was faster: the rows of a file are written once.
      const [current] = await tx
        .select({ state: statementImports.state })
        .from(statementImports)
        .where(eq(statementImports.id, importId));
      if (current?.state === 'done') return { stored: [], earlier: [] };
      if (
        answer.confirmed &&
        ((await activeLayout(firmId, answer.headers, tx))?.id ?? null) !==
          answer.confirmed.layoutId
      )
        return null;
      let layoutId = answer.savedId;
      if (layoutId) {
        const now = await activeLayout(firmId, answer.headers, tx);
        if (now?.id !== layoutId) return null;
      } else
        layoutId = await saveLayout(tx, {
          firmId,
          headers: answer.headers,
          columnMap: file.columnMap,
          profile: answer.profile,
          actorId: answer.actorId,
          manager: answer.manager,
          importId,
        });
      if (answer.confirmed)
        await tx.insert(auditLogs).values({
          userId: answer.actorId,
          action: 'statement_confirmed',
          resource: 'law_firm',
          resourceId: firmId,
          details: {
            importId,
            fileName: imp.fileName,
            summary: answer.confirmed.hash,
            manager: answer.manager,
            ...answer.confirmed.figures,
          },
        });
      if (answer.override)
        await tx.insert(auditLogs).values({
          userId: answer.actorId,
          action: 'statement_refusal_overridden',
          resource: 'law_firm',
          resourceId: firmId,
          details: {
            importId,
            fileName: imp.fileName,
            reason: answer.override.reason,
            ...answer.override.details,
          },
        });
      const sameLines: StatementLineRow[] = hashes.length
        ? await tx
            .select()
            .from(statementLines)
            .where(
              and(
                eq(statementLines.lawFirmId, firmId),
                inArray(statementLines.dedupeHash, [...new Set(hashes)])
              )
            )
        : [];
      const known = sameLines.filter(isOwnCredit);
      const seen = new Map<string, number>();
      for (const l of known)
        seen.set(l.dedupeHash, (seen.get(l.dedupeHash) ?? 0) + 1);
      const inFile = new Map<string, number>();

      const values = parsedRows.map((r, i) => {
        const hash = hashes[i];
        let status: StatementLineStatus;
        let match: GprMatch | null = null;
        let claimId: string | null = null;
        let suggestions: string[] = [];
        let note: string | null = null;
        const undecidedRow = r.direction === 'unknown' && r.amount != null;
        if (undecidedRow) {
          status = 'invalid';
          note = directionNote(r.amount!, r.reason);
        } else if (r.amount == null || r.valueDate == null) {
          status = 'invalid';
          note = r.reason ?? 'The value date could not be read.';
        } else if (r.direction === 'debit' || r.amount <= 0) status = 'debit';
        else {
          // Identical lines in one file are separate payments. As many of
          // them as were imported before are those same payments again.
          const nth = (inFile.get(hash) ?? 0) + 1;
          inFile.set(hash, nth);
          if (nth <= (seen.get(hash) ?? 0)) status = 'duplicate';
          else {
            status = 'unmatched';
            const credit = {
              reference: r.reference,
              payer: r.payer,
              amountCents: Math.round(r.amount * 100),
            };
            match = unlessDraft(
              matchGprCredit(credit, candidates),
              credit,
              drafts
            );
            suggestions = match.claimId ? [match.claimId] : match.suggestions;
            // Staff decide on a second one; nothing is booked for it.
            if (nth > 1) note = POSSIBLE_DUPLICATE;
            else if (match.claimId) {
              claimId = match.claimId;
              note = NOT_BOOKED;
            }
          }
        }
        return {
          importId,
          lawFirmId: firmId,
          lineNo: r.line,
          valueDate: r.valueDate,
          amount: r.amount == null || undecidedRow ? null : r.amount.toFixed(2),
          reference: r.reference,
          payer: r.payer.slice(0, 255) || null,
          raw: r.raw,
          status,
          matchReason: match?.reason ?? null,
          matchEvidence: match?.evidence ?? null,
          claimId,
          suggestedClaimIds: suggestions.length ? suggestions : null,
          resolutionNote: note,
          bookingStartedAt: claimId ? new Date() : null,
          dedupeHash: hash,
        };
      });
      const rows: StatementLineRow[] = values.length
        ? await tx.insert(statementLines).values(values).returning()
        : [];
      await tx
        .update(statementImports)
        .set({
          ...file,
          layoutId,
          ...(answer.confirmed
            ? { confirmedBy: answer.actorId, confirmedAt: new Date() }
            : {}),
          ...(answer.override
            ? {
                overrideReason: answer.override.reason,
                overrideBy: answer.actorId,
                overrideAt: new Date(),
                overrideDetails: answer.override.details,
              }
            : {}),
          state: 'done',
          error: null,
          processedAt: new Date(),
          lineCount: parsedRows.length,
          fileRows: inFileItself.rows,
          fileTotal: ((inFileItself.cents - undecided) / 100).toFixed(2),
          periodFrom: period?.from ?? null,
          periodTo: period?.to ?? null,
          periodSource: stated
            ? 'file'
            : !period
              ? null
              : parsedRows.some((r) => bookingDateOf(r.raw))
                ? 'rows'
                : 'value_days',
        })
        .where(eq(statementImports.id, importId));
      await this.refreshCounts(importId, tx);
      return { stored: rows, earlier: known };
    });
  }

  /**
   * Books the funds of a line on the case it was matched to; the line
   * becomes 'matched' in the same transaction. When staff recorded what may
   * be the same money by hand, it goes to them instead. On failure it stays
   * in the queue with the reason: for good when the booking was refused,
   * until the next upload when it failed technically.
   *
   * The match may be older than the booking (an interrupted import, two
   * credits for one case in a file), so it has to hold now as well.
   */
  private static async bookLine(
    line: StatementLineRow,
    actorId: string | null
  ): Promise<void> {
    let forStaff: string | null = null;
    try {
      const now = unlessDraft(
        matchGprCredit(creditOf(line), await matchCandidates(line.lawFirmId)),
        creditOf(line),
        await draftPeople()
      );
      if (now.claimId !== line.claimId) {
        const hand = await this.handRecorded(line, line.claimId);
        await this.leaveToStaff(
          line,
          hand.length
            ? unbookedNote(hand)
            : `Not booked: ${now.evidence?.why ?? MATCH_REASON_TEXT[now.reason]} A person has to check it.`
        );
        return;
      }
      await FundsService.recordFundsReceived({
        claimId: line.claimId!,
        amountEur: Number(line.amount),
        valueDate: line.valueDate!,
        statementLineId: line.id,
        statementLine: {
          // Exactly the state it was read in: staff may have resolved it.
          from: [line.status as StatementLineStatus],
          started: true,
          set: {
            status: 'matched',
            claimId: line.claimId,
            bookingStartedAt: null,
            suggestedClaimIds: null,
            resolutionNote: null,
          },
        },
        statementReference: line.reference,
        actorId,
        beforeBooking: async (tx) => {
          const hand = await this.handRecorded(line, line.claimId, tx);
          if (hand.length) forStaff = unbookedNote(hand);
          // The same rule as for staff: an upload never moves booked money.
          else {
            const moved = await this.movedCredit(tx, line, line.claimId!);
            const similar = moved
              ? []
              : await this.disputed(tx, line.id, line.claimId!);
            if (moved)
              forStaff = `${movedText(moved)} A manager has to decide which case it belongs to.`;
            else if (similar.length) forStaff = similarNote(similar);
          }
          if (forStaff) throw new PayoutFlowError(forStaff, 409);
        },
        onBooked: async (tx, releaseId) => {
          if (now.evidence)
            await tx.insert(auditLogs).values({
              userId: actorId,
              action: 'statement_line_matched',
              resource: 'claim',
              resourceId: line.claimId,
              details: {
                lineId: line.id,
                releaseId,
                amount: line.amount,
                rule: now.reason,
                evidence: now.evidence,
              },
            });
        },
      });
    } catch (error) {
      if (forStaff) {
        await this.leaveToStaff(line, forStaff);
        return;
      }
      if ((error as { code?: string }).code === LINE_RESOLVED) return;
      logger.error('[Statement] recording funds failed', toErrorMeta(error));
      const note = `Recording funds failed: ${error instanceof Error ? error.message : 'error'}`;
      if (error instanceof PayoutFlowError) await this.leaveToStaff(line, note);
      else
        await db
          .update(statementLines)
          .set({ resolutionNote: note })
          .where(
            and(
              eq(statementLines.id, line.id),
              eq(statementLines.status, line.status),
              isNotNull(statementLines.bookingStartedAt)
            )
          );
    }
  }

  /**
   * Puts an unbooked line in front of staff without a case (only as a
   * suggestion), so that nothing but an action of staff can book it.
   */
  private static async leaveToStaff(
    line: StatementLineRow,
    note: string
  ): Promise<void> {
    await db
      .update(statementLines)
      .set({
        status: 'unmatched',
        claimId: null,
        bookingStartedAt: null,
        suggestedClaimIds: [line.claimId!],
        resolutionNote: note,
      })
      .where(
        and(
          eq(statementLines.id, line.id),
          eq(statementLines.status, line.status),
          // Booked by a parallel upload meanwhile: leave it alone.
          notExists(
            db
              .select({ id: fundsReceipts.id })
              .from(fundsReceipts)
              .where(eq(fundsReceipts.statementLineId, line.id))
          )
        )
      );
  }

  /**
   * Funds of the same firm and amount that staff recorded by hand around
   * the same time: they may be the money of this line. With `caseId` also
   * other amounts on that case (a typing error).
   */
  static async handRecorded(
    line: StatementLineRow,
    caseId: string | null = null,
    tx: any = db
  ): Promise<HandRecord[]> {
    if (line.amount == null || !line.valueDate) return [];
    const rows: (Omit<HandRecord, 'text'> & {
      firstName: string | null;
      lastName: string | null;
      lawFirmRef: string | null;
      amount: string;
      valueDate: string;
    })[] = await tx
      .select({
        claimId: claimsTable.id,
        firstName: claimsTable.firstName,
        lastName: claimsTable.lastName,
        lawFirmRef: claimsTable.lawFirmRef,
        amount: fundsReceipts.amountReceived,
        valueDate: fundsReceipts.valueDate,
        releaseId: payoutReleases.id,
        status: payoutReleases.status,
      })
      .from(fundsReceipts)
      .innerJoin(claimsTable, eq(claimsTable.id, fundsReceipts.claimId))
      .leftJoin(
        payoutReleases,
        eq(payoutReleases.id, fundsReceipts.payoutReleaseId)
      )
      .where(
        and(
          isNull(fundsReceipts.statementLineId),
          eq(claimsTable.lawFirmId, line.lawFirmId),
          or(
            eq(fundsReceipts.amountReceived, line.amount),
            caseId ? eq(fundsReceipts.claimId, caseId) : undefined
          ),
          sql`abs(${fundsReceipts.valueDate} - ${line.valueDate}::date) <= ${HAND_RECORD_DAYS}`,
          sql`${payoutReleases.status} is distinct from 'cancelled'`
        )
      )
      .orderBy(asc(fundsReceipts.createdAt));
    return rows.map((r) => ({
      claimId: r.claimId,
      releaseId: r.releaseId,
      status: r.status,
      text: `EUR ${r.amount}, value date ${r.valueDate}, case ${nameOf(r) || r.claimId}${r.lawFirmRef ? ` (${r.lawFirmRef})` : ''}`,
    }));
  }

  /** Credits this one may repeat; a rule for GPR cases only. */
  private static async disputed(
    tx: any,
    lineId: string,
    claimId: string
  ): Promise<SimilarCredit[]> {
    const [claim] = await tx
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .limit(1);
    if (!claim || isBavCashout(claim)) return [];
    // Refused by the booking itself, which says what to do first.
    const [open] = await tx
      .select({ id: payoutReleases.id })
      .from(payoutReleases)
      .where(
        and(
          eq(payoutReleases.claimId, claimId),
          eq(payoutReleases.status, 'open')
        )
      )
      .limit(1);
    if (open) return [];
    return (await similarCredits([lineId], tx)).get(lineId) ?? [];
  }

  /** All cases it may belong to are CompanyPension: no duplicate rule. */
  static async onlyForCompanyPension(
    line: Pick<StatementLineRow, 'suggestedClaimIds'>,
    tx: any = db
  ): Promise<boolean> {
    const ids = line.suggestedClaimIds ?? [];
    return onlyCompanyPension(
      ids.length
        ? await tx
            .select()
            .from(claimsTable)
            .where(inArray(claimsTable.id, ids))
        : []
    );
  }

  /** This credit is known from another case, or came back from one. */
  private static movedCredit(
    tx: any,
    line: StatementLineRow,
    claimId: string
  ): Promise<BookedElsewhere | null> {
    return bookedElsewhere(tx, {
      claimId,
      amountEur: Number(line.amount),
      valueDate: line.valueDate!,
      reference: line.reference,
    });
  }

  /**
   * Lines of earlier uploads that turned up again: books those whose
   * booking was started and never finished, and lets booked ones finish
   * their match and invoice. All others stay as they are: a line in the
   * staff queue is booked by staff only.
   */
  private static async finishEarlier(
    earlier: StatementLineRow[],
    actorId: string
  ): Promise<void> {
    const lines = earlier.filter(
      (l) =>
        l.claimId && ['matched', 'assigned', 'unmatched'].includes(l.status)
    );
    if (!lines.length) return;
    const receipts = await db
      .select({ id: fundsReceipts.statementLineId })
      .from(fundsReceipts)
      .where(
        inArray(
          fundsReceipts.statementLineId,
          lines.map((l) => l.id)
        )
      );
    const booked = new Set(receipts.map((r) => r.id));
    for (const line of lines) {
      if (booked.has(line.id)) {
        await PayoutFlowService.recheckOpenRelease(line.claimId!, {
          id: actorId,
        }).catch((error: unknown) =>
          logger.error('[Statement] recheck failed', toErrorMeta(error))
        );
      } else {
        // Shown as booked by an import from before Dec 2026 that stopped.
        const old = line.status !== 'unmatched';
        if (old ? this.isRunning(line) : !line.bookingStartedAt) continue;
        if (old)
          await this.leaveToStaff(
            line,
            unbookedNote(await this.handRecorded(line, line.claimId))
          );
        else await this.bookLine(line, actorId);
        await this.refreshCounts(line.importId);
      }
    }
  }

  /**
   * A decision was published or corrected: looks again at the credits of the
   * firm that wait for a case, and books those the rules now settle. Left
   * alone are credits staff have to decide on (refused, possibly recorded by
   * hand, taken back) and those of files nobody confirmed. Where the credit
   * was seen to differ from the decision, a corrected amount settles it only
   * when a manager corrected that decision.
   */
  static async recheckOpenLines(
    firmId: string,
    actorId: string | null,
    /** The case whose decision changed. */
    changedClaimId: string | null = null
  ): Promise<number> {
    const rows: { line: StatementLineRow }[] = await db
      .select({ line: statementLines })
      .from(statementLines)
      .innerJoin(
        statementImports,
        eq(statementImports.id, statementLines.importId)
      )
      .where(
        and(
          eq(statementLines.lawFirmId, firmId),
          eq(statementLines.status, 'unmatched'),
          isNull(statementLines.claimId),
          isNull(statementLines.resolutionNote),
          isNull(statementLines.duplicateDisputedAt),
          isNotNull(statementLines.amount),
          isNotNull(statementLines.valueDate),
          eq(statementImports.state, 'done'),
          isNotNull(statementImports.confirmedAt)
        )
      )
      .orderBy(asc(statementLines.createdAt), asc(statementLines.lineNo));
    if (!rows.length) return 0;
    const before = await this.bookedBefore(rows.map((r) => r.line.id));
    const mayDecide =
      !!actorId &&
      (await StaffRolesService.staffCan(actorId, 'money.approve_difference'));
    const candidates = await matchCandidates(firmId);
    const drafts = await draftPeople();
    let booked = 0;
    for (const { line } of rows) {
      if (before.includes(line.id)) continue;
      const found = unlessDraft(
        matchGprCredit(creditOf(line), candidates),
        creditOf(line),
        drafts
      );
      if (!found.evidence) continue;
      const book =
        found.claimId &&
        (line.matchReason !== 'name_other_amount' ||
          (mayDecide && found.claimId === changedClaimId));
      if (!book && found.claimId) continue;
      // Still as it was read: staff or another run may have been faster.
      const [taken]: StatementLineRow[] = await db
        .update(statementLines)
        .set({
          matchReason: found.reason,
          matchEvidence: found.evidence,
          suggestedClaimIds: found.claimId
            ? [found.claimId]
            : found.suggestions.length
              ? found.suggestions
              : null,
          ...(book
            ? {
                claimId: found.claimId,
                resolutionNote: NOT_BOOKED,
                bookingStartedAt: new Date(),
              }
            : {}),
        })
        .where(
          and(
            eq(statementLines.id, line.id),
            eq(statementLines.status, 'unmatched'),
            isNull(statementLines.claimId),
            isNull(statementLines.resolutionNote),
            isNull(statementLines.duplicateDisputedAt)
          )
        )
        .returning();
      if (!taken || !book) continue;
      await this.bookLine(taken, actorId);
      await this.refreshCounts(taken.importId);
      booked++;
    }
    if (booked) await syncDuplicateTasks(actorId);
    return booked;
  }

  private static isRunning(line: StatementLineRow): boolean {
    const since = line.resolvedAt ?? line.createdAt;
    return !!since && Date.now() - since.getTime() < 10 * 60_000;
  }

  static async refreshCounts(importId: string, tx: any = db): Promise<void> {
    const lines: StatementLineRow[] = await tx
      .select()
      .from(statementLines)
      .where(eq(statementLines.importId, importId));
    const matched = lines.filter(
      (l) => l.status === 'matched' || l.status === 'assigned'
    );
    const unmatched = lines.filter((l) => l.status === 'unmatched');
    // Money of the statement that is accounted for on a case.
    const total = matched.reduce((s, l) => s + Number(l.amount ?? 0), 0);
    await tx
      .update(statementImports)
      .set({
        matchedCount: matched.length,
        unmatchedCount: unmatched.length,
        matchedTotal: total.toFixed(2),
      })
      .where(eq(statementImports.id, importId));
  }

  private static async viewLines(
    lines: StatementLineRow[]
  ): Promise<StatementLineView[]> {
    const claimIds = [
      ...new Set(lines.map((l) => l.claimId).filter(Boolean)),
    ] as string[];
    const claims = claimIds.length
      ? await db
          .select({
            id: claimsTable.id,
            firstName: claimsTable.firstName,
            lastName: claimsTable.lastName,
            vsnr: claimsTable.vsnr,
          })
          .from(claimsTable)
          .where(inArray(claimsTable.id, claimIds))
      : [];
    return lines
      .sort((a, b) => a.lineNo - b.lineNo)
      .map((l) => {
        const c = claims.find((x) => x.id === l.claimId);
        const reason = (l.matchReason as MatchReason | null) ?? null;
        return {
          id: l.id,
          lineNo: l.lineNo,
          valueDate: l.valueDate,
          amount: l.amount == null ? null : Number(l.amount),
          reference: l.reference ?? '',
          payer: l.payer ?? '',
          status: l.status as StatementLineStatus,
          matchReason: reason,
          matchReasonText: reason ? MATCH_REASON_TEXT[reason] : null,
          matchWhy: l.matchEvidence?.why ?? null,
          matchedCase: c
            ? { claimId: c.id, name: nameOf(c), vsnr: c.vsnr }
            : null,
          firmSuggestion: l.firmSuggestion,
          resolutionNote: l.resolutionNote,
          bookingDate: bookingDateOf(l.raw),
        };
      });
  }

  static async getImport(
    firmId: string | null,
    importId: string
  ): Promise<StatementImportResult | null> {
    const [imp] = await db
      .select({ row: statementImports, email: users.email })
      .from(statementImports)
      .leftJoin(users, eq(users.id, statementImports.uploadedBy))
      .where(
        firmId
          ? and(
              eq(statementImports.id, importId),
              eq(statementImports.lawFirmId, firmId)
            )
          : eq(statementImports.id, importId)
      )
      .limit(1);
    if (!imp) return null;
    const row: StatementImportRow = imp.row;
    const lines = await db
      .select()
      .from(statementLines)
      .where(eq(statementLines.importId, importId));
    return {
      id: row.id,
      fileName: row.fileName,
      fileKind: row.fileKind,
      createdAt: row.createdAt?.toISOString() ?? null,
      uploadedBy: imp.email ?? null,
      state: row.state,
      error: row.error,
      columnMap: usableMap(row.columnMap),
      matchedCount: row.matchedCount,
      unmatchedCount: row.unmatchedCount,
      matchedTotal: Number(row.matchedTotal),
      lines: await this.viewLines(lines),
    };
  }

  /**
   * Reconciliation queue, for ATLAES only: credits without a case, and rows
   * that could not be read (of files from after migration 0084).
   */
  static async listReconciliation(firmId: string | null = null): Promise<
    (StatementLineView & {
      importId: string;
      fileName: string;
      /** Whose escrow account received it. */
      firm: { id: string; name: string };
      suggestions: ReconciliationCase[];
      /** Only a manager may assign or dismiss it. */
      bookedBefore: boolean;
      /** Credits it may repeat; then staff need evidence (`disputed`). */
      similar: SimilarCredit[];
      disputed: boolean;
      /** Marked as disputed: only a manager may assign or dismiss it. */
      dispute: DuplicateMark | null;
    })[]
  > {
    const rows = await db
      .select({
        line: statementLines,
        fileName: statementImports.fileName,
        firmName: lawFirms.name,
      })
      .from(statementLines)
      .innerJoin(
        statementImports,
        eq(statementImports.id, statementLines.importId)
      )
      .leftJoin(lawFirms, eq(lawFirms.id, statementLines.lawFirmId))
      .where(
        and(
          or(
            eq(statementLines.status, 'unmatched'),
            and(
              eq(statementLines.status, 'invalid'),
              isNotNull(statementImports.fileRows)
            )
          ),
          firmId ? eq(statementLines.lawFirmId, firmId) : undefined
        )
      )
      .orderBy(desc(statementLines.createdAt));
    const views = await this.viewLines(rows.map((r) => r.line));
    const suggestionIds = [
      ...new Set(rows.flatMap((r) => r.line.suggestedClaimIds ?? [])),
    ];
    const cases = suggestionIds.length
      ? await db
          .select()
          .from(claimsTable)
          .where(inArray(claimsTable.id, suggestionIds))
      : [];
    const ids = views.map((v) => v.id);
    const booked = await this.bookedBefore(ids);
    const similar = await similarCredits(ids);
    return views.map((v) => {
      const r = rows.find((x) => x.line.id === v.id)!;
      const suggested = (r.line.suggestedClaimIds ?? []).flatMap((id) =>
        cases.filter((s) => s.id === id)
      );
      const same = similar.get(v.id) ?? [];
      return {
        ...v,
        importId: r.line.importId,
        fileName: r.fileName,
        firm: { id: r.line.lawFirmId, name: r.firmName ?? 'Unknown firm' },
        bookedBefore: booked.includes(v.id),
        similar: same,
        disputed:
          !!r.line.duplicateDisputedAt ||
          (same.length > 0 && !onlyCompanyPension(suggested)),
        dispute: markOf(r.line),
        suggestions: suggested.map(reconciliationCase),
      };
    });
  }

  /**
   * ATLAES: cases of the firm that received the funds, by name, VSNR or
   * Aktenzeichen — the only cases assign() accepts for this line.
   */
  static async searchCases(
    lineId: string,
    q: string
  ): Promise<ReconciliationCase[]> {
    const [line] = await db
      .select({ lawFirmId: statementLines.lawFirmId })
      .from(statementLines)
      .where(eq(statementLines.id, lineId))
      .limit(1);
    if (!line) throw new Error('Line not found');
    const term = q.trim();
    if (term.length < 2) return [];
    const like = `%${term.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
    const compactTerm = `%${term.replace(/\s+/g, '').toUpperCase()}%`;
    const rows = await db
      .select({
        id: claimsTable.id,
        firstName: claimsTable.firstName,
        lastName: claimsTable.lastName,
        vsnr: claimsTable.vsnr,
        lawFirmRef: claimsTable.lawFirmRef,
      })
      .from(claimsTable)
      .where(
        and(
          eq(claimsTable.lawFirmId, line.lawFirmId),
          ne(claimsTable.status, 'draft'),
          or(
            sql`(coalesce(${claimsTable.firstName}, '') || ' ' || coalesce(${claimsTable.lastName}, '')) ilike ${like}`,
            sql`${claimsTable.lawFirmRef} ilike ${like}`,
            sql`upper(replace(coalesce(${claimsTable.vsnr}, ''), ' ', '')) like ${compactTerm}`
          )
        )
      )
      .orderBy(desc(claimsTable.updatedAt))
      .limit(20);
    return rows.map(reconciliationCase);
  }

  /**
   * ATLAES assigns an unmatched receipt to a case → E1 on that case. Money
   * that looks recorded already is refused with a code, and booked only
   * with the matching confirmation:
   *  - `recorded_on_other_case`: recorded by hand on another case of the
   *    firm, or known from another booking (payout-queue/booked-elsewhere)
   *    → `confirmOtherCase` with `reassignmentReason`;
   *  - `credit_of_other_customer`: entered for another payout customer
   *    → `earlierCase` with that customer's case;
   *  - `funds_already_recorded`: recorded on this case → `separateReason`,
   *    why this is a second, separate payment;
   *  - `possible_duplicate`: a credit with the same amount or reference
   *    came within 14 days → `separateReason` and `duplicateEvidence`.
   *    Open to case managers, unless it is marked as disputed;
   *  - `second_payment_waits`: the first payout is not signed yet, so a
   *    second payment has to wait.
   * All other confirmations are a manager's; anyone else is refused.
   */
  static async assign(input: {
    lineId: string;
    claimId: string;
    adminId: string;
    note?: string | null;
    confirmOtherCase?: boolean;
    reassignmentReason?: string | null;
    separateReason?: string | null;
    /** What shows that a possible duplicate is a payment of its own. */
    duplicateEvidence?: string | null;
    /** The payout customer's case it was entered for, confirmed by staff. */
    earlierCase?: string | null;
    /** Saved and fixed in the same booking (services/payout-customers). */
    terms?: TermsForBooking | null;
  }): Promise<void> {
    const reason = input.reassignmentReason?.trim() || null;
    const separate = input.separateReason?.trim() || null;
    const evidence = input.duplicateEvidence?.trim() || null;
    const [line] = await db
      .select()
      .from(statementLines)
      .where(eq(statementLines.id, input.lineId))
      .limit(1);
    if (!line) throw new Error('Line not found');
    if (line.status !== 'unmatched')
      throw new Error('Invalid state: line is not in the reconciliation queue');
    const [claim] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, input.claimId))
      .limit(1);
    if (!claim) throw new Error('Claim not found');
    if (claim.lawFirmId !== line.lawFirmId) {
      throw new Error(
        'Invalid claim: the case is not handled by the firm whose account received the funds'
      );
    }
    const why = input.note?.trim() || separate || reason;
    // With evidence it is about a possible duplicate (checked below).
    if (separate)
      await assertMay(
        input.adminId,
        evidence ? 'cases.work' : 'money.approve_difference'
      );
    if (input.confirmOtherCase)
      await assertMay(input.adminId, 'money.reassign');
    const mayReassign = await StaffRolesService.staffCan(
      input.adminId,
      'money.reassign'
    );
    const mayDecide = await StaffRolesService.staffCan(
      input.adminId,
      'money.approve_difference'
    );
    let other: HandRecord[] = [];
    let similar: SimilarCredit[] = [];
    // Where the money was booked before, each case once.
    let from: BookedElsewhere[] = [];
    // The payout customer this credit was entered for, when another one.
    let holder: CreditHolder | null = null;
    const bookedBefore = await this.wasBookedBefore(line.id);
    const check = async (tx: any) => {
      const marked = await duplicateMark(tx, line.id, true);
      if (marked && !mayDecide)
        throw notAllowed('money.approve_difference', disputedText(marked));
      const hand = await this.handRecorded(line, null, tx);
      // An open release is refused below, with what to do about it.
      const same = hand.filter(
        (r) => r.claimId === claim.id && r.status !== 'open'
      );
      if (same.length && !separate)
        throw new PayoutFlowError(
          `These funds may already be recorded for this case: ${listHand(same)}. If it is the same money, dismiss this line; if not, confirm a second, separate payment`,
          409,
          'funds_already_recorded'
        );
      // A second payment on the same case stays a manager's decision.
      if (same.length && !mayDecide)
        throw notAllowed(
          'money.approve_difference',
          `These funds may already be recorded for this case: ${listHand(same)}.`
        );
      other = hand.filter((r) => r.claimId !== claim.id);
      const moved = await this.movedCredit(tx, line, claim.id);
      from = moved ? [moved] : [];
      for (const r of other)
        if (!from.some((f) => f.claimId === r.claimId))
          from.push({
            kind: 'other_case',
            claimId: r.claimId,
            releaseId: r.releaseId,
            statementLineId: null,
          });
      if (from.length) {
        const found = other.length
          ? `The same amount was recorded by hand on another case of this firm: ${listHand(other)}.`
          : movedText(moved!);
        if (!mayReassign) throw notAllowed('money.reassign', found);
        if (!input.confirmOtherCase)
          throw new PayoutFlowError(
            `${found} Check whether it is the same money, then confirm with a reason`,
            409,
            'recorded_on_other_case'
          );
        if (!reason)
          throw new PayoutFlowError(
            'Give the reason for booking this credit on this case',
            400,
            'reason_required'
          );
      }
      holder = await otherHolder(tx, line.id, claim.id);
      if (holder) {
        const found = `This payment was entered for another payout customer: ${holder.name}.`;
        if (!bookedBefore && !holder.released && !mayReassign)
          throw notAllowed('money.reassign', found);
        if (input.earlierCase !== holder.claimId)
          throw new PayoutFlowError(
            `${found} Check whose money it is, then confirm that it belongs to this case`,
            409,
            CREDIT_OF_OTHER_CUSTOMER
          );
      }
      similar = await this.disputed(tx, line.id, claim.id);
      // Evidence for a duplicate that is none opens nothing.
      if (separate && !similar.length && !mayDecide)
        throw notAllowed('money.approve_difference');
      if ((similar.length || marked) && !(separate && evidence)) {
        const found = similar.length
          ? `Possible duplicate: ${describeSimilar(similar)}.`
          : disputedText(marked!);
        throw new PayoutFlowError(
          `${found} If these are two payments, confirm it with the evidence and a reason; if not, dismiss this line`,
          409,
          'possible_duplicate'
        );
      }
      if (!why && resolveCaseType(claim) === 'drv_refund')
        throw new PayoutFlowError(
          'Give the reason for assigning this payment to this case',
          400,
          'reason_required'
        );
    };
    try {
      await FundsService.recordFundsReceived({
        claimId: claim.id,
        amountEur: Number(line.amount),
        valueDate: line.valueDate!,
        statementLineId: line.id,
        // Assigned together with the booking, or not at all.
        statementLine: {
          from: ['unmatched'],
          set: {
            status: 'assigned',
            claimId: claim.id,
            resolvedBy: input.adminId,
            resolvedAt: new Date(),
            bookingStartedAt: null,
            resolutionNote:
              [
                input.note?.trim(),
                separate && `Second, separate payment: ${separate}`,
                evidence && `Evidence: ${evidence}`,
              ]
                .filter(Boolean)
                .join(' ') || null,
          },
        },
        // Passes the check for money already on this case: managers only.
        confirmSeparatePayment: !!separate && mayDecide,
        statementReference: line.reference,
        actorId: input.adminId,
        terms: input.terms?.booking,
        beforeBooking: check,
        onBooked: async (tx, toReleaseId) => {
          if (holder)
            await takeFromHolder(tx, holder, {
              lineId: line.id,
              toClaimId: claim.id,
              actorId: input.adminId,
            });
          await input.terms?.save(tx, toReleaseId);
          for (const f of from)
            await auditReassignment(tx, {
              from: f,
              toClaimId: claim.id,
              toReleaseId,
              amountEur: Number(line.amount),
              valueDate: line.valueDate!,
              reference: line.reference,
              reason: reason!,
              actorId: input.adminId,
            });
          await tx.insert(auditLogs).values({
            userId: input.adminId,
            action: 'statement_line_assigned',
            resource: 'claim',
            resourceId: claim.id,
            details: {
              lineId: line.id,
              releaseId: toReleaseId,
              amount: line.amount,
              reason: why,
              suggested: line.suggestedClaimIds?.includes(claim.id) ?? false,
              rule: line.matchReason,
              evidence: line.matchEvidence,
            },
          });
          if (separate || other.length)
            await tx.insert(auditLogs).values({
              userId: input.adminId,
              action: 'statement_line_confirmed',
              resource: 'claim',
              resourceId: claim.id,
              details: {
                lineId: line.id,
                amount: line.amount,
                separatePaymentReason: separate,
                evidence,
                similarCredits: similar.map((c) => c.lineId),
                recordedByHandElsewhere: other.map((r) => r.text),
              },
            });
        },
      });
    } catch (error) {
      if ((error as { code?: string }).code === LINE_RESOLVED)
        throw new Error('Invalid state: line already resolved');
      throw error;
    }
    await this.refreshCounts(line.importId);
    await syncDuplicateTasks(input.adminId);
  }

  /**
   * The credit was booked to a case and came back when its release was
   * cancelled (PayoutFlowService.cancelRelease lists the lines it reopens;
   * the line itself keeps no trace).
   */
  static async wasBookedBefore(lineId: string): Promise<boolean> {
    return (await this.bookedBefore([lineId])).length > 0;
  }

  private static async bookedBefore(lineIds: string[]): Promise<string[]> {
    if (!lineIds.length) return [];
    const rows = await db
      .select({ id: statementLines.id })
      .from(statementLines)
      .where(
        and(
          inArray(statementLines.id, lineIds),
          sql`exists (select 1 from ${auditLogs} where ${auditLogs.action} = 'payout_release_cancelled' and ${auditLogs.details}->'statementLinesReopened' @> to_jsonb(array[${statementLines.id}::text]))`
        )
      );
    return rows.map((r) => r.id);
  }

  /**
   * ATLAES: not a refund receipt (e.g. fee refund, wrong booking), or a row
   * that could not be read and holds no credit. A possible duplicate needs
   * evidence, and a manager once it is marked as disputed.
   */
  static async dismiss(input: {
    lineId: string;
    adminId: string;
    note: string;
    duplicateEvidence?: string | null;
  }): Promise<void> {
    const evidence = input.duplicateEvidence?.trim() || null;
    const similar =
      (await similarCredits([input.lineId])).get(input.lineId) ?? [];
    const marked = await duplicateMark(db, input.lineId);
    const mayDecide = await StaffRolesService.staffCan(
      input.adminId,
      'money.approve_difference'
    );
    if (marked && !mayDecide)
      throw notAllowed('money.approve_difference', disputedText(marked));
    if (similar.length || marked) {
      const [found] = await db
        .select()
        .from(statementLines)
        .where(eq(statementLines.id, input.lineId));
      if (!found || marked || !(await this.onlyForCompanyPension(found))) {
        await assertMay(input.adminId, 'cases.work');
        if (!evidence)
          throw new PayoutFlowError(
            `${similar.length ? `Possible duplicate: ${describeSimilar(similar)}.` : disputedText(marked!)} Record what shows that it is the same payment`,
            409,
            'possible_duplicate'
          );
      }
    }
    const line = await db.transaction(async (tx: any) => {
      const [row]: StatementLineRow[] = await tx
        .update(statementLines)
        .set({
          status: 'dismissed',
          bookingStartedAt: null,
          resolvedBy: input.adminId,
          resolvedAt: new Date(),
          resolutionNote: [input.note, evidence && `Evidence: ${evidence}`]
            .filter(Boolean)
            .join(' '),
        })
        .where(
          and(
            eq(statementLines.id, input.lineId),
            inArray(statementLines.status, ['unmatched', 'invalid']),
            // Marked by somebody at this moment: a manager's now.
            mayDecide ? undefined : isNull(statementLines.duplicateDisputedAt)
          )
        )
        .returning();
      if (row)
        await tx.insert(auditLogs).values({
          userId: input.adminId,
          action: 'statement_line_dismissed',
          resource: 'law_firm',
          resourceId: row.lawFirmId,
          details: {
            lineId: row.id,
            amount: row.amount,
            reason: input.note,
            evidence,
            similarCredits: similar.map((c) => c.lineId),
          },
        });
      return row;
    });
    if (!line) throw new Error('Line not found');
    await this.refreshCounts(line.importId);
    await syncDuplicateTasks(input.adminId);
  }
}
