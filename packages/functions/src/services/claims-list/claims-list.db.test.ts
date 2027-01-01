/**
 * The Claims list against PostgreSQL: every view, counts that match the
 * lists, the filters, and who may read it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { AuthService } from '../../utils/auth';
import { claimsTable, contractWithdrawals } from '../../drizzle/schema/claims';
import { clientRequests } from '../../drizzle/schema/client-requests';
import { correctionHolds } from '../../drizzle/schema/correction-holds';
import { claimFilings } from '../../drizzle/schema/claim-filings';
import { claimRefilings } from '../../drizzle/schema/claim-refilings';
import { drvObjections } from '../../drizzle/schema/drv-objections';
import { drvRejections } from '../../drizzle/schema/drv-rejections';
import { formatLongDate } from '../client-updates/schedule';
import { eligibilityDecisions } from '../../drizzle/schema/eligibility-decisions';
import { identityWindows } from '../../drizzle/schema/identity-windows';
import { payoutDecisions, payoutReleases } from '../../drizzle/schema/payout';
import {
  payoutReleaseHolds,
  payoutReturns,
} from '../../drizzle/schema/payout-holds';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { auditLogs, profiles, users } from '../../drizzle/schema/shared';
import { staffAbsences } from '../../drizzle/schema/staff-cover';
import { staffRoles } from '../../drizzle/schema/staff-roles';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { publishedDecision } from '../../test/payout';
import rejectionsAdmin from '../../routes/rejections-admin';
import admin from '../../routes/admin';
import { ClaimHoldService } from '../claim-holds';
import {
  ClaimsApplicationService,
  LETTERSHOP_SEND_PENDING,
} from '../claims-application';
import {
  CLAIM_TABS,
  OLD_VIEWS,
  claimsPageUrl,
  claimsQuery,
  parseClaimsPage,
  switchTab,
  type ClaimsPageState,
} from '../../../../../apps/admin/lib/claims-view-rules';
import { claimCase } from '../client-updates/case-columns';
import { addDaysIso, todayBerlin } from '../payout-flow/deadlines';
import { clearOpsSettingsCache } from '../ops-settings';
import { PayoutOverviewService } from '../payout-flow/overview';
import { ClaimsListService, NONE, type ClaimsListFilters } from './index';
import { CLAIM_VIEWS, type ClaimView } from './rule';

const tag = `cl${Math.random().toString(36).slice(2, 8)}`;
const app = new Hono();
app.route('/api/admin/rejections', rejectionsAdmin);
app.route('/api/admin', admin);

const PEOPLE = [
  'client',
  'other_client',
  'manager',
  'case_manager',
  'second_manager',
  'caller',
] as const;
type Person = (typeof PEOPLE)[number];
const ids = {} as Record<Person, string>;
const tokens = {} as Record<Person, string>;
const today = todayBerlin();
const inDays = (n: number) => addDaysIso(today, n);
const at = (iso: string) => new Date(`${iso}T10:00:00Z`);

type Extra = Partial<typeof claimsTable.$inferInsert>;
type CaseExtra = Partial<typeof claimCase.$inferInsert>;
const made: Record<string, string> = {};

/** A claim under a name, which is also its first name. */
async function claim(name: string, extra: Extra = {}, more: CaseExtra = {}) {
  const [row] = await db
    .insert(claimsTable)
    .values({
      userId: ids.client,
      caseType: 'drv_refund',
      status: 'submitted',
      firstName: name,
      lastName: tag,
      reviewStatus: 'pending',
      submittedAt: new Date(),
      ...extra,
    })
    .returning();
  if (Object.keys(more).length)
    await db.update(claimCase).set(more).where(eq(claimCase.id, row.id));
  made[name] = row.id;
}

const released: Extra = {
  reviewStatus: 'approved',
  lawFirmReleasedAt: at(inDays(-40)),
};
const posted: Extra = {
  ...released,
  status: 'processing',
  lawFirmDownloadedAt: at(inDays(-39)),
  lawFirmSubmittedAt: at(inDays(-38)),
  lawFirmCaseState: 'submitted',
};

const task = (name: string, over: object = {}) =>
  db.insert(staffTasks).values({
    claimId: made[name],
    type: 'general',
    title: 'A task',
    dueDate: inDays(3),
    ...over,
  });

const rejection = (name: string, over: object = {}) =>
  db.insert(drvRejections).values({
    claimId: made[name],
    state: 'recorded',
    reason: 'waiting_period',
    nextAction: 'refer',
    decisionDate: inDays(-10),
    recordedAt: at(inDays(-8)),
    // Without a choice nothing is filed again.
    ...('resubmitFrom' in over ? { disposition: 'no_objection' as const } : {}),
    ...over,
  });

