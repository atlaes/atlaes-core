/**
 * "Other refunds from Germany" (migration 0148, launch task 129) against
 * PostgreSQL.
 *   pnpm vitest run src/routes/service-checks.db.test.ts
 */
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { and, eq, sql } from 'drizzle-orm';

const mail = vi.hoisted(() => vi.fn(async () => true));
vi.mock('../services/client-updates/emails/send', async (original) => ({
  ...(await original<object>()),
  sendClientUpdateEmail: mail,
  sendTaskNoticeEmail: vi.fn(async () => true),
}));

const stored = vi.hoisted(() => vi.fn());
vi.mock('../utils/s3', async (original) => {
  const s3 = await original<typeof import('../utils/s3')>();
  return {
    ...s3,
    uploadFile: (...args: Parameters<typeof s3.uploadFile>) => {
      stored(args[0]);
      return s3.uploadFile(...args);
    },
  };
});

import { db } from '../utils/db';
import { AuthService } from '../utils/auth';
import { withCustomerView } from '../utils/customer-view-context';
import { claimsTable, claimWorkflowStates } from '../drizzle/schema/claims';
import { employerSchemeEvidence } from '../drizzle/schema/employer-evidence';
import { opsSettings } from '../drizzle/schema/ops-settings';
import { claimCase } from '../services/client-updates/case-columns';
import { payoutDecisions, payoutReleases } from '../drizzle/schema/payout';
import { payoutEmailLog } from '../drizzle/schema/payout-emails';
import {
  serviceCardChoices,
  serviceCheckDocuments,
  serviceChecks,
} from '../drizzle/schema/service-checks';
import { serviceEvents } from '../drizzle/schema/service-events';
import { documents, employers } from '../drizzle/schema/shared';
import { classifyFile } from '../services/closed-cases';
import { contactHistoryOf } from '../services/contact-history/history';
import { listOwnDocuments } from '../services/own-documents';
import { clearOpsSettingsCache } from '../services/ops-settings';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
import { PayoutFlowService } from '../services/payout-flow';
import { otherRefundsFor } from '../services/service-checks';
import { decisionForChecks, taskKey } from '../services/service-checks/tasks';
import { StaffTaskSources } from '../services/staff-tasks/sources';
import { EMPLOYER_EMAIL_VERSION } from '../utils/service-check-texts';
import { letterWorld } from '../test/letters';
import { accountFriends } from './friend-referrals';
import { accountOtherRefunds, serviceChecksAdmin } from './service-checks';

const w = letterWorld({
  '/api/admin/service-checks': serviceChecksAdmin,
  '/api/account/other-refunds': accountOtherRefunds,
});
const today = todayBerlin();
const EMPLOYER = `Beispielwerk ${w.tag}`;
let employerId = '';

async function setting(value: object | null) {
  await db.delete(opsSettings).where(eq(opsSettings.key, 'other_refunds'));
  if (value)
    await db.insert(opsSettings).values({ key: 'other_refunds', value });
  clearOpsSettingsCache();
}

type Case = Awaited<ReturnType<typeof w.newCase>>;
const newCase = (over: Partial<typeof claimsTable.$inferInsert> = {}) =>
  w.newCase({
    claimType: 'own_refund',
    employerName: EMPLOYER,
    employerNames: [EMPLOYER],
    ...over,
  });

/** As this client: the shared helper knows one client only. */
async function client(c: Case, method: string, path: string, body?: unknown) {
  const { accessToken } = AuthService.generateTokens({
    userId: c.userId,
    email: `client-${c.userId}@example.com`,
    emailVerified: true,
    role: 'user',
  });
  const form = body instanceof FormData;
  const res = await accountOtherRefunds.request(path, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(form ? {} : { 'Content-Type': 'application/json' }),
    },
    body: form ? body : body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as any };
}
const view = async (c: Case) =>
  (await client(c, 'GET', `/${c.id}`)).body.otherRefunds;

