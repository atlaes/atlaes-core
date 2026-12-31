/**
 * Payout customers (task 110): created from a decision or a credit, found
 * again, and the first credit booked only with its checked terms.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { SESClient } from '@aws-sdk/client-ses';
import { db } from '../../utils/db';
import { payoutReleases } from '../../drizzle/schema/payout';
import { claimsTable } from '../../drizzle/schema/claims';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import { outsideHandoffs } from '../../drizzle/schema/outside-handoffs';
import {
  mandateTerms,
  payoutCustomers,
} from '../../drizzle/schema/payout-customers';
import {
  payoutEmailLog,
  payoutTasks,
} from '../../drizzle/schema/payout-emails';
import { fundsReceipts } from '../../drizzle/schema/payout-queue';
import { clientUpdateTasks } from '../../drizzle/schema/client-updates';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { auditLogs, users } from '../../drizzle/schema/shared';
import { moneyWorld } from '../../test/money';
import { AdminOverviewService } from '../admin-overview';
import { ClientUpdatesService } from '../client-updates';
import { FollowUpsService } from '../follow-ups';
import { getOrder, personHasOrdered } from '../orders';
import { setInvoiceProviderForTests } from '../invoicing';
import { PayoutEmailService } from '../payout-emails';
import { payoutEmail } from '../payout-emails/templates';
import { PayoutFlowService } from '../payout-flow';
import { FundsService } from '../payout-queue/funds';
import { matchCandidates } from '../statement-import/gpr-candidates';

const w = moneyWorld();
let ses: ReturnType<typeof vi.spyOn>;
let n = 0;
const BASE = '/admin/payout-customers';

beforeAll(async () => {
  ses = vi.spyOn(SESClient.prototype, 'send').mockResolvedValue({} as never);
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
  setInvoiceProviderForTests(null);
  await db
    .delete(lawFirmLetters)
    .where(eq(lawFirmLetters.lawFirmId, w.firmId()));
  await w.stop();
  vi.restoreAllMocks();
});

const terms = (over: object = {}) => ({
  ratePercent: 9.75,
  capEur: 2500,
  agreement: 'Signed agreement in the old folder',
  minimumFee: false,
  prior: null,
  deregistration: null,
  exceptionReason: null,
  verified: true,
  ...over,
});
/** Letters only: names with digits match nobody. */
const letters = (i: number) =>
  String.fromCharCode(97 + Math.floor(i / 26), 97 + (i % 26));
function person(source: object, over: object = {}) {
  n++;
  return {
    source,
    firstName: 'Aiko',
    lastName: `Zz${w.tag}${letters(n)}`,
    email: `payout-${n}-${w.tag}@example.com`,
    vsnr: null,
    az: null,
    mandateRef: null,
    address: {
      line1: 'Example Street 1',
      line2: null,
      postalCode: '1000',
      city: 'Example City',
      country: 'Japan',
    },
    billingConfirmed: true,
    originalSubmissionDate: null,
    citizenship: null,
    residence: null,
    ...over,
  };
}
const create = (
  body: object,
  who: 'manager' | 'case_manager' = 'case_manager'
) => w.call(who, 'POST', BASE, body);
const book = (
  lineId: string,
  claimId: string,
  over: object = {},
  who: 'manager' | 'case_manager' = 'case_manager'
) =>
  w.call(who, 'POST', `${BASE}/credits/${lineId}/assign`, {
    claimId,
    terms: terms(over),
    note: 'Name and reference fit',
  });
// Every amount once, or the credits are possible duplicates of each other.
let cents = 0;
const credit = async (eur = 4000, reference = `Zahlung ${randomUUID()}`) => {
  const amount = eur + ++cents / 100;
  const { lines } = await w.credits([[reference, amount]]);
  return { id: lines[0], amount };
};
const claimOf = async (id: string) =>
  (await db.select().from(claimsTable).where(eq(claimsTable.id, id)))[0];