async function payoutOf(name: string, over: object = {}, line?: object) {
  const claimId = made[name];
  const [r] = await db
    .insert(payoutReleases)
    .values({
      claimId,
      amountReceivedEur: '5000.00',
      valueDate: inDays(-5),
      feeEur: '500.00',
      lawFirmFeeEur: '100.00',
      atlaesShareEur: '400.00',
      clientAmountEur: '4500.00',
      status: 'signed',
      signedAt: new Date(),
      matchedAt: new Date(),
      route: 'A',
      ...over,
    } as typeof payoutReleases.$inferInsert)
    .returning();
  if (line)
    await db.insert(payoutLines).values({
      claimId,
      payoutReleaseId: r.id,
      kind: 'client',
      route: 'A',
      recipient: 'Specimen',
      amount: '4500.00',
      account: 'TEST',
      transferMethod: 'SEPA',
      reference: 'Test',
      ...line,
    });
  return r.id;
}

/** Only the claims of this file. */
const list = (filters: ClaimsListFilters = {}) =>
  ClaimsListService.list({ search: tag, limit: 100, ...filters });
const names = (r: Awaited<ReturnType<typeof list>>): string[] =>
  r.claims.map((c) => c.applicantName.split(' ')[0]).sort();
const workOf = async (name: string) =>
  (await list({ ids: [made[name]] })).claims[0].work;

const EXPECTED: Record<ClaimView, string[]> = {
  intake: ['Draft', 'VblDraft'],
  preparation: [
    'BavNew',
    'Changes',
    'Check',
    'Held',
    'NoA1002',
    'ResubmitNow',
    'VblHold',
  ],
  eligibility: ['Early', 'EarlyOpen', 'ResubmitLater'],
  vividius: ['BavReleased', 'Downloaded', 'Released'],
  office: [
    'BavPosted',
    'PossibleRejection',
    'Posted',
    'PostedCorrection',
    'RejectedWork',
    'VblSent',
  ],
  payout: [
    'NoBescheid',
    'NoFunds',
    'OnHold',
    'PayoutCustomer',
    'Returned',
    'Sent',
    'Signed',
    'ZePending',
  ],
  closed: ['Completed', 'Ineligible', 'RejectedClosed', 'Withdrawn'],
};

async function people() {
  for (const name of PEOPLE) {
    const role = name.includes('client') ? 'user' : 'admin';
    const [u] = await db
      .insert(users)
      .values({
        email: `${tag}-${name}@example.com`,
        emailVerified: true,
        authProvider: 'magic_link',
        role,
      })
      .returning();
    ids[name] = u.id;
    if (role === 'user') continue;
    await db.insert(staffRoles).values({
      userId: u.id,
      role: name === 'second_manager' ? 'case_manager' : name,
    } as typeof staffRoles.$inferInsert);
    tokens[name] = AuthService.generateTokens({
      userId: u.id,
      email: u.email,
      emailVerified: true,
      role,
      mfa: Math.floor(Date.now() / 1000),
    }).accessToken;
  }
}

async function beforePosting() {
  await claim('Draft', { status: 'draft', submittedAt: null });
  await claim('VblDraft', {
    status: 'draft',
    caseType: 'vbl_refund',
    submittedAt: null,
  });
  await claim('Check');
  await claim('Changes', { reviewStatus: 'changes_requested' });
  await db.insert(clientRequests).values({
    claimId: made.Changes,
    kind: 'correction',
    title: 'Passport page',
    text: 'Please send the page again.',
    button: 'Upload',
  });
  await claim('NoA1002', { orderFlow: 'order_first' });
  await claim('Held', { ...released, lawFirmStoppedAt: new Date() });
  await db.insert(correctionHolds).values({
    claimId: made.Held,
    reason: 'Name is wrong',
    filingState: 'downloaded',
  });
  await claim('Early', { fileFrom: inDays(200) });
  await db
    .insert(identityWindows)
    .values({ claimId: made.Early, waited: true });
  await claim('EarlyOpen', { fileFrom: inDays(20) });
  await claim('Released', released);
  await claim('Downloaded', {
    ...released,
    lawFirmDownloadedAt: new Date(),
    lawFirmCaseState: 'downloaded',
  });
}

async function withOffice() {
  await claim('Posted', posted, {
    pensionOffice: 'DRV Bund',
    submissionDate: inDays(-38),
    nextClientUpdateDue: inDays(9),
  });
  await claim('PostedCorrection', posted, {
    pensionOffice: 'Deutsche Rentenversicherung Bund',
  });
  await db.insert(correctionHolds).values({
    claimId: made.PostedCorrection,
    reason: 'Address changed',
    filingState: 'posted',
  });
  await claim('RejectedWork', posted, {
    pensionOffice: 'DRV Nord',
    decisionReceivedAt: at(inDays(-9)),
  });
  await rejection('RejectedWork');
  await claim('PossibleRejection', posted);
  await rejection('PossibleRejection', {
    state: 'possible',
    reason: null,
    nextAction: null,
    decisionDate: null,
    recordedAt: null,
  });
  for (const [name, resubmitFrom] of [
    ['ResubmitLater', inDays(100)],
    ['ResubmitNow', today],
  ]) {
    await claim(name, posted);
    await rejection(name, {
      nextAction: 'schedule_resubmission',
      resubmitFrom,
    });
  }
}