function files(contents: string[], extra: Record<string, string> = {}) {
  const form = new FormData();
  for (const text of contents)
    form.append(
      'files',
      new File([`%PDF-1.4 ${text}`], `${text}.pdf`, { type: 'application/pdf' })
    );
  for (const [k, v] of Object.entries(extra)) form.append(k, v);
  return form;
}
const upload = async (c: Case, name = 'payslip') =>
  (
    await client(
      c,
      'POST',
      `/${c.id}/files`,
      files([name], { employer: EMPLOYER })
    )
  ).body.checkId as string;

const staff = (
  method: string,
  path: string,
  body?: unknown,
  who: any = 'case_manager'
) => w.call(who, method, `/admin/service-checks${path}`, body);
const detail = async (id: string) => (await staff('GET', `/${id}`)).body.check;

async function publish(id: string, over: object = {}) {
  const seen = (await detail(id)).history.find((h: any) => h.byClient);
  return staff('POST', `/${id}/findings`, {
    outcome: 'indication',
    scheme: 'company_pension',
    needsDecision: true,
    heading: 'Additional pension identified',
    body: 'We found an indication of a company pension.',
    seenHistoryId: seen?.id ?? null,
    ...over,
  });
}
/** Recorded and published the way staff do it. */
const decide = async (c: Case) =>
  (
    await PayoutFlowService.recordDecision(
      c.id,
      {
        file: new File([Buffer.from('%PDF-1.4\n%%EOF')], 'b.pdf', {
          type: 'application/pdf',
        }),
        receivedAt: today,
        refundAmountEur: 5000,
        runExtraction: false,
        publish: true,
        source: 'admin',
        confirmRefundDecision: true,
      },
      { id: w.ids.manager }
    )
  ).id;
const task = (id: string) => w.taskOf(taskKey(id));

beforeAll(async () => {
  await w.start();
  const [e] = await db
    .insert(employers)
    .values({
      name: EMPLOYER,
      kind: 'private_company',
      aliases: [`BW ${w.tag}`],
    })
    .returning();
  employerId = e.id;
  await db.insert(employerSchemeEvidence).values({
    employerId,
    scheme: 'company_pension',
    status: 'confirmed',
    source: 'Test source',
    verifiedOn: today,
  });
  await setting({ showCard: true });
});
afterEach(() => setting({ showCard: true }));
afterAll(async () => {
  await setting(null);
  await db.delete(employers).where(eq(employers.id, employerId));
  await w.stop();
});

it('shows nothing until a manager turns the card on', async () => {
  const c = await newCase();
  await setting(null);
  expect(await view(c)).toBeNull();
  const refused = await client(
    c,
    'POST',
    `/${c.id}/files`,
    files(['a'], { employer: EMPLOYER })
  );
  expect(refused.status).toBe(409);
  expect(
    await db.select().from(serviceChecks).where(eq(serviceChecks.claimId, c.id))
  ).toHaveLength(0);
});

it('invites by employer only on evidence, by the exact name', async () => {
  const c = await newCase();
  expect((await view(c)).card.title).toBe(
    `Could you have another pension from ${EMPLOYER}?`
  );
  expect(
    (await view(await newCase({ employerNames: [`bw ${w.tag}`] }))).card.title
  ).toContain(EMPLOYER);
  const similar = await newCase({ employerNames: [`${EMPLOYER} Service`] });
  expect((await view(similar)).card.title).toBe(
    'Could you have another pension from your work in Germany?'
  );
  // Offered once, however often it is opened.
  await view(c);
  const events = await db
    .select()
    .from(serviceEvents)
    .where(eq(serviceEvents.originClaimId, c.id));
  expect(events.map((e: any) => e.event)).toEqual(['service_offered']);
});

it('offers nothing for a draft, a spouse claim, a stopped or a rejected claim', async () => {
  for (const over of [
    { claimType: 'surviving_spouse' },
    { status: 'rejected' },
    { caseType: 'bav_cashout' },
  ])
    expect(await view(await newCase(over))).toBeNull();
  const draft = await newCase({ status: 'draft' });
  expect((await client(draft, 'GET', `/${draft.id}`)).status).toBe(404);
});

