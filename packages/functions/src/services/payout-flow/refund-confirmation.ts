/**
 * The confirmation document of a completed GPR payout (launch handover
 * ch. 08). Written once per payout when it completes, for payouts completed
 * from the start date a manager sets, and only while the law firm's approval
 * of the text in use is on record.
 * No e-mail and no notice goes with it.
 *
 * `sync` runs after every action on the case and once a day: a payout that
 * is no longer completed loses the document, changed figures get a new
 * version, and what cannot be written becomes a task for staff. Every
 * version stays on file. The client's other documents never wait for it.
 */

import { and, desc, eq, inArray, ne } from 'drizzle-orm';
import { PDFDocument, StandardFonts, rgb, type PDFFont } from 'pdf-lib';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { toPdfText } from '../../utils/pdf-text';
import { deleteFile, getPresignedUrl } from '../../utils/s3';
import {
  refundConfirmations,
  type RefundConfirmation,
} from '../../drizzle/schema/after-payout';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  payoutDecisions,
  payoutReleases,
  type PayoutAccount,
} from '../../drizzle/schema/payout';
import { payoutTasks } from '../../drizzle/schema/payout-emails';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { auditLogs, documents } from '../../drizzle/schema/shared';
import { LAW_FIRM } from '../bav-letters/constants';
import { wrapText } from '../claim-pdf/text-layout';
import { OpsSettingsService, refundConfirmationFrom } from '../ops-settings';
import { StaffTaskSources } from '../staff-tasks/sources';
import { clientTransfer, type ClientTransfer } from '../payout-queue/lines';
import { todayBerlin, type IsoDate } from './deadlines';
import { clientDueEur } from './due';
import { readinessGated } from './readiness';
import {
  REFUND_CONFIRMATION_TITLE,
  REFUND_CONFIRMATION_VERSION,
  confirmationFacts,
  confirmationProblems,
  type ConfirmationFacts,
  type ConfirmationInput,
} from './refund-confirmation-text';
import { longDate } from './summary';

type ClaimRow = typeof claimsTable.$inferSelect;
type ReleaseRow = typeof payoutReleases.$inferSelect;

export const REFUND_CONFIRMATION_DOCUMENT_TYPE = 'payout_refund_confirmation';
/** A version still "pending" after this was cut off and is written again. */
const STUCK_MS = 10 * 60_000;

/** The case as the document sees it. Pure. */
export function confirmationInput(
  claim: Pick<ClaimRow, 'firstName' | 'lastName'>,
  r: ReleaseRow,
  t: ClientTransfer | null,
  office: string | null
): ConfirmationInput {
  const surcharge = Number(r.deregistrationSurchargeEur);
  const service =
    (Math.round(Number(r.feeEur) * 100) - Math.round(surcharge * 100)) / 100;
  const lost = Number(r.returnShortfallEur ?? 0);
  return {
    origin: { kind: 'statutory', office },
    paidBy: 'law_firm',
    customer: [claim.firstName, claim.lastName].filter(Boolean).join(' '),
    recipient: (r.account as PayoutAccount | null)?.accountHolder ?? null,
    grossEur: Number(r.amountReceivedEur),
    receivedOn: r.valueDate,
    // A deduction that does not apply is left out, not shown as zero.
    deductions: [
      ...(service !== 0
        ? [{ label: 'Service fee (including VAT)', amount: service }]
        : []),
      ...(surcharge !== 0
        ? [
            {
              label: 'German deregistration service (including VAT)',
              amount: surcharge,
            },
          ]
        : []),
      ...(lost !== 0
        ? [{ label: 'Bank charges on a returned payment', amount: lost }]
        : []),
    ],
    netEur: clientDueEur(r),
    transfer:
      r.route === 'B'
        ? {
            kind: 'conversion',
            released: t?.sent ?? null,
            on: t?.completedOn ?? null,
          }
        : {
            kind: 'direct',
            parts: (t?.parts ?? []).map((p) => ({
              amount: p.amount,
              on: p.paidOn,
            })),
          },
  };
}