async function payouts() {
  for (const name of ['NoFunds', 'NoBescheid', 'ZePending', 'Signed', 'Sent'])
    await claim(name, posted);
  await publishedDecision(made.NoFunds, 5000);
  const unsigned = { status: 'open', signedAt: null };
  await payoutOf('NoBescheid', { ...unsigned, matchedAt: null });
  await payoutOf('ZePending', unsigned);
  await payoutOf('Signed', {}, {});
  await payoutOf('Sent', {}, { status: 'paid', paidOn: today });
  // As services/payout-customers creates it, before a payment is assigned.
  await claim('PayoutCustomer', {
    payoutOnly: true,
    status: 'processing',
    handlingRoute: 'law_firm',
    submittedAt: null,
  });
  await claim('OnHold', {
    ...posted,
    payoutHoldAt: new Date(),
    payoutHoldReason: 'Bank details in doubt',
  });
  await payoutOf('OnHold');
  await claim('Returned', posted);
  const releaseId = await payoutOf('Returned', { heldAt: new Date() }, {});
  const reason = 'Account closed';
  await db.insert(payoutReleaseHolds).values({
    claimId: made.Returned,
    releaseId,
    kind: 'returned_payment',
    reason,
  });
  await db.insert(payoutReturns).values({
    claimId: made.Returned,
    releaseId,
    leg: 'line',
    instructionVersion: 1,
    sentEur: '4500.00',
    source: 'staff',
    reason,
  });
}

/** Of a client who has no open claim. */
async function closedOnes() {
  const userId = ids.other_client;
  await claim('Completed', { ...posted, userId, status: 'completed' });
  await claim('Ineligible', { userId, status: 'rejected' });
  await db.insert(eligibilityDecisions).values([
    {
      claimId: made.Ineligible,
      kind: 'requested',
      reason: 'x',
      createdAt: at(inDays(-3)),
    },
    { claimId: made.Ineligible, kind: 'closed_ineligible', reason: 'x' },
  ]);
  await claim('RejectedClosed', { ...posted, userId, status: 'rejected' });
  await rejection('RejectedClosed', {
    nextAction: 'explain_close',
    disposition: 'objection_submitted',
  });
  await claim('Withdrawn', { userId });
  await db.insert(contractWithdrawals).values({
    claimId: made.Withdrawn,
    userId,
    policyVersion: 'test',
    declarationText: 'test',
  });
}

async function otherServices() {
  const bav: Extra = { caseType: 'bav_cashout', pensionType: 'private' };
  await claim('BavNew', bav);
  await claim('BavReleased', { ...released, ...bav });
  await claim('BavPosted', { ...posted, ...bav });
  const vbl: Extra = { caseType: 'vbl_refund', reviewStatus: null };
  await claim('VblHold', {
    ...vbl,
    submissionHold: 'manual_submission_required',
  });
  await claim('VblSent', { ...vbl, lettershopSubmissionId: 'test-job' });
}

beforeAll(async () => {
  await people();
  await beforePosting();
  await withOffice();
  await payouts();
  await closedOnes();
  await otherServices();
  await task('Check', {
    title: 'Later task',
    dueDate: inDays(8),
    ownerId: ids.manager,
  });
  await task('Check', {
    title: 'First task',
    dueDate: inDays(-1),
    ownerId: ids.case_manager,
  });
  await task('Released', { title: 'Nobody has it' });
}, 60_000);

afterAll(async () => {
  vi.restoreAllMocks();
  const claims = Object.values(made);
  await db.delete(payoutLines).where(inArray(payoutLines.claimId, claims));
  await db
    .delete(payoutDecisions)
    .where(inArray(payoutDecisions.claimId, claims));
  await db
    .delete(claimsTable)
    .where(inArray(claimsTable.userId, [ids.client, ids.other_client]));
  await db
    .delete(auditLogs)
    .where(inArray(auditLogs.userId, Object.values(ids)));
  await db.delete(users).where(inArray(users.id, Object.values(ids)));
}, 60_000);

