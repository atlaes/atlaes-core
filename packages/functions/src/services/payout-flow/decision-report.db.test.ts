/**
 * Report a missing period or amount against PostgreSQL (spec v1.5, screens
 * 1 and 1a): draft, one-by-one uploads, evidence rule, one submission,
 * documents added after the payout step, staff view.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { documents, users } from '../../drizzle/schema/shared';
import { claimDocuments, claimsTable } from '../../drizzle/schema/claims';
import {
  payoutCustomerInputs,
  payoutDecisions,
  payoutReleases,
} from '../../drizzle/schema/payout';
import { payoutTasks } from '../../drizzle/schema/payout-emails';
import { PayoutFlowService } from '.';
import { PayoutEscrowService } from './escrow';
import { DecisionReportService } from './decision-report';

const tag = Math.random().toString(36).slice(2, 8);
const userIds: string[] = [];
const claimIds: string[] = [];
let adminId = '';

const pdf = (name: string) =>
  new File([Buffer.from('%PDF-1.4\n%%EOF')], name, { type: 'application/pdf' });

const PERIODS = [
  {
    from: '2019-03-01',
    to: '2019-12-31',
    entgeltEur: 10000,
    contributionsEur: 930,
  },
  {
    from: '2020-01-01',
    to: '2020-12-31',
    entgeltEur: 13000,
    contributionsEur: 1209,
  },
];

/** A matched GPR case: decision and funds of the same amount. */
async function matchedCase(periods = PERIODS) {
  const [u] = await db
    .insert(users)
    .values({
      email: `rep-${userIds.length}-${tag}@example.com`,
      emailVerified: true,
    })
    .returning();
  userIds.push(u.id);
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId: u.id,
      status: 'submitted',
      firstName: 'Anika',
      lastName: 'Example',
    })
    .returning();
  claimIds.push(c.id);
  const d = await PayoutFlowService.recordDecision(
    c.id,
    {
      file: pdf('bescheid.pdf'),
      receivedAt: '2026-12-01',
      refundAmountEur: 2139,
      periods,
      runExtraction: false,
      confirmRefundDecision: true,
    },
    { id: adminId }
  );
  await PayoutFlowService.onFundsRecorded(c.id, {
    amountEur: 2139,
    valueDate: '2026-12-02',
  });
  return { userId: u.id, claimId: c.id, decisionId: d.id };
}

const state = (userId: string) => PayoutFlowService.getClientState(userId);
const attached = (claimId: string) =>
  db
    .select()
    .from(claimDocuments)
    .where(
      and(
        eq(claimDocuments.claimId, claimId),
        eq(claimDocuments.documentRole, 'payslip')
      )
    );

beforeAll(async () => {
  const [a] = await db
    .insert(users)
    .values({
      email: `rep-admin-${tag}@example.com`,
      emailVerified: true,
      role: 'admin',
    })
    .returning();
  adminId = a.id;
});

afterAll(async () => {
  if (claimIds.length)
    await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
});