export async function renderConfirmationPdf(
  facts: ConfirmationFacts,
  issuedOn: IsoDate
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(REFUND_CONFIRMATION_TITLE);
  doc.setProducer('');
  doc.setCreator('');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const M = 56;
  const W = 595.28 - 2 * M;
  const ink = rgb(0.12, 0.14, 0.18);
  let page = doc.addPage([595.28, 841.89]);
  let y = 841.89 - M;
  const write = (s: string, size: number, f: PDFFont, x = M, width = W) => {
    for (const line of wrapText(toPdfText(s), f, size, width)) {
      if (y < M) {
        page = doc.addPage([595.28, 841.89]);
        y = 841.89 - M;
      }
      page.drawText(line, { x, y, size, font: f, color: ink });
      y -= size * 1.45;
    }
  };
  write(LAW_FIRM.name, 11, bold);
  write(
    `${LAW_FIRM.street}, ${LAW_FIRM.postalCode} ${LAW_FIRM.city}`,
    9.5,
    font
  );
  y -= 26;
  write(REFUND_CONFIRMATION_TITLE, 16, bold);
  y -= 4;
  write(`Issued on ${longDate(issuedOn)}`, 10.5, font);
  y -= 18;
  for (const p of facts.paragraphs.slice(0, -1)) {
    write(p, 10.5, font);
    y -= 7;
  }
  y -= 10;
  for (const [label, value] of facts.rows) {
    const top = y;
    write(label, 10.5, font, M, W * 0.45);
    const after = y;
    // A long value may be higher than its label.
    if (after < top) y = top;
    write(value, 10.5, bold, M + W * 0.48, W * 0.52);
    y = Math.min(y, after) - 5;
  }
  y -= 14;
  write(facts.paragraphs.at(-1)!, 10.5, font);
  return doc.save();
}

const same = (a: unknown, b: ConfirmationFacts) => {
  const x = a as ConfirmationFacts | null;
  return (
    !!x &&
    JSON.stringify([x.rows, x.paragraphs]) ===
      JSON.stringify([b.rows, b.paragraphs])
  );
};

/** The same amounts and dates, whatever the wording around them. */
const sameFigures = (a: unknown, b: ConfirmationFacts) => {
  const values = (x: ConfirmationFacts) =>
    JSON.stringify(x.rows.map((row) => row[1]));
  return !!a && values(a as ConfirmationFacts) === values(b);
};

export class RefundConfirmationService {
  /** The version in force of each payout, ready or not. */
  static async live(releaseIds: string[]): Promise<RefundConfirmation[]> {
    if (!releaseIds.length) return [];
    return db
      .select()
      .from(refundConfirmations)
      .where(
        and(
          inArray(refundConfirmations.releaseId, releaseIds),
          ne(refundConfirmations.status, 'withdrawn')
        )
      );
  }

  /** Never throws: a failure here stops no payout and no other document. */
  static async sync(claimId: string, now: Date = new Date()): Promise<void> {
    try {
      const [claim] = await db
        .select()
        .from(claimsTable)
        .where(eq(claimsTable.id, claimId))
        .limit(1);
      if (!claim || !readinessGated(claim)) return;
      const releases = await db
        .select()
        .from(payoutReleases)
        .where(eq(payoutReleases.claimId, claimId));
      const live = await this.live(releases.map((r) => r.id));
      const startsOn = refundConfirmationFrom(
        await OpsSettingsService.refundConfirmation()
      );
      if (!startsOn && !live.length) return;
      for (const r of releases) {
        const current = live.find((v) => v.releaseId === r.id) ?? null;
        if (r.status !== 'signed' || !r.completedAt) {
          if (current)
            await this.withdraw(current, 'The payout is no longer completed');
          continue;
        }
        const wanted = !!startsOn && todayBerlin(r.completedAt) >= startsOn;
        if (!current && !wanted) continue;
        await this.write(claim, r, current, wanted, now);
      }
    } catch (error) {
      logger.error('[RefundConfirmation] sync failed', {
        claimId,
        ...toErrorMeta(error),
      });
    }
  }