describe('the views', () => {
  for (const view of CLAIM_VIEWS)
    it(`${view}: exactly its claims, and the count says so`, async () => {
      const r = await list({ view });
      expect(names(r)).toEqual(EXPECTED[view]);
      expect(r.counts[view]).toBe(EXPECTED[view].length);
      expect(r.total).toBe(EXPECTED[view].length);
    });

  it('every claim is in one view, and in "All"', async () => {
    const all = await list();
    expect(names(all)).toEqual(Object.keys(made).sort());
    expect(CLAIM_VIEWS.reduce((n, v) => n + all.counts[v], 0)).toBe(
      all.counts.all
    );
  });

  it('"All" with and without the unfinished applications', async () => {
    expect(names(await list({ intake: 'only' }))).toEqual(EXPECTED.intake);
    const without = await list({ intake: 'without' });
    expect(without.total).toBe(without.counts.all - without.counts.intake);
  });

  it('says what is going on and who has to act', async () => {
    const said = async (name: string) => {
      const w = await workOf(name);
      return [w.stage, w.reason, w.waitingOn];
    };
    expect(await said('Changes')).toEqual([
      'Correction requested',
      'Passport page',
      'client',
    ]);
    expect(await said('NoA1002')).toEqual([
      'Identity confirmation pending',
      'A1002 (identity confirmation)',
      'client',
    ]);
    expect(await said('Held')).toEqual([
      'On hold for a correction',
      'Name is wrong · The law firm has to say whether it was posted',
      'law_firm',
    ]);
    expect((await said('Early'))[1]).toContain('A1002 opens on');
    expect((await said('Downloaded'))[0]).toBe('Downloaded, not posted');
    expect((await said('ResubmitLater'))[0]).toBe('Waiting for resubmission');
    expect((await said('NoFunds'))[0]).toBe('Funds missing');
    expect((await said('NoBescheid'))[0]).toBe('Bescheid missing');
    expect((await said('ZePending'))[2]).toBe('client');
    expect(await said('OnHold')).toEqual([
      'Payout on hold',
      'Bank details in doubt',
      'atlaes',
    ]);
    expect(await said('Returned')).toEqual([
      'Payment came back',
      'Account closed',
      'atlaes',
    ]);
  });

  it('shows a payout customer as a payout, also under the old "Processing"', async () => {
    const w = await workOf('PayoutCustomer');
    expect([w.view, w.stage, w.waitingOn]).toEqual([
      'payout',
      'Payout customer',
      'atlaes',
    ]);
    expect(names(await list({ status: 'processing' }))).toContain(
      'PayoutCustomer'
    );
  });

  it('names a transfer as the payments page does', async () => {
    const { rows } = await PayoutOverviewService.list();
    for (const name of ['Signed', 'Sent'])
      expect((await workOf(name)).stage).toBe(
        rows.find((r) => r.claimId === made[name])!.statusLabel
      );
  });

  it('tells the closed ones apart', async () => {
    const as = async (closedAs: ClaimsListFilters['closedAs']) =>
      names(await list({ view: 'closed', closedAs }));
    expect(await as('completed')).toEqual(['Completed']);
    expect(await as('withdrawn')).toEqual(['Withdrawn']);
    expect(await as('ineligible')).toEqual(['Ineligible']);
    expect(await as('rejected')).toEqual(['RejectedClosed']);
    expect(await as('open_points')).toEqual(['RejectedClosed']);
  });

  it('says when the client of a closed claim has a newer one', async () => {
    await claim('OldRejected', {
      status: 'rejected',
      createdAt: at(inDays(-400)),
    });
    try {
      expect((await workOf('OldRejected')).stillOpen).toBe(
        'The client has a new claim'
      );
    } finally {
      await db.delete(claimsTable).where(eq(claimsTable.id, made.OldRejected));
      delete made.OldRejected;
    }
  });
});

