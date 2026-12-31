/**
 * The cases of the independent review of task 110, against PostgreSQL: a
 * credit that was used for another person, two cases in one account, a rate
 * of 0 %, one wording for a payout after earlier fees, and one payout from
 * the invitation to the proof of payment. All people are made up.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import app from '../../index';
import { db } from '../../utils/db';
import { AuthService } from '../../utils/auth';
import * as s3 from '../../utils/s3';
import { auditLogs, users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutEmailLog } from '../../drizzle/schema/payout-emails';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import { payoutCustomers } from '../../drizzle/schema/payout-customers';
import { fundsReceipts, payoutLines } from '../../drizzle/schema/payout-queue';
import { assignmentCorrections } from '../../drizzle/schema/money-corrections';
import { moneyWorld, signature } from '../../test/money';
import { setInvoiceProviderForTests } from '../invoicing';
import { PayoutEmailService } from '../payout-emails';
import * as send from '../payout-emails/send';
import { PayoutFlowService } from '../payout-flow';
import { PayoutEscrowService } from '../payout-flow/escrow';
import { todayBerlin } from '../payout-flow/deadlines';
import { PayoutQueueService } from '../payout-queue';
import { payoutEmail } from '../payout-emails/templates';
import { smallRefunds } from '../small-refunds';

const w = moneyWorld();
const BASE = '/admin/payout-customers';
const mails: { to: string; subject: string; text: string }[] = [];
let n = 0;
let invoiceNo = 0;

beforeAll(async () => {
  vi.spyOn(s3, 'uploadFile').mockResolvedValue(undefined as never);
  vi.spyOn(s3, 'getPresignedUrl').mockResolvedValue('https://files.test/x');
  vi.spyOn(send, 'sendRawPayoutEmail').mockImplementation(async (m: any) => {
    mails.push(m);
    return true;
  });
  setInvoiceProviderForTests({
    name: 'lexoffice',
    createInvoice: async () => {
      invoiceNo++;
      return {
        status: 'issued',
        providerId: `lx-${w.tag}-${invoiceNo}`,
        invoiceNumber: `RE-${w.tag}-${invoiceNo}`,
      };
    },
    createCancellation: async () => ({
      status: 'issued',
      providerId: `lxc-${w.tag}-${randomUUID()}`,
      invoiceNumber: `RK-${w.tag}-${randomUUID().slice(0, 8)}`,
    }),
    readInvoice: async (id: string) => ({
      status: 'issued',
      providerId: id,
      invoiceNumber: id,
    }),
    markPaid: async () => ({ synced: false }),
  } as never);
  await w.start();
});
afterAll(async () => {
  await db
    .delete(lawFirmLetters)
    .where(eq(lawFirmLetters.lawFirmId, w.firmId()));
  await w.stop();
  setInvoiceProviderForTests(null);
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
const letters = (i: number) =>
  String.fromCharCode(97 + Math.floor(i / 26), 97 + (i % 26));
function person(source: object, over: Record<string, unknown> = {}) {
  n++;
  return {
    source,
    firstName: 'Aiko',
    lastName: `Yy${w.tag}${letters(n)}`,
    email: `review-${n}-${w.tag}@example.com`,
    vsnr: null,
    az: `9${n}001-24`,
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
  who: 'manager' | 'case_manager' = 'manager'
) =>
  w.call(who, 'POST', `${BASE}/credits/${lineId}/assign`, {
    claimId,
    terms: terms(over),
    note: 'Name and reference fit',
  });
let cents = 0;
const credit = async (eur = 5000) => {
  const amount = eur + ++cents / 100;
  const { lines } = await w.credits([[`Zahlung ${randomUUID()}`, amount]]);
  return { id: lines[0], amount };
};
const claimOf = async (id: string) =>
  (await db.select().from(claimsTable).where(eq(claimsTable.id, id)))[0];
const receipts = (claimId: string) =>
  db.select().from(fundsReceipts).where(eq(fundsReceipts.claimId, claimId));
const decisionLetter = async () => {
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
      extracted: { vsnr: [], az: [], name: 'Aiko Y', letterDate: null },
    } as never)
    .returning();
  return l.id as string;
};
const letterOf = async (id: string) =>
  (await db.select().from(lawFirmLetters).where(eq(lawFirmLetters.id, id)))[0];
/** Wave 7: the assignment is stopped and a manager takes it back. */
async function takeBack(claimId: string) {
  const [r] = (await w.releases(claimId)).filter(
    (x) => x.status !== 'cancelled'
  );
  const path = `/admin/payout/claims/${claimId}/releases/${r.id}/assignment`;
  const reason = 'The payment is of another person';
  expect(
    (await w.call('case_manager', 'POST', `${path}/stop`, { reason })).status
  ).toBe(200);
  const undone = await w.call('manager', 'POST', `${path}/undo`, {
    reason,
    evidence: 'Letter of the bank',
  });
  expect(undone).toMatchObject({ status: 200, body: { undone: true } });
  return r.id;
}
/** With money, decision and invoice; not invited yet. */
async function ready(over: Record<string, unknown> = {}, t: object = {}) {
  const line = await credit();
  const body = person({ lineId: line.id }, over);
  const made = await create(body);
  expect(made.status).toBe(201);
  const claimId = made.body.claimId as string;
  expect((await book(line.id, claimId, t)).status).toBe(200);
  await w.decide(claimId, line.amount);
  const { userId } = await claimOf(claimId);
  return { claimId, userId, email: body.email as string, line };
}
const invite = (claimId: string, email: string) =>
  w.call('case_manager', 'POST', `${BASE}/claims/${claimId}/invite`, { email });