it('"Maybe later" keeps the way back and changes nothing on the claim', async () => {
  const c = await newCase();
  const read = () => w.one(claimsTable, eq(claimsTable.id, c.id));
  const before = await read();
  expect((await client(c, 'POST', `/${c.id}/later`)).status).toBe(200);
  expect(await read()).toEqual(before);
  expect(await view(c)).toMatchObject({ later: true, canAsk: true });
  expect(await upload(c)).toBeTruthy();
  expect(await read()).toEqual(before);
});

it('one check, one task and one request event, however often it is sent', async () => {
  const c = await newCase();
  const [a, b] = await Promise.all([upload(c), upload(c)]);
  expect(a).toBe(b);
  await client(c, 'POST', `/${c.id}/help`, {
    message: 'I remember a letter',
    employer: EMPLOYER.toUpperCase(),
  });
  expect(
    await db
      .select()
      .from(serviceChecks)
      .where(eq(serviceChecks.userId, c.userId))
  ).toHaveLength(1);
  // The same file twice is one file.
  expect(
    await db
      .select()
      .from(serviceCheckDocuments)
      .where(eq(serviceCheckDocuments.checkId, a))
  ).toHaveLength(1);
  const t = await task(a);
  expect(t).toMatchObject({
    status: 'open',
    type: 'additional_service_check',
    claimId: c.id,
    sourceId: a,
  });
  const requested = await db
    .select()
    .from(serviceEvents)
    .where(
      and(
        eq(serviceEvents.originClaimId, c.id),
        eq(serviceEvents.event, 'service_requested')
      )
    );
  expect(requested).toHaveLength(1);
  // No further claim, and the invitation gives way to the check.
  expect(
    await db.select().from(claimsTable).where(eq(claimsTable.userId, c.userId))
  ).toHaveLength(1);
  const v = await view(c);
  expect(v.card).toBeNull();
  expect(v.checks).toMatchObject([
    { stage: 'in_review', label: 'Review in progress', helpAsked: true },
  ]);
  // Its files are not among the application's.
  expect(await listOwnDocuments(c.userId)).toEqual([]);
  const list = (await staff('GET', '?list=work')).body.checks;
  expect(list.map((x: any) => x.id)).toContain(a);
});

it('refuses files that are no PDF or picture', async () => {
  const c = await newCase();
  const form = new FormData();
  form.append(
    'files',
    new File(['hello'], 'x.pdf', { type: 'application/pdf' })
  );
  expect((await client(c, 'POST', `/${c.id}/files`, form)).status).toBe(400);
  expect(
    (await client(c, 'POST', `/${c.id}/files`, new FormData())).status
  ).toBe(400);
  expect((await view(c)).checks).toEqual([]);
});

it('a payslip without a deduction, then evidence of the provider', async () => {
  const c = await newCase();
  const id = await upload(c);
  const r = await publish(id, {
    outcome: 'inconclusive',
    scheme: 'unknown',
    needsDecision: false,
    heading: 'No clear result yet',
    body: 'The payslip does not show it.',
  });
  expect(r.status).toBe(200);
  expect((await view(c)).checks[0]).toMatchObject({
    stage: 'inconclusive',
    paragraphs: ['The payslip does not show it.'],
    canAdd: true,
  });
  expect((await task(id)).status).toBe('done');
  // More evidence: the same check and the same task again.
  await client(
    c,
    'POST',
    `/${c.id}/files`,
    files(['provider'], { checkId: id })
  );
  expect((await task(id)).status).toBe('open');
  expect((await view(c)).checks).toMatchObject([{ id, stage: 'in_review' }]);
  expect((await publish(id)).status).toBe(200);
  const d = await detail(id);
  expect(d.findings).toHaveLength(2);
  expect(d.scheme).toBe('company_pension');
});

it('does not publish over something staff have not seen', async () => {
  const c = await newCase();
  const id = await upload(c);
  expect((await publish(id, { seenHistoryId: null })).status).toBe(409);
});

