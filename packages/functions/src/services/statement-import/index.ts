/**
 * Account-statement upload (platform brief Part 2, E1). The firm uploads
 * its escrow-account export (.xlsx or CSV); each credit line is matched to
 * a case by VSNR/name in the payment reference. A match records "funds
 * received" (amount and value date authoritative) via FundsService;
 * unmatched credits go to the ATLAES reconciliation queue.
 *
 * An import can stop at any point and be repeated: a line is 'matched'
 * only together with its booked funds (one transaction). Until then it
 * waits in the queue with the case it was matched to, and a repeated
 * upload books it. Uploads of one firm are stored one after the other, so
 * the same credit in two files at the same time is still one credit.
 */

import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  ne,
  notExists,
  or,
  sql,
} from 'drizzle-orm';
import { randomUUID } from 'crypto';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { uploadFile } from '../../utils/s3';
import { auditLogs, lawFirms, users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  fundsReceipts,
  statementImports,
  statementLines,
  type StatementImportRow,
  type StatementLineRow,
  type StatementLineStatus,
} from '../../drizzle/schema/payout-queue';
import { FundsService, LINE_RESOLVED } from '../payout-queue/funds';
import { PayoutFlowService } from '../payout-flow';
import {
  extractRows,
  findHeaderRow,
  headerLabels,
  cellText,
  isCompleteMap,
  suggestColumnMap,
  type StatementColumnMap,
} from './columns';
import {
  matchStatementLine,
  MATCH_REASON_TEXT,
  type MatchCandidate,
  type MatchReason,
} from './match';
import { readStatementGrid, statementLineHash } from './parse';

export * from './columns';
export * from './match';
export { readStatementGrid, detectFileKind, statementLineHash } from './parse';

export interface StatementPreview {
  fileKind: 'xlsx' | 'csv';
  headers: string[];
  headerRowIndex: number;
  sampleRows: string[][];
  suggestedMap: Partial<StatementColumnMap>;
  lastMap: StatementColumnMap | null;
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
  matchedCase: { claimId: string; name: string; vsnr: string | null } | null;
  firmSuggestion: string | null;
  resolutionNote: string | null;
}

export interface StatementImportResult {
  id: string;
  fileName: string;
  fileKind: string;
  createdAt: string | null;
  uploadedBy: string | null;
  columnMap: StatementColumnMap;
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
  columnMap: StatementColumnMap;
}

const nameOf = (c: { firstName: string | null; lastName: string | null }) =>
  [c.firstName, c.lastName].filter(Boolean).join(' ').trim();

/** Note on a line between storing it and booking its funds. */
const NOT_BOOKED =
  'Matched to a case, but the funds are not booked yet. If this does not change within a few minutes, the import was interrupted: check the case, then assign the payment.';
const POSSIBLE_DUPLICATE =
  'Possible duplicate: another credit with the same date, amount, reference and payer was already imported. Check whether two payments arrived before assigning or dismissing it.';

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

export class StatementImportService {
  static async lastUpload(firmId: string): Promise<LastUpload | null> {
    const [row] = await db
      .select({
        importId: statementImports.id,
        fileName: statementImports.fileName,
        createdAt: statementImports.createdAt,
        columnMap: statementImports.columnMap,
        email: users.email,
      })
      .from(statementImports)
      .leftJoin(users, eq(users.id, statementImports.uploadedBy))
      .where(eq(statementImports.lawFirmId, firmId))
      .orderBy(desc(statementImports.createdAt))
      .limit(1);
    if (!row) return null;
    return {
      importId: row.importId,
      fileName: row.fileName,
      createdAt: row.createdAt?.toISOString() ?? null,
      uploadedBy: row.email ?? null,
      columnMap: row.columnMap as StatementColumnMap,
    };
  }

  static async preview(
    firmId: string,
    fileName: string,
    buf: Buffer
  ): Promise<StatementPreview> {
    const { kind, grid } = readStatementGrid(fileName, buf);
    const headerRowIndex = findHeaderRow(grid);
    const headers = headerLabels(grid[headerRowIndex] ?? []);
    const last = await this.lastUpload(firmId);
    const lastMap =
      last && isCompleteMap(last.columnMap) ? last.columnMap : null;
    return {
      fileKind: kind,
      headers,
      headerRowIndex,
      sampleRows: grid
        .slice(headerRowIndex + 1, headerRowIndex + 6)
        .map((r) => headers.map((_, i) => cellText(r?.[i]))),
      suggestedMap: suggestColumnMap(headers, lastMap),
      lastMap,
    };
  }