describe('report a missing period or amount (db)', () => {
  it('shows the periods when they add up, and the review before the payout', async () => {
    const { userId } = await matchedCase();
    const st = await state(userId);
    expect(st.decision?.periodsCheck).toBe('ok');
    expect(st.decision?.periods).toHaveLength(2);
    expect(st.tasks.map((t) => [t.kind, t.href])).toEqual([
      ['review_decision', '/account/payout/review'],
    ]);
    expect(st.reportDraft).toBeNull();
    await expect(
      PayoutFlowService.sign(userId, st.release!.id, {
        signatureDataUrl: '',
        ip: null,
        version: '',
      })
    ).rejects.toMatchObject({ status: 409, code: 'review_open' });
  });

  it('keeps a draft with its files private until it is submitted', async () => {
    const { userId, claimId, decisionId } = await matchedCase();
    await DecisionReportService.saveDraft(userId, decisionId, {
      description: 'October 2021 is missing',
      noEvidence: true,
    });
    const [a, b] = await Promise.all([
      DecisionReportService.addDraftFile(userId, decisionId, pdf('a.pdf')),
      DecisionReportService.addDraftFile(userId, decisionId, pdf('b.pdf')),
    ]);
    let st = await state(userId);
    expect(st.reportDraft?.description).toBe('October 2021 is missing');
    // A file replaces the "no evidence" statement.
    expect(st.reportDraft?.noEvidence).toBe(false);
    expect(st.reportDraft?.files.map((f) => f.name).sort()).toEqual([
      'a.pdf',
      'b.pdf',
    ]);
    // The draft is resumed, and completes nothing.
    expect(st.tasks[0].href).toBe('/account/payout/review/missing');
    expect(st.decision?.reviewOutcome).toBeNull();
    expect(st.report).toBeNull();
    expect(await attached(claimId)).toHaveLength(0);
    expect((await PayoutEscrowService.adminView(claimId)).reports).toEqual([]);
    expect(
      (await PayoutFlowService.getAdminState(claimId)).customerInputs
    ).toEqual([]);

    await DecisionReportService.removeDraftFile(userId, decisionId, a.id);
    st = await state(userId);
    expect(st.reportDraft?.files.map((f) => f.id)).toEqual([b.id]);
    expect(
      await db.select().from(documents).where(eq(documents.id, a.id))
    ).toHaveLength(0);

    await DecisionReportService.submit(userId, decisionId, {
      description: 'October 2021 is missing',
      noEvidence: false,
    });
    st = await state(userId);
    expect(st.reportDraft).toBeNull();
    expect(st.report).toMatchObject({
      decisionId,
      evidence: 'received',
      status: 'open',
    });
    expect(st.decision?.reviewOutcome).toBe('disputed');
    expect(st.tasks.map((t) => t.kind)).toEqual(['release_refund']);
    expect(await attached(claimId)).toHaveLength(1);
    const { reports } = await PayoutEscrowService.adminView(claimId);
    expect(reports).toHaveLength(1);
    expect(reports[0].files.map((f) => f.name)).toEqual(['b.pdf']);
  });

  it('needs a file or the explicit no-evidence statement', async () => {
    const { userId, claimId, decisionId } = await matchedCase();
    await DecisionReportService.saveDraft(userId, decisionId, {
      description: 'Two months are missing',
      noEvidence: false,
    });
    await expect(
      DecisionReportService.submit(userId, decisionId, {
        description: 'Two months are missing',
        noEvidence: false,
      })
    ).rejects.toMatchObject({ status: 400, code: 'evidence_required' });
    // Nothing is half-saved: the draft and the open review are still there.
    let st = await state(userId);
    expect(st.decision?.reviewOutcome).toBeNull();
    expect(st.reportDraft?.description).toBe('Two months are missing');

    const { inputId } = await DecisionReportService.submit(userId, decisionId, {
      description: 'Two months are missing',
      noEvidence: true,
    });
    st = await state(userId);
    expect(st.report).toMatchObject({ id: inputId, evidence: 'needed' });
    expect(st.tasks.map((t) => t.kind)).toEqual(['release_refund']);

    // Staff close it; new evidence opens it again, never a new payout.
    await DecisionReportService.resolve(inputId, 'waiting', { id: adminId });
    const openTasks = () =>
      db
        .select()
        .from(payoutTasks)
        .where(
          and(
            eq(payoutTasks.claimId, claimId),
            eq(payoutTasks.kind, 'review_issue'),
            eq(payoutTasks.status, 'open')
          )
        );
    expect(await openTasks()).toHaveLength(0);
    await DecisionReportService.addDocuments(userId, inputId, [
      pdf('late.pdf'),
      pdf('later.pdf'),
    ]);
    st = await state(userId);
    expect(st.report).toMatchObject({ evidence: 'received', status: 'open' });
    expect(st.report?.files).toHaveLength(2);
    expect(await openTasks()).toHaveLength(1);
    expect(
      await db
        .select()
        .from(payoutReleases)
        .where(eq(payoutReleases.claimId, claimId))
    ).toHaveLength(1);
  });

  it('accepts one submission from a double click', async () => {
    const { userId, claimId, decisionId } = await matchedCase();
    const send = () =>
      DecisionReportService.submit(userId, decisionId, {
        description: 'Double click',
        noEvidence: true,
      });
    const results = await Promise.allSettled([send(), send()]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rows = await db
      .select()
      .from(payoutCustomerInputs)
      .where(eq(payoutCustomerInputs.claimId, claimId));
    expect(rows.filter((r) => r.status !== 'draft')).toHaveLength(1);
  });

  it('drops the draft when the client confirms instead', async () => {
    const { userId, claimId, decisionId } = await matchedCase();
    const f = await DecisionReportService.addDraftFile(
      userId,
      decisionId,
      pdf('x.pdf')
    );
    await PayoutFlowService.confirmDecision(userId, decisionId);
    expect(
      await db
        .select()
        .from(payoutCustomerInputs)
        .where(eq(payoutCustomerInputs.claimId, claimId))
    ).toHaveLength(0);
    expect(
      await db.select().from(documents).where(eq(documents.id, f.id))
    ).toHaveLength(0);
    await expect(
      DecisionReportService.saveDraft(userId, decisionId, {
        description: 'late',
        noEvidence: false,
      })
    ).rejects.toMatchObject({ status: 409 });
  });

  it("refuses another client's decision and report", async () => {
    const own = await matchedCase();
    const other = await matchedCase();
    const { inputId } = await DecisionReportService.submit(
      own.userId,
      own.decisionId,
      { description: 'mine', noEvidence: true }
    );
    await expect(
      DecisionReportService.addDraftFile(
        own.userId,
        other.decisionId,
        pdf('x.pdf')
      )
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      DecisionReportService.addDocuments(other.userId, inputId, [pdf('x.pdf')])
    ).rejects.toMatchObject({ status: 404 });
  });

  it('flags periods that do not add up until staff correct them', async () => {
    const { userId, claimId, decisionId } = await matchedCase([PERIODS[0]]);
    const task = async () =>
      (
        await db
          .select()
          .from(payoutTasks)
          .where(eq(payoutTasks.dedupeKey, `periods_check:${decisionId}`))
      )[0];
    expect((await task()).status).toBe('open');
    const st = await state(userId);
    expect(st.decision?.periods).toEqual([]);
    expect(st.decision?.refundAmountEur).toBe(2139);
    const admin = await PayoutEscrowService.adminView(claimId);
    expect(admin.decision).toMatchObject({ periodsCheck: 'check' });
    expect(admin.decision?.periods).toHaveLength(1);

    await PayoutFlowService.updateDecision(
      claimId,
      decisionId,
      { periods: PERIODS },
      { id: adminId }
    );
    expect((await task()).status).toBe('done');
    expect((await state(userId)).decision?.periods).toHaveLength(2);
    const [d] = await db
      .select()
      .from(payoutDecisions)
      .where(eq(payoutDecisions.id, decisionId));
    expect(d.correctedBy).toBe(adminId);
  });
});