  private static async content(
    claim: ClaimRow,
    r: ReleaseRow
  ): Promise<{ problems: string[]; facts: ConfirmationFacts | null }> {
    const [decision] = r.decisionId
      ? await db
          .select({ office: payoutDecisions.office })
          .from(payoutDecisions)
          .where(eq(payoutDecisions.id, r.decisionId))
          .limit(1)
      : [];
    const input = confirmationInput(
      claim,
      r,
      clientTransfer(
        await db
          .select()
          .from(payoutLines)
          .where(eq(payoutLines.payoutReleaseId, r.id))
      ),
      decision?.office ?? null
    );
    const problems = confirmationProblems(input);
    return {
      problems,
      facts: problems.length ? null : confirmationFacts(input),
    };
  }

  private static async write(
    claim: ClaimRow,
    r: ReleaseRow,
    current: RefundConfirmation | null,
    wanted: boolean,
    now: Date
  ): Promise<void> {
    const { problems, facts } = await this.content(claim, r);
    if (current?.status === 'ready') {
      // While no new one may be written, another wording is no reason to
      // take this one away; wrong figures are.
      const unchanged = wanted ? same : sameFigures;
      if (facts && unchanged(current.facts, facts)) return;
      // What it states is no longer what is on file.
      await this.withdraw(current, 'The figures or transfers changed');
      current = null;
    }
    if (!wanted) return;
    if (
      current?.status === 'pending' &&
      now.getTime() - current.createdAt.getTime() < STUCK_MS
    )
      return;
    let row = current;
    if (!row) {
      const [last] = await this.history(r.id);
      [row] = await db
        .insert(refundConfirmations)
        .values({
          claimId: claim.id,
          releaseId: r.id,
          version: (last?.version ?? 0) + 1,
          templateVersion: REFUND_CONFIRMATION_VERSION,
          status: 'pending',
          fileName: `Vividius-Confirmation-${todayBerlin(now)}.pdf`,
          createdAt: now,
        })
        // Someone else is writing it at this moment.
        .onConflictDoNothing()
        .returning();
      if (!row) return;
    }
    try {
      if (!facts) throw new Error(problems.join(' '));
      const documentId = await this.store(claim, facts, row.fileName, now);
      const [done] = await db
        .update(refundConfirmations)
        .set({
          status: 'ready',
          templateVersion: REFUND_CONFIRMATION_VERSION,
          facts,
          documentId,
          readyAt: now,
          error: null,
        })
        .where(
          and(
            eq(refundConfirmations.id, row.id),
            inArray(refundConfirmations.status, ['pending', 'failed'])
          )
        )
        .returning({ id: refundConfirmations.id });
      if (!done) return;
      await this.audit('refund_confirmation_saved', row, null, { documentId });
      await this.closeTask(row);
    } catch (error) {
      if (facts)
        logger.error('[RefundConfirmation] not written', toErrorMeta(error));
      await db
        .update(refundConfirmations)
        .set({
          status: 'failed',
          error: facts
            ? 'The file could not be created or saved.'
            : problems.join(' '),
        })
        .where(
          and(
            eq(refundConfirmations.id, row.id),
            inArray(refundConfirmations.status, ['pending', 'failed'])
          )
        );
      const { PayoutEmailService } = await import('../payout-emails');
      await PayoutEmailService.openTask(
        { claim, managerEmail: null },
        {
          task: 'confirmation_failed',
          key: `RCONF:${row.id}`,
          releaseId: r.id,
          urgent: false,
          detail: facts
            ? 'The confirmation document could not be created. It is tried again every day; “Try again” is on the payout.'
            : `The confirmation document cannot be written. ${problems.join(' ')} The client’s other documents are available.`,
        }
      );
    }
  }