it('a private pension waits for the decision, and discloses nothing', async () => {
  const c = await newCase();
  const id = await upload(c);
  await publish(id);
  const waiting = (await view(c)).checks[0];
  expect(waiting).toMatchObject({
    stage: 'waiting',
    line: 'We can take the next step once your German pension refund has been approved.',
    canTakeNextStep: false,
  });
  expect((await client(c, 'POST', `/checks/${id}/next-step`)).status).toBe(409);
  expect((await task(id)).status).toBe('done');

  const decisionId = await decide(c);
  // Staff are brought back at once; the client's view is word for word the same.
  const t = await task(id);
  expect(t.status).toBe('open');
  expect(t.title).toContain('Refund approved');
  expect(t.detail).toContain('has not been told');
  expect((await view(c)).checks[0]).toEqual(waiting);
  const telling = await publish(id, {
    body: 'Good news: your refund was approved. We can start.',
  });
  expect(telling.status).toBe(409);

  // The review of the decision was opened to the client.
  await db.insert(payoutEmailLog).values({
    claimId: c.id,
    template: 'E1A',
    eventKey: `RI:${decisionId}`,
    templateVersion: 'test',
    recipient: 'client@example.com',
  });
  expect((await view(c)).checks[0]).toMatchObject({
    stage: 'available',
    label: 'Available now',
    canTakeNextStep: true,
  });
  expect((await client(c, 'POST', `/checks/${id}/next-step`)).status).toBe(200);
  expect((await view(c)).checks[0]).toMatchObject({
    canTakeNextStep: false,
    nextStepWanted: true,
  });
  // No order and no claim came out of it.
  expect(
    await db.select().from(claimsTable).where(eq(claimsTable.userId, c.userId))
  ).toHaveLength(1);
  // First the decision is settled, then the client's wish.
  for (const status of ['open', 'done']) {
    await staff('POST', `/${id}/steps`, { done: 'Called the client' });
    expect((await task(id)).status).toBe(status);
  }
});

it('a message that told the client counts as well', async () => {
  const c = await newCase();
  const id = await upload(c);
  await publish(id);
  await decide(c);
  await db.insert(claimWorkflowStates).values({
    claimId: c.id,
    state: 'submitted',
    triggeredBy: 'admin',
    metadata: { type: 'client_message', __tellsNews: 'decision' },
  });
  expect((await view(c)).checks[0].stage).toBe('available');
});

it('VBL goes on without the decision, each pension with its own check', async () => {
  const c = await newCase();
  const id = await upload(c);
  await publish(id);
  const made = await staff('POST', `/claims/${c.id}`, {
    employer: EMPLOYER,
    scheme: 'vbl',
    note: 'The payslip shows VBL too',
  });
  expect(made.status).toBe(200);
  const vbl = made.body.checkId;
  const again = await staff('POST', `/claims/${c.id}`, {
    employer: EMPLOYER,
    scheme: 'vbl',
    note: 'Once more',
  });
  expect(again.status).toBe(409);
  const next = {
    outcome: 'next_step',
    scheme: 'vbl',
    nextAction: 'Prepare the VBL claim',
    nextActionOn: addDaysIso(today, 3),
  };
  expect((await publish(vbl, next)).status).toBe(400);
  expect((await publish(vbl, { ...next, needsDecision: false })).status).toBe(
    200
  );
  expect(await task(vbl)).toMatchObject({
    status: 'open',
    dueDate: addDaysIso(today, 3),
    detail: 'Prepare the VBL claim',
  });
  const stages = Object.fromEntries(
    (await view(c)).checks.map((x: any) => [x.id, x.stage])
  );
  expect(stages).toEqual({ [id]: 'waiting', [vbl]: 'available' });
  // A check about one pension does not turn into another.
  expect((await publish(id, { ...next, needsDecision: false })).status).toBe(
    409
  );
});