async function decision(over: object = {}) {
  const [l] = await db
    .insert(lawFirmLetters)
    .values({
      lawFirmId: w.firmId(),
      channel: 'firm_bulk',
      uploadedBy: w.ids.manager,
      fileName: 'bescheid.pdf',
      fileType: 'application/pdf',
      fileSize: 10,
      fileSha256: randomUUID(),
      s3Key: `test/${randomUUID()}.pdf`,
      status: 'needs_review',
      ocrStatus: 'done',
      letterType: 'refund_decision',
      matchReason: 'no_reference',
      extracted: { vsnr: [], az: [], name: 'Aiko Z', letterDate: null },
      ...over,
    } as never)
    .returning();
  return l.id as string;
}

describe('a customer from a credit', () => {
  it('gets an account and a case for the payout only, and no message', async () => {
    const line = await credit();
    const body = person(
      { lineId: line.id },
      { citizenship: 'Japan', originalSubmissionDate: '2024-05-02' }
    );
    const made = await create(body);
    expect(made.status).toBe(201);
    const claim = await claimOf(made.body.claimId);
    expect(claim).toMatchObject({
      payoutOnly: true,
      caseType: 'drv_refund',
      handlingRoute: 'law_firm',
      lawFirmId: w.firmId(),
      status: 'processing',
      currentCountry: 'Japan',
      orderFlow: null,
      partner: null,
      submittedAt: null,
      reviewStatus: null,
      lawFirmReleasedAt: null,
      iban: null,
    });
    const [record] = await db
      .select()
      .from(payoutCustomers)
      .where(eq(payoutCustomers.claimId, claim.id));
    expect(record).toMatchObject({
      startedFrom: 'credit',
      statementLineId: line.id,
      originalSubmissionDate: '2024-05-02',
      citizenship: 'JP',
      residence: null,
      account: 'new',
    });
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.id, claim.userId));
    expect(user).toMatchObject({ role: 'user', emailVerified: false });
    // Not booked by creating the customer.
    expect((await w.line(line.id)).status).toBe('unmatched');
    expect(ses).not.toHaveBeenCalled();
    // The second click is the same record.
    const twice = await create(body);
    expect(twice.status).toBe(200);
    expect(twice.body).toMatchObject({ claimId: claim.id, created: false });
  });

  it('two clicks at once make one record', async () => {
    const line = await credit();
    const body = person({ lineId: line.id });
    const both = await Promise.all([create(body), create(body)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(both[0].body.claimId).toBe(both[1].body.claimId);
  });

  it('asks for the three statistics answers and the confirmed address', async () => {
    const line = await credit();
    const { residence: _, ...noAnswer } = person({ lineId: line.id }) as any;
    expect((await create(noAnswer)).status).toBe(400);
    expect(
      (await create(person({ lineId: line.id }, { billingConfirmed: false })))
        .status
    ).toBe(400);
  });

  it('a caller may not', async () => {
    const line = await credit();
    const r = await w.call('caller', 'POST', BASE, person({ lineId: line.id }));
    expect(r.status).toBe(403);
  });
});

describe('the case stays out of the lists for applications', () => {
  it('no update, follow-up or task; and reminders to apply stop', async () => {
    const counts = async () =>
      (await AdminOverviewService.getOverview()).counts;
    const before = await counts();
    const body = person({ lineId: (await credit()).id });
    const { claimId } = (await create(body)).body;
    await ClientUpdatesService.runDaily();
    expect(
      await db
        .select()
        .from(clientUpdateTasks)
        .where(eq(clientUpdateTasks.claimId, claimId))
    ).toEqual([]);
    for (const list of ['office', 'client'] as const)
      expect(
        (await FollowUpsService.list(list, 'all', new Date(), { claimId }))
          .items
      ).toEqual([]);
    expect(
      await db.select().from(staffTasks).where(eq(staffTasks.claimId, claimId))
    ).toEqual([]);
    expect(await counts()).toEqual(before);
    expect(await getOrder(claimId)).toBeNull();
    // Their refund is on its way: nobody asks them to apply for it.
    expect(await personHasOrdered({ email: body.email })).toBe(true);
    expect(ses).not.toHaveBeenCalled();
  });
});