  private static async store(
    claim: ClaimRow,
    facts: ConfirmationFacts,
    name: string,
    now: Date
  ): Promise<string> {
    const bytes = Buffer.from(
      await renderConfirmationPdf(facts, todayBerlin(now))
    );
    const { PayoutFlowService } = await import('./index');
    return PayoutFlowService.storeFile(
      claim,
      'confirmation',
      { name, type: 'application/pdf', bytes },
      REFUND_CONFIRMATION_DOCUMENT_TYPE,
      null
    );
  }

  /**
   * The new version is stored first, then takes the place of the current one
   * in one step. False: someone else changed the current one meanwhile.
   * Throws when the file cannot be saved; the current one then stays.
   */
  private static async replace(
    claim: ClaimRow,
    current: RefundConfirmation,
    facts: ConfirmationFacts,
    reason: string,
    actorId: string
  ): Promise<boolean> {
    const now = new Date();
    const fileName = `Vividius-Confirmation-${todayBerlin(now)}.pdf`;
    const documentId = await this.store(claim, facts, fileName, now);
    let switched = false;
    try {
      switched = await db.transaction(async (tx: any) => {
        const [old] = await tx
          .update(refundConfirmations)
          .set({
            status: 'withdrawn',
            withdrawnAt: now,
            withdrawnBy: actorId,
            withdrawnReason: reason.slice(0, 300),
          })
          .where(
            and(
              eq(refundConfirmations.id, current.id),
              eq(refundConfirmations.status, 'ready')
            )
          )
          .returning({ id: refundConfirmations.id });
        if (!old) return false;
        const [row] = await tx
          .insert(refundConfirmations)
          .values({
            claimId: claim.id,
            releaseId: current.releaseId,
            // The current version is always the highest one.
            version: current.version + 1,
            templateVersion: REFUND_CONFIRMATION_VERSION,
            facts,
            status: 'ready',
            documentId,
            fileName,
            createdAt: now,
            readyAt: now,
          })
          .returning();
        await this.audit(
          'refund_confirmation_withdrawn',
          current,
          actorId,
          { reason },
          tx
        );
        await this.audit(
          'refund_confirmation_saved',
          row,
          actorId,
          { documentId },
          tx
        );
        return true;
      });
      return switched;
    } finally {
      // Nobody refers to the new file then.
      if (!switched) await this.discard(documentId);
    }
  }

  private static async discard(documentId: string): Promise<void> {
    try {
      const [doc] = await db
        .delete(documents)
        .where(eq(documents.id, documentId))
        .returning({ s3Key: documents.s3Key });
      if (doc) await deleteFile(doc.s3Key);
    } catch (error) {
      logger.error('[RefundConfirmation] unused file not removed', {
        documentId,
        ...toErrorMeta(error),
      });
    }
  }

  static async history(releaseId: string): Promise<RefundConfirmation[]> {
    return db
      .select()
      .from(refundConfirmations)
      .where(eq(refundConfirmations.releaseId, releaseId))
      .orderBy(desc(refundConfirmations.version));
  }

  /** For staff: every version, with a link to its file. */
  static async view(claimId: string, releaseId: string) {
    const rows = (await this.history(releaseId)).filter(
      (v) => v.claimId === claimId
    );
    return Promise.all(
      rows.map(async (v) => {
        const [file] = v.documentId
          ? await db
              .select({ s3Key: documents.s3Key })
              .from(documents)
              .where(eq(documents.id, v.documentId))
              .limit(1)
          : [];
        return {
          id: v.id,
          version: v.version,
          status: v.status,
          error: v.error,
          at: (v.withdrawnAt ?? v.readyAt ?? v.createdAt).toISOString(),
          withdrawnReason: v.withdrawnReason,
          url: file ? await getPresignedUrl(file.s3Key, 900) : null,
        };
      })
    );
  }