it('goes on after the refund claim is closed', async () => {
  const c = await newCase();
  const id = await upload(c);
  await db
    .update(claimsTable)
    .set({ status: 'completed' })
    .where(eq(claimsTable.id, c.id));
  const [doc] = await db
    .select({ key: documents.s3Key })
    .from(serviceCheckDocuments)
    .innerJoin(documents, eq(documents.id, serviceCheckDocuments.documentId))
    .where(eq(serviceCheckDocuments.checkId, id));
  expect(await classifyFile(doc.key)).toEqual({ claimIds: [c.id], open: true });
  expect((await publish(id)).status).toBe(200);
  expect((await staff('POST', `/${id}/close`, { reason: 'Done' })).status).toBe(
    200
  );
  expect((await classifyFile(doc.key)).open).toBe(false);
  expect((await task(id)).status).not.toBe('open');
  expect((await view(c)).checks).toMatchObject([
    { stage: 'closed', canAdd: false },
  ]);
  // Another client's closed check is as unknown as an open one.
  const other = await newCase();
  const next = `/checks/${id}/next-step`;
  expect((await client(other, 'POST', next)).status).toBe(404);
  expect((await client(c, 'POST', next)).status).toBe(409);
  // No file is stored for a closed check.
  stored.mockClear();
  expect((await staff('POST', `/${id}/files`)).status).toBe(409);
  expect(stored).not.toHaveBeenCalled();
});

it('another client and the caller see nothing', async () => {
  const c = await newCase();
  const other = await newCase();
  const id = await upload(c);
  await publish(id, {
    scheme: 'vbl',
    outcome: 'next_step',
    needsDecision: false,
    nextAction: 'x',
    nextActionOn: today,
  });
  expect((await client(other, 'POST', `/checks/${id}/next-step`)).status).toBe(
    404
  );
  const form = files(['mine'], { checkId: id });
  expect((await client(other, 'POST', `/${other.id}/files`, form)).status).toBe(
    404
  );
  // Whatever claim is named, the account answers for its own.
  expect(
    (await client(other, 'GET', `/${c.id}`)).body.otherRefunds.checks
  ).toEqual([]);
  expect((await staff('GET', `/${id}`, undefined, 'caller')).status).toBe(403);
  expect((await staff('GET', '', undefined, 'client')).status).toBe(403);
});

it('a staff view of the account records no offer', async () => {
  const c = await newCase();
  const seen = await withCustomerView(
    { claimId: c.id, viewerId: w.ids.manager },
    () => otherRefundsFor(c.userId, c.id)
  );
  expect(seen?.card).toBeTruthy();
  expect(
    await db
      .select()
      .from(serviceEvents)
      .where(eq(serviceEvents.originClaimId, c.id))
  ).toHaveLength(0);
});