describe('records that are there already', () => {
  it('shows them with their payouts, and only a manager splits a mandate', async () => {
    const old = await w.newCase();
    const paid = await credit();
    await w.assign(paid.id, old.id);
    const line = await credit();
    const body = person({ lineId: line.id }, { vsnr: old.vsnr });

    const first = await create(body);
    expect(first.status).toBe(409);
    expect(first.body.code).toBe('records_found');
    expect(first.body.details.matches).toMatchObject([
      {
        claimId: old.id,
        strong: true,
        reasons: ['insurance_number'],
        payouts: [{ amountEur: paid.amount }],
      },
    ]);
    const seen = { ...body, seen: [old.id], matchReason: 'Another person' };
    const denied = await create(seen);
    expect([denied.status, denied.body.code]).toEqual([
      403,
      'existing_mandate',
    ]);
    expect(
      (await create({ ...seen, matchReason: null }, 'manager')).status
    ).toBe(400);
    expect((await create(seen, 'manager')).status).toBe(201);
  });

  it('the same name needs a reason, also when only begun as an application', async () => {
    const line = await credit();
    const body = person({ lineId: line.id });
    const draft = await w.newCase({
      firstName: body.firstName,
      lastName: body.lastName,
      status: 'draft',
    });
    const first = await create(body);
    expect(first.body.details.matches).toMatchObject([
      { claimId: draft.id, strong: false, reasons: ['name'] },
    ]);
    const seen = { ...body, seen: [draft.id] };
    expect((await create(seen)).body.code).toBe('match_reason_required');
    expect(
      (await create({ ...seen, matchReason: 'Another birth date' })).status
    ).toBe(201);
  });

  it('never takes an account for its address alone', async () => {
    const [u] = await db
      .insert(users)
      .values({ email: `known-${w.tag}@example.com`, emailVerified: true })
      .returning();
    const line = await credit();
    const body = person({ lineId: line.id }, { email: u.email });
    const first = await create(body);
    expect([first.status, first.body.code]).toEqual([409, 'address_in_use']);
    expect(first.body.details.account.userId).toBe(u.id);
    const made = await create({
      ...body,
      account: { userId: u.id, reason: 'Confirmed by phone' },
    });
    expect(made.status).toBe(201);
    expect((await claimOf(made.body.claimId)).userId).toBe(u.id);

    const staff = await create(
      person(
        { lineId: (await credit()).id },
        { email: `money-manager-${w.tag}@example.com` }
      )
    );
    expect(staff.body.code).toBe('address_not_usable');
  });

  it('a mandate of an outside agency is not created here', async () => {
    const other = await credit();
    await db.insert(outsideHandoffs).values({
      statementLineId: other.id,
      externalReference: `AG-${w.tag}`,
      responsiblePerson: 'Agency',
      noDeadlineReason: 'none',
      handoffNote: 'handed over',
    });
    const line = await credit();
    const r = await create(
      person({ lineId: line.id }, { mandateRef: `ag ${w.tag}` })
    );
    expect([r.status, r.body.code]).toEqual([409, 'handled_outside']);
  });
});