describe('cases from the review', () => {
  /** A claim that exists for one test only. */
  async function only(
    extra: Extra,
    more: CaseExtra,
    check: (id: string) => Promise<void>
  ) {
    await claim('Only', extra, more);
    try {
      await check(made.Only);
    } finally {
      await db.delete(claimsTable).where(eq(claimsTable.id, made.Only));
      delete made.Only;
    }
  }
  const place = async () => {
    const { view, stage } = await workOf('Only');
    return [view, stage];
  };
  const vbl: Extra = { caseType: 'vbl_refund', reviewStatus: null };
  const manual = 'manual_submission_required';
  const toSend = ['preparation', 'To be submitted'];
  const sent = ['office', 'Waiting for the pension fund'];

  it('VBL: "Mark as submitted manually" means sent', async () => {
    await only({ ...vbl, submissionHold: manual }, {}, async (id) => {
      expect(await place()).toEqual(['preparation', 'On hold']);
      await ClaimHoldService.clearHold(id, { triggeredBy: 'admin' });
      expect(await place()).toEqual(sent);
      // Put on that hold once more: it is not sent any more.
      await db
        .update(claimsTable)
        .set({ submissionHold: manual })
        .where(eq(claimsTable.id, id));
      expect(await place()).toEqual(['preparation', 'On hold']);
    });
  });

  it('VBL: another hold that was cleared does not mean sent', async () => {
    const submissionHold = 'package_generation_failed';
    await only({ ...vbl, submissionHold }, {}, async (id) => {
      await ClaimHoldService.clearHold(id, { triggeredBy: 'admin' });
      expect(await place()).toEqual(toSend);
    });
  });

  it('VBL: the status "processing" means sent', async () => {
    await only({ ...vbl, status: 'processing' }, {}, async () => {
      expect(await place()).toEqual(sent);
      expect((await workOf('Only')).reason).toBe(
        'Sent, the day is not recorded'
      );
    });
  });

  it('VBL: a lettershop job that never started is not sent', async () => {
    const lettershopSubmissionId = LETTERSHOP_SEND_PENDING;
    await only({ ...vbl, lettershopSubmissionId }, {}, async () => {
      expect(await place()).toEqual(toSend);
      expect((await workOf('Only')).reason).toContain('not confirmed');
    });
  });

  it('a withdrawal: open until processed, and no update due', async () => {
    await only(
      { ...posted, submissionHold: 'withdrawal_received' },
      { nextClientUpdateDue: inDays(-2) },
      async (id) => {
        expect((await workOf('Only')).next?.title).toBe('Update to the client');
        await db.insert(contractWithdrawals).values({
          claimId: id,
          userId: ids.client,
          policyVersion: 'test',
          declarationText: 'test',
        });
        const open = await list({ view: 'closed', closedAs: 'open_points' });
        expect(names(open)).toEqual(['Only', 'RejectedClosed']);
        expect((await workOf('Only')).next).toBeNull();
        await db
          .update(claimsTable)
          .set({ submissionHold: null })
          .where(eq(claimsTable.id, id));
        expect((await workOf('Only')).stillOpen).toBeNull();
      }
    );
  });

  it('direct route: approved after the second application', async () => {
    await only(
      {
        status: 'processing',
        handlingRoute: 'direct',
        submissionDispatchedAt: at(inDays(-5)),
      },
      { decisionReceivedAt: at(inDays(-9)) },
      async (id) => {
        await rejection('Only', {
          nextAction: 'schedule_resubmission',
          resubmitFrom: inDays(-6),
        });
        expect(await place()).toEqual(['office', 'Waiting for the decision']);
        await db
          .update(claimCase)
          .set({ decisionReceivedAt: at(inDays(-1)) })
          .where(eq(claimCase.id, id));
        expect(await place()).toEqual(['payout', 'Decision received']);
      }
    );
  });

  it('released again on the day of the rejection, then downloaded', async () => {
    const hour = (h: number) =>
      new Date(`${today}T${String(h).padStart(2, '0')}:00:00Z`);
    await only(posted, {}, async (id) => {
      await rejection('Only', {
        nextAction: 'schedule_resubmission',
        resubmitFrom: today,
        recordedAt: hour(8),
      });
      const set = (over: Extra) =>
        db.update(claimsTable).set(over).where(eq(claimsTable.id, id));
      await set({ lawFirmReleasedAt: hour(7) });
      expect((await place())[0]).toBe('preparation');
      await set({ lawFirmReleasedAt: hour(9) });
      expect(await place()).toEqual([
        'vividius',
        'New application: released, not downloaded',
      ]);
      await set({ lawFirmDownloadedAt: hour(10) });
      expect(await place()).toEqual([
        'vividius',
        'New application: downloaded, not posted',
      ]);
    });
  });

  it('a new application without a choice about an objection is with the DRV', async () => {
    await only(posted, {}, async (id) => {
      const [r] = await rejection('Only', {
        nextAction: 'schedule_resubmission',
        resubmitFrom: inDays(90),
        disposition: null,
      }).returning();
      const view = async (v: ClaimView) => names(await list({ view: v }));
      // Before, it stood under "Waiting for eligibility".
      expect(await place()).toEqual([
        'office',
        'Rejected: objection under review',
      ]);
      expect((await workOf('Only')).waitingOn).toBe('atlaes');
      expect(await view('office')).toContain('Only');
      expect(await view('eligibility')).not.toContain('Only');

      // Staff can open it and make the choice; then it goes back.
      const call = (
        who: Person,
        method: string,
        path: string,
        body?: unknown
      ) =>
        app.request(`/api/admin/rejections${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${tokens[who]}`,
            'Content-Type': 'application/json',
          },
          body: body && JSON.stringify(body),
        });
      const opened = await call('case_manager', 'GET', `/claims/${id}`);
      expect(opened.status).toBe(200);
      const [shown] = (await opened.json()).rejections;
      expect(shown).toMatchObject({ id: r.id, disposition: null });
      const chosen = await call('manager', 'POST', `/${r.id}/disposition`, {
        version: shown.version,
        disposition: 'no_objection',
        reason: 'A new application is the better way',
      });
      expect(chosen.status).toBe(200);
      expect(await place()).toEqual([
        'eligibility',
        'Waiting for resubmission',
      ]);
      expect(await view('eligibility')).toContain('Only');
      expect(await view('office')).not.toContain('Only');
    });
  });

  it('a second application has its own dates, whatever the first says', async () => {
    await only(posted, {}, async (id) => {
      const [r] = await rejection('Only', {
        nextAction: 'schedule_resubmission',
        resubmitFrom: today,
      }).returning();
      const refiling = { claimId: id, rejectionId: r.id };
      await db.insert(claimRefilings).values({ ...refiling });
      expect((await place())[0]).toBe('preparation');
      const set = (over: Partial<typeof claimRefilings.$inferInsert>) =>
        db
          .update(claimRefilings)
          .set(over)
          .where(eq(claimRefilings.claimId, id));
      await set({ state: 'released', releasedAt: at(inDays(-2)) });
      expect(await place()).toEqual([
        'vividius',
        'New application: released, not downloaded',
      ]);
      await set({ downloadedAt: at(inDays(-1)) });
      expect(await place()).toEqual([
        'vividius',
        'New application: downloaded, not posted',
      ]);
      // Posted: the office has it since then, and the rejection is over.
      await set({ state: 'filed' });
      await db.insert(claimFilings).values({
        claimId: id,
        number: 2,
        filedOn: inDays(-1),
        releasedAt: at(inDays(-2)),
        answeredRejections: [r.id],
      });
      expect(await place()).toEqual(['office', 'Waiting for the decision']);
      const { reason } = await workOf('Only');
      expect(reason).toContain(formatLongDate(inDays(-1)));
      // The next rejection is a new one.
      await rejection('Only', { state: 'possible', recordedAt: null });
      expect((await place())[1]).toBe('Possible rejection to check');
    });
  });

  it('an objection is decided once its outcome is recorded', async () => {
    await only(posted, {}, async () => {
      const [r] = await rejection('Only', {
        disposition: 'objection_submitted',
      }).returning();
      const [o] = await db
        .insert(drvObjections)
        .values({ rejectionId: r.id, state: 'pending' })
        .returning();
      expect(await place()).toEqual(['office', 'Objection submitted']);
      await db
        .update(drvObjections)
        .set({ state: 'resolved', outcome: 'rejected', outcomeOn: today })
        .where(eq(drvObjections.id, o.id));
      expect(await place()).toEqual(['office', 'Objection decided']);
    });
  });

  it('a direct claim with an old release date is not with the firm', async () => {
    await only({ ...released, handlingRoute: 'direct' }, {}, async () => {
      expect(await place()).toEqual(toSend);
    });
  });

  it('a second profile row neither repeats nor drops a claim', async () => {
    await db.insert(profiles).values(
      ['One', 'Two'].map((firstName) => ({
        userId: ids.client,
        firstName,
        lastName: 'Specimen',
      }))
    );
    try {
      const seen: string[] = [];
      const first = await list({ limit: 5 });
      expect(first.total).toBe(Object.keys(made).length);
      for (let page = 1; seen.length < first.total && page < 20; page++) {
        const r = await list({ page, limit: 5 });
        expect(r.claims.length).toBe(Math.min(5, first.total - (page - 1) * 5));
        seen.push(...names(r));
      }
      expect(seen.sort()).toEqual(Object.keys(made).sort());
      const old = await ClaimsApplicationService.getAllClaims({
        search: tag,
        limit: 100,
      });
      expect(old.claims.length).toBe(old.total);
    } finally {
      await db.delete(profiles).where(eq(profiles.userId, ids.client));
    }
  });
});

