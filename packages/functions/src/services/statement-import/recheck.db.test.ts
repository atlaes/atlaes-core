/**
 * The matching rules against PostgreSQL: what is booked by itself, with
 * which evidence, and that credits are looked at again when a decision is
 * published or corrected; each is booked once.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { auditLogs } from '../../drizzle/schema/shared';
import { statementLines } from '../../drizzle/schema/payout-queue';
import { moneyWorld } from '../../test/money';
import { setInvoiceProviderForTests } from '../invoicing';
import { PayoutFlowService } from '../payout-flow';
import { StatementImportService } from '.';
import { listStatements } from './overview';
import { similarCredits } from './duplicates';

const w = moneyWorld();
const recheck = (who: 'manager' | 'case_manager' = 'manager') =>
  StatementImportService.recheckOpenLines(w.firmId(), w.ids[who]);
const logged = (action: string, claimId: string) =>
  db
    .select()
    .from(auditLogs)
    .where(
      and(eq(auditLogs.action, action), eq(auditLogs.resourceId, claimId))
    );

beforeAll(async () => {
  setInvoiceProviderForTests({
    name: 'none',
    createInvoice: async () => ({
      status: 'pending',
      providerId: null,
      invoiceNumber: null,
    }),
  } as never);
  await w.start();
});
afterAll(async () => {
  await w.stop();
  setInvoiceProviderForTests(null);
});

describe('name and amount without a reference', () => {
  it('any other word beside the name keeps it with a person', async () => {
    const c = await w.newCase();
    const { lines } = await w.credits([[`Rente Erstattung ${c.name}`, 4300]]);
    await w.decide(c.id, 4300);
    await recheck();
    expect(await w.line(lines[0])).toMatchObject({
      status: 'unmatched',
      matchReason: 'ref_unclear',
      suggestedClaimIds: [c.id],
    });
    expect(await w.releases(c.id)).toHaveLength(0);
  });

  it('a suspected duplicate of the first credit waits for a person', async () => {
    const c = await w.newCase();
    const first = await w.credits([[c.name, 4310]]);
    const second = await w.credits([[c.name, 4310]]);
    await w.decide(c.id, 4310);
    await recheck();
    expect(await w.line(first.lines[0])).toMatchObject({
      status: 'matched',
      matchReason: 'name+amount',
    });
    expect((await w.line(second.lines[0])).status).toBe('unmatched');
    expect(await w.releases(c.id)).toHaveLength(1);
  });

  it('a credit like one handled outside is not booked', async () => {
    const c = await w.newCase();
    const first = await w.credits([[c.name, 4320]]);
    await db
      .update(statementLines)
      .set({ status: 'outside' })
      .where(eq(statementLines.id, first.lines[0]));
    const second = await w.credits([[c.name, 4320]]);
    await w.decide(c.id, 4320);
    await recheck();
    expect((await w.line(second.lines[0])).status).toBe('unmatched');
    expect(await w.releases(c.id)).toHaveLength(0);
  });
});

describe('a published decision', () => {
  it('books the credit that waited for it, once, with the evidence', async () => {
    const c = await w.newCase();
    const { lines } = await w.credits([[c.name, 4321.5]]);
    await recheck();
    expect(await w.line(lines[0])).toMatchObject({
      status: 'unmatched',
      matchReason: 'name_no_decision',
      suggestedClaimIds: [c.id],
    });
    expect(await w.releases(c.id)).toHaveLength(0);

    await w.decide(c.id, 4321.5);
    expect(await w.line(lines[0])).toMatchObject({
      status: 'matched',
      claimId: c.id,
      matchReason: 'name+amount',
      matchEvidence: {
        compared: [{ claimId: c.id, name: 'full', awardEur: 4321.5 }],
      },
      resolutionNote: null,
    });
    const [release] = await w.releases(c.id);
    expect(release).toMatchObject({
      amountReceivedEur: '4321.50',
      matchedBy: 'auto',
    });
    expect(await logged('statement_line_matched', c.id)).toMatchObject([
      {
        userId: w.ids.manager,
        details: {
          lineId: lines[0],
          releaseId: release.id,
          rule: 'name+amount',
        },
      },
    ]);
    // Again, and two at once: nothing more.
    await Promise.all([recheck(), recheck()]);
    expect(await w.releases(c.id)).toHaveLength(1);
  });

  it('several checks at once book each credit once', async () => {
    const c = await w.newCase();
    const { lines } = await w.credits([[c.text, 1200]]);
    await Promise.all([recheck(), recheck(), recheck()]);
    expect((await w.line(lines[0])).status).toBe('matched');
    expect(await w.releases(c.id)).toHaveLength(1);
    expect(await logged('statement_line_matched', c.id)).toHaveLength(1);
  });

  it('of two credits for one case the second waits for a person', async () => {
    const c = await w.newCase();
    const { lines } = await w.credits([
      [c.text, 1300],
      [c.text, 77],
    ]);
    await recheck();
    expect((await w.line(lines[0])).status).toBe('matched');
    expect(await w.line(lines[1])).toMatchObject({
      status: 'unmatched',
      claimId: null,
      suggestedClaimIds: [c.id],
    });
    expect(await w.releases(c.id)).toHaveLength(1);
  });

  it('the VSNR alone, even with the amount, is a suggestion', async () => {
    const c = await w.newCase();
    const { lines } = await w.credits([[`ERSTATTUNG ${c.vsnr}`, 1400]]);
    await w.decide(c.id, 1400);
    expect(await w.line(lines[0])).toMatchObject({
      status: 'unmatched',
      matchReason: 'vsnr_only',
      suggestedClaimIds: [c.id],
    });
    expect(await w.releases(c.id)).toHaveLength(0);
  });

  it('one that still has to be checked decides nothing', async () => {
    const c = await w.newCase();
    const { lines } = await w.credits([[c.name, 1450]]);
    await w.decide(c.id, 1450, { publish: false });
    await recheck();
    expect((await w.line(lines[0])).matchReason).toBe('name_no_decision');
    expect(await w.releases(c.id)).toHaveLength(0);
  });
});

describe('a corrected decision', () => {
  it('settles a known difference only when a manager corrected it', async () => {
    const [a, b] = [await w.newCase(), await w.newCase()];
    const { lines } = await w.credits([
      [a.name, 1500],
      [b.name, 1600],
    ]);
    const [da, dbb] = [await w.decide(a.id, 1501), await w.decide(b.id, 1601)];
    for (const id of lines)
      expect((await w.line(id)).matchReason).toBe('name_other_amount');
    await PayoutFlowService.updateDecision(
      a.id,
      da.id,
      { refundAmountEur: 1500 },
      w.actor()
    );
    expect((await w.line(lines[0])).status).toBe('matched');
    await PayoutFlowService.updateDecision(
      b.id,
      dbb.id,
      { refundAmountEur: 1600 },
      w.actor('case_manager')
    );
    // Nor does it slip in with the next check a manager causes.
    await recheck();
    expect((await w.line(lines[1])).status).toBe('unmatched');
    expect(await w.releases(b.id)).toHaveLength(0);
  });
});

describe('left alone are', () => {
  it('credits of a file nobody confirmed', async () => {
    const c = await w.newCase();
    const { lines } = await w.credits([[c.text, 1700]], { confirmedAt: null });
    await recheck();
    expect(await w.line(lines[0])).toMatchObject({
      status: 'unmatched',
      matchReason: null,
    });
    expect(await w.releases(c.id)).toHaveLength(0);
  });

  it('credits staff dismissed, refused or took back', async () => {
    const [a, b, d] = [await w.newCase(), await w.newCase(), await w.newCase()];
    const { lines } = await w.credits([
      [a.text, 1801],
      [b.text, 1802],
      [d.text, 1803],
    ]);
    await StatementImportService.dismiss({
      lineId: lines[0],
      adminId: w.ids.manager,
      note: 'Not a refund',
    });
    await db
      .update(statementLines)
      .set({ resolutionNote: 'Not booked: a person has to check it' })
      .where(eq(statementLines.id, lines[1]));
    await w.assign(lines[2], d.id);
    const [r] = await w.releases(d.id);
    await PayoutFlowService.cancelRelease(
      r.id,
      { reason: 'Wrong case' },
      w.actor()
    );
    await recheck();
    expect((await w.line(lines[0])).status).toBe('dismissed');
    for (const id of lines.slice(1))
      expect((await w.line(id)).status).toBe('unmatched');
    for (const c of [a, b]) expect(await w.releases(c.id)).toHaveLength(0);
    expect(await w.releases(d.id)).toHaveLength(1);
  });
});

describe('staff assign a payment', () => {
  it('with a reason, kept with what the rule had found', async () => {
    const c = await w.newCase();
    const { lines } = await w.credits([[`${c.vsnr}`, 1900]]);
    await recheck();
    const assign = (body: object) =>
      w.call(
        'case_manager',
        'POST',
        `/admin/payouts/reconciliation/${lines[0]}/assign`,
        { claimId: c.id, ...body }
      );
    const bare = await assign({});
    expect(bare).toMatchObject({
      status: 400,
      body: { code: 'reason_required' },
    });
    expect((await w.line(lines[0])).status).toBe('unmatched');
    expect((await assign({ note: 'VSNR and letter agree' })).status).toBe(200);
    expect(await logged('statement_line_assigned', c.id)).toMatchObject([
      {
        userId: w.ids.case_manager,
        details: {
          reason: 'VSNR and letter agree',
          rule: 'vsnr_only',
          suggested: true,
        },
      },
    ]);
  });
});

describe('payments handled outside the platform', () => {
  it('count in the totals, the rows and as possible duplicates', async () => {
    const { importId, lines } = await w.credits(
      [
        [`Alter Fall ${w.tag}`, 2001],
        [`Neuer Fall ${w.tag}`, 2002],
      ],
      { fileTotal: '4003.00' }
    );
    await db
      .update(statementLines)
      .set({ status: 'outside' })
      .where(eq(statementLines.id, lines[0]));
    const [s] = await listStatements({ id: importId, withTotals: true });
    expect(s.totals).toEqual({ credits: 4003, booked: 0, outside: 2001 });
    expect(s.check).toEqual({ complete: true, reasons: [] });
    expect(s.counts.outside).toBe(1);
    const again = await w.credits([[`Anderer Text ${w.tag}`, 2001]]);
    const found = await similarCredits(again.lines);
    expect(found.get(again.lines[0])?.map((x) => x.lineId)).toEqual([lines[0]]);
  });
});