describe('the first credit', () => {
  async function customer(over: object = {}, eur?: number) {
    const line = await credit(eur);
    const made = await create(person({ lineId: line.id }, over));
    expect(made.status).toBe(201);
    return { line, claimId: made.body.claimId as string };
  }
  const receipts = (claimId: string) =>
    db.select().from(fundsReceipts).where(eq(fundsReceipts.claimId, claimId));

  it('is not booked without the terms, on no way', async () => {
    const { line, claimId } = await customer();
    const plain = await w.call(
      'manager',
      'POST',
      `/admin/payouts/reconciliation/${line.id}/assign`,
      { claimId, note: 'fits' }
    );
    expect([plain.status, plain.body.code]).toEqual([
      409,
      'terms_check_required',
    ]);
    await expect(
      FundsService.recordFundsReceived({
        claimId,
        amountEur: 10,
        valueDate: '2026-12-30',
        actorId: w.ids.manager,
      })
    ).rejects.toMatchObject({ code: 'terms_check_required' });
    // The import suggests the case and books nothing by itself.
    const candidate = (await matchCandidates(w.firmId())).find(
      (c) => c.claimId === claimId
    );
    expect(candidate?.blocked).toMatch(/Check the terms/);
    expect(await receipts(claimId)).toHaveLength(0);
    expect((await w.line(line.id)).status).toBe('unmatched');
  });

  it('is booked once with its terms, also on a double click', async () => {
    const { line, claimId } = await customer();
    const both = await Promise.all([
      book(line.id, claimId, { deregistration: 'Mail of 3 May 2024' }),
      book(line.id, claimId, { deregistration: 'Mail of 3 May 2024' }),
    ]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect((await book(line.id, claimId)).status).toBe(200);
    const [release, ...more] = await w.releases(claimId);
    expect(more).toEqual([]);
    expect(await receipts(claimId)).toHaveLength(1);
    const saved = await db
      .select()
      .from(mandateTerms)
      .where(eq(mandateTerms.claimId, claimId));
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ releaseId: release.id, exception: false });
    expect(Number(release.deregistrationSurchargeEur)).toBe(50);
    expect(Number(release.feeEur)).toBeCloseTo(
      Math.round(line.amount * 9.75) / 100 + 50,
      2
    );
    expect(await w.line(line.id)).toMatchObject({
      status: 'assigned',
      claimId,
    });
  });

  it('a booking that fails keeps neither terms nor assignment', async () => {
    const { line, claimId } = await customer();
    const real = PayoutFlowService.onFundsRecorded.bind(PayoutFlowService);
    const spy = vi
      .spyOn(PayoutFlowService, 'onFundsRecorded')
      .mockImplementationOnce((input: any) =>
        real({
          ...input,
          onBooked: async (tx: any, id: string) => {
            await input.onBooked(tx, id);
            throw new Error('connection lost');
          },
        })
      );
    expect((await book(line.id, claimId)).status).toBe(500);
    spy.mockRestore();
    expect((await w.line(line.id)).status).toBe('unmatched');
    expect(await w.releases(claimId)).toEqual([]);
    expect(
      await db
        .select()
        .from(mandateTerms)
        .where(eq(mandateTerms.claimId, claimId))
    ).toEqual([]);
    expect((await book(line.id, claimId)).status).toBe(200);
  });

  it('a manager decides on a missing agreement or another rate', async () => {
    const { line, claimId } = await customer();
    for (const over of [
      { agreement: null },
      { ratePercent: 12 },
      { capEur: 1000 },
      { minimumFee: true },
    ])
      expect((await book(line.id, claimId, over)).body.code).toBe(
        'manager_decides'
      );
    const rate = { ratePercent: 5, capEur: 100 };
    expect((await book(line.id, claimId, rate, 'manager')).body.code).toBe(
      'exception_reason_required'
    );
    expect((await w.line(line.id)).status).toBe('unmatched');
    const ok = await book(
      line.id,
      claimId,
      { ...rate, exceptionReason: 'Agreed by mail in 2023' },
      'manager'
    );
    expect(ok.status).toBe(200);
    const [release] = await w.releases(claimId);
    expect(Number(release.feeEur)).toBe(100);
    expect(release.feeConfig).toEqual({ rate: 0.05, capEur: 100 });
  });

  it('earlier fees count against the cap, also for the next payout', async () => {
    const { line, claimId } = await customer({ az: `7${n}001-24` }, 20_000);
    const claim = await claimOf(claimId);
    const prior = { feeEur: 2000, deregistration: false, note: 'Invoice 7' };
    expect((await book(line.id, claimId, { prior })).status).toBe(200);
    const [first] = await w.releases(claimId);
    expect(Number(first.feeEur)).toBe(500);
    expect(Number(first.lawFirmFeeEur)).toBe(0);
    // The figures are right by their own terms: nobody has to check them.
    await w.decide(claimId, line.amount);
    const state = await PayoutFlowService.getAdminState(claimId);
    expect(JSON.stringify(state.releases[0])).not.toMatch(/figures_check/);

    // Nobody signs before the invitation.
    await db
      .update(payoutReleases)
      .set({ invitedAt: new Date() })
      .where(eq(payoutReleases.id, first.id));
    await w.sign(
      {
        id: claimId,
        userId: claim.userId,
        name: `${claim.firstName} ${claim.lastName}`,
      },
      first.id
    );
    const second = await credit(3000);
    const next = await w.call(
      'manager',
      'POST',
      `/admin/payouts/reconciliation/${second.id}/assign`,
      { claimId, note: 'second award' }
    );
    // Terms are fixed: no second check, and the cap stays used up.
    expect(next.body).toMatchObject({ success: true });
    const releases = await w.releases(claimId);
    expect(releases).toHaveLength(2);
    expect(Number(releases[1].feeEur)).toBe(0);
  });

  it('an ordinary case is booked as before and takes no terms', async () => {
    const c = await w.newCase();
    const line = await credit();
    const r = await book(line.id, c.id);
    expect([r.status, r.body.code]).toEqual([409, 'terms_locked']);
    await w.assign(line.id, c.id);
    expect((await w.releases(c.id))[0].feeConfig).toBeNull();
  });

  it('an account number typed in a reason is blanked', async () => {
    const { line, claimId } = await customer();
    await book(line.id, claimId, {
      agreement: 'Folder 3, DE89 3704 0044 0532 0130 00',
    });
    const [row] = await db
      .select()
      .from(mandateTerms)
      .where(eq(mandateTerms.claimId, claimId));
    expect(row.terms.agreement).not.toMatch(/3704/);
    const logs = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.resourceId, claimId),
          inArray(auditLogs.action, ['mandate_terms_verified'])
        )
      );
    expect(JSON.stringify(logs)).not.toMatch(/3704/);
  });
});