/** The client's own requests. */
async function client(userId: string) {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  const token = AuthService.generateTokens({
    userId,
    email: u.email,
    emailVerified: true,
    role: 'user',
  }).accessToken;
  return async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api/account/payout${path}`, {
      method,
      headers: {
        'x-forwarded-for': '203.0.113.79',
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
}

describe('A1: a credit or a letter that was used once', () => {
  it('is refused for another person, with the name of the first one', async () => {
    const line = await credit();
    const aiko = person({ lineId: line.id });
    const first = (await create(aiko)).body.claimId;
    const bruno = person({ lineId: line.id }, { firstName: 'Bruno' });
    const r = await create(bruno);
    expect([r.status, r.body.code]).toEqual([409, 'source_used']);
    expect(r.body.error).toContain(`Aiko ${aiko.lastName}`);
    expect(r.body.details.existing).toEqual({
      claimId: first,
      name: `Aiko ${aiko.lastName}`,
    });
    // The same name with another address, number or insured person is
    // another person too.
    for (const other of [
      { email: `other-${w.tag}@example.com` },
      { insured: { firstName: 'Kenji', lastName: 'Example' } },
      { az: '77777-20' },
    ])
      expect((await create({ ...aiko, ...other })).body.code).toBe(
        'source_used'
      );
    expect((await w.line(line.id)).status).toBe('unmatched');
    expect(await receipts(first)).toEqual([]);
    // The second click of the same person is still the same case.
    expect((await create(aiko)).body).toMatchObject({
      claimId: first,
      created: false,
    });
    // The form and the terms step name the person.
    const ctx = await w.call(
      'case_manager',
      'GET',
      `${BASE}/context?lineId=${line.id}`
    );
    expect(ctx.body.existing).toMatchObject({
      claimId: first,
      name: `Aiko ${aiko.lastName}`,
      free: false,
    });
    const panel = await w.call('manager', 'GET', `${BASE}/claims/${first}`);
    expect(panel.body.customer.name).toBe(`Aiko ${aiko.lastName}`);
  });

  it('the same for a letter', async () => {
    const letterId = await decisionLetter();
    const aiko = person({ letterId });
    const first = (await create(aiko)).body.claimId;
    const r = await create(person({ letterId }, { firstName: 'Bruno' }));
    expect([r.status, r.body.code]).toEqual([409, 'source_used']);
    expect((await letterOf(letterId)).claimId).toBe(first);
  });

  it('two people submitted at once: one is refused', async () => {
    const line = await credit();
    const both = await Promise.all([
      create(person({ lineId: line.id })),
      create(person({ lineId: line.id }, { firstName: 'Bruno' })),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it('after the undo of a manager the credit is free for the right person', async () => {
    const line = await credit();
    const wrong = person({ lineId: line.id });
    const first = (await create(wrong)).body.claimId;
    await book(line.id, first);
    const bruno = person({ lineId: line.id }, { firstName: 'Bruno' });
    // Booked: used, whoever is submitted.
    expect((await create(bruno)).body.code).toBe('source_used');
    const releaseId = await takeBack(first);

    const right = await create(bruno);
    expect([right.status, right.body.created]).toEqual([201, true]);
    const second = right.body.claimId;
    expect(second).not.toBe(first);
    // Booked before: a manager assigns it again, and it lands on the new case.
    expect((await book(line.id, second, {}, 'case_manager')).status).toBe(403);
    // It is the same money: the existing rule asks the manager to say so.
    expect((await book(line.id, second)).body.code).toBe(
      'recorded_on_other_case'
    );
    const again = await w.call(
      'manager',
      'POST',
      `${BASE}/credits/${line.id}/assign`,
      {
        claimId: second,
        terms: terms(),
        note: 'Name and reference fit',
        confirmOtherCase: true,
        reassignmentReason: 'Taken back from the wrong person',
      }
    );
    expect([again.status, again.body.error]).toEqual([200, undefined]);
    expect(await w.line(line.id)).toMatchObject({
      status: 'assigned',
      claimId: second,
    });
    expect(await receipts(second)).toHaveLength(1);

    // The first case keeps its history and holds no money.
    expect((await w.releases(first)).map((r) => r.status)).toEqual([
      'cancelled',
    ]);
    const [fix] = await db
      .select()
      .from(assignmentCorrections)
      .where(eq(assignmentCorrections.releaseId, releaseId));
    expect(fix).toMatchObject({ claimId: first, statementLineId: line.id });
    const panel = (await w.call('manager', 'GET', `${BASE}/claims/${first}`))
      .body.customer;
    expect(panel.startedFrom).toBe('credit');
    expect(panel.terms).toHaveLength(1);
    const logs = await db
      .select({ action: auditLogs.action, details: auditLogs.details })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.resourceId, first),
          inArray(auditLogs.action, [
            'payout_customer_created',
            'payout_customer_source_freed',
          ])
        )
      );
    expect(logs).toHaveLength(2);
    expect(JSON.stringify(logs)).toContain(second);
    // And the credit cannot go back to the first person unnoticed.
    expect((await create(wrong)).body.code).toBe('source_used');
  });

  it('after the undo the letter is free too, and moves with the case', async () => {
    const letterId = await decisionLetter();
    const first = (await create(person({ letterId }))).body.claimId;
    const line = await credit();
    await book(line.id, first);
    const bruno = person({ letterId }, { firstName: 'Bruno' });
    expect((await create(bruno)).body.code).toBe('source_used');
    await takeBack(first);
    const ctx = await w.call(
      'case_manager',
      'GET',
      `${BASE}/context?letterId=${letterId}`
    );
    expect(ctx.body.existing).toMatchObject({ claimId: first, free: true });
    const right = await create(bruno);
    expect(right.status).toBe(201);
    expect((await letterOf(letterId)).claimId).toBe(right.body.claimId);
    const [link] = await db
      .select()
      .from(payoutCustomers)
      .where(eq(payoutCustomers.claimId, first));
    expect(link).toMatchObject({ letterId: null, startedFrom: 'letter' });
  });
});

describe('B1: two cases in one account', () => {
  it('the invitation opens its own case, and the account shows the choice', async () => {
    // An older case of the account, decided, with an open payout.
    const old = await w.newCase();
    await w.decide(old.id, 3100);
    const { lines } = await w.credits([[`Zahlung ${randomUUID()}`, 3100]]);
    await w.assign(lines[0], old.id);
    await PayoutEmailService.run(old.id);
    const [oldRelease] = await w.releases(old.id);
    expect(oldRelease.matchedAt).not.toBeNull();
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.id, old.userId));

    const p = await ready({
      email: user.email,
      account: { userId: old.userId, reason: 'Confirmed by the client' },
      seen: [old.id],
      matchReason: 'Another mandate of the same person',
    });
    const get = await client(old.userId);
    // Not invited yet: nothing of the new case is offered.
    expect((await get('GET', '')).body).toMatchObject({
      claimId: old.id,
      choose: false,
      cases: [],
    });

    mails.length = 0;
    expect((await invite(p.claimId, p.email)).body.sent).toBe(true);
    const [mail] = mails.filter((m) => /ready for payout/.test(m.subject));
    expect(mail.text).toContain(`/payout/review?claim=${p.claimId}`);

    // Any later change to the older case.
    await db
      .update(claimsTable)
      .set({ updatedAt: new Date(Date.now() + 60_000) })
      .where(eq(claimsTable.id, old.id));
    const home = (await get('GET', '')).body;
    expect(home).toMatchObject({ claimId: p.claimId, choose: true });
    expect(
      home.cases.map((c: { claimId: string }) => c.claimId).sort()
    ).toEqual([old.id, p.claimId].sort());
    const chosen = (await get('GET', `?claim=${p.claimId}`)).body;
    expect(chosen).toMatchObject({ claimId: p.claimId, choose: false });
    expect(chosen.cases).toHaveLength(2);
    const [release] = await w.releases(p.claimId);
    expect(chosen.release.id).toBe(release.id);
    const other = (await get('GET', `?claim=${old.id}`)).body;
    expect(other).toMatchObject({ claimId: old.id, choose: false });
    expect(other.release.id).toBe(oldRelease.id);

    // Every step works on the case of its own id, whichever is newer.
    for (const d of [chosen.decision.id, other.decision.id])
      expect((await get('POST', `/decision/${d}/confirm`)).status).toBe(200);

    // Never the case of somebody else, and no hint that it exists.
    const stranger = await w.newCase();
    for (const id of [stranger.id, randomUUID(), 'x'])
      expect((await get('GET', `?claim=${id}`)).status).toBe(404);
    const foreign = await client(stranger.userId);
    expect(
      (await foreign('POST', `/decision/${chosen.decision.id}/confirm`)).status
    ).toBe(404);
  });

  it('an account without a payout customer is as before', async () => {
    const c = await w.newCase();
    const state = (await (await client(c.userId))('GET', '')).body;
    expect(state).toMatchObject({ claimId: c.id, choose: false, cases: [] });
  });
});

describe('B2: a rate of 0 %', () => {
  it('is no small refund and never in the annual settlement', async () => {
    const free = await ready(
      {},
      { ratePercent: 0, exceptionReason: 'Agreed without a fee' }
    );
    const [r] = await w.releases(free.claimId);
    expect(r).toMatchObject({
      smallRefund: false,
      feeEur: '0.00',
      lawFirmFeeEur: '0.00',
      atlaesShareEur: '0.00',
    });
    expect(Number(r.clientAmountEur)).toBe(free.line.amount);
    expect((await claimOf(free.claimId)).payoutSmallRefund).toBe(false);
    expect((await receipts(free.claimId))[0].smallRefund).toBe(false);
    const list = async () =>
      (await smallRefunds()).map((s: { claimId: string }) => s.claimId);
    expect(await list()).not.toContain(free.claimId);
    // Nothing holds it, and no invoice is needed to go on.
    expect((await invite(free.claimId, free.email)).body.sent).toBe(true);
    const state = await PayoutFlowService.getClientState(free.userId);
    expect(state.release?.breakdown?.rows.at(-1)?.value).toBe(free.line.amount);

    // A small refund by the usual rate stays one.
    const line = await credit(900);
    const small = (await create(person({ lineId: line.id }))).body.claimId;
    await book(line.id, small);
    expect((await w.releases(small))[0].smallRefund).toBe(true);
    expect(await list()).toContain(small);
  });
});

describe('B4: earlier fees', () => {
  it('one wording in the account, the e-mails, the summary and for staff', async () => {
    const p = await ready(
      {},
      {
        prior: {
          feeEur: 300,
          deregistration: false,
          note: 'Invoice of the old process',
        },
      }
    );
    const [r] = await w.releases(p.claimId);
    expect(r).toMatchObject({ previousReleaseId: null });
    await invite(p.claimId, p.email);
    const state = await PayoutFlowService.getClientState(p.userId);
    expect(state.release?.additional).toBe(true);
    expect(state.release?.breakdown?.rows[0].label).toBe(
      'Additional refund amount'
    );
    expect(state.tasks[0].title).toBe('Review additional refund');
    const view = await PayoutEscrowService.adminView(p.claimId);
    expect(view.releases[0].additional).toEqual({
      priorFees: { percentageFee: 300, lawFirmFee: 178.5, deregistration: 0 },
    });
    const snap = (await PayoutEmailService.snapshot(p.claimId))!;
    const vars = (PayoutEmailService as any).vars(
      snap,
      { kind: 'email', template: 'E2R' },
      snap.releases[0],
      true,
      {}
    );
    expect(vars.additional).toBe(true);
    expect(payoutEmail('E2R', vars).subject).toBe(
      'Reminder: your additional refund is ready to review'
    );
    expect(vars.links.review).toContain(`?claim=${p.claimId}`);
  });
});

describe('from the invitation to a paid transfer', () => {
  it('passes every existing gate, once', async () => {
    const p = await ready();
    const c = await claimOf(p.claimId);
    const [r] = await w.releases(p.claimId);
    // Match, invoice and figures are there; nobody was written to.
    expect(r).toMatchObject({ status: 'open', invitedAt: null });
    expect(r.matchedAt).not.toBeNull();
    expect(r.invoiceNumber).toMatch(/^RE-/);
    expect(r.account).toBeNull();
    expect((await invite(p.claimId, p.email)).body.sent).toBe(true);

    const get = await client(p.userId);
    const { decision } = (await get('GET', `?claim=${p.claimId}`)).body;
    // Nothing can be signed before the client gave an account.
    expect((await get('GET', `/release/${r.id}/ze`)).body.version).toBeNull();
    expect((await get('POST', `/decision/${decision.id}/confirm`)).status).toBe(
      200
    );

    // The client's own name and sample account; staff clear what was changed.
    await PayoutFlowService.chooseDestination(p.userId, r.id, {
      country: 'DE',
      currency: 'EUR',
    });
    const saved = await PayoutFlowService.saveBankDetails(p.userId, r.id, 'A', {
      accountHolder: `Aiko ${c.lastName}`,
      bank: 'Example Bank',
      // The example number of the IBAN standard.
      account: 'DE89 3704 0044 0532 0130 00',
    } as never);
    if (saved.release.reviewRequired)
      await PayoutFlowService.clearReview(r.id, w.actor());
    const ze = await PayoutFlowService.previewZe(p.userId, r.id);
    expect(ze.blockers).toEqual([]);
    const sign = () =>
      PayoutFlowService.sign(p.userId, r.id, {
        signatureDataUrl: signature(),
        ip: null,
        version: ze.version!,
      });
    // A hold stops the signature, whatever was entered.
    const hold = (on: boolean) =>
      db
        .update(claimsTable)
        .set({
          payoutHoldAt: on ? new Date() : null,
          payoutHoldReason: on ? 'Check' : null,
        })
        .where(eq(claimsTable.id, p.claimId));
    await hold(true);
    await expect(sign()).rejects.toThrow();
    expect((await w.releases(p.claimId))[0].status).toBe('open');
    await hold(false);
    await sign();
    const [signed] = await w.releases(p.claimId);
    expect(signed).toMatchObject({ status: 'signed' });
    expect(signed.zeSha256).toBeTruthy();
    const lines = async () =>
      db
        .select()
        .from(payoutLines)
        .where(eq(payoutLines.payoutReleaseId, r.id));
    await PayoutQueueService.onReleased(r.id);
    const queued = await lines();
    expect(queued.map((l: { kind: string }) => l.kind).sort()).toEqual([
      'atlaes',
      'client',
    ]);
    const toClient = queued.find((l: { kind: string }) => l.kind === 'client')!;
    expect(Number(toClient.amount)).toBe(Number(signed.clientAmountEur));
    const total = queued.reduce(
      (s: number, l: { amount: string }) => s + Number(l.amount),
      Number(signed.lawFirmFeeEur)
    );
    expect(Math.round(total * 100)).toBe(Math.round(p.line.amount * 100));

    // The firm sends it; saying so twice changes nothing.
    for (let i = 0; i < 2; i++)
      for (const l of queued)
        await PayoutQueueService.markLinePaid({
          firmId: w.firmId(),
          lineId: l.id,
          paidOn: todayBerlin(),
          confirmOverrun: true,
          actorId: w.ids.manager,
        });
    expect(
      (await lines()).every((l: { status: string }) => l.status === 'paid')
    ).toBe(true);
    expect(await lines()).toHaveLength(2);

    // Proof of payment: private until it is published, then the client's.
    const proof = await PayoutEscrowService.addConfirmation(
      p.claimId,
      r.id,
      {
        part: 1,
        amount: Number(toClient.amount),
        currency: 'EUR',
        reference: `SEPA-${w.tag}`,
        transferDate: todayBerlin(),
        rate: null,
        chargesEur: null,
        file: new File(
          [Buffer.from(`%PDF-1.4\n${w.tag}\n%%EOF`)],
          'proof.pdf',
          { type: 'application/pdf' }
        ),
      },
      w.actor()
    );
    const transfer = async () =>
      (await get('GET', `?claim=${p.claimId}`)).body.transfer;
    expect(await transfer()).toMatchObject({
      stage: 'sent',
      confirmations: [],
    });
    await PayoutEscrowService.publishConfirmation(
      p.claimId,
      r.id,
      proof,
      w.actor()
    );
    expect((await transfer()).confirmations).toHaveLength(1);
    expect(
      (await get('POST', `/release/${r.id}/receipt`, { status: 'confirmed' }))
        .status
    ).toBe(200);
    expect(await transfer()).toMatchObject({ receiptStatus: 'confirmed' });

    // One invitation, one receipt of funds, one payout.
    const log = await db
      .select({ template: payoutEmailLog.template })
      .from(payoutEmailLog)
      .where(eq(payoutEmailLog.claimId, p.claimId));
    expect(
      log.filter((l: { template: string }) => l.template === 'E1P')
    ).toHaveLength(1);
    expect(await receipts(p.claimId)).toHaveLength(1);
    expect(await w.releases(p.claimId)).toHaveLength(1);
  });
});

describe('migration 0129', () => {
  it('runs a second time without an error or a change', async () => {
    const shape = async () =>
      JSON.stringify(
        await db.execute(sql`
          select table_name, column_name, data_type, is_nullable, column_default
          from information_schema.columns
          where table_schema = 'claims'
            and table_name in ('claims', 'payout_releases', 'payout_customers', 'mandate_terms')
          order by 1, 2`)
      );
    const before = await shape();
    const rows = await db.select().from(payoutCustomers);
    const file = readFileSync(
      new URL(
        '../../drizzle/migrations/0129_payout_customers.sql',
        import.meta.url
      ),
      'utf8'
    );
    for (let i = 0; i < 2; i++)
      for (const statement of file.split('--> statement-breakpoint'))
        await db.execute(sql.raw(statement));
    expect(await shape()).toBe(before);
    expect(await db.select().from(payoutCustomers)).toHaveLength(rows.length);
  });
});