it('the card and "Refer a friend" each follow their own switch', async () => {
  const c = await newCase({ status: 'completed' });
  // Paid: a client with a finished refund may refer a friend.
  await db.insert(payoutReleases).values({
    claimId: c.id,
    amountReceivedEur: '3000.00',
    valueDate: today,
    feeEur: '0',
    lawFirmFeeEur: '0',
    atlaesShareEur: '0',
    clientAmountEur: '3000.00',
    status: 'signed',
    route: 'A',
    signedAt: new Date(),
    completedAt: new Date(),
  } as never);
  const friends = async (enabled: boolean) => {
    await db.delete(opsSettings).where(eq(opsSettings.key, 'friend_referrals'));
    if (enabled)
      await db
        .insert(opsSettings)
        .values({ key: 'friend_referrals', value: { enabled } });
    clearOpsSettingsCache();
  };
  const { accessToken } = AuthService.generateTokens({
    userId: c.userId,
    email: `client-${c.userId}@example.com`,
    emailVerified: true,
    role: 'user',
  });
  try {
    for (const card of [false, true])
      for (const friend of [false, true]) {
        await setting(card ? { showCard: true } : null);
        await friends(friend);
        const res = await accountFriends.request('/', {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        const { referral } = (await res.json()) as any;
        expect({
          card: !!(await view(c))?.card,
          friend: !!referral?.offered,
        }).toEqual({ card, friend });
      }
  } finally {
    await friends(false);
  }
});

it('gives the German e-mail to clients only with a current approval', async () => {
  const c = await newCase();
  const approval = (textVersion: string) => ({
    showCard: true,
    emailApproval: { textVersion, note: 'Approved in a test today' },
  });
  expect((await view(c)).email).toBeNull();
  await setting(approval('older text'));
  expect((await view(c)).email).toBeNull();
  await setting(approval(EMPLOYER_EMAIL_VERSION));
  expect((await view(c)).email.subject).toContain('Altersversorgung');
  const id = await upload(c);
  expect((await detail(id)).email.body).toContain(EMPLOYER);
});

it('is in the one contact history, links only a claim of this client', async () => {
  const c = await newCase();
  const id = await upload(c);
  await publish(id);
  const history = await contactHistoryOf(c.userId);
  expect(history!.entries.map((e) => [e.code, e.direction])).toEqual(
    expect.arrayContaining([
      ['check_files_added', 'in'],
      ['check_finding_published', 'out'],
    ])
  );
  const other = await newCase({ caseType: 'bav_cashout' });
  expect(
    (await staff('POST', `/${id}/link`, { linkedClaimId: other.id })).status
  ).toBe(400);
  expect(
    (await staff('POST', `/${id}/link`, { linkedClaimId: c.id })).status
  ).toBe(400);
});

it('the daily check finds a decision the event missed; no e-mail to a client', async () => {
  const c = await newCase();
  const id = await upload(c);
  await publish(id);
  await db.insert(payoutDecisions).values({
    claimId: c.id,
    receivedAt: today,
    clientReviewBy: addDaysIso(today, 14),
    objectionDeadline: addDaysIso(today, 30),
    publishedAt: new Date(),
  });
  expect((await task(id)).status).toBe('done');
  await StaffTaskSources.daily();
  expect((await task(id)).status).toBe('open');
  expect(mail).not.toHaveBeenCalled();
});

it('the migration can run twice and keeps the checks', async () => {
  const c = await newCase();
  const id = await upload(c);
  const file = readFileSync(
    new URL('../drizzle/migrations/0148_service_checks.sql', import.meta.url),
    'utf8'
  );
  for (const part of file.split('--> statement-breakpoint'))
    await db.execute(sql.raw(part));
  expect((await detail(id)).files).toHaveLength(1);
});

/** What the account shows once the client may see the decision. */
const toDecision = (c: Case) =>
  db
    .update(claimsTable)
    .set({ handlingRoute: 'direct' })
    .where(eq(claimsTable.id, c.id))
    .then(() =>
      db
        .update(claimCase)
        .set({ submissionDate: today, decisionReceivedAt: new Date() })
        .where(eq(claimCase.id, c.id))
    );
const eventsOf = async (c: Case) =>
  (
    await db
      .select({ event: serviceEvents.event })
      .from(serviceEvents)
      .where(eq(serviceEvents.originClaimId, c.id))
  ).map((e: { event: string }) => e.event);

it('while it is off, a client sees and does nothing, whatever staff did', async () => {
  const c = await newCase();
  await setting(null);
  const made = await staff('POST', `/claims/${c.id}`, {
    employer: EMPLOYER,
    scheme: 'vbl',
    note: 'Payslip came by post',
  });
  expect(made.status).toBe(200);
  const id = made.body.checkId;
  const vbl = {
    scheme: 'vbl',
    outcome: 'next_step',
    needsDecision: false,
    nextAction: 'x',
    nextActionOn: today,
  };
  expect((await publish(id, vbl)).status).toBe(200);
  expect(await view(c)).toBeNull();
  stored.mockClear();
  for (const [path, body] of [
    [`/${c.id}/files`, files(['a'], { employer: EMPLOYER })],
    [`/${c.id}/files`, files(['a'], { checkId: id })],
    [`/${c.id}/help`, { message: 'x', checkId: id }],
    [`/${c.id}/help`, { message: 'x' }],
    [`/${c.id}/later`, undefined],
    [`/checks/${id}/next-step`, undefined],
  ] as const)
    expect((await client(c, 'POST', path, body)).status).toBe(409);
  // Refused before anything reached the file store.
  expect(stored).not.toHaveBeenCalled();
  expect(
    await db
      .select()
      .from(serviceCardChoices)
      .where(eq(serviceCardChoices.userId, c.userId))
  ).toEqual([]);
  // Staff are told, and the history does not say the client was.
  const ofClaim = async () => (await staff('GET', `/claims/${c.id}`)).body;
  const codes = async () =>
    (await contactHistoryOf(c.userId))!.entries.map((e) => e.code);
  expect((await detail(id)).clientSees).toBe(false);
  expect((await ofClaim()).clientSees).toBe(false);
  expect(await codes()).not.toContain('check_finding_published');

  await setting({ showCard: true });
  expect((await detail(id)).clientSees).toBe(true);
  expect((await ofClaim()).clientSees).toBe(true);

  // Turned on, it stays with staff until they show it.
  expect((await view(c)).checks).toEqual([]);
  expect(await codes()).not.toContain('check_finding_published');
  const next = `/checks/${id}/next-step`;
  expect((await client(c, 'POST', next)).status).toBe(404);
  const toFile = files(['a'], { checkId: id });
  expect((await client(c, 'POST', `/${c.id}/files`, toFile)).status).toBe(404);
  const listed = (await staff('GET', '?list=work')).body.checks;
  expect(listed.find((x: any) => x.id === id).findingHidden).toBe(true);
  const show = await showPath(id);
  expect((await staff('POST', show, undefined, 'caller')).status).toBe(403);
  await setting(null);
  expect((await staff('POST', show)).status).toBe(409);
  await setting({ showCard: true });
  for (const _ of [1, 2]) expect((await staff('POST', show)).status).toBe(200);
  expect((await view(c)).checks).toMatchObject([{ id, stage: 'available' }]);
  expect((await detail(id)).findingHidden).toBe(false);
  expect(
    (await codes()).filter((x) => x === 'check_finding_published')
  ).toHaveLength(1);
});

const showPath = async (id: string) =>
  `/${id}/findings/${(await detail(id)).findings[0].id}/show`;

it('a check opened and closed by mistake while it is off never appears', async () => {
  const c = await newCase();
  await setting(null);
  const made = await staff('POST', `/claims/${c.id}`, {
    employer: EMPLOYER,
    scheme: 'company_pension',
    note: 'x',
  });
  const id = made.body.checkId;
  expect((await publish(id)).status).toBe(200);
  await staff('POST', `/${id}/close`, { reason: 'Opened by mistake' });
  await setting({ showCard: true });
  expect(await view(c)).toMatchObject({ checks: [] });
  expect((await view(c)).card).toBeTruthy();
  expect((await staff('POST', await showPath(id))).status).toBe(409);
});

it('what the client saw stays through off and on, a later finding waits', async () => {
  const c = await newCase();
  const id = await upload(c);
  await publish(id, { heading: 'First' });
  const before = (await view(c)).checks;
  await setting(null);
  expect(await view(c)).toBeNull();
  await setting({ showCard: true });
  expect((await view(c)).checks).toEqual(before);

  await setting(null);
  await publish(id, { heading: 'Second' });
  await setting({ showCard: true });
  expect((await view(c)).checks).toMatchObject([
    { id, stage: 'in_review', heading: 'First' },
  ]);
  // Published once more while it is on: a new finding does it as well.
  await publish(id, { heading: 'Third' });
  expect((await view(c)).checks).toMatchObject([
    { id, stage: 'waiting', heading: 'Third' },
  ]);

  // Something new since the hidden finding: staff look at it first.
  await setting(null);
  await publish(id, { heading: 'Fourth' });
  await setting({ showCard: true });
  await client(c, 'POST', `/${c.id}/files`, files(['new'], { checkId: id }));
  expect((await staff('POST', await showPath(id))).status).toBe(409);
});

it('a client who asks about the employer of a hidden check joins it', async () => {
  const c = await newCase();
  await setting(null);
  const made = await staff('POST', `/claims/${c.id}`, {
    employer: EMPLOYER,
    scheme: 'unknown',
    note: 'x',
  });
  const id = made.body.checkId;
  await publish(id);
  await setting({ showCard: true });
  expect(await upload(c)).toBe(id);
  expect((await view(c)).checks).toMatchObject([
    { id, stage: 'in_review', heading: null, paragraphs: [] },
  ]);
});

it('a refused upload never reaches the file store', async () => {
  const c = await newCase();
  await setting(null);
  stored.mockClear();
  const form = files(['a'], { employer: EMPLOYER });
  expect((await client(c, 'POST', `/${c.id}/files`, form)).status).toBe(409);
  expect(stored).not.toHaveBeenCalled();
});

it('"Maybe later" is refused while it is off', async () => {
  const c = await newCase();
  await setting(null);
  expect((await client(c, 'POST', `/${c.id}/later`)).status).toBe(409);
});

it('no invitation and no offer on record beside a decision', async () => {
  const c = await newCase();
  await toDecision(c);
  expect(await view(c)).toBeNull();
  expect(await eventsOf(c)).toEqual([]);
  stored.mockClear();
  const fresh = files(['a'], { employer: EMPLOYER });
  expect((await client(c, 'POST', `/${c.id}/files`, fresh)).status).toBe(409);
  expect(stored).not.toHaveBeenCalled();

  // A check asked for before goes on; only nothing new is offered.
  const asked = await newCase();
  const id = await upload(asked);
  await toDecision(asked);
  expect(await view(asked)).toMatchObject({
    card: null,
    canAsk: false,
    checks: [{ id, canAdd: true }],
  });
  const more = files(['more'], { checkId: id });
  expect((await client(asked, 'POST', `/${asked.id}/files`, more)).status).toBe(
    200
  );

  // When the refund is finished the invitation is back.
  await db
    .update(claimsTable)
    .set({ status: 'completed' })
    .where(eq(claimsTable.id, c.id));
  expect((await view(c)).card).toBeTruthy();
  expect(await eventsOf(c)).toEqual(['service_offered']);
});

it('one line after "Maybe later" is no offer', async () => {
  const c = await newCase();
  await client(c, 'POST', `/${c.id}/later`);
  expect(await view(c)).toMatchObject({ later: true });
  expect(await eventsOf(c)).toEqual([]);
});

it('twelve requests at once are all answered', async () => {
  /** More than the pool has connections. */
  const together = async (run: (i: number) => Promise<{ status: number }>) => {
    let timer: NodeJS.Timeout;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('No answer in 8 s')), 8000);
    });
    const all = Promise.all(Array.from({ length: 12 }, (_, i) => run(i)));
    const statuses = (await Promise.race([all, late])).map((r) => r.status);
    clearTimeout(timer!);
    return [...new Set(statuses)].sort();
  };
  // A new check that names an employer.
  const c = await newCase();
  const help = (body: object) => () =>
    client(c, 'POST', `/${c.id}/help`, { message: 'x', ...body });
  expect(await together(help({ employer: EMPLOYER }))).toEqual([200]);
  const [{ id }] = (await view(c)).checks;
  // A check that waits for the refund, whose decision the client may not
  // know yet: this reads the most.
  await publish(id);
  await decide(c);
  expect(await together(help({ checkId: id }))).toEqual([200]);
  await publish(id);
  expect(
    await together(() => client(c, 'POST', `/checks/${id}/next-step`))
  ).toEqual([409]);
  // Staff on the same check.
  expect(
    await together(() => staff('POST', `/${id}/steps`, { done: 'Called' }))
  ).toEqual([200]);
  expect(
    await together(() => staff('POST', `/${id}/link`, { linkedClaimId: c.id }))
  ).toEqual([400]);
  expect(
    await together(() => publish(id, { body: 'Your refund was approved.' }))
  ).toEqual([409]);
  expect(
    await together((i) =>
      staff('POST', `/claims/${c.id}`, {
        employer: `${EMPLOYER} ${i % 2}`,
        scheme: 'vbl',
        note: 'x',
      })
    )
  ).toEqual([200, 409]);
  await db.execute(sql`select 1`);
}, 60_000);