describe('who does what next', () => {
  it('shows the most pressing step and counts the others', async () => {
    const w = await workOf('Check');
    expect(w.next).toMatchObject({
      title: 'First task',
      date: inDays(-1),
      overdue: true,
      owner: { key: ids.case_manager },
    });
    expect(w.moreSteps).toBe(1);
    expect(w.caseOwner).not.toBeNull();
  });

  it('without a task: the next update to the client', async () => {
    expect((await workOf('Posted')).next).toMatchObject({
      title: 'Update to the client',
      date: inDays(9),
    });
  });

  it('finds the claims of a person and shows their own step', async () => {
    const mine = await list({ owner: ids.manager });
    expect(names(mine)).toEqual(['Check']);
    expect(mine.claims[0].work.next?.title).toBe('Later task');
    expect(mine.counts.all).toBe(1);
    expect(mine.owners.some((o) => o.key === ids.case_manager)).toBe(true);
    expect(names(await list({ owner: NONE }))).toContain('Released');
  });

  it('gives the work of an absent person to whoever covers', async () => {
    const [absence] = await db
      .insert(staffAbsences)
      .values({
        userId: ids.case_manager,
        substituteId: ids.second_manager,
        startsOn: today,
        endsOn: inDays(2),
      } as typeof staffAbsences.$inferInsert)
      .returning();
    try {
      expect(names(await list({ owner: ids.second_manager }))).toEqual([
        'Check',
      ]);
      expect(names(await list({ owner: ids.case_manager }))).toEqual([]);
    } finally {
      await db.delete(staffAbsences).where(eq(staffAbsences.id, absence.id));
    }
  });

  it('sorts by the date of the next step, claims without one last', async () => {
    const r = await list({ sort: 'next', dir: 'asc' });
    const dates = r.claims.map((c) => c.work.next?.date ?? '9999');
    expect(dates).toEqual([...dates].sort());
    expect(dates[0]).toBe(inDays(-1));
    const back = await list({ sort: 'next', dir: 'desc' });
    expect(back.claims.at(-1)!.work.next).toBeNull();
  });
});