describe('a customer from a decision', () => {
  it('files the decision, and the credit that follows waits for the terms', async () => {
    const letterId = await decision();
    const ctx = await w.call(
      'case_manager',
      'GET',
      `${BASE}/context?letterId=${letterId}`
    );
    expect(ctx.body).toMatchObject({
      existing: null,
      prefill: { name: 'Aiko Z' },
      terms: { ratePercent: 9.75, capEur: 2500 },
    });
    const body = person(
      { letterId },
      {
        vsnr: `65010190Z${String(600 + n)}`,
        insured: { firstName: 'Kenji', lastName: `Zy${w.tag}` },
      }
    );
    const made = await create(body);
    expect(made.status).toBe(201);
    const claimId = made.body.claimId;
    expect(await claimOf(claimId)).toMatchObject({
      claimType: 'surviving_spouse',
      firstName: 'Aiko',
      lateSpouse: { firstName: 'Kenji' },
    });
    const [letter] = await db
      .select()
      .from(lawFirmLetters)
      .where(eq(lawFirmLetters.id, letterId));
    expect(letter).toMatchObject({ claimId, nextStepStatus: 'pending' });
    expect((await create(body)).body).toMatchObject({
      claimId,
      created: false,
    });

    const line = await credit();
    // From the other entry point the same person is found, not made again.
    const other = await create({ ...body, source: { lineId: line.id } });
    expect(other.body.code).toBe('records_found');
    expect((await book(line.id, claimId)).status).toBe(200);
    const panel = await w.call(
      'case_manager',
      'GET',
      `${BASE}/claims/${claimId}`
    );
    expect(panel.body.customer).toMatchObject({ startedFrom: 'letter' });
    expect(panel.body.customer.terms).toHaveLength(1);
  });

  it('only from a refund decision that nobody filed', async () => {
    const wrong = await decision({ letterType: 'other' });
    expect((await create(person({ letterId: wrong }))).body.code).toBe(
      'not_a_decision'
    );
    const c = await w.newCase();
    const filed = await decision({ claimId: c.id, status: 'resolved' });
    expect((await create(person({ letterId: filed }))).body.code).toBe(
      'source_taken'
    );
  });
});