  /**
   * Staff: try a failed one again, or with a reason take the current one
   * back and write the next version. Only this document is touched, and
   * only if a new one can be written: otherwise the client keeps it.
   */
  static async retry(
    claimId: string,
    releaseId: string,
    reason: string | null,
    actor: { id: string }
  ): Promise<void> {
    const { PayoutFlowError } = await import('./index');
    const [current] = (await this.live([releaseId])).filter(
      (v) => v.claimId === claimId
    );
    if (!current)
      throw new PayoutFlowError('There is no confirmation to renew', 404);
    if (current.status === 'ready' && !reason)
      throw new PayoutFlowError('Enter why the confirmation is replaced');
    const kept =
      current.status === 'ready' ? ' The client keeps the current one.' : '';
    const [r] = await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.id, releaseId))
      .limit(1);
    const [claim] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .limit(1);
    const from = refundConfirmationFrom(
      await OpsSettingsService.refundConfirmation()
    );
    if (!from || !r?.completedAt || todayBerlin(r.completedAt) < from)
      throw new PayoutFlowError(
        `No new confirmation can be written: it is switched off for this payout, or the firm’s approval of the text is not on record.${kept}`,
        409
      );
    if (current.status === 'ready' && reason) {
      const { problems, facts } = await this.content(claim, r);
      if (!facts)
        throw new PayoutFlowError(`${problems.join(' ')}${kept}`, 409);
      let done: boolean;
      try {
        done = await this.replace(claim, current, facts, reason, actor.id);
      } catch (error) {
        logger.error('[RefundConfirmation] not replaced', toErrorMeta(error));
        throw new PayoutFlowError(
          `The new confirmation could not be saved.${kept} Try again later.`,
          409
        );
      }
      if (!done)
        throw new PayoutFlowError(
          'The confirmation has changed in the meantime. Reload the page.',
          409
        );
      return;
    }
    await this.sync(claimId);
    const [now] = await this.live([releaseId]);
    if (now?.status !== 'ready')
      throw new PayoutFlowError(
        now?.error ??
          'The new confirmation is not written yet. It is tried again every day.',
        409
      );
  }

  private static async withdraw(
    row: RefundConfirmation,
    reason: string,
    actorId: string | null = null
  ): Promise<void> {
    const [done] = await db
      .update(refundConfirmations)
      .set({
        status: 'withdrawn',
        withdrawnAt: new Date(),
        withdrawnBy: actorId,
        withdrawnReason: reason.slice(0, 300),
      })
      .where(
        and(
          eq(refundConfirmations.id, row.id),
          ne(refundConfirmations.status, 'withdrawn')
        )
      )
      .returning({ id: refundConfirmations.id });
    if (!done) return;
    await this.audit('refund_confirmation_withdrawn', row, actorId, { reason });
    await this.closeTask(row);
  }

  private static async closeTask(row: RefundConfirmation): Promise<void> {
    const closed = await db
      .update(payoutTasks)
      .set({ status: 'done', resolvedAt: new Date() })
      .where(
        and(
          eq(payoutTasks.releaseId, row.releaseId),
          eq(payoutTasks.kind, 'confirmation_failed'),
          eq(payoutTasks.status, 'open')
        )
      )
      .returning({ id: payoutTasks.id });
    if (closed.length)
      await StaffTaskSources.payoutAlertsChanged(db, row.claimId);
  }

  private static async audit(
    action: string,
    row: RefundConfirmation,
    userId: string | null,
    details: Record<string, unknown>,
    executor: Pick<typeof db, 'insert'> = db
  ): Promise<void> {
    await executor.insert(auditLogs).values({
      userId,
      action,
      resource: 'claim',
      resourceId: row.claimId,
      details: { releaseId: row.releaseId, version: row.version, ...details },
    });
  }
}