describe('filters', () => {
  it('pension office, whatever way its name is written', async () => {
    const bund = await list({ office: 'bund' });
    expect(names(bund)).toEqual(['Posted', 'PostedCorrection']);
    expect(bund.counts.office).toBe(2);
    expect(bund.offices.map((o) => o.key)).toEqual(
      expect.arrayContaining(['bund', 'nord'])
    );
    const unknown = names(await list({ office: NONE }));
    expect(unknown).toContain('Check');
    expect(unknown).not.toContain('BavNew');
  });

  it('holds: submission, correction and payout', async () => {
    expect(names(await list({ submissionHold: 'any' }))).toEqual(['VblHold']);
    expect(names(await list({ hold: 'correction' }))).toEqual([
      'Held',
      'PostedCorrection',
    ]);
    expect(names(await list({ hold: 'payout' }))).toEqual([
      'OnHold',
      'Returned',
    ]);
  });

  it('pages through a view without gaps or repeats', async () => {
    const seen: string[] = [];
    for (let page = 1; page <= 4; page++)
      seen.push(...names(await list({ view: 'payout', page, limit: 2 })));
    expect(seen.sort()).toEqual(EXPECTED.payout);
  });

  it('finds the same claims in the same order as the list before', async () => {
    const queries: (ClaimsListFilters & {
      sort?: 'submittedAt' | 'createdAt';
    })[] = [
      {},
      { status: 'submitted' },
      { status: 'processing' },
      { submissionHold: 'any' },
      { reviewStatus: 'open' },
      { handlingRoute: 'law_firm' },
      { caseType: 'bav_cashout' },
      { caseType: 'drv_refund' },
      { caseType: 'vbl_refund', sort: 'submittedAt' },
      { sort: 'submittedAt', dir: 'asc' },
    ];
    for (const { sort, ...f } of queries) {
      const args = { ...f, sort, search: tag, limit: 100 };
      const before = await ClaimsApplicationService.getAllClaims(args);
      const now = await ClaimsListService.list(args);
      expect(now.total).toBe(before.total);
      const byId = (x: any[]) =>
        [...x].sort((a, b) => a.id.localeCompare(b.id));
      expect(byId(now.claims.map(({ work: _work, ...c }) => c))).toEqual(
        byId(before.claims)
      );
      const order = (x: any[]) => x.map((c) => c[sort ?? 'createdAt']);
      expect(order(now.claims)).toEqual(order(before.claims));
    }
  });
});

describe('GET /api/admin/claims', () => {
  const get = async (who: Person, query: string) => {
    const res = await app.request(`/api/admin/claims?${query}`, {
      headers: { Authorization: `Bearer ${tokens[who]}` },
    });
    return { status: res.status, body: (await res.json()) as any };
  };

  it('answers with the view, its counts and the choices', async () => {
    const { status, body } = await get(
      'case_manager',
      `view=vividius&search=${tag}`
    );
    expect(status).toBe(200);
    expect(body.total).toBe(EXPECTED.vividius.length);
    expect(body.counts.payout).toBe(EXPECTED.payout.length);
    expect(body.claims[0].work.view).toBe('vividius');
    expect(body.offices.length).toBeGreaterThan(0);
  });

  it('ignores a view it does not know, as an old link may carry', async () => {
    const { body } = await get('manager', `view=needs-ops&search=${tag}`);
    expect(body.total).toBe(Object.keys(made).length);
  });

  it('hides account numbers of closed cases from a case manager', async () => {
    const iban = 'DE89370400440532013000'; // The example of the standard.
    await task('Completed', { title: `Ask about ${iban}` });
    const title = async (who: Person) =>
      (await get(who, `view=closed&closedAs=completed&search=${tag}`)).body
        .claims[0].work.next.title;
    expect(await title('manager')).toContain(iban);
    expect(await title('case_manager')).not.toContain(iban);
  });

  it('is closed to the caller, whatever the filter', async () => {
    for (const query of ['', `view=office&search=${tag}`, 'owner=none'])
      expect((await get('caller', query)).status).toBe(403);
  });
});