describe('the invitation', () => {
  async function ready() {
    n++;
    const line = await credit();
    const body = person({ lineId: line.id }, { az: `8${n}002-24` });
    const { claimId } = (await create(body)).body;
    await book(line.id, claimId);
    await w.decide(claimId, line.amount);
    const [release] = await w.releases(claimId);
    return { claimId, email: body.email as string, release };
  }
  const invite = (claimId: string, email: string) =>
    w.call('case_manager', 'POST', `${BASE}/claims/${claimId}/invite`, {
      email,
    });
  const mails = (claimId: string) =>
    db.select().from(payoutEmailLog).where(eq(payoutEmailLog.claimId, claimId));
  const stateOf = async (claimId: string) =>
    (await w.call('case_manager', 'GET', `${BASE}/claims/${claimId}`)).body
      .customer.invitation;

  it('waits for the button, and goes out once', async () => {
    const { claimId, email, release } = await ready();
    if (!release.invoiceNumber) {
      expect(await stateOf(claimId)).toMatchObject({ state: 'waiting' });
      expect((await invite(claimId, email)).body.code).toBe('not_ready');
      await PayoutFlowService.setInvoiceNumber(release.id, `X-${n}-${w.tag}`);
    }
    await PayoutEmailService.run(claimId);
    await PayoutEmailService.run(claimId);
    expect(await mails(claimId)).toEqual([]);
    const task = async () =>
      (
        await db
          .select()
          .from(payoutTasks)
          .where(
            and(
              eq(payoutTasks.claimId, claimId),
              eq(payoutTasks.kind, 'invite_payout_customer')
            )
          )
      ).map((t: { status: string }) => t.status);
    expect(await task()).toEqual(['open']);
    expect(await stateOf(claimId)).toEqual({ state: 'ready', email });

    expect((await invite(claimId, 'old@example.com')).body.code).toBe(
      'address_changed'
    );
    const both = await Promise.all([
      invite(claimId, email),
      invite(claimId, email),
    ]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(both.filter((r) => r.body.sent)).toHaveLength(1);
    await PayoutEmailService.run(claimId);
    const sent = (await mails(claimId)).filter(
      (m: { template: string }) => m.template !== 'mark'
    );
    expect(sent).toMatchObject([
      { template: 'E1P', recipient: email, status: 'sent' },
    ]);
    expect(await task()).toEqual(['done']);
    expect((await w.releases(claimId))[0].invitedAt).not.toBeNull();
    expect(await stateOf(claimId)).toMatchObject({ state: 'sent' });
  });

  it('is not sent while the payout is on hold', async () => {
    const { claimId, email, release } = await ready();
    if (!release.invoiceNumber)
      await PayoutFlowService.setInvoiceNumber(release.id, `Y-${n}-${w.tag}`);
    await db
      .update(claimsTable)
      .set({ payoutHoldAt: new Date(), payoutHoldReason: 'Check' })
      .where(eq(claimsTable.id, claimId));
    const r = await invite(claimId, email);
    expect([r.status, r.body.code]).toEqual([409, 'not_ready']);
    expect(await mails(claimId)).toEqual([]);
  });

  it('starts with empty bank fields', async () => {
    const { claimId } = await ready();
    const [release] = (await PayoutFlowService.getAdminState(claimId))
      .releases as { account: unknown; prefill?: unknown }[];
    expect(release.account).toBeNull();
    expect(JSON.stringify(release.prefill ?? null)).not.toMatch(
      /[A-Z]{2}\d{2}/
    );
  });

  it('has the agreed text, one button and no signature besides', () => {
    const mail = payoutEmail('E1P', {
      product: 'gpr',
      firstName: 'Aiko',
      links: { review: 'https://x/review' },
    } as never);
    expect(mail.subject).toBe('Your German pension refund is ready for payout');
    expect(mail.blocks[0]).toEqual({ kind: 'p', text: 'Dear Aiko,' });
    expect(mail.blocks.filter((b) => b.kind === 'button')).toEqual([
      {
        kind: 'button',
        label: 'Review my refund and arrange payout →',
        url: 'https://x/review',
      },
    ]);
    expect(mail.blocks.at(-1)).toEqual({
      kind: 'p',
      text: 'Kind regards,\nYour Germany Pension Refund Team',
    });
  });
});