  private static async candidates(firmId: string): Promise<MatchCandidate[]> {
    const rows = await db
      .select({
        claimId: claimsTable.id,
        firstName: claimsTable.firstName,
        lastName: claimsTable.lastName,
        vsnr: claimsTable.vsnr,
        lawFirmRef: claimsTable.lawFirmRef,
      })
      .from(claimsTable)
      .where(
        and(eq(claimsTable.lawFirmId, firmId), isNotNull(claimsTable.lastName))
      );
    return rows;
  }

  static async importStatement(input: {
    firmId: string;
    userId: string;
    fileName: string;
    buf: Buffer;
    columnMap?: Partial<StatementColumnMap> | null;
    ip?: string | null;
  }): Promise<StatementImportResult> {
    const { kind, grid } = readStatementGrid(input.fileName, input.buf);
    const headerRowIndex = findHeaderRow(grid);
    const headers = headerLabels(grid[headerRowIndex] ?? []);
    let map = input.columnMap ?? null;
    if (!isCompleteMap(map)) {
      const last = await this.lastUpload(input.firmId);
      const suggested = suggestColumnMap(
        headers,
        last && isCompleteMap(last.columnMap) ? last.columnMap : null
      );
      map = { ...suggested, ...(map ?? {}) } as Partial<StatementColumnMap>;
    }
    if (!isCompleteMap(map)) {
      throw new Error(
        'Invalid column mapping: choose the columns for value date, amount and payment reference'
      );
    }
    const columnMap: StatementColumnMap = {
      valueDate: map.valueDate,
      amount: map.amount,
      reference: map.reference,
      payer: map.payer ?? null,
    };
    const parsed = extractRows(grid, columnMap, headerRowIndex);
    const candidates = await this.candidates(input.firmId);

    const hashes = parsed.rows.map((r) => statementLineHash(input.firmId, r));
    const importId = randomUUID();
    const safeName = input.fileName.replace(/[^\w.\-]+/g, '_').slice(-200);
    let s3Key: string | null =
      `law-firm/${input.firmId}/statements/${importId}/${safeName}`;
    try {
      await uploadFile(
        s3Key,
        input.buf,
        kind === 'xlsx'
          ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          : 'text/csv'
      );
    } catch (error) {
      // The money matters more than the copy: import without it.
      logger.error('[Statement] file upload failed', toErrorMeta(error));
      s3Key = null;
    }

    const { stored, earlier } = await db.transaction(async (tx: any) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`statement-import:${input.firmId}`}, 0))`
      );
      const sameLines: StatementLineRow[] = hashes.length
        ? await tx
            .select()
            .from(statementLines)
            .where(
              and(
                eq(statementLines.lawFirmId, input.firmId),
                inArray(statementLines.dedupeHash, [...new Set(hashes)])
              )
            )
        : [];
      const known = sameLines.filter(isOwnCredit);
      const seen = new Map<string, number>();
      for (const l of known)
        seen.set(l.dedupeHash, (seen.get(l.dedupeHash) ?? 0) + 1);
      const inFile = new Map<string, number>();

      await tx.insert(statementImports).values({
        id: importId,
        lawFirmId: input.firmId,
        uploadedBy: input.userId,
        fileName: input.fileName.slice(0, 255),
        fileKind: kind,
        s3Key,
        columnMap,
        lineCount: parsed.rows.length,
      });
      const values = parsed.rows.map((r, i) => {
        const hash = hashes[i];
        let status: StatementLineStatus;
        let match: ReturnType<typeof matchStatementLine> | null = null;
        let claimId: string | null = null;
        let suggestions: string[] = [];
        let note: string | null = null;
        if (r.amount == null || r.valueDate == null) status = 'invalid';
        else if (r.amount <= 0) status = 'debit';
        else {
          // Identical lines in one file are separate payments. As many of
          // them as were imported before are those same payments again.
          const nth = (inFile.get(hash) ?? 0) + 1;
          inFile.set(hash, nth);
          if (nth <= (seen.get(hash) ?? 0)) status = 'duplicate';
          else {
            status = 'unmatched';
            match = matchStatementLine(r.reference, candidates, r.payer);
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
          lawFirmId: input.firmId,
          lineNo: r.line,
          valueDate: r.valueDate,
          amount: r.amount == null ? null : r.amount.toFixed(2),
          reference: r.reference,
          payer: r.payer.slice(0, 255) || null,
          raw: r.raw,
          status,
          matchReason: match?.reason ?? null,
          claimId,
          suggestedClaimIds: suggestions.length ? suggestions : null,
          resolutionNote: note,
          dedupeHash: hash,
        };
      });
      const rows: StatementLineRow[] = values.length
        ? await tx.insert(statementLines).values(values).returning()
        : [];
      await this.refreshCounts(importId, tx);
      return { stored: rows, earlier: known };
    });

    for (const line of stored)
      if (line.claimId) await this.bookLine(line, input.userId);
    // The same credits from an earlier upload that stopped halfway.
    await this.finishEarlier(earlier, input.userId);

    await this.refreshCounts(importId);
    await db.insert(auditLogs).values({
      userId: input.userId,
      action: 'law_firm_statement_upload',
      resource: 'law_firm',
      resourceId: input.firmId,
      details: {
        importId,
        fileName: input.fileName,
        lines: parsed.rows.length,
        originalStored: !!s3Key,
      },
      ipAddress: input.ip ?? null,
    });
    return (await this.getImport(input.firmId, importId))!;
  }

  /**
   * Books the funds of a line on the case it was matched to; the line
   * becomes 'matched' in the same transaction. On failure it stays in the
   * queue with the reason.
   */
  private static async bookLine(
    line: StatementLineRow,
    actorId: string
  ): Promise<void> {
    try {
      await FundsService.recordFundsReceived({
        claimId: line.claimId!,
        amountEur: Number(line.amount),
        valueDate: line.valueDate!,
        statementLineId: line.id,
        statementLine: {
          // Exactly the state it was read in: staff may have resolved it.
          from: [line.status as StatementLineStatus],
          set: {
            status: line.status === 'assigned' ? 'assigned' : 'matched',
            claimId: line.claimId,
            suggestedClaimIds: null,
            resolutionNote: null,
          },
        },
        statementReference: line.reference,
        actorId,
      });
    } catch (error) {
      if ((error as { code?: string }).code === LINE_RESOLVED) return;
      logger.error('[Statement] recording funds failed', toErrorMeta(error));
      await db
        .update(statementLines)
        .set({
          status: 'unmatched',
          suggestedClaimIds: [line.claimId!],
          resolutionNote: `Recording funds failed: ${error instanceof Error ? error.message : 'error'}`,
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
  }

  /**
   * Lines of earlier uploads that turned up again: books those that were
   * matched but never booked, and lets booked ones finish their match and
   * invoice. Lines without a case (unmatched, possible duplicates, taken
   * back by staff) and dismissed ones stay as they are.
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
        await this.bookLine(line, actorId);
        await this.refreshCounts(line.importId);
      }
    }
  }

  private static async refreshCounts(
    importId: string,
    tx: any = db
  ): Promise<void> {
    const lines: StatementLineRow[] = await tx
      .select()
      .from(statementLines)
      .where(eq(statementLines.importId, importId));
    const matched = lines.filter(
      (l) => l.status === 'matched' || l.status === 'assigned'
    );
    const unmatched = lines.filter((l) => l.status === 'unmatched');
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
          matchedCase: c
            ? { claimId: c.id, name: nameOf(c), vsnr: c.vsnr }
            : null,
          firmSuggestion: l.firmSuggestion,
          resolutionNote: l.resolutionNote,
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
      columnMap: row.columnMap as StatementColumnMap,
      matchedCount: row.matchedCount,
      unmatchedCount: row.unmatchedCount,
      matchedTotal: Number(row.matchedTotal),
      lines: await this.viewLines(lines),
    };
  }

  /** Reconciliation queue: unmatched credits (firm-scoped or all for ATLAES). */
  static async listReconciliation(firmId: string | null): Promise<
    (StatementLineView & {
      importId: string;
      fileName: string;
      /** ATLAES view only (firmId null): whose escrow account received it. */
      firm: { id: string; name: string } | null;
      suggestions: ReconciliationCase[];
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
        firmId
          ? and(
              eq(statementLines.status, 'unmatched'),
              eq(statementLines.lawFirmId, firmId)
            )
          : eq(statementLines.status, 'unmatched')
      )
      .orderBy(desc(statementLines.createdAt));
    const views = await this.viewLines(rows.map((r) => r.line));
    const suggestionIds = [
      ...new Set(rows.flatMap((r) => r.line.suggestedClaimIds ?? [])),
    ];
    const sugg =
      suggestionIds.length && !firmId
        ? await db
            .select({
              id: claimsTable.id,
              firstName: claimsTable.firstName,
              lastName: claimsTable.lastName,
              vsnr: claimsTable.vsnr,
              lawFirmRef: claimsTable.lawFirmRef,
            })
            .from(claimsTable)
            .where(inArray(claimsTable.id, suggestionIds))
        : [];
    return views.map((v) => {
      const r = rows.find((x) => x.line.id === v.id)!;
      return {
        ...v,
        importId: r.line.importId,
        fileName: r.fileName,
        firm: firmId
          ? null
          : { id: r.line.lawFirmId, name: r.firmName ?? 'Unknown firm' },
        // Candidate cases are for ATLAES only; the firm never browses data.
        suggestions: (r.line.suggestedClaimIds ?? [])
          .map((id) => sugg.find((s) => s.id === id))
          .filter(Boolean)
          .map((s) => reconciliationCase(s!)),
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

  /** "Suggest a case" — the firm adds a hint; ATLAES decides. */
  static async suggest(input: {
    firmId: string;
    lineId: string;
    note: string;
    userId: string;
  }): Promise<void> {
    const [line] = await db
      .update(statementLines)
      .set({
        firmSuggestion: input.note.slice(0, 1000),
        firmSuggestedAt: new Date(),
      })
      .where(
        and(
          eq(statementLines.id, input.lineId),
          eq(statementLines.lawFirmId, input.firmId),
          eq(statementLines.status, 'unmatched')
        )
      )
      .returning();
    if (!line) throw new Error('Line not found');
    await db.insert(auditLogs).values({
      userId: input.userId,
      action: 'statement_line_suggested',
      resource: 'law_firm',
      resourceId: input.firmId,
      details: { lineId: line.id, note: input.note },
    });
  }

  /** ATLAES assigns an unmatched receipt to a case → E1 on that case. */
  static async assign(input: {
    lineId: string;
    claimId: string;
    adminId: string;
    note?: string | null;
  }): Promise<void> {
    const [line] = await db
      .select()
      .from(statementLines)
      .where(eq(statementLines.id, input.lineId))
      .limit(1);
    if (!line) throw new Error('Line not found');
    if (line.status !== 'unmatched')
      throw new Error('Invalid state: line is not in the reconciliation queue');
    const [claim] = await db
      .select({ id: claimsTable.id, lawFirmId: claimsTable.lawFirmId })
      .from(claimsTable)
      .where(eq(claimsTable.id, input.claimId))
      .limit(1);
    if (!claim) throw new Error('Claim not found');
    if (claim.lawFirmId !== line.lawFirmId) {
      throw new Error(
        'Invalid claim: the case is not handled by the firm whose account received the funds'
      );
    }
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
            resolutionNote: input.note ?? null,
          },
        },
        statementReference: line.reference,
        actorId: input.adminId,
      });
    } catch (error) {
      if ((error as { code?: string }).code === LINE_RESOLVED)
        throw new Error('Invalid state: line already resolved');
      throw error;
    }
    await this.refreshCounts(line.importId);
  }

  /** ATLAES: not a refund receipt (e.g. fee refund, wrong booking). */
  static async dismiss(input: {
    lineId: string;
    adminId: string;
    note: string;
  }): Promise<void> {
    const [line] = await db
      .update(statementLines)
      .set({
        status: 'dismissed',
        resolvedBy: input.adminId,
        resolvedAt: new Date(),
        resolutionNote: input.note,
      })
      .where(
        and(
          eq(statementLines.id, input.lineId),
          eq(statementLines.status, 'unmatched')
        )
      )
      .returning();
    if (!line) throw new Error('Line not found');
    await this.refreshCounts(line.importId);
  }
}