describe('the Claims page and the tabs on it', () => {
  /** What the page shows for an address: its own request, its own answer. */
  async function open(state: ClaimsPageState) {
    const query = Object.entries(claimsQuery(state)).flatMap(([k, v]) =>
      v === undefined ? [] : [[k, String(v)]]
    );
    const res = await app.request(
      `/api/admin/claims?${new URLSearchParams(query)}`,
      { headers: { Authorization: `Bearer ${tokens.manager}` } }
    );
    return (await res.json()) as Awaited<ReturnType<typeof list>>;
  }
  const page = (query: string) => parseClaimsPage(new URLSearchParams(query));
  const click = (state: ClaimsPageState, tab: ClaimView | 'all') =>
    page(claimsPageUrl(switchTab(state, tab)).split('?')[1]);

  it('14 claims: from the start view every tab shows all of its own', async () => {
    const word = `fourteen${Math.random().toString(36).slice(2, 8)}`;
    const done = { ...posted, status: 'completed' };
    const paid = { decisionReceivedAt: at(inDays(-1)) };
    const downloaded: Extra = {
      ...released,
      status: 'processing',
      lawFirmDownloadedAt: new Date(),
      lawFirmCaseState: 'downloaded',
    };
    const fourteen: [Extra, CaseExtra?][] = [
      [{ status: 'draft', submittedAt: null }],
      [{}],
      [{ reviewStatus: 'changes_requested' }],
      [{ fileFrom: inDays(200) }],
      [downloaded],
      [downloaded],
      [{ ...posted, status: 'submitted' }],
      [posted],
      [posted],
      [posted, paid],
      [posted, paid],
      [done],
      [done],
      [{ status: 'rejected' }],
    ];
    const names14 = fourteen.map((_, i) => `F${i}`);
    try {
      for (const [i, [extra, more]] of fourteen.entries())
        await claim(names14[i], { ...extra, lastName: word }, more);
      const start = { ...page(''), q: word };
      const first = await open(start);
      // The list is the one of the base; the counts are those of the tabs.
      expect(first.total).toBe(4);
      expect(first.claims.every((c) => c.status === 'submitted')).toBe(true);
      const really = {
        all: 14,
        intake: 1,
        preparation: 2,
        eligibility: 1,
        vividius: 2,
        office: 3,
        payout: 2,
        closed: 3,
      };
      expect(first.counts).toEqual(really);
      for (const { key } of CLAIM_TABS) {
        const r = await open(click(start, key));
        expect([key, r.total]).toEqual([key, really[key]]);
        expect(r.counts).toEqual(really);
      }
      // Back at the start view: its list again.
      expect((await open({ ...page(''), q: word })).total).toBe(4);
    } finally {
      const ids14 = names14.flatMap((n) => made[n] ?? []);
      await db.delete(claimsTable).where(inArray(claimsTable.id, ids14));
      for (const n of names14) delete made[n];
    }
  });

  it('count equals list after a click, for all filters together', async () => {
    const starts = ['', ...Object.keys(OLD_VIEWS).map((v) => `view=${v}`)];
    const any = (...values: string[]) => ['', ...values];
    let n = 0;
    for (const product of any('drv_refund', 'bav_cashout', 'vbl_refund'))
      for (const owner of any(ids.manager, NONE))
        for (const office of any('bund', NONE))
          for (const hold of any('submission', 'correction', 'payout'))
            for (const status of any('submitted', 'processing')) {
              const chosen = { product, owner, office, hold, status };
              const query = new URLSearchParams(starts[n++ % starts.length]);
              query.set('q', tag);
              for (const [k, v] of Object.entries(chosen))
                if (v) query.set(k, v);
              // The start view by its name, as the page writes it.
              if (!query.has('view')) query.set('view', 'needs-ops');
              const state = parseClaimsPage(query);
              const { counts } = await open(state);
              const totals = await Promise.all(
                CLAIM_TABS.map(async ({ key }) => {
                  const r = await open(click(state, key));
                  expect(r.counts, String(query)).toEqual(counts);
                  return [key, r.total];
                })
              );
              const { intake: _intake, ...tabs } = counts;
              expect(Object.fromEntries(totals), String(query)).toEqual(tabs);
            }
    expect(n).toBe(432);
  }, 400_000);
});

describe('a few thousand claims', () => {
  it('takes the same number of queries and stays fast', async () => {
    const queries = async (filters: ClaimsListFilters) => {
      // Read again after 30 seconds: one query more, whatever the page holds.
      clearOpsSettingsCache();
      const spy = vi.spyOn((db as any).session.client, 'unsafe');
      try {
        await ClaimsListService.list(filters);
        return spy.mock.calls.length;
      } finally {
        spy.mockRestore();
      }
    };
    const page = { limit: 25, view: 'office' } as const;
    const few = await queries(page);
    expect(few).toBeGreaterThan(5);

    for (let i = 0; i < 6; i++) {
      const bulk: { id: string }[] = await db
        .insert(claimsTable)
        .values(
          Array.from({ length: 500 }, () => ({
            ...posted,
            userId: ids.client,
            caseType: 'drv_refund',
            firstName: 'Bulk',
            lastName: 'Specimen',
          }))
        )
        .returning({ id: claimsTable.id });
      await db.insert(staffTasks).values(
        bulk.map((c) => ({
          claimId: c.id,
          type: 'general',
          title: 'Bulk',
          dueDate: inDays(5),
          ownerId: ids.case_manager,
        }))
      );
    }
    expect(await queries(page)).toBe(few);
    const start = performance.now();
    const r = await ClaimsListService.list(page);
    const ms = Math.round(performance.now() - start);
    console.info(
      `Claims list: ${r.counts.all} claims, ${few} queries, ${ms} ms`
    );
    expect(r.counts.office).toBeGreaterThanOrEqual(3000);
    expect(ms).toBeLessThan(3000);
  }, 60_000);
});
